// The sweep that fills in missing waveform peaks.
//
// Shaped like durationBackfill.js and run right after it (startup and every
// sync), but slower per track: it downloads and decodes whole files, so it
// runs fewer at a time and is skipped entirely when ffmpeg isn't installed.
import { FfmpegMissingError, isFfmpegMissing, probePeaks } from './audioPeaks.js';
import { query } from './db.js';
import { isConfigured } from './dropbox.js';

/** Whole-file downloads; two at a time keeps Dropbox and the CPU comfortable. */
const CONCURRENCY = 2;
/** A file that fails this many times keeps the flat placeholder. */
const MAX_ATTEMPTS = 3;
const BATCH_SIZE = 50;
const MAX_BATCHES = 400;

/**
 * Which kinds of track this sweep can measure right now. Google Drive files
 * need no credentials; Dropbox ones need the connected account. YouTube
 * tracks and other links are never measured here.
 */
const measurableSources = () => (isConfigured() ? ['dropbox', 'gdrive'] : ['gdrive']);

const CANDIDATES = `
  SELECT id, file_path
  FROM tracks
  WHERE peaks IS NULL
    AND is_excluded = false
    AND source_type = ANY($4::text[])
    AND peaks_attempts < $1
    AND (peaks_probed_at IS NULL OR peaks_probed_at < $2)
  ORDER BY updated_at DESC
  LIMIT $3
`;

let inFlight = null;
let rerunQueued = false;

/** Tracks still drawing the placeholder, split by whether the sweep gave up. */
export async function peaksBackfillStatus() {
  const { rows } = await query(
    `SELECT
       COUNT(*) FILTER (WHERE peaks_attempts <  $1) AS pending,
       COUNT(*) FILTER (WHERE peaks_attempts >= $1) AS unreadable
     FROM tracks
     WHERE peaks IS NULL AND is_excluded = false AND source_type = ANY($2::text[])`,
    [MAX_ATTEMPTS, measurableSources()],
  );
  return {
    pending: Number(rows[0].pending),
    unreadable: Number(rows[0].unreadable),
    running: inFlight !== null,
    ffmpegMissing: isFfmpegMissing(),
  };
}

async function fill(track) {
  const result = await probePeaks(track.file_path);
  if (!result) throw new Error('decoded to silence or nothing');

  // The decode also counted every sample, so a duration the header probe
  // couldn't find is filled here, but never one already known.
  await query(
    `UPDATE tracks
     SET peaks = $2::smallint[],
         peaks_probed_at = now(),
         duration_seconds = CASE WHEN duration_seconds = 0 AND $3::int IS NOT NULL
                                 THEN $3::int ELSE duration_seconds END,
         updated_at = now()
     WHERE id = $1`,
    [track.id, result.peaks, result.seconds],
  );
}

async function markFailed(track) {
  await query(
    `UPDATE tracks SET peaks_attempts = peaks_attempts + 1, peaks_probed_at = now() WHERE id = $1`,
    [track.id],
  );
}

async function run({ retryUnreadable }) {
  if (isFfmpegMissing()) return { skipped: 'ffmpeg-missing', filled: 0, failed: 0 };

  if (retryUnreadable) {
    await query(
      `UPDATE tracks SET peaks_attempts = 0, peaks_probed_at = NULL
       WHERE peaks IS NULL AND is_excluded = false AND source_type = ANY($1::text[]) AND peaks_attempts > 0`,
      [measurableSources()],
    );
  }

  const startedAt = new Date();
  let filled = 0;
  let failed = 0;
  let missing = false;

  for (let batch = 0; batch < MAX_BATCHES && !missing; batch++) {
    const { rows } = await query(CANDIDATES, [MAX_ATTEMPTS, startedAt, BATCH_SIZE, measurableSources()]);
    if (rows.length === 0) break;

    const queue = [...rows];
    const worker = async () => {
      while (queue.length > 0 && !missing) {
        const track = queue.shift();
        try {
          await fill(track);
          filled += 1;
        } catch (err) {
          // Not the file's fault: stop without charging any track an attempt.
          if (err instanceof FfmpegMissingError) {
            missing = true;
            return;
          }
          failed += 1;
          console.warn(`[peaks] could not decode ${track.file_path}: ${err.message}`);
          await markFailed(track).catch((dbErr) => {
            console.error('[peaks] failed to record attempt:', dbErr.message);
          });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker));
  }

  if (missing) {
    console.warn('[peaks] ffmpeg is not installed; waveforms will stay flat until it is.');
    return { skipped: 'ffmpeg-missing', filled, failed };
  }
  return { filled, failed };
}

/** Decode every track that has no peaks yet. Single-flight, like the duration sweep. */
export function backfillPeaks({ retryUnreadable = false } = {}) {
  if (inFlight) {
    rerunQueued = true;
    return inFlight;
  }
  inFlight = run({ retryUnreadable })
    .catch((err) => {
      console.error('[peaks] sweep failed:', err.message);
      return { filled: 0, failed: 0, error: err.message };
    })
    .finally(() => {
      inFlight = null;
      if (rerunQueued) {
        rerunQueued = false;
        backfillPeaks();
      }
    });
  return inFlight;
}

export function schedulePeaksBackfill(reason) {
  return backfillPeaks().then((result) => {
    if (result?.filled || result?.failed) {
      console.log(`[peaks] ${reason}: filled ${result.filled}, failed ${result.failed}`);
    }
  });
}
