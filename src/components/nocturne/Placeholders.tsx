import React from 'react';
import { Icon, IconName } from './icons';

/**
 * What a list shows while it has nothing to show: the outline of rows that
 * are on their way, or a short explanation of why none are coming.
 */

interface SkeletonRowsProps {
  /** How many placeholder rows to draw. */
  rows?: number;
  /** `track` adds a wide waveform bar between the title and the time. */
  kind?: 'track' | 'list';
  label?: string;
}

// Title widths cycle so the block doesn't read as a ruled table.
const TITLE_WIDTHS = ['46%', '62%', '38%', '54%', '70%', '42%'];

export const SkeletonRows: React.FC<SkeletonRowsProps> = ({
  rows = 5,
  kind = 'list',
  label = 'Loading',
}) => (
  <div role="status" aria-label={label} aria-busy="true">
    {Array.from({ length: rows }, (_, i) => (
      <div
        key={i}
        className="nc-skel-row"
        // Later rows fade out, so the list trails off instead of ending.
        style={{ opacity: 1 - i / (rows + 1) }}
      >
        <span className="nc-skel" style={{ width: 22, height: 12 }} />
        <span style={{ flex: kind === 'track' ? '0 1 34%' : 1, minWidth: 0 }}>
          <span
            className="nc-skel"
            style={{ width: TITLE_WIDTHS[i % TITLE_WIDTHS.length], height: 13 }}
          />
          <span className="nc-skel" style={{ width: '28%', height: 9, marginTop: 8 }} />
        </span>
        {kind === 'track' && <span className="nc-skel" style={{ flex: 1, height: 22 }} />}
        <span className="nc-skel" style={{ width: 34, height: 11 }} />
      </div>
    ))}
  </div>
);

interface EmptyStateProps {
  icon?: IconName;
  title: string;
  /** One line on why it is empty, or what would fill it. */
  hint?: string;
  /** Left-aligned and unpadded, for rails and other narrow columns. */
  compact?: boolean;
  children?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon = 'music',
  title,
  hint,
  compact = false,
  children,
}) => (
  <div className={compact ? 'nc-empty nc-empty-compact' : 'nc-empty'}>
    {!compact && (
      <span className="nc-empty-mark">
        <Icon name={icon} size={20} />
      </span>
    )}
    <p className="nc-empty-title">{title}</p>
    {hint && <p className="nc-empty-hint">{hint}</p>}
    {children}
  </div>
);
