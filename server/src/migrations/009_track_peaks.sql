-- Real waveform peaks for each track.
--
-- The players used to draw a waveform synthesised from a hash of the track's
-- name: a stable shape, but not the shape of the audio. The backend now
-- decodes each Dropbox file once with ffmpeg (see audioPeaks.js) and stores a
-- coarse loudness envelope: PEAK_BUCKETS values from 0 to 100, normalised to
-- the loudest bucket of that track. NULL means "not measured yet", and the
-- players draw a flat placeholder rather than an invented shape.
--
-- `peaks_attempts` and `peaks_probed_at` play the same roles as their
-- duration_* counterparts from migration 007: a retry cap for files ffmpeg
-- can't read, and a fence that keeps one sweep from revisiting rows.
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS peaks           smallint[];
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS peaks_attempts  integer NOT NULL DEFAULT 0;
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS peaks_probed_at timestamptz;

-- The sweep's candidate query: no peaks yet, still visible, not given up on.
CREATE INDEX IF NOT EXISTS tracks_peaks_pending_idx
  ON tracks (peaks_attempts, updated_at DESC)
  WHERE peaks IS NULL AND is_excluded = false;
