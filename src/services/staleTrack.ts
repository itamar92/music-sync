/**
 * A track whose Dropbox file was renamed, moved or deleted since its playlist
 * was last synced.
 *
 * The stream endpoints answer 410 for it after re-syncing the playlists that
 * held it, so the cure is reloading the list, not retrying the same path. The
 * player raises `PLAYLIST_TRACKS_STALE` and the track-list hook reloads.
 */
export class StaleTrackError extends Error {
  constructor(message = 'This track was renamed or moved in Dropbox.') {
    super(message);
    this.name = 'StaleTrackError';
  }
}

/** Window event: the visible track list is out of date; re-read it. */
export const PLAYLIST_TRACKS_STALE = 'playlistTracksStale';

/** Window event: the listener asked to re-pull the playlist from Dropbox. */
export const PLAYLIST_RESYNC_REQUESTED = 'playlistResyncRequested';
