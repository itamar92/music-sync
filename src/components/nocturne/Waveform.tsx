import React, { useCallback, useEffect, useRef } from 'react';

/**
 * The waveform is the app's signature mark: a bar chart painted in the accent
 * up to the playhead and in a flat idle grey after it.
 *
 * A track's bars are its real loudness envelope (`peaks`), decoded once by the
 * container backend (server/src/audioPeaks.js). Until a track has been
 * measured, and in Firebase mode where nothing measures it, the bars are a low
 * flat line: a placeholder that doesn't pretend to be the audio.
 *
 * Artwork is the exception. A cover's waveform is ornament, not data, so
 * `kind="cover"` (and the admin's `"playlist"`) keeps the shape hashed from
 * the name, the same name always drawing the same bars.
 */

export type WaveKind = 'transport' | 'hero' | 'row' | 'playlist' | 'cover';

interface WaveformProps {
  /** Any stable string; artwork kinds hash their decorative shape from it. */
  seed: string;
  /** The track's measured envelope, 0–100 per bucket. Omitted: a flat placeholder. */
  peaks?: number[] | null;
  kind: WaveKind;
  /** 0–1. Bars before this point are painted in the spectrum. */
  progress?: number;
  /** Draws the playhead and brightens the unplayed bars. */
  live?: boolean;
  /** Called with a 0–1 position when the user clicks or drags to scrub. */
  onSeek?: (position: number) => void;
  height: number;
  className?: string;
  style?: React.CSSProperties;
  ariaLabel?: string;
}

/** FNV-1a. Cheap, stable, and well spread for short strings. */
const hashSeed = (value: string): number => {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

/**
 * A shaped envelope (loud in the middle, tapering at both ends) roughened by a
 * seeded PRNG, so the result looks like a bounce rather than noise.
 */
const buildPeaks = (seed: number, count: number): number[] => {
  let s = seed >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const peaks: number[] = [];
  for (let i = 0; i < count; i++) {
    const x = i / count;
    const envelope =
      0.42 + 0.5 * Math.sin(Math.PI * Math.pow(x, 0.8)) + 0.16 * Math.sin(x * 22 + (seed % 7));
    peaks.push(Math.max(0.07, Math.min(1, envelope * (0.55 + 0.6 * rnd()))));
  }
  return peaks;
};

/** Kinds that decorate artwork rather than stand for a track's audio. */
const DECORATIVE: ReadonlySet<WaveKind> = new Set(['cover', 'playlist']);

/** Height of each placeholder bar, as a share of the full amplitude. */
const PLACEHOLDER = 0.12;

/**
 * Stretch or shrink a measured envelope to `count` bars. Each bar takes the
 * loudest bucket it covers, so a narrow row still shows the drops and hits.
 */
const resamplePeaks = (source: number[], count: number): number[] => {
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * source.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * source.length) / count));
    let max = 0;
    for (let j = from; j < to && j < source.length; j++) max = Math.max(max, source[j]);
    // A floor keeps silent passages visible as a thin line rather than a gap.
    out.push(Math.max(0.06, Math.min(1, max / 100)));
  }
  return out;
};

/** Bar width and gap per context — denser in a row, chunkier in the hero. */
const GEOMETRY: Record<WaveKind, { bar: number; gap: number }> = {
  transport: { bar: 2, gap: 2 },
  hero: { bar: 4, gap: 3 },
  row: { bar: 2, gap: 2 },
  playlist: { bar: 2, gap: 2 },
  cover: { bar: 2, gap: 2 },
};

