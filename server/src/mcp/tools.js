// The tools the Claude connector exposes.
//
// Deliberately narrow: read the library, build playlists, order them, flip
// them public or private. There is no tool that deletes a playlist or a track,
// and nothing here can write to Dropbox — the connector only ever reads folder
// listings and records paths, exactly like the admin's song picker.
import { z } from 'zod';
import { query } from '../db.js';
import { listAudioFiles, listFolders, normalizePath } from '../dropbox.js';
import { toPlaylist, toTrack } from '../mappers.js';
import { appendItems, MAX_ITEMS_PER_REQUEST, playlistExists, prepareItems } from '../playlistItems.js';
import { setTrackOrder } from '../trackOrder.js';

const MAX_LISTED_FILES = 1000;

const PLAYLIST_SELECT = `
  SELECT p.*,
         COUNT(t.id)                          AS total_tracks,
         COALESCE(SUM(t.duration_seconds), 0) AS total_duration_seconds
  FROM playlists p
  LEFT JOIN tracks t ON t.playlist_id = p.id AND t.is_excluded = false
`;

const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const fail = (message) => ({ isError: true, content: [{ type: 'text', text: message }] });

/** Run a tool body, turning thrown errors into a tool error Claude can read. */
const guard = (fn) => async (args) => {
  try {
    return await fn(args);
  } catch (err) {
    if (err.expose || err.dropbox) return fail(err.message);
    console.error('[mcp] tool failed:', err);
    return fail('The server hit an error running this tool');
  }
};

const itemSchema = z.union([
  z.object({
    path: z.string().min(1).describe('Dropbox path of an audio file, as returned by list_dropbox_audio_files'),
    name: z.string().max(200).optional().describe('Display name; defaults to the file name'),
  }).strict(),
  z.object({
    url: z.string().url().describe('https link: a YouTube video, a Google Drive file, or a direct audio URL'),
    title: z.string().max(200).optional().describe('Display name for the link'),
  }).strict(),
]);

const itemsSchema = z.array(itemSchema).max(MAX_ITEMS_PER_REQUEST);

const playlistId = z.string().uuid().describe('Playlist id from list_playlists or create_playlist');

function playlistSummary(row, baseUrl) {
  const p = toPlaylist(row);
  return {
    id: p.id,
    name: p.displayName,
    description: p.description,
    isPublic: p.isPublic,
    totalTracks: p.totalTracks,
    totalDuration: p.totalDuration,
    collectionId: p.collectionId,
    url: `${baseUrl}/playlist/${p.id}`,
  };
}

async function loadPlaylist(id, baseUrl) {
  const { rows } = await query(`${PLAYLIST_SELECT} WHERE p.id = $1 GROUP BY p.id`, [id]);
  if (rows.length === 0) return null;
  const tracks = await query(
    `SELECT * FROM tracks WHERE playlist_id = $1
     ORDER BY is_excluded, COALESCE(sort_order, track_number), name`,
    [id],
  );
  return {
    ...playlistSummary(rows[0], baseUrl),
    tracks: tracks.rows.map((row, index) => {
      const t = toTrack(row);
      return {
        id: t.id,
        position: index + 1,
        name: t.name,
        source: t.sourceType,
        ...(t.sourceType === 'dropbox' ? { path: t.path } : { url: t.sourceUrl }),
        ...(t.isExcluded ? { hidden: true } : {}),
      };
    }),
  };
}

