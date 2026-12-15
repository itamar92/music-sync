import React from 'react';
import { Waveform } from './Waveform';

/**
 * A playlist's thumbnail: its own artwork when it has some, otherwise a cover
 * generated from its name — a colour pair and angle picked by hashing the
 * name, and the playlist's initials set over its waveform (the waveform is
 * left off the small sizes).
 *
 * The same name always yields the same cover, so the square in the transport
 * bar matches the one on the playlist page without either knowing the other.
 */

// Each pair stays inside the Nocturne spectrum and dark enough to carry pale
// text: [upper stop, lower stop].
const GROUNDS: ReadonlyArray<readonly [string, string]> = [
  ['#17408f', '#3d0d60'], // navy → violet (the original cover)
  ['#0f6f86', '#1c2a7a'], // teal → indigo
  ['#1f6fc4', '#2f1c72'], // blue → indigo
  ['#5a2a9c', '#1a1440'], // violet → ink
  ['#0e7c7b', '#17408f'], // sea → navy
  ['#7a2f8f', '#2f1c72'], // orchid → indigo
  ['#235bb0', '#0e5c6e'], // blue → teal
  ['#40308f', '#7a2460'], // indigo → plum
];
const ANGLES = [135, 155, 205, 25];

const hash = (value: string): number => {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

/** Up to two initials: the first letter or digit of the first two words. */
const initialsOf = (name: string): string => {
  const words = name
    .split(/[\s\-_.,/&+()[\]]+/u)
    .map((word) => Array.from(word).find((ch) => /[\p{L}\p{N}]/u.test(ch)))
    .filter((ch): ch is string => Boolean(ch));
  return words.slice(0, 2).join('').toLocaleUpperCase();
};

interface PlaylistCoverProps {
  /** The playlist's display name; it seeds the colours and the initials. */
  name: string;
  imageUrl?: string | null;
  /** Edge length in px. Omit to let `style` size it (e.g. a fluid square). */
  size?: number;
  radius?: string | number;
  /** A small mono caption in the top-left corner; large covers only. */
  caption?: string;
  /** Drawn over the cover, centred — the transport's expand caret, say. */
  children?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}

export const PlaylistCover: React.FC<PlaylistCoverProps> = ({
  name,
  imageUrl,
  size,
  radius = 'var(--nc-r-lg)',
  caption,
  children,
  className,
  style,
}) => {
  const seed = hash(name || 'musicsync');
  const [from, to] = GROUNDS[seed % GROUNDS.length];
  const angle = ANGLES[(seed >>> 8) % ANGLES.length];
  // Below this the cover is an avatar: initials only, centred.
  const large = size === undefined || size >= 96;
  const initials = initialsOf(name);

  return (
    <div
      className={['nc-cover', large ? 'nc-cover-lg' : '', className].filter(Boolean).join(' ')}
      style={
        {
          width: size,
          height: size,
          borderRadius: radius,
          '--nc-cover-from': from,
          '--nc-cover-to': to,
          '--nc-cover-angle': `${angle}deg`,
          // Initials scale with the square; a fluid cover uses its own width.
          '--nc-cover-size': size ? `${size}px` : undefined,
          ...style,
        } as React.CSSProperties
      }
    >
      {imageUrl ? (
        <img src={imageUrl} alt="" className="nc-cover-img" />
      ) : (
        <>
          {large && (
            <div className="nc-cover-wave" aria-hidden="true">
              <Waveform seed={name} kind="cover" height={size ? Math.round(size * 0.5) : 140} />
            </div>
          )}
          {caption && large && <span className="nc-cover-caption nc-mono">{caption}</span>}
          {!children && initials && (
            <span className="nc-cover-initials" aria-hidden="true">
              {initials}
            </span>
          )}
        </>
      )}
      {children && <span className="nc-cover-over">{children}</span>}
    </div>
  );
};
