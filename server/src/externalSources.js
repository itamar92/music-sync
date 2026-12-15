// Links that aren't Dropbox files: YouTube videos, Google Drive files and
// direct audio URLs, stored as playlist tracks next to Dropbox ones.
//
// Everything here is pure string handling: a link is only validated and
// normalised. The listener's browser plays YouTube through its embed and
// direct links through the <audio> element. Google Drive files are the
// exception: Google refuses hot-linked playback, so the backend relays them
// (see driveProxy.js).

export const MAX_LINKS_PER_REQUEST = 100;
const MAX_URL_LENGTH = 2048;
const MAX_TITLE_LENGTH = 200;

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
  'youtube-nocookie.com',
]);
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const DRIVE_ID = /^[A-Za-z0-9_-]{10,}$/;

function linkError(message) {
  const err = new Error(message);
  err.status = 400;
  err.expose = true;
  return err;
}

function youtubeVideoId(url) {
  if (url.hostname === 'youtu.be') {
    return url.pathname.split('/')[1] || '';
  }
  const fromQuery = url.searchParams.get('v');
  if (fromQuery) return fromQuery;
  // /shorts/ID, /embed/ID, /live/ID
  const [, kind, id] = url.pathname.split('/');
  return ['shorts', 'embed', 'live', 'v'].includes(kind) ? id || '' : '';
}

function driveFileId(url) {
  const match = url.pathname.match(/\/file\/d\/([^/]+)/);
  if (match) return match[1];
  if (url.pathname === '/open' || url.pathname === '/uc') return url.searchParams.get('id') || '';
  return '';
}

/**
 * Validate one link and say how it will play.
 *
 * Returns `{ sourceType, sourceUrl, filePath, label }`, where `sourceUrl` is a
 * canonical form (so the same video pasted two ways is one track) and
 * `filePath` the synthetic key stored in tracks.file_path. Throws a 400-shaped
 * error with a message meant for the person who pasted the link.
 */
export function classifyLink(raw) {
  const text = String(raw || '').trim();
  if (!text) throw linkError('A link is required');
  if (text.length > MAX_URL_LENGTH) throw linkError('That link is too long');

  let url;
  try {
    url = new URL(text);
  } catch {
    throw linkError(`Not a valid link: ${text.slice(0, 80)}`);
  }
  if (url.protocol !== 'https:') throw linkError('Only https:// links can be added');
  if (url.username || url.password) throw linkError('Links with a username or password are not allowed');

  const host = url.hostname.toLowerCase();

  if (YOUTUBE_HOSTS.has(host)) {
    const id = youtubeVideoId(url);
    if (!YOUTUBE_ID.test(id)) {
      throw linkError('That YouTube link has no single video in it (playlists and channels are not supported)');
    }
    const sourceUrl = `https://www.youtube.com/watch?v=${id}`;
    return { sourceType: 'youtube', sourceUrl, filePath: `ext:youtube:${id}`, label: 'YouTube' };
  }

  if (host === 'drive.google.com' || host === 'docs.google.com') {
    const id = driveFileId(url);
    if (!DRIVE_ID.test(id)) {
      throw linkError('That Google Drive link is not a single file (folders are not supported)');
    }
    const sourceUrl = `https://drive.google.com/file/d/${id}/view`;
    return { sourceType: 'gdrive', sourceUrl, filePath: `ext:gdrive:${id}`, label: 'Google Drive' };
  }

  // A Dropbox *shared* link (not a file in the connected account) plays as a
  // direct URL once it is switched from the preview page to the raw file.
  if (host === 'www.dropbox.com' || host === 'dropbox.com') {
    url.searchParams.delete('dl');
    url.searchParams.set('raw', '1');
  }

  url.hash = '';
  const sourceUrl = url.toString();
  return { sourceType: 'url', sourceUrl, filePath: `ext:url:${sourceUrl}`, label: host };
}

/** A display title for a link: what the caller gave, else something readable. */
export function linkTitle(title, link) {
  const given = String(title || '').trim().slice(0, MAX_TITLE_LENGTH);
  if (given) return given;
  if (link.sourceType === 'url') {
    const last = new URL(link.sourceUrl).pathname.split('/').filter(Boolean).pop();
    if (last) {
      try {
        return decodeURIComponent(last).replace(/\.[a-z0-9]{2,4}$/i, '') || link.label;
      } catch {
        return last;
      }
    }
  }
  return `${link.label} link`;
}
