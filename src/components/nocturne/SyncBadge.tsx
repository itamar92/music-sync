import React from 'react';
import { useDropboxConnection } from '../../hooks/useDropboxConnection';

/**
 * Says so when Dropbox can't be reached. A listener has no use for a
 * permanent "connected" pill, so the badge only appears when something is
 * wrong, in plain words.
 */
export const SyncBadge: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { connected, checking } = useDropboxConnection();

  if (checking || connected) return null;

  return (
    <span
      className="nc-tag nc-tag-danger"
      role="status"
      title="Dropbox is not reachable right now, so tracks may not play"
    >
      <span className="nc-dot" style={{ background: 'currentColor' }} />
      {compact ? 'Offline' : 'Dropbox unreachable'}
    </span>
  );
};
