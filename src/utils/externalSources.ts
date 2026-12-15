import { Track } from '../types';
import { isServerMode } from '../services/dataMode';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';

/**
 * Tracks that don't come from the connected Dropbox account.
 *
 * The container backend stores YouTube videos, Google Drive files and direct
 * audio URLs as playlist tracks (`sourceType` + `sourceUrl`). They never go
 * through the stream endpoints: the browser plays them itself, YouTube through
 * its embedded player and the rest through the same <audio> element.
 */

export type TrackSource = 'dropbox' | 'youtube' | 'gdrive' | 'url';

export const isExternalTrack = (track: Pick<Track, 'sourceType'> | null | undefined): boolean =>
  Boolean(track?.sourceType && track.sourceType !== 'dropbox');

/** The Dropbox path to resolve through /stream, or '' for anything else. */
export const streamablePath = (track: Track): string =>
  isExternalTrack(track) ? '' : track.path || track.filePath || '';

/** The 11-character video id of a YouTube watch URL, or null. */
export function youtubeVideoId(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const id = new URL(url).searchParams.get('v');
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

/**
 * A URL the <audio> element can play for a non-YouTube external track.
 *
 * Google Drive's /view page is HTML, and its download URL answers 403 to
 * hot-linked <audio> requests and puts a virus-scan page in front of large
 * files. In server mode the backend relays the file instead
 * (`/api/public/drive/:id`, see server/src/driveProxy.js). The legacy Firebase
 * build has no such relay and keeps the direct download URL.
 */
export function audioUrlFor(track: Track): string | null {
  if (!track.sourceUrl) return null;
  if (track.sourceType === 'gdrive') {
    const match = track.sourceUrl.match(/\/file\/d\/([^/?#]+)/);
    if (!match) return null;
    const id = encodeURIComponent(match[1]);
    return isServerMode
      ? `${API_BASE}/public/drive/${id}`
      : `https://drive.google.com/uc?export=download&id=${id}`;
  }
  if (track.sourceType === 'url') return track.sourceUrl;
  return null;
}

/** Short label for a track's source, for tags in lists. */
export function sourceLabel(track: Pick<Track, 'sourceType'>): string | null {
  switch (track.sourceType) {
    case 'youtube':
      return 'YouTube';
    case 'gdrive':
      return 'Drive';
    case 'url':
      return 'Link';
    default:
      return null;
  }
}
