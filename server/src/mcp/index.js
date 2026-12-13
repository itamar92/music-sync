// The Claude connector: an MCP server at /mcp, protected by OAuth.
//
// Off unless PUBLIC_BASE_URL is set (the site's https address, e.g.
// https://music-sync.example.org) and the admin login is configured. When on,
// it mounts at the app root, because OAuth discovery lives at fixed root
// paths: /.well-known/oauth-*, /authorize, /token, /register, /revoke, plus
// /oauth/approve for the sign-in form and /mcp itself. nginx must proxy those
// paths to the backend (see nginx.conf).
import express from 'express';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { adminConfigured } from '../adminAuth.js';
import { createOAuthProvider, SCOPE } from './oauthProvider.js';
import { registerTools } from './tools.js';

/** The site's public origin, or null when the connector should stay off. */
function publicBaseUrl() {
  const raw = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return null;
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error('PUBLIC_BASE_URL must be an https:// address');
  }
  return url.origin;
}

/**
 * Mount the connector on `app`, or log why it is off. Returns whether it is on.
 */
export function mountMcp(app) {
  let baseUrl;
  try {
    baseUrl = publicBaseUrl();
  } catch (err) {
    console.error(`[mcp] disabled: ${err.message}`);
    return false;
  }
  if (!baseUrl) {
    console.log('[mcp] disabled: set PUBLIC_BASE_URL to enable the Claude connector');
    return false;
  }
  if (!adminConfigured()) {
    console.warn('[mcp] disabled: ADMIN_EMAIL and a password must be set to approve connections');
    return false;
  }

  const issuerUrl = new URL(baseUrl);
  const resourceUrl = new URL('/mcp', baseUrl);
  const provider = createOAuthProvider({ resourceUrl });

  // Discovery, /authorize, /token, /register, /revoke.
  // The SDK rate-limits each endpoint; its check that `trust proxy` isn't
  // overly permissive is off because this app sits behind nginx + Cloudflare.
  const rateLimit = { validate: { trustProxy: false, xForwardedForHeader: false } };
  app.use(mcpAuthRouter({
    provider,
    issuerUrl,
    resourceServerUrl: resourceUrl,
    scopesSupported: [SCOPE],
    resourceName: 'Music Sync',
    authorizationOptions: { rateLimit },
    tokenOptions: { rateLimit },
    clientRegistrationOptions: { rateLimit },
    revocationOptions: { rateLimit },
  }));

  // The approval form posts here as a classic form, not JSON.
  app.post('/oauth/approve', express.urlencoded({ extended: false, limit: '16kb' }), (req, res, next) => {
    provider.handleApproval(req, res).catch(next);
  });

  const bearer = requireBearerAuth({
    verifier: provider,
    requiredScopes: [SCOPE],
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceUrl),
    expectedResource: resourceUrl,
  });

  // Stateless Streamable HTTP: a fresh server per request, nothing kept in
  // memory between calls, so a restart never strands a Claude session.
  app.post('/mcp', bearer, async (req, res) => {
    const server = new McpServer({ name: 'music-sync', version: '1.0.0' });
    registerTools(server, { baseUrl });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('[mcp] request failed:', err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
      }
    }
  });

  const notAllowed = (_req, res) =>
    res.status(405).set('Allow', 'POST').json({
      jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null,
    });
  app.get('/mcp', bearer, notAllowed);
  app.delete('/mcp', bearer, notAllowed);

  console.log(`[mcp] Claude connector on at ${resourceUrl.href}`);
  return true;
}
