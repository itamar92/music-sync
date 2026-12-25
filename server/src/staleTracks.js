// Tracks whose Dropbox file is gone.
//
// A playlist's track rows are a snapshot from its last sync. When the owner
// renames, renumbers or moves a file in Dropbox, the row keeps the old path,
// Dropbox answers "not found" for it, and the listener's press of play used to
// end in a silent 502. Instead, the stream routes re-sync the playlists that
// hold the path, so the list the listener reloads points at the files as they
// are now, and answer 410 so the player knows to reload rather than retry.
import { query } from './db.js';
import { syncPlaylistFolders } from './folderSync.js';

/**
 * Re-sync every playlist in `playlistIds`. syncPlaylistFolders' per-folder
 * cooldown keeps repeated presses from turning into repeated Dropbox work.
 * Never throws: the listener gets the 410 whether or not the sync worked.
 */
async function resync(playlistIds) {
  for (const id of playlistIds) {
    try {
      await syncPlaylistFolders(id);
    } catch (err) {
      console.error(`[staleTracks] re-sync of playlist ${id} failed:`, err.message);
    }
  }
}

/**
 * Handle a stream request for a path Dropbox no longer has.
 *
 * `scopeSql` limits which playlists may be touched (the shared collection, or
 * the visible public catalogue); it is ANDed into a query over tracks `t`
 * joined to playlists `p` (and collections `c`, left-joined). `params` are its
 * parameters, numbered from $2.
 */
export async function answerMissingFile(res, filePath, scopeSql, params = []) {
  const { rows } = await query(
    `SELECT DISTINCT t.playlist_id
     FROM tracks t
     JOIN playlists p ON p.id = t.playlist_id
     LEFT JOIN collections c ON c.id = p.collection_id
     WHERE t.file_path = $1 AND t.source_type = 'dropbox' AND ${scopeSql}`,
    [filePath, ...params],
  );
  const playlistIds = rows.map((r) => r.playlist_id);
  await resync(playlistIds);
  res.status(410).json({
    error: 'This track was renamed or moved in Dropbox. The playlist has been refreshed.',
    stale: true,
    playlistIds,
  });
}
