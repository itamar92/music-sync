// OAuth 2.1 authorization server for the Claude connector.
//
// Claude's "custom connector" dialog takes only a name and a URL, so the MCP
// endpoint has to speak OAuth: Claude registers itself (dynamic client
// registration), sends the admin to /authorize, and gets tokens back. The SDK's
// mcpAuthRouter handles the protocol (metadata, PKCE checks, request parsing);
// this file is the storage and the one human step, the approval page, where
// the admin signs in with the same ADMIN_EMAIL credentials as /admin.
//
// Nothing secret is stored in the clear: codes and tokens are random 256-bit
// strings kept only as SHA-256 hashes. Every code and token also records which
// admin email approved it, and verification checks that it is still the
// configured ADMIN_EMAIL, so changing that account revokes every connection.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidRequestError,
  InvalidTargetError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { ADMIN_EMAIL, checkAdminCredentials } from '../adminAuth.js';
import { query, withTransaction } from '../db.js';

export const SCOPE = 'playlists';

const CODE_TTL_S = 5 * 60;
const ACCESS_TTL_S = 60 * 60;
const REFRESH_TTL_S = 30 * 24 * 60 * 60;
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 50;
const MAX_CLIENTS = 200;

/** Login throttle for the approval page: failures per IP per window. */
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
/** Across all addresses, since a forwarded-for header can be made up. */
const LOGIN_MAX_FAILURES_TOTAL = 30;
const ALL = '*';

/**
 * Hosts a registered client may send the admin back to. Claude's web callback
 * lives on claude.ai / claude.com; localhost covers Claude Code and other local
 * clients. Anything else is refused at registration, so even an approval
 * obtained by tricking the admin can only ever land on these hosts.
 */
const ALLOWED_REDIRECT_HOSTS = (process.env.MCP_ALLOWED_REDIRECT_HOSTS
  || 'claude.ai,claude.com,localhost,127.0.0.1')
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

const hash = (value) => createHash('sha256').update(value).digest('hex');
const newSecret = () => randomBytes(32).toString('base64url');
const nowS = () => Math.floor(Date.now() / 1000);

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[ch]);

function redirectAllowed(uri) {
  let url;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  const loopback = host === 'localhost' || host === '127.0.0.1';
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) return false;
  return ALLOWED_REDIRECT_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

const sameResource = (a, b) =>
  String(a).replace(/#.*$/, '').replace(/\/$/, '') === String(b).replace(/#.*$/, '').replace(/\/$/, '');

/** Pending authorizations, keyed by an unguessable id the approval form carries. */
const pending = new Map();
/** ip -> { failures, windowStart } */
const loginFailures = new Map();

function sweepPending() {
  const now = Date.now();
  for (const [id, entry] of pending) {
    if (entry.expiresAt <= now) pending.delete(id);
  }
}

function failuresFor(key) {
  const entry = loginFailures.get(key);
  if (!entry) return 0;
  if (Date.now() - entry.windowStart > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return 0;
  }
  return entry.failures;
}

function loginBlocked(ip) {
  return failuresFor(ip) >= LOGIN_MAX_FAILURES || failuresFor(ALL) >= LOGIN_MAX_FAILURES_TOTAL;
}

function recordLoginFailure(ip) {
  for (const key of [ip, ALL]) {
    const entry = loginFailures.get(key);
    if (!entry || Date.now() - entry.windowStart > LOGIN_WINDOW_MS) {
      loginFailures.set(key, { failures: 1, windowStart: Date.now() });
    } else {
      entry.failures += 1;
    }
  }
}

function redirectWith(redirectUri, params) {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, value);
  }
  return url.toString();
}

