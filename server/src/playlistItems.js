// Appending a mixed, ordered list of items to a playlist.
//
// An item is either a Dropbox file `{ path, name? }` or a link
// `{ url, title? }`. Shared by the admin API and the Claude connector so both
// write tracks exactly the same way. Like hand-picked files, every row written
// here has folder_id NULL, so no folder sync will ever rename or prune it.

import { query, withTransaction } from './db.js';
import { normalizePath } from './dropbox.js';
import { scheduleDurationBackfill } from './durationBackfill.js';
import { classifyLink, linkTitle, MAX_LINKS_PER_REQUEST } from './externalSources.js';
import { parseTrackName } from './folderSync.js';

export const MAX_ITEMS_PER_REQUEST = 500;

function itemError(message) {
  const err = new Error(message);
  err.status = 400;
  err.expose = true;
  return err;
}

/**
 * Turn request items into rows to insert, validating everything before any
 * write so a bad link anywhere rejects the whole request.
 */
export function prepareItems(items) {
  if (!Array.isArray(items)) throw itemError('items must be an array');
  if (items.length > MAX_ITEMS_PER_REQUEST) {
    throw itemError(`At most ${MAX_ITEMS_PER_REQUEST} items can be added at once`);
  }

  let links = 0;
  return items.map((item) => {
    if (item && typeof item.url === 'string') {
      links += 1;
      if (links > MAX_LINKS_PER_REQUEST) {
        throw itemError(`At most ${MAX_LINKS_PER_REQUEST} links can be added at once`);
      }
      const link = classifyLink(item.url);
      return {
        name: linkTitle(item.title, link),
        artist: link.label,
        filePath: link.filePath,
        sourceType: link.sourceType,
        sourceUrl: link.sourceUrl,
      };
    }

    const path = normalizePath(String(item?.path || '').trim());
    if (!path) throw itemError('Each item needs either a Dropbox "path" or a "url"');
    const parsed = parseTrackName(String(item?.name || '').trim() || path.split('/').pop() || '');
    return {
      name: parsed.name || 'Untitled',
      artist: null,
      filePath: path,
      sourceType: 'dropbox',
      sourceUrl: null,
    };
  });
}

/**
 * Append prepared rows after the playlist's current last track, in order.
 * Returns how many were new (an item already in the playlist is skipped).
 */
export async function appendItems(playlistId, rows) {
  if (rows.length === 0) return 0;

  const inserted = await withTransaction(async (client) => {
    const { rows: tail } = await client.query(
      `SELECT COALESCE(MAX(GREATEST(COALESCE(sort_order, 0), COALESCE(track_number, 0))), 0) AS tail
       FROM tracks WHERE playlist_id = $1`,
      [playlistId],
    );
    let position = Number(tail[0].tail);
    let count = 0;

    for (const row of rows) {
      position += 1;
      const result = await client.query(
        `INSERT INTO tracks
           (playlist_id, name, artist, file_path, source_type, source_url, track_number, sort_order,
            added_by_listener)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8)
         ON CONFLICT (playlist_id, file_path) DO NOTHING`,
        [
          playlistId,
          row.name,
          row.artist,
          row.filePath,
          row.sourceType,
          row.sourceUrl,
          position,
          Boolean(row.addedByListener),
        ],
      );
      count += result.rowCount;
    }
    return count;
  });

  if (rows.some((row) => row.sourceType === 'dropbox' || row.sourceType === 'gdrive')) {
    scheduleDurationBackfill('playlist items');
  }
  return inserted;
}

/** Whether a playlist row exists. */
export async function playlistExists(playlistId) {
  const { rowCount } = await query('SELECT 1 FROM playlists WHERE id = $1', [playlistId]);
  return rowCount > 0;
}
