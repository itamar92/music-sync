import { Track } from '../types';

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
 * Google Drive's /view page is HTML, so it's swapped for the file's download
 * URL. That only works for files shared as "anyone with the link"; Drive also
 * interposes a virus-scan page on files over ~100 MB, which <audio> can't get
 * past.
 */
export function audioUrlFor(track: Track): string | null {
  if (!track.sourceUrl) return null;
  if (track.sourceType === 'gdrive') {
    const match = track.sourceUrl.match(/\/file\/d\/([^/]+)/);
    return match ? `https://drive.google.com/uc?export=download&id=${match[1]}` : null;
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