function approvalPage({ requestId, clientName, redirectHost, error }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Connect to Music Sync</title>
<style>
  body { font-family: system-ui, sans-serif; background: #0e101c; color: #e8e8f0; margin: 0;
         min-height: 100vh; display: flex; align-items: center; justify-content: center; }
  main { width: min(380px, 92vw); background: #171a2b; border: 1px solid #2a2e45; border-radius: 12px; padding: 24px; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { color: #b4b8d0; line-height: 1.45; margin: 0 0 16px; font-size: 14px; }
  label { display: block; font-size: 13px; margin: 12px 0 4px; color: #b4b8d0; }
  input { width: 100%; box-sizing: border-box; padding: 10px; border-radius: 8px; border: 1px solid #2a2e45;
          background: #0e101c; color: inherit; font-size: 15px; }
  .row { display: flex; gap: 8px; margin-top: 20px; }
  button { flex: 1; padding: 10px; border-radius: 8px; border: 0; font-size: 15px; cursor: pointer; }
  .approve { background: #7c6cf0; color: white; }
  .deny { background: #2a2e45; color: #e8e8f0; }
  .error { color: #ff8a8a; }
</style>
</head>
<body>
<main>
  <h1>Connect ${escapeHtml(clientName)} to Music Sync</h1>
  <p>It will be able to list your Dropbox music folders and playlists, create playlists, add songs and links,
     reorder them and make them public or private. It cannot delete playlists, songs or Dropbox files.
     You will be sent back to <strong>${escapeHtml(redirectHost)}</strong>.</p>
  ${error ? `<p class="error">${escapeHtml(error)}</p>` : ''}
  <form method="post" action="/oauth/approve">
    <input type="hidden" name="request_id" value="${escapeHtml(requestId)}">
    <label for="email">Admin email</label>
    <input id="email" name="email" type="email" autocomplete="username" required>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required>
    <div class="row">
      <button class="deny" type="submit" name="decision" value="deny" formnovalidate>Cancel</button>
      <button class="approve" type="submit" name="decision" value="approve">Allow</button>
    </div>
  </form>
</main>
</body>
</html>`;
}

/**
 * `redirectUri` is where the approval form's response redirects to. CSP
 * form-action also governs redirects after a form submits, so without that
 * origin the browser blocks the hop back to Claude: the code is issued, the
 * page stays put, and the next click finds the request already used.
 */
function sendPage(res, status, html, redirectUri) {
  const formAction = ["'self'"];
  if (redirectUri) formAction.push(new URL(redirectUri).origin);
  res.status(status);
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.set('Cache-Control', 'no-store');
  // The page takes the admin password: never let another site frame it.
  res.set('X-Frame-Options', 'DENY');
  res.set('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction.join(' ')}; frame-ancestors 'none'; base-uri 'none'`);
  res.send(html);
}

const clientsStore = {
  async getClient(clientId) {
    const { rows } = await query('SELECT client_info FROM oauth_clients WHERE client_id = $1', [clientId]);
    return rows[0]?.client_info;
  },

  async registerClient(client) {
    const uris = Array.isArray(client.redirect_uris) ? client.redirect_uris : [];
    if (uris.length === 0 || !uris.every((uri) => redirectAllowed(String(uri)))) {
      throw new InvalidClientMetadataError(
        `redirect_uris must be on one of: ${ALLOWED_REDIRECT_HOSTS.join(', ')}`,
      );
    }
    const { rows } = await query('SELECT COUNT(*)::int AS n FROM oauth_clients');
    if (rows[0].n >= MAX_CLIENTS) {
      throw new InvalidClientMetadataError('Too many registered clients on this server');
    }

    const full = {
      ...client,
      client_id: client.client_id || randomUUID(),
      client_id_issued_at: client.client_id_issued_at || nowS(),
    };
    await query('INSERT INTO oauth_clients (client_id, client_info) VALUES ($1, $2)', [
      full.client_id,
      JSON.stringify(full),
    ]);
    return full;
  },
};

async function issueTokens(db, { clientId, subject, scopes, resource }) {
  const accessToken = newSecret();
  const refreshToken = newSecret();
  await db.query(
    `INSERT INTO oauth_tokens (token_hash, kind, client_id, subject, scopes, resource, expires_at)
     VALUES ($1, 'access',  $3, $4, $5, $6, now() + make_interval(secs => $7)),
            ($2, 'refresh', $3, $4, $5, $6, now() + make_interval(secs => $8))`,
    [hash(accessToken), hash(refreshToken), clientId, subject, scopes, resource, ACCESS_TTL_S, REFRESH_TTL_S],
  );
  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_S,
    refresh_token: refreshToken,
    scope: scopes.join(' '),
  };
}

/**
 * Build the provider for one public URL.
 * `resourceUrl` is the MCP endpoint (https://host/mcp); every token is bound to it.
 */
export function createOAuthProvider({ resourceUrl }) {
  const resource = resourceUrl.href;

  return {
    clientsStore,

    async authorize(client, params, res) {
      if (params.resource && !sameResource(params.resource.href, resource)) {
        throw new InvalidTargetError('This server only issues tokens for its own /mcp endpoint');
      }
      const scopes = params.scopes?.length ? params.scopes : [SCOPE];
      if (scopes.some((scope) => scope !== SCOPE)) {
        throw new InvalidRequestError(`Only the "${SCOPE}" scope is supported`);
      }

      sweepPending();
      if (pending.size >= MAX_PENDING) {
        throw new InvalidRequestError('Too many sign-ins in progress; try again in a few minutes');
      }

      const requestId = newSecret();
      pending.set(requestId, {
        clientId: client.client_id,
        clientName: client.client_name || 'An app',
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        state: params.state,
        scopes,
        expiresAt: Date.now() + PENDING_TTL_MS,
      });

      sendPage(res, 200, approvalPage({
        requestId,
        clientName: client.client_name || 'An app',
        redirectHost: new URL(params.redirectUri).host,
      }), params.redirectUri);
    },

    async challengeForAuthorizationCode(client, code) {
      const { rows } = await query(
        'SELECT client_id, code_challenge FROM oauth_codes WHERE code_hash = $1 AND expires_at > now()',
        [hash(code)],
      );
      if (rows.length === 0 || rows[0].client_id !== client.client_id) {
        throw new InvalidGrantError('Invalid or expired authorization code');
      }
      return rows[0].code_challenge;
    },

    async exchangeAuthorizationCode(client, code, _codeVerifier, redirectUri) {
      return withTransaction(async (db) => {
        // Single use: the DELETE is the read, so a replayed code finds nothing.
        const { rows } = await db.query(
          'DELETE FROM oauth_codes WHERE code_hash = $1 RETURNING *',
          [hash(code)],
        );
        const row = rows[0];
        if (!row || row.client_id !== client.client_id || new Date(row.expires_at) <= new Date()) {
          throw new InvalidGrantError('Invalid or expired authorization code');
        }
        if (redirectUri && redirectUri !== row.redirect_uri) {
          throw new InvalidGrantError('redirect_uri does not match the authorization request');
        }
        if (row.subject !== ADMIN_EMAIL) throw new InvalidGrantError('The approving account has changed');
        return issueTokens(db, {
          clientId: client.client_id,
          subject: row.subject,
          scopes: row.scopes,
          resource: row.resource,
        });
      });
    },

    async exchangeRefreshToken(client, refreshToken, scopes) {
      return withTransaction(async (db) => {
        // Rotation: the old refresh token is consumed whether or not it's valid.
        const { rows } = await db.query(
          `DELETE FROM oauth_tokens WHERE token_hash = $1 AND kind = 'refresh' RETURNING *`,
          [hash(refreshToken)],
        );
        const row = rows[0];
        if (!row || row.client_id !== client.client_id || new Date(row.expires_at) <= new Date()) {
          throw new InvalidGrantError('Invalid or expired refresh token');
        }
        if (row.subject !== ADMIN_EMAIL) throw new InvalidGrantError('The approving account has changed');
        const granted = scopes?.length ? scopes.filter((s) => row.scopes.includes(s)) : row.scopes;
        return issueTokens(db, {
          clientId: client.client_id,
          subject: row.subject,
          scopes: granted,
          resource: row.resource,
        });
      });
    },

    async verifyAccessToken(token) {
      const { rows } = await query(
        `SELECT client_id, subject, scopes, resource, expires_at FROM oauth_tokens
         WHERE token_hash = $1 AND kind = 'access' AND expires_at > now()`,
        [hash(token)],
      );
      const row = rows[0];
      if (!row || !ADMIN_EMAIL || row.subject !== ADMIN_EMAIL) {
        throw new InvalidTokenError('Invalid or expired access token');
      }
      return {
        token,
        clientId: row.client_id,
        scopes: row.scopes,
        expiresAt: Math.floor(new Date(row.expires_at).getTime() / 1000),
        resource: row.resource ? new URL(row.resource) : undefined,
      };
    },

    async revokeToken(client, request) {
      await query('DELETE FROM oauth_tokens WHERE token_hash = $1 AND client_id = $2', [
        hash(request.token),
        client.client_id,
      ]);
    },

    /**
     * POST /oauth/approve: the approval form's target. Not part of the SDK;
     * mounted next to it in mcp/index.js.
     */
    async handleApproval(req, res) {
      sweepPending();
      const requestId = String(req.body?.request_id || '');
      const entry = pending.get(requestId);
      if (!entry) {
        return sendPage(res, 400, '<!doctype html><p>This sign-in link has expired. Start the connection again from Claude.</p>');
      }

      if (req.body?.decision !== 'approve') {
        pending.delete(requestId);
        return res.redirect(302, redirectWith(entry.redirectUri, {
          error: 'access_denied',
          error_description: 'The admin cancelled the connection',
          state: entry.state,
        }));
      }

      // Cloudflare overwrites CF-Connecting-IP, so it can't be spoofed through the tunnel.
      const ip = req.get('cf-connecting-ip') || req.ip || 'unknown';
      const retry = (status, error) =>
        sendPage(res, status, approvalPage({
          requestId,
          clientName: entry.clientName,
          redirectHost: new URL(entry.redirectUri).host,
          error,
        }), entry.redirectUri);

      if (loginBlocked(ip)) return retry(429, 'Too many wrong attempts. Wait 15 minutes and try again.');
      if (!(await checkAdminCredentials(req.body?.email, req.body?.password))) {
        recordLoginFailure(ip);
        return retry(401, 'Wrong email or password.');
      }

      pending.delete(requestId);
      const code = newSecret();
      await query(
        `INSERT INTO oauth_codes
           (code_hash, client_id, subject, code_challenge, redirect_uri, scopes, resource, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(secs => $8))`,
        [hash(code), entry.clientId, ADMIN_EMAIL, entry.codeChallenge, entry.redirectUri, entry.scopes, resource, CODE_TTL_S],
      );
      res.redirect(302, redirectWith(entry.redirectUri, { code, state: entry.state }));
    },
  };
}

/** Drop expired codes and tokens; called from index.js's hourly prune. */
export async function pruneOAuth() {
  await query('DELETE FROM oauth_codes WHERE expires_at <= now()').catch(() => {});
  await query('DELETE FROM oauth_tokens WHERE expires_at <= now()').catch(() => {});
}
