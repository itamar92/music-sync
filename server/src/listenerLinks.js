// Links added by listeners to playlists the owner marked editable.
//
// Shared by the public router and the share-link router so both apply the
// same rules:
//
//  - only playlists with is_editable = true accept links (the caller checks
//    visibility first, so an editable but private playlist stays unreachable);
//  - only YouTube videos and Google Drive files, the two kinds the owner asked
//    for. Arbitrary URLs stay an owner-only option, so the public site can't be
//    used to point the player at any host on the internet;
//  - one link per request, and a per-IP rate limit on top.
//
// Listeners can add but never remove, rename or reorder: anything they add can
// be excluded or deleted by the owner in the studio.

import { appendItems } from './playlistItems.js';
import { classifyLink, linkTitle } from './externalSources.js';

const LISTENER_SOURCES = new Set(['youtube', 'gdrive']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value) => typeof value === 'string' && UUID.test(value);

function linkError(message) {
  const err = new Error(message);
  err.status = 400;
  err.expose = true;
  return err;
}

/** Validate a listener's `{ url, title? }` body into a row ready to append. */
export function prepareListenerLink(body) {
  const link = classifyLink(body?.url);
  if (!LISTENER_SOURCES.has(link.sourceType)) {
    throw linkError('Only YouTube and Google Drive links can be added to this playlist');
  }
  return {
    name: linkTitle(body?.title, link),
    artist: link.label,
    filePath: link.filePath,
    sourceType: link.sourceType,
    sourceUrl: link.sourceUrl,
    addedByListener: true,
  };
}

/**
 * Append one listener link. Answers `{ added }`: 0 when the same link is
 * already in the playlist, which the UI reports as "already there".
 */
export async function addListenerLink(playlistId, body) {
  const row = prepareListenerLink(body);
  const added = await appendItems(playlistId, [row]);
  return { added };
}

/* ── rate limit ────────────────────────────────────────────────────────── */

// Generous for a person pasting a handful of songs, tight enough that a script
// can't flood a playlist. Counted per IP across every editable playlist.
const WINDOW_MS = 10 * 60_000;
const MAX_PER_WINDOW = 20;
const hits = new Map();

export function listenerLinkRateLimit(req, res, next) {
  const now = Date.now();
  const key = req.ip || 'unknown';
  const entry = hits.get(key);

  if (!entry || now >= entry.resetAt) {
    hits.set(key, { count: 1, resetAt: now + WINDOW_MS });
  } else if (entry.count >= MAX_PER_WINDOW) {
    res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
    return res.status(429).json({ error: 'Too many links added. Please wait a few minutes and try again.' });
  } else {
    entry.count += 1;
  }

  if (hits.size > 1000) {
    for (const [ip, bucket] of hits) {
      if (now >= bucket.resetAt) hits.delete(ip);
    }
  }

  next();
}