/** Register every tool on one McpServer instance. */
export function registerTools(server, { baseUrl }) {
  server.registerTool('list_dropbox_folders', {
    title: 'List Dropbox folders',
    description: 'List the sub-folders of a Dropbox folder in the connected account. Omit path for the root.',
    inputSchema: { path: z.string().optional().describe('Folder path, e.g. "/projects/Shows"') },
    annotations: { readOnlyHint: true },
  }, guard(async ({ path }) => ok(await listFolders(normalizePath(path || '')))));

  server.registerTool('list_dropbox_audio_files', {
    title: 'List audio files in a Dropbox folder',
    description: 'List the audio files (mp3, wav, m4a, ...) in a Dropbox folder, optionally including sub-folders.',
    inputSchema: {
      path: z.string().min(1).describe('Folder path'),
      recursive: z.boolean().optional().describe('Include sub-folders (default false)'),
    },
    annotations: { readOnlyHint: true },
  }, guard(async ({ path, recursive }) => {
    const files = await listAudioFiles(normalizePath(path), Boolean(recursive));
    const listed = files.slice(0, MAX_LISTED_FILES).map((f) => ({ name: f.name, path: f.path }));
    return ok({ files: listed, truncated: files.length > MAX_LISTED_FILES, total: files.length });
  }));

  server.registerTool('list_playlists', {
    title: 'List playlists',
    description: 'List every playlist in Music Sync, public and private.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, guard(async () => {
    const { rows } = await query(`${PLAYLIST_SELECT} GROUP BY p.id ORDER BY p.sort_order, p.name`);
    return ok(rows.map((row) => playlistSummary(row, baseUrl)));
  }));

  server.registerTool('get_playlist', {
    title: 'Get a playlist',
    description: 'One playlist with its tracks in play order. Track ids are what reorder_playlist takes.',
    inputSchema: { playlist_id: playlistId },
    annotations: { readOnlyHint: true },
  }, guard(async ({ playlist_id }) => {
    const playlist = await loadPlaylist(playlist_id, baseUrl);
    return playlist ? ok(playlist) : fail('Playlist not found');
  }));

  server.registerTool('create_playlist', {
    title: 'Create a playlist',
    description:
      'Create a playlist and fill it in the given order. Items mix Dropbox files ({path}) and links ({url}): '
      + 'YouTube videos, Google Drive files shared as "anyone with the link", or direct audio URLs. '
      + 'Playlists are private unless is_public is true.',
    inputSchema: {
      name: z.string().min(1).max(200),
      description: z.string().max(2000).optional(),
      is_public: z.boolean().optional().describe('Show on the public site (default false)'),
      items: itemsSchema.optional(),
    },
    annotations: { destructiveHint: false, idempotentHint: false },
  }, guard(async ({ name, description, is_public, items }) => {
    // Validate every item before creating anything, so a bad link doesn't
    // leave an empty playlist behind.
    const rows = prepareItems(items || []);
    const created = await query(
      `INSERT INTO playlists (name, display_name, description, type, is_public)
       VALUES ($1, $1, $2, 'custom', $3) RETURNING id`,
      [name.trim(), description || null, Boolean(is_public)],
    );
    const id = created.rows[0].id;
    const added = await appendItems(id, rows);
    return ok({ ...(await loadPlaylist(id, baseUrl)), added });
  }));

  server.registerTool('add_to_playlist', {
    title: 'Add to a playlist',
    description: 'Append Dropbox files and/or links to the end of a playlist, in the given order. '
      + 'An item already in the playlist is skipped.',
    inputSchema: { playlist_id: playlistId, items: itemsSchema.min(1) },
    annotations: { destructiveHint: false },
  }, guard(async ({ playlist_id, items }) => {
    const rows = prepareItems(items);
    if (!(await playlistExists(playlist_id))) return fail('Playlist not found');
    const added = await appendItems(playlist_id, rows);
    return ok({ ...(await loadPlaylist(playlist_id, baseUrl)), added });
  }));

  server.registerTool('reorder_playlist', {
    title: 'Reorder a playlist',
    description: 'Set the play order. track_ids must list every track id of the playlist exactly once '
      + '(get them from get_playlist), in the new order.',
    inputSchema: { playlist_id: playlistId, track_ids: z.array(z.string().uuid()).min(1).max(5000) },
    annotations: { destructiveHint: false, idempotentHint: true },
  }, guard(async ({ playlist_id, track_ids }) => {
    const { rows } = await query('SELECT id FROM tracks WHERE playlist_id = $1', [playlist_id]);
    if (rows.length === 0 && !(await playlistExists(playlist_id))) return fail('Playlist not found');

    const current = new Set(rows.map((r) => r.id));
    const given = new Set(track_ids);
    const missing = [...current].filter((id) => !given.has(id));
    const unknown = [...given].filter((id) => !current.has(id));
    if (given.size !== track_ids.length) return fail('track_ids contains duplicates');
    if (missing.length || unknown.length) {
      return fail(`track_ids must list exactly this playlist's ${current.size} tracks `
        + `(missing ${missing.length}, not in playlist ${unknown.length}). Call get_playlist first.`);
    }

    await setTrackOrder(playlist_id, track_ids);
    return ok(await loadPlaylist(playlist_id, baseUrl));
  }));

  server.registerTool('set_playlist_visibility', {
    title: 'Make a playlist public or private',
    description: 'Public playlists appear on the public site for anyone with the address; private ones only in /admin.',
    inputSchema: { playlist_id: playlistId, is_public: z.boolean() },
    annotations: { destructiveHint: false, idempotentHint: true },
  }, guard(async ({ playlist_id, is_public }) => {
    const updated = await query(
      'UPDATE playlists SET is_public = $2, updated_at = now() WHERE id = $1 RETURNING id',
      [playlist_id, is_public],
    );
    if (updated.rowCount === 0) return fail('Playlist not found');
    const playlist = await loadPlaylist(playlist_id, baseUrl);
    return ok({ id: playlist.id, name: playlist.name, isPublic: playlist.isPublic, url: playlist.url });
  }));
}
