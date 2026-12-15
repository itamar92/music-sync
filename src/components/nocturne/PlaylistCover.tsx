import React from 'react';
import { Waveform } from './Waveform';

/**
 * A playlist's thumbnail: its own artwork when it has some, otherwise a cover
 * generated from its name: one flat ground colour picked by hashing the name,
 * and the playlist's initials set over its waveform (the waveform is left off
 * the small sizes).
 *
 * The same name always yields the same cover, so the square in the transport
 * bar matches the one on the playlist page without either knowing the other.
 */

// Flat grounds from the Nocturne range, each dark enough to carry pale text.
const GROUNDS: ReadonlyArray<string> = [
  '#17408f', // navy
  '#0f5f73', // teal
  '#1f5aa8', // blue
  '#4a2a86', // violet
  '#0e6b6a', // sea
  '#6a2c7c', // orchid
  '#24407a', // slate blue
  '#5a2458', // plum
];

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
  /** Accepted for older call sites; covers no longer print a caption. */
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
  children,
  className,
  style,
}) => {
  const seed = hash(name || 'musicsync');
  const ground = GROUNDS[seed % GROUNDS.length];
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
          '--nc-cover-from': ground,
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
