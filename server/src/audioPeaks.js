// The real shape of a track: a coarse loudness envelope decoded from the audio.
//
// Unlike a duration, a waveform can't be read from a header: every sample has
// to be decoded. So this is the one place the backend reads a whole file. It
// hands the Dropbox temporary link straight to ffmpeg, which streams and
// decodes it to 8kHz mono PCM on stdout; nothing is written to disk and the
// audio is never served to anyone. Run once per file revision by
// peaksBackfill.js, so its cost is one download per track, ever.
//
// The output is PEAK_BUCKETS integers from 0 to 100. Each bucket is the
// loudest 32ms RMS window inside its slice of the track, normalised to the
// loudest bucket, so a quiet recording still draws a full-height shape.
import { spawn } from 'node:child_process';
import { driveIdFromPath, resolveDriveUrl } from './driveProxy.js';
import { getStreamUrl } from './streamLinks.js';

export const PEAK_BUCKETS = 200;

const SAMPLE_RATE = 8000;
/** 256 samples at 8kHz is 32ms: fine enough to catch a snare, coarse enough to be cheap. */
const WINDOW_SAMPLES = 256;
/** Matches the ceiling the duration endpoints enforce. */
const MAX_SECONDS = 86_400;
const MAX_WINDOWS = Math.ceil((MAX_SECONDS * SAMPLE_RATE) / WINDOW_SAMPLES);
/** A file that takes longer than this to decode is abandoned. */
const TIMEOUT_MS = 5 * 60 * 1000;

const STALE_LINK = /\b(401|403|404|410)\b/;

let ffmpegMissing = false;

export class FfmpegMissingError extends Error {}

/** True once a spawn has failed because ffmpeg isn't installed. */
export function isFfmpegMissing() {
  return ffmpegMissing;
}

/** Decode `url` and return the RMS of every 32ms window, plus the sample count. */
function decodeWindows(url) {
  return new Promise((resolve, reject) => {
    // FFMPEG_PATH points at a bundled binary where none is installed (Vercel).
    const child = spawn(
      process.env.FFMPEG_PATH || 'ffmpeg',
      ['-nostdin', '-v', 'error', '-i', url, '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    const windows = [];
    let sumSquares = 0;
    let inWindow = 0;
    let samples = 0;
    let carry = null;
    let stderr = '';
    let settled = false;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        child.kill('SIGKILL');
        reject(err);
      } else {
        resolve(value);
      }
    };

    const timer = setTimeout(() => finish(new Error(`decode timed out after ${TIMEOUT_MS / 1000}s`)), TIMEOUT_MS);

    child.on('error', (err) => {
      if (err.code === 'ENOENT') {
        ffmpegMissing = true;
        finish(new FfmpegMissingError('ffmpeg is not installed'));
      } else {
        finish(err);
      }
    });

    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-600);
    });

    child.stdout.on('data', (chunk) => {
      // s16le samples are two bytes; a chunk can end halfway through one.
      let buf = carry ? Buffer.concat([carry, chunk]) : chunk;
      const usable = buf.length - (buf.length % 2);
      carry = usable < buf.length ? buf.subarray(usable) : null;

      for (let i = 0; i < usable; i += 2) {
        const v = buf.readInt16LE(i) / 32768;
        sumSquares += v * v;
        inWindow += 1;
        if (inWindow === WINDOW_SAMPLES) {
          windows.push(Math.sqrt(sumSquares / WINDOW_SAMPLES));
          sumSquares = 0;
          inWindow = 0;
        }
      }
      samples += usable / 2;

      if (windows.length > MAX_WINDOWS) finish(new Error('track is longer than 24 hours'));
    });

    child.on('close', (code) => {
      if (inWindow > 0) windows.push(Math.sqrt(sumSquares / inWindow));
      if (code !== 0) {
        const err = new Error(`ffmpeg exited ${code}: ${stderr.trim() || 'no output'}`);
        err.stale = STALE_LINK.test(stderr);
        finish(err);
        return;
      }
      finish(null, { windows, samples });
    });
  });
}

/** Fold the window envelope into PEAK_BUCKETS values on a 0–100 scale. */
export function bucketPeaks(windows, buckets = PEAK_BUCKETS) {
  if (windows.length === 0) return null;
  const out = new Array(buckets).fill(0);
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor((b * windows.length) / buckets);
    // A track shorter than `buckets` windows repeats windows rather than
    // leaving gaps, so a short sting still draws a continuous shape.
    const to = Math.max(from + 1, Math.floor(((b + 1) * windows.length) / buckets));
    let max = 0;
    for (let i = from; i < to && i < windows.length; i++) if (windows[i] > max) max = windows[i];
    out[b] = max;
  }
  const loudest = Math.max(...out);
  // Digital silence has no shape to draw; that is a failed measurement.
  if (loudest < 1e-4) return null;
  return out.map((v) => Math.round((v / loudest) * 100));
}

export async function peaksFromUrl(url) {
  const { windows, samples } = await decodeWindows(url);
  const peaks = bucketPeaks(windows);
  if (!peaks) return null;
  const seconds = Math.round(samples / SAMPLE_RATE);
  return { peaks, seconds: seconds > 0 && seconds <= MAX_SECONDS ? seconds : null };
}

/**
 * The waveform of the track at `filePath`: `{ peaks, seconds }`, or null when
 * the file decodes to nothing usable. `seconds` comes free with the decode and
 * lets the sweep fill a duration the header probe couldn't find.
 *
 * A link that died because the file was replaced gets one retry with a fresh one.
 */
export async function probePeaks(filePath) {
  // Google Drive tracks decode straight from their public download URL.
  const driveId = driveIdFromPath(filePath);
  if (driveId) return peaksFromUrl(await resolveDriveUrl(driveId));

  const url = await getStreamUrl(filePath);
  try {
    return await peaksFromUrl(url);
  } catch (err) {
    if (!err.stale) throw err;
    return peaksFromUrl(await getStreamUrl(filePath, { fresh: true }));
  }
}
