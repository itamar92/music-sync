import React, { useState } from 'react';
import { adminData } from '../../services/adminData';
import { Icon } from '../nocturne/icons';

/**
 * Add a YouTube video, a Google Drive file or a direct audio URL to the end of
 * a playlist. The backend validates the link and says what's wrong with it.
 */
export const AddLinkForm: React.FC<{ playlistId: string; onAdded: () => void }> = ({
  playlistId,
  onAdded,
}) => {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await adminData.addLinks(playlistId, [{ url: url.trim(), title: title.trim() || undefined }]);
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
    <form onSubmit={submit} style={{ margin: '0 0 18px' }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Add a link: YouTube, Google Drive or an audio URL"
          aria-label="Link to add"
          className="nc-input"
          style={{ flex: '2 1 260px', minWidth: 0 }}
        />
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Title (optional)"
          aria-label="Title for the link"
          dir="auto"
          className="nc-input"
          style={{ flex: '1 1 150px', minWidth: 0 }}
        />
        <button className="nc-btn" type="submit" disabled={busy || !url.trim()}>
          <Icon name="plus" size={14} />
          {busy ? 'Adding…' : 'Add link'}
        </button>
      </div>
      {error && (
        <p className="nc-tag nc-tag-danger" style={{ marginTop: 8 }} role="status">
          {error}
        </p>
      )}
    </form>
  );
};