export const Waveform: React.FC<WaveformProps> = ({
  seed,
  peaks: measured,
  kind,
  progress = 0,
  live = false,
  onSeek,
  height,
  className,
  style,
  ariaLabel,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;

    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const { bar, gap } = GEOMETRY[kind];
    const step = bar + gap;
    const count = Math.max(8, Math.floor(w / step));
    const peaks =
      measured && measured.length
        ? resamplePeaks(measured, count)
        : DECORATIVE.has(kind)
          ? buildPeaks(hashSeed(seed), count)
          : new Array<number>(count).fill(PLACEHOLDER);
    const mid = h / 2;

    const played = '#16e0e0';

    // On artwork the idle bars sit on a coloured ground, so they read as a
    // translucent pale rather than the usual grey.
    const idle = kind === 'cover' ? 'rgba(220,231,245,0.30)' : live ? '#343a4f' : '#2a2f42';

    const clamped = Math.max(0, Math.min(1, progress));
    for (let i = 0; i < count; i++) {
      const x = i * step;
      const amp = peaks[i] * (h / 2 - 1);
      ctx.fillStyle = i / count < clamped ? played : idle;
      const y = mid - amp;
      const barHeight = Math.max(2, amp * 2);
      if (ctx.roundRect) {
        ctx.beginPath();
        ctx.roundRect(x, y, bar, barHeight, bar / 2);
        ctx.fill();
      } else {
        ctx.fillRect(x, y, bar, barHeight);
      }
    }

    if (live && clamped > 0) {
      const px = Math.round(clamped * w) + 0.5;
      ctx.fillStyle = 'rgba(22,224,224,0.9)';
      ctx.fillRect(px, 0, 1, h);
      ctx.fillStyle = '#dce7f5';
      ctx.fillRect(px - 1, 0, 2, 5);
    }
  }, [seed, measured, kind, progress, live]);

  useEffect(() => {
    paint();
  }, [paint]);

  // Repaint on any size change, not just window resize — these sit in flex
  // and grid cells that move when a rail collapses or a sheet opens.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', paint);
      return () => window.removeEventListener('resize', paint);
    }
    const observer = new ResizeObserver(() => paint());
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [paint]);

  const positionFrom = (clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas) return 0;
    const rect = canvas.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!onSeek) return;
    // Every window listener below checks this id so a second concurrent
    // pointer (another finger, another row) can't feed this gesture.
    const pointerId = e.pointerId;

    // Mouse: seek immediately, then drag-to-scrub until release.
    if (e.pointerType === 'mouse') {
      e.preventDefault();
      onSeek(positionFrom(e.clientX));
      const mouseMove = (ev: PointerEvent) => {
        if (ev.pointerId === pointerId && onSeek) onSeek(positionFrom(ev.clientX));
      };
      const mouseEnd = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        window.removeEventListener('pointermove', mouseMove);
        window.removeEventListener('pointerup', mouseEnd);
        window.removeEventListener('pointercancel', mouseEnd);
      };
      window.addEventListener('pointermove', mouseMove);
      window.addEventListener('pointerup', mouseEnd);
      window.addEventListener('pointercancel', mouseEnd);
      return;
    }

    // Touch: a finger landing here is usually the start of a page scroll, so
    // nothing happens on contact. `touch-action: pan-y` leaves vertical pans
    // to the browser (which fires pointercancel — we stand down); a mostly
    // horizontal drag becomes a scrub, and a clean tap seeks on release.
    const startX = e.clientX;
    const startY = e.clientY;
    const SLOP = 8;
    let scrubbing = false;

    function cleanup() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    }
    function cancel(ev: PointerEvent) {
      if (ev.pointerId === pointerId) cleanup();
    }
    function move(ev: PointerEvent) {
      if (ev.pointerId !== pointerId || !onSeek) return;
      if (!scrubbing) {
        const dx = Math.abs(ev.clientX - startX);
        const dy = Math.abs(ev.clientY - startY);
        if (dx > SLOP && dx > dy) scrubbing = true;
        else return;
      }
      onSeek(positionFrom(ev.clientX));
    }
    function up(ev: PointerEvent) {
      if (ev.pointerId !== pointerId) return;
      const moved = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (!scrubbing && moved <= SLOP && onSeek) onSeek(positionFrom(ev.clientX));
      cleanup();
    }
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };

  return (
    <canvas
      ref={canvasRef}
      onPointerDown={onSeek ? handlePointerDown : undefined}
      role={onSeek ? 'slider' : 'img'}
      aria-label={ariaLabel ?? (onSeek ? 'Seek' : 'Waveform')}
      aria-valuemin={onSeek ? 0 : undefined}
      aria-valuemax={onSeek ? 100 : undefined}
      aria-valuenow={onSeek ? Math.round(Math.max(0, Math.min(1, progress)) * 100) : undefined}
      tabIndex={onSeek ? 0 : undefined}
      onKeyDown={
        onSeek
          ? (e) => {
              if (e.key === 'ArrowRight') onSeek(Math.min(1, progress + 0.02));
              if (e.key === 'ArrowLeft') onSeek(Math.max(0, progress - 0.02));
            }
          : undefined
      }
      className={className}
      style={{
        display: 'block',
        width: '100%',
        height,
        cursor: onSeek ? 'crosshair' : undefined,
        // Vertical pans stay with the browser so a scroll that starts on the
        // waveform scrolls the page instead of playing the track.
        touchAction: onSeek ? 'pan-y' : undefined,
        ...style,
      }}
    />
  );
};
