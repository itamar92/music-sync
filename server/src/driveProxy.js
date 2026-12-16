// Google Drive audio, relayed through the backend.
//
// The browser can't reliably play a Drive file straight from Google: the
// drive.google.com/uc download URL answers 403 to many hot-linked <audio>
// requests (the listener's own Google cookies, the cross-site referrer and
// Drive's abuse checks all play a part), and files past Drive's virus-scan
// size get an HTML "can't scan this file" page instead of audio. So for
// `ext:gdrive:<id>` tracks the backend fetches the file itself, cookie-less,
// from drive.usercontent.google.com, gets past the scan page when there is
// one, and pipes the bytes (Range requests included, so seeking works) to the
// listener.
//
// This is the one place the backend carries audio. Dropbox tracks still stream
// from Dropbox directly.
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { query } from './db.js';

const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const DOWNLOAD_URL = 'https://drive.usercontent.google.com/download';
const USER_AGENT = 'Mozilla/5.0 (compatible; MusicSync/1.0)';
const UPSTREAM_TIMEOUT_MS = 30_000;

// Headers worth passing on from Google to the <audio> element.
const FORWARDED = ['content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'];

const AUDIO_TYPES = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  wave: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  webm: 'audio/webm',
};

const PATH_PREFIX = 'ext:gdrive:';

/** The Drive file id inside a track's `ext:gdrive:<id>` file_path, or null. */
export function driveIdFromPath(filePath) {
  if (typeof filePath !== 'string' || !filePath.startsWith(PATH_PREFIX)) return null;
  const id = filePath.slice(PATH_PREFIX.length);
  return DRIVE_ID.test(id) ? id : null;
}

/** True when `id` is a Drive file some playlist track points at. */
async function isKnownDriveFile(id) {
  const { rowCount } = await query(
    `SELECT 1 FROM tracks WHERE source_type = 'gdrive' AND file_path = $1 LIMIT 1`,
    [`ext:gdrive:${id}`],
  );
  return rowCount > 0;
}

function downloadUrl(params) {
  const url = new URL(DOWNLOAD_URL);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url;
}

/**
 * Drive's "can't scan this file for viruses" page is a form whose hidden
 * inputs (id, export, confirm, uuid) make the real download URL. Returns
 * those inputs, or null when the HTML is something else (a sign-in page,
 * "file not found", a quota page).
 */
export function parseConfirmForm(html) {
  if (!/id="download-form"/.test(html)) return null;
  const params = {};
  for (const match of html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
    const name = match[0].match(/name="([^"]+)"/)?.[1];
    const value = match[0].match(/value="([^"]*)"/)?.[1];
    if (name && value !== undefined) params[name] = value;
  }
  return params.id ? params : null;
}

function isHtml(response) {
  return (response.headers.get('content-type') || '').includes('text/html');
}

function fetchDrive(url, range, signal) {
  const headers = { 'User-Agent': USER_AGENT, Accept: '*/*' };
  if (range) headers.Range = range;
  // No cookies and no referrer: Google sees a plain anonymous download, which
  // is exactly what "anyone with the link" sharing allows.
  return fetch(url, { headers, redirect: 'follow', signal });
}

/** The audio MIME type, from Google's header or the file's name. */
function audioType(response) {
  const type = (response.headers.get('content-type') || '').split(';')[0].trim();
  if (type.startsWith('audio/')) return type;
  const disposition = response.headers.get('content-disposition') || '';
  const name = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i)?.[1] || '';
  const ext = name.split('.').pop()?.toLowerCase() || '';
  return AUDIO_TYPES[ext] || type || 'application/octet-stream';
}

/**
 * A URL that serves the raw bytes of a link-shared Drive file, for the
 * backend's own duration and waveform sweeps (range reads and ffmpeg).
 *
 * Spends one 1-byte request to check that Google really answers with the file,
 * and gets past the virus-scan page on large files, whose confirm URL is then
 * reusable for the reads that follow. Throws, with `status` set when Google
 * answered, if the file isn't shared or no longer exists.
 */
export async function resolveDriveUrl(id) {
  let url = downloadUrl({ id, export: 'download', confirm: 't' });
  let response = await fetchDrive(url, 'bytes=0-0');
  if (response.ok && isHtml(response)) {
    const form = parseConfirmForm(await response.text());
    if (form) {
      url = downloadUrl(form);
      response = await fetchDrive(url, 'bytes=0-0');
    }
  }
  await response.body?.cancel().catch(() => {});
  if (!response.ok || isHtml(response)) {
    const err = new Error(`Google Drive answered ${response.status} for ${id}`);
    err.status = response.status;
    throw err;
  }
  // After redirects, the address that actually served the file.
  return response.url || url.toString();
}

/**
 * Express handler for GET /api/public/drive/:id.
 *
 * Only ids already saved as playlist tracks are served, so this can't be used
 * as an open relay for arbitrary Drive files.
 */
export async function streamDriveFile(req, res) {
  const { id } = req.params;
  if (!DRIVE_ID.test(id) || !(await isKnownDriveFile(id))) {
    return res.status(404).json({ error: 'Track not available' });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  // Stop pulling from Google as soon as the listener skips or seeks away.
  res.on('close', () => controller.abort());

  const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;

  let upstream;
  try {
    upstream = await fetchDrive(downloadUrl({ id, export: 'download', confirm: 't' }), range, controller.signal);
    if (upstream.ok && isHtml(upstream)) {
      const form = parseConfirmForm(await upstream.text());
      if (form) upstream = await fetchDrive(downloadUrl(form), range, controller.signal);
    }
  } catch (err) {
    clearTimeout(timeout);
    if (res.headersSent || res.destroyed) return;
    console.error(`[drive] fetching ${id} failed:`, err.message);
    return res.status(502).json({ error: 'Google Drive did not answer' });
  }
  clearTimeout(timeout);

  if (!upstream.ok || isHtml(upstream)) {
    // 401/403/404 or an HTML page: the file isn't shared as "anyone with the
    // link", was deleted, or hit Drive's download quota.
    console.warn(`[drive] ${id}: Google answered ${upstream.status} ${upstream.headers.get('content-type') || ''}`);
    upstream.body?.cancel().catch(() => {});
    const status = upstream.status === 416 ? 416 : 502;
    return res.status(status).json({
      error: 'Google Drive would not serve this file. Check that it is shared as "Anyone with the link".',
    });
  }

  res.status(upstream.status);
  res.set('Content-Type', audioType(upstream));
  for (const name of FORWARDED) {
    const value = upstream.headers.get(name);
    if (value) res.set(name, value);
  }
  if (!upstream.headers.get('accept-ranges')) res.set('Accept-Ranges', 'bytes');
  res.set('Cache-Control', 'private, max-age=3600');
  // Tell nginx not to buffer the whole file before the listener hears it.
  res.set('X-Accel-Buffering', 'no');

  if (!upstream.body) return res.end();
  try {
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (err) {
    // A listener closing the tab or seeking mid-stream lands here; that's normal.
    if (err.name !== 'AbortError' && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      console.warn(`[drive] streaming ${id} stopped:`, err.message);
    }
  }
}
