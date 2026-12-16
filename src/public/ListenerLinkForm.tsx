import React, { useState } from 'react';
import { Icon } from '../components/nocturne/icons';
import { publicDataService } from '../services/publicDataService';
import { shareDataService } from '../services/shareDataService';

/**
 * Lets a listener add a YouTube video or Google Drive file to a playlist the
 * owner marked editable. Rendered only when `playlist.isEditable` is set; the
 * backend checks the flag again and says what's wrong with a bad link.
 *
 * Inside a share link it writes through the token-scoped endpoint, everywhere
 * else through the public one.
 */
export const ListenerLinkForm: React.FC<{
  playlistId: string;
  onAdded: () => void;
  compact?: boolean;
}> = ({ playlistId, onAdded, compact = false }) => {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const link = url.trim();
    if (!link) return;

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const service = shareDataService.isActive() ? shareDataService : publicDataService;
      const added = await service.addListenerLink(playlistId, link, title.trim() || undefined);
      setNotice(added === 0 ? 'That link is already in this playlist.' : 'Added to the end of the playlist.');
      setUrl('');
      setTitle('');
      onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the link');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} style={{ margin: compact ? '0 10px 14px' : '0 0 20px' }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input
          type="url"
          inputMode="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Paste a YouTube or Google Drive link"
          aria-label="YouTube or Google Drive link to add"
          className="nc-input"
          style={{ flex: '2 1 240px', minWidth: 0 }}
        />
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Title (optional)"
          aria-label="Title for the song"
          dir="auto"
          className="nc-input"
          style={{ flex: '1 1 140px', minWidth: 0 }}
        />
        <button className="nc-btn" type="submit" disabled={busy || !url.trim()}>
          <Icon name="plus" size={14} />
          {busy ? 'Adding…' : 'Add'}
        </button>
      </div>
      {error && (
        <p className="nc-tag nc-tag-danger" style={{ marginTop: 8 }} role="status">
          <Icon name="warning" size={13} />
          {error}
        </p>
      )}
      {notice && !error && (
        <p className="nc-tag" style={{ marginTop: 8 }} role="status">
          {notice}
        </p>
      )}
    </form>
  );
};
