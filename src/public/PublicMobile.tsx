import React, { useCallback, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Collection, Playlist, Track } from '../types';
import { calculatePlaylistDuration, formatTime } from '../utils/formatTime';
import { useAudioPlayerContext } from '../context/AudioPlayerContext';
import { usePlaylistTracks } from '../hooks/usePlaylistTracks';
import { RowDragState, rowDragState, useDragReorder } from '../hooks/useDragReorder';
import { Waveform } from '../components/nocturne/Waveform';
import { WaveMark, DisplayMark, CollectionGlyph } from '../components/nocturne/WaveMark';
import { EqBars } from '../components/nocturne/EqBars';
import { FreshnessMark } from '../components/nocturne/FreshnessMark';
import { Icon, IconName } from '../components/nocturne/icons';
import { EmptyState, SkeletonRows } from '../components/nocturne/Placeholders';
import { MiniPlayer, NowPlayingSheet } from './MobilePlayer';
import { PublicLibrary } from './usePublicLibrary';

/**
 * The mobile public shell: a single scrolling column between a compact header
 * and a tab bar, with the mini player floating between the two.
 *
 * Everything sits inside a 430px-max column so the layout holds on a tablet in
 * portrait without stretching the line lengths.
 */

interface PublicMobileProps {
  library: PublicLibrary;
  /** The Dropbox connection pill; rendered in the header beside the mark. */
  syncBadge: React.ReactNode;
  /** Off inside a shared collection: the recipient has no studio to go to. */
  showStudioTab?: boolean;
  /**
   * What the playlist view's share button offers. Defaults to the playlist's
   * public URL; a shared collection overrides it with its own link, since the
   * playlist itself isn't reachable without the token.
   */
  playlistLink?: (playlist: Playlist) => string;
}

const label = (item: { displayName?: string; name: string }) => item.displayName || item.name;

const publicPlaylistLink = (playlist: Playlist) =>
  `${window.location.origin}/playlist/${playlist.id}`;

export const PublicMobile: React.FC<PublicMobileProps> = ({
  library,
  syncBadge,
  showStudioTab = true,
  playlistLink = publicPlaylistLink,
}) => {
  const navigate = useNavigate();
  const { expanded } = useAudioPlayerContext();

  return (
    <div
      className="nc-page"
      style={{
        position: 'relative',
        width: '100%',
        height: '100dvh',
        maxHeight: '100dvh',
        maxWidth: 430,
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <header
        style={{
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 'var(--nc-space-3)',
          padding: '14px 18px 10px',
        }}
      >
        <div
          onClick={library.goHome}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === 'Enter' && library.goHome()}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 9,
            cursor: 'pointer',
            flex: 1,
            minWidth: 0,
          }}
        >
          <WaveMark height={20} />
          <span style={{ fontSize: 'var(--nc-fs-md)', fontWeight: 500, letterSpacing: '0.02em' }}>MusicSync</span>
        </div>
        {syncBadge}
        <button
          className="nc-btn nc-btn-icon"
          style={{ width: 34, height: 34, borderRadius: 'var(--nc-row-radius)' }}
          onClick={library.openSearch}
          aria-label="Search"
        >
          <Icon name="search" size={16} />
        </button>
      </header>

      <div className="nc-scroll" style={{ flex: 1, minHeight: 0, WebkitOverflowScrolling: 'touch' }}>
        {library.view === 'playlist' && library.selectedPlaylist ? (
          <MobilePlaylist
            playlist={library.selectedPlaylist}
            collection={library.selectedCollection}
            onBack={library.backToCollection}
            playlistLink={playlistLink}
          />
        ) : library.view === 'search' ? (
          <MobileSearch library={library} />
        ) : library.view === 'collection' && library.selectedCollection ? (
          <MobileCollection library={library} collection={library.selectedCollection} />
        ) : (
          <MobileHome library={library} />
        )}
      </div>

      <MiniPlayer />

      <nav
        style={{
          flexShrink: 0,
          display: 'grid',
          gridTemplateColumns: `repeat(${showStudioTab ? 3 : 2}, 1fr)`,
          borderTop: '1px solid var(--nc-line)',
          background: 'var(--nc-glass-deep)',
          backdropFilter: 'blur(14px)',
          padding: '6px 0 14px',
        }}
      >
        <Tab
          icon="home"
          text="Home"
          active={library.view !== 'search'}
          onClick={library.goHome}
        />
        <Tab
          icon="search"
          text="Search"
          active={library.view === 'search'}
          onClick={library.openSearch}
        />
        {showStudioTab && (
          <Tab icon="studio" text="Studio" active={false} onClick={() => navigate('/admin')} />
        )}
      </nav>

      {expanded && <NowPlayingSheet />}
    </div>
  );
};

const Tab: React.FC<{
  icon: IconName;
  text: string;
  active: boolean;
  onClick: () => void;
}> = ({ icon, text, active, onClick }) => (
  <button
    onClick={onClick}
    aria-current={active ? 'page' : undefined}
    style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: 'var(--nc-space-1)',
      padding: 'var(--nc-space-2) 0',
      background: 'none',
      border: 'none',
      cursor: 'pointer',
      color: active ? 'var(--nc-accent-text-bright)' : 'var(--nc-dim)',
      fontFamily: 'inherit',
    }}
  >
    <Icon name={icon} size={21} />
    <span style={{ fontSize: 'var(--nc-fs-2xs)', letterSpacing: '0.02em' }}>{text}</span>
  </button>
);

/* ── home ─────────────────────────────────────────────────────────────── */

const MobileHome: React.FC<{ library: PublicLibrary }> = ({ library }) => {
  const first = library.collections[0];

  return (
    <div style={{ padding: '6px 18px 24px' }}>
      <div style={{ position: 'relative', overflow: 'hidden', padding: '18px 0 26px' }}>
        <div
          style={{
            position: 'absolute',
            top: -70,
            left: -40,
            width: 340,
            height: 300,
            borderRadius: '50%',
            background:
              'var(--nc-halo-accent)',
            filter: 'blur(18px)',
            pointerEvents: 'none',
            animation: 'ms-halo 6s ease-in-out infinite',
          }}
        />
        <div
          style={{
            position: 'absolute',
            top: 20,
            right: -90,
            width: 300,
            height: 260,
            borderRadius: '50%',
            background: 'var(--nc-halo-violet)',
            filter: 'blur(24px)',
            pointerEvents: 'none',
            animation: 'ms-halo 7.5s ease-in-out 1s infinite',
          }}
        />

        <div style={{ position: 'relative' }}>
          <div style={{ marginBottom: 'var(--nc-space-6)' }}>
            <DisplayMark width={196} height={80} glowGround="rgba(15,17,32,0.95)" />
          </div>
          <h1
            style={{
              margin: '0 0 var(--nc-space-3)',
              fontSize: 32,
              fontWeight: 500,
              letterSpacing: '-0.03em',
              lineHeight: 1.08,
              textWrap: 'pretty',
            }}
          >
            Hear the newest version. Every time.
          </h1>
          <p
            style={{
              margin: '0 0 var(--nc-space-5)',
              fontSize: 'var(--nc-fs-base)',
              lineHeight: 1.6,
              color: 'var(--nc-muted)',
              textWrap: 'pretty',
            }}
          >
            Bounce it to Dropbox and it lands here — waveform and all.
          </p>
          <button
            className="nc-btn nc-btn-play nc-btn-play-lg"
            style={{ height: 46, padding: '0 22px', fontSize: 'var(--nc-fs-base)' }}
            onClick={() => first && library.selectCollection(first)}
            disabled={!first}
          >
            <Icon name="play" size={15} />
            Start listening
          </button>
        </div>
      </div>

      <div
        className="nc-mono"
        style={{ fontSize: 'var(--nc-fs-2xs)', letterSpacing: '0.14em', color: 'var(--nc-dim)', margin: '6px 0 12px' }}
      >
        {library.loading
          ? 'LOADING LIBRARY…'
          : `${String(library.collections.length).padStart(2, '0')} COLLECTIONS · STREAMING FROM DROPBOX`}
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          margin: 'var(--nc-space-4) 0 var(--nc-space-3)',
        }}
      >
        <h2 className="nc-section-title" style={{ fontSize: 'var(--nc-fs-xs)' }}>
          Collections
        </h2>
        <span className="nc-mono" style={{ fontSize: 'var(--nc-fs-2xs)', color: 'var(--nc-dim)' }}>
          {String(library.collections.length).padStart(2, '0')}
        </span>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--nc-space-2)' }}>
        {!library.loading && library.collections.length === 0 && (
          <EmptyState icon="folder" title="No collections published yet" />
        )}
        {library.collections.map((item) => (
          <button
            key={item.id}
            onClick={() => library.selectCollection(item)}
            className="nc-panel nc-panel-hover"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 13,
              padding: '12px 14px',
              borderRadius: 'var(--nc-r-lg)',
              cursor: 'pointer',
              minHeight: 48,
              textAlign: 'left',
              fontFamily: 'inherit',
              color: 'var(--nc-text)',
            }}
          >
            <CollectionGlyph size={44} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                className="nc-clamp2"
                dir="auto"
                style={{ fontSize: 'var(--nc-fs-base)', fontWeight: 500, lineHeight: 1.3 }}
              >
                {label(item)}
              </div>
              <div className="nc-truncate" dir="auto" style={{ fontSize: 'var(--nc-fs-xs)', color: 'var(--nc-mut)' }}>
                {item.description || 'Streaming from Dropbox'}
              </div>
            </div>
            <Icon name="caretRight" size={15} color="var(--nc-faint)" />
          </button>
        ))}
      </div>
    </div>
  );
};

/* ── collection ───────────────────────────────────────────────────────── */

const MobileCollection: React.FC<{ library: PublicLibrary; collection: Collection }> = ({
  library,
  collection,
}) => {
  const playlists = library.collectionPlaylists;
  const totalTracks = playlists.reduce((sum, p) => sum + (p.totalTracks || 0), 0);

  return (
    <div style={{ padding: '2px 18px 24px', animation: 'ms-rise var(--nc-dur-slow) var(--nc-ease-out) both' }}>
      <button className="nc-link" style={{ padding: '6px 0 14px' }} onClick={library.goHome}>
        <Icon name="arrowLeft" size={15} />
        Collections
      </button>

      <div className="nc-kicker" style={{ fontSize: 'var(--nc-fs-2xs)', marginBottom: 10 }}>
        Collection
      </div>
      <h1 className="nc-h1" dir="auto" style={{ fontSize: 'var(--nc-fs-2xl)', marginBottom: 10, lineHeight: 1.12 }}>
        {label(collection)}
      </h1>
      {collection.description && (
        <p
          style={{
            margin: '0 0 var(--nc-space-4)',
            fontSize: 'var(--nc-fs-md)',
            lineHeight: 1.6,
            color: 'var(--nc-mut)',
            textWrap: 'pretty',
          }}
        >
          {collection.description}
        </p>
      )}

      <button
        className="nc-btn nc-btn-play"
        style={{ height: 44, padding: '0 var(--nc-space-5)', fontSize: 'var(--nc-fs-md)', marginBottom: 'var(--nc-space-2)' }}
        onClick={() => playlists[0] && library.openPlaylist(playlists[0])}
        disabled={!playlists.length}
      >
        <Icon name="play" size={14} />
        Play everything
      </button>

      <div
        className="nc-mono"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 'var(--nc-space-4)',
          fontSize: 'var(--nc-fs-2xs)',
          color: 'var(--nc-dim)',
          marginBottom: 18,
        }}
      >
        <span>{playlists.length} PLAYLISTS</span>
        {totalTracks > 0 && <span>{totalTracks} TRACKS</span>}
      </div>

      <div className="nc-rule nc-rule-tight" style={{ marginBottom: 'var(--nc-space-4)' }} />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--nc-space-2)' }}>
        {library.loadingPlaylists && (
          <SkeletonRows rows={4} label="Loading playlists" />
        )}
        {!library.loadingPlaylists && playlists.length === 0 && (
          <EmptyState
            icon="list"
            title="No playlists here yet"
            hint="Playlists appear in this collection as soon as they are published."
          />
        )}
        {playlists.map((playlist, index) => (
          <button
            key={playlist.id}
            onClick={() => library.openPlaylist(playlist)}
            className="nc-panel nc-panel-hover"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 13,
              padding: '12px 14px',
              borderRadius: 'var(--nc-r-lg)',
              cursor: 'pointer',
              minHeight: 48,
              textAlign: 'left',
              fontFamily: 'inherit',
              color: 'var(--nc-text)',
            }}
          >
            <span className="nc-mono" style={{ fontSize: 'var(--nc-fs-xs)', color: 'var(--nc-dim)' }}>
              {String(index + 1).padStart(2, '0')}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                className="nc-clamp2"
                dir="auto"
                style={{ fontSize: 'var(--nc-fs-base)', fontWeight: 500, lineHeight: 1.3 }}
              >
                {label(playlist)}
              </div>
              <div
                className="nc-truncate"
                dir="auto"
                style={{ fontSize: 'var(--nc-fs-xs)', color: 'var(--nc-mut)', marginBottom: 6 }}
              >
                {playlist.description || playlist.folderPath || 'Synced folder'}
              </div>
              <Waveform seed={playlist.id + playlist.name} kind="playlist" height={18} />
            </div>
            <span className="nc-mono" style={{ fontSize: 'var(--nc-fs-2xs)', color: 'var(--nc-muted)' }}>
              {playlist.totalTracks ?? ''}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};

/* ── playlist ─────────────────────────────────────────────────────────── */

const MobilePlaylist: React.FC<{
  playlist: Playlist;
  collection: Collection | null;
  onBack: () => void;
  playlistLink: (playlist: Playlist) => string;
}> = ({ playlist, collection, onBack, playlistLink }) => {
  const { tracks, loading, error, reload, canReorder, reorder } = usePlaylistTracks(playlist);
  const { state, playFromPlaylist, togglePlayPause, progress, seekToFraction } =
    useAudioPlayerContext();
  const [syncing, setSyncing] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);

  const commitReorder = useCallback(
    (from: number, to: number) => {
      reorder(from, to).then(setOrderError);
    },
    [reorder]
  );

  const { drag, rowProps, handleProps } = useDragReorder({
    onReorder: commitReorder,
    enabled: canReorder,
  });

  const context = useMemo(
    () => ({
      playlistId: playlist.id,
      playlistName: label(playlist),
      collectionName: collection ? label(collection) : undefined,
    }),
    [playlist, collection]
  );

  const play = (index: number) => playFromPlaylist(tracks, index, context);
  const isThisPlaylist = state.currentTrack
    ? tracks.some((t) => t.id === state.currentTrack?.id)
    : false;

  const share = async () => {
    const url = playlistLink(playlist);
    if (navigator.share) {
      try {
        await navigator.share({ title: label(playlist), url });
        return;
      } catch {
        // Share sheet dismissed — fall through to the clipboard.
      }
    }
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt('Copy this link', url);
    }
  };

  // Anyone can ask for a re-pull; the backend applies a per-folder cooldown, so
  // a bored visitor tapping repeatedly costs one Dropbox call a minute.
  const sync = async () => {
    setSyncing(true);
    try {
      await reload(true);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div style={{ padding: '2px 0 24px', animation: 'ms-rise var(--nc-dur-slow) var(--nc-ease-out) both' }}>
      <div style={{ padding: '0 18px' }}>
        <button className="nc-link" style={{ padding: '6px 0 14px' }} onClick={onBack}>
          <Icon name="arrowLeft" size={15} />
          {collection ? label(collection) : 'Back'}
        </button>

        <div style={{ display: 'flex', gap: 'var(--nc-space-4)', alignItems: 'flex-end', marginBottom: 18 }}>
          <div
            className="nc-art"
            style={{ width: 112, height: 112, borderRadius: 'var(--nc-r-lg)', boxShadow: 'var(--nc-shadow-sm)' }}
          >
            {playlist.coverImageUrl ? (
              <img
                src={playlist.coverImageUrl}
                alt=""
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : (
              <>
                <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0 }}>
                  <Waveform seed={playlist.id + playlist.name} kind="cover" height={52} />
                </div>
                <span
                  className="nc-mono"
                  style={{
                    position: 'absolute',
                    top: 10,
                    left: 11,
                    fontSize: 'var(--nc-fs-2xs)',
                    letterSpacing: '0.14em',
                    color: 'var(--nc-on-art)',
                  }}
                >
                  {tracks.length || ''}
                </span>
              </>
            )}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="nc-kicker" style={{ fontSize: 'var(--nc-fs-2xs)', marginBottom: 'var(--nc-space-2)' }}>
              Playlist
            </div>
            <h1
              dir="auto"
              style={{
                margin: '0 0 6px',
                fontSize: 22,
                fontWeight: 500,
                letterSpacing: '-0.02em',
                lineHeight: 1.15,
                textWrap: 'pretty',
                overflowWrap: 'anywhere',
              }}
            >
              {label(playlist)}
            </h1>
            <div className="nc-truncate" dir="auto" style={{ fontSize: 12.5, color: 'var(--nc-mut)' }}>
              {playlist.description || playlist.folderPath || 'Synced from Dropbox'}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
          <button
            className="nc-btn nc-btn-play"
            style={{ height: 44, padding: '0 22px', fontSize: 'var(--nc-fs-md)' }}
            onClick={() => (isThisPlaylist ? togglePlayPause() : play(0))}
            disabled={!tracks.length}
          >
            <Icon name={isThisPlaylist && state.isPlaying ? 'pause' : 'play'} size={14} />
            {isThisPlaylist && state.isPlaying ? 'Pause' : 'Play'}
          </button>
          <button
            className="nc-btn"
            style={{ width: 44, height: 44, borderRadius: 'var(--nc-r-pill)', padding: 0 }}
            onClick={share}
            aria-label="Share playlist link"
          >
            <Icon name="share" size={16} />
          </button>
          <button
            className="nc-btn"
            style={{ width: 44, height: 44, borderRadius: 'var(--nc-r-pill)', padding: 0 }}
            onClick={sync}
            disabled={syncing || loading}
            aria-label="Check Dropbox for newer versions of these files"
          >
            <Icon
              name="refresh"
              size={16}
              style={syncing ? { animation: 'ms-spin 0.8s linear infinite' } : undefined}
            />
          </button>
          <span className="nc-mono" style={{ fontSize: 'var(--nc-fs-2xs)', color: 'var(--nc-dim)' }}>
            {loading ? 'LOADING…' : `${tracks.length} · ${calculatePlaylistDuration(tracks)}`}
          </span>
        </div>
      </div>

      <div style={{ padding: '14px 8px 0', display: 'flex', flexDirection: 'column', gap: 2 }}>
        {(error || orderError) && (
          <p
            className="nc-tag nc-tag-danger"
            style={{ margin: '0 10px 10px' }}
            role="status"
          >
            <Icon name="warning" size={13} />
            {error || orderError}
          </p>
        )}
        {loading && (
          <SkeletonRows rows={6} label="Loading tracks" />
        )}
        {!loading && tracks.length === 0 && (
          <EmptyState title="No tracks in this playlist" hint="Bounce a file into its Dropbox folder and it will show up here after the next sync." />
        )}
        {tracks.map((track, index) => (
          <MobileTrackRow
            key={track.id || index}
            track={track}
            index={index}
            current={state.currentTrack?.id === track.id}
            playing={state.currentTrack?.id === track.id && state.isPlaying}
            progress={state.currentTrack?.id === track.id ? progress : 0}
            onPlay={() => (state.currentTrack?.id === track.id ? togglePlayPause() : play(index))}
            onSeek={(fraction) => {
              if (state.currentTrack?.id !== track.id) play(index);
              else seekToFraction(fraction);
            }}
            drag={canReorder ? rowDragState(drag, index) : null}
            rowRef={canReorder ? rowProps(index).ref : undefined}
            handleProps={canReorder ? handleProps(index) : undefined}
          />
        ))}
      </div>
    </div>
  );
};

const MobileTrackRow: React.FC<{
  track: Track;
  index: number;
  current: boolean;
  playing: boolean;
  progress: number;
  onPlay: () => void;
  onSeek: (fraction: number) => void;
  /** Null where reordering isn't offered; no grip, no drop indicator. */
  drag?: RowDragState | null;
  rowRef?: (node: HTMLElement | null) => void;
  handleProps?: {
    onPointerDown: (event: React.PointerEvent) => void;
    style: React.CSSProperties;
  };
}> = ({
  track,
  index,
  current,
  playing,
  progress,
  onPlay,
  onSeek,
  drag = null,
  rowRef,
  handleProps,
}) => (
  <div
    ref={rowRef}
    className="nc-row-hover"
    style={{
      position: 'relative',
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--nc-space-3)',
      padding: 10,
      borderRadius: 'var(--nc-r-lg)',
      // The lifted row rides above its neighbours and must not clip its shadow.
      overflow: drag?.dragging ? 'visible' : 'hidden',
      minHeight: 56,
      transform: drag?.dragging ? `translateY(${drag.offset}px)` : undefined,
      zIndex: drag?.dragging ? 2 : undefined,
      background: drag?.dragging ? 'var(--nc-elev)' : undefined,
      boxShadow: drag?.dragging ? 'var(--nc-shadow-md)' : undefined,
      transition: drag?.dragging ? 'none' : 'box-shadow var(--nc-dur-fast) ease',
      userSelect: drag?.dragging ? 'none' : undefined,
    }}
  >
    {drag?.line && (
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: 6,
          right: 6,
          [drag.line === 'before' ? 'top' : 'bottom']: -1,
          height: 2,
          borderRadius: 2,
          background: 'var(--nc-cy)',
          boxShadow: '0 0 8px var(--nc-cy)',
        }}
      />
    )}
    {current && (
      <>
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: 'var(--nc-row-current)',
          }}
        />
        <div
          style={{
            position: 'absolute',
            left: 0,
            top: 6,
            bottom: 6,
            width: 2,
            background: 'var(--nc-cy)',
            boxShadow: '0 0 10px var(--nc-cy)',
          }}
        />
      </>
    )}
    <button
      onClick={onPlay}
      aria-label={playing ? `Pause ${track.name}` : `Play ${track.name}`}
      style={{
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 30,
        height: 44,
        flexShrink: 0,
        background: 'none',
        border: 'none',
        padding: 0,
        cursor: 'pointer',
      }}
    >
      <span
        className="nc-mono"
        style={{
          position: 'absolute',
          fontSize: 'var(--nc-fs-xs)',
          color: 'var(--nc-dim)',
          opacity: playing ? 0 : 1,
          transition: 'opacity var(--nc-dur-fast) ease',
        }}
      >
        {String(index + 1).padStart(2, '0')}
      </span>
      <EqBars opacity={playing ? 1 : 0} />
    </button>
    <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        <div
          onClick={onPlay}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => e.key === 'Enter' && onPlay()}
          className="nc-clamp2"
          dir="auto"
          style={{ fontSize: 'var(--nc-fs-md)', lineHeight: 1.3, color: 'var(--nc-text)', cursor: 'pointer' }}
        >
          {track.name}
        </div>
        <FreshnessMark track={track} />
      </div>
      <Waveform
        seed={track.name}
        kind="row"
        progress={progress}
        live={current}
        height={26}
        onSeek={onSeek}
        ariaLabel={`Scrub ${track.name}`}
        style={{ marginTop: 'var(--nc-space-1)' }}
      />
    </div>
    <span
      className="nc-mono"
      style={{ position: 'relative', fontSize: 'var(--nc-fs-xs)', color: 'var(--nc-muted)' }}
    >
      {track.duration || formatTime(track.durationSeconds || 0)}
    </span>
    {handleProps && (
      <button
        {...handleProps}
        aria-label={`Reorder ${track.name}`}
        className="nc-grip"
        style={{
          ...handleProps.style,
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          // A 44px target: the grip sits beside a scrubbable waveform, and a
          // thumb that misses it would seek instead of drag.
          width: 30,
          height: 44,
          flexShrink: 0,
          background: 'none',
          border: 'none',
          padding: 0,
          color: 'var(--nc-dim)',
        }}
      >
        <Icon name="grip" size={16} />
      </button>
    )}
  </div>
);

/* ── search ───────────────────────────────────────────────────────────── */

const MobileSearch: React.FC<{ library: PublicLibrary }> = ({ library }) => {
  const needle = library.search.trim().toLowerCase();

  const playlistMatches = useMemo(() => {
    if (!needle) return library.allPlaylists.slice(0, 8);
    return library.allPlaylists
      .filter((item) => label(item).toLowerCase().includes(needle))
      .slice(0, 12);
  }, [library.allPlaylists, needle]);

  return (
    <div style={{ padding: '2px 18px 24px', animation: 'ms-rise var(--nc-dur-slow) var(--nc-ease-out) both' }}>
      <div className="nc-search" style={{ height: 44, borderRadius: 'var(--nc-r-lg)', marginBottom: 'var(--nc-space-5)' }}>
        <Icon name="search" size={15} color="var(--nc-mut)" />
        <input
          type="text"
          value={library.search}
          onChange={(e) => library.setSearch(e.target.value)}
          placeholder="Search collections and playlists"
          aria-label="Search"
          // 16px keeps iOS Safari from zooming the page when the field focuses.
          style={{ fontSize: 'var(--nc-fs-lg)' }}
          // eslint-disable-next-line jsx-a11y/no-autofocus
          autoFocus
        />
      </div>

      {library.filteredCollections.length > 0 && (
        <>
          <h2 className="nc-section-title" style={{ fontSize: 'var(--nc-fs-xs)', marginBottom: 'var(--nc-space-3)' }}>
            Collections
          </h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginBottom: 22 }}>
            {library.filteredCollections.map((item) => (
              <button
                key={item.id}
                onClick={() => library.selectCollection(item)}
                className="nc-row-hover"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--nc-space-3)',
                  padding: 10,
                  borderRadius: 'var(--nc-r-lg)',
                  minHeight: 52,
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  textAlign: 'left',
                  fontFamily: 'inherit',
                  color: 'var(--nc-text)',
                }}
              >
                <CollectionGlyph size={38} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="nc-clamp2" dir="auto" style={{ fontSize: 'var(--nc-fs-md)', lineHeight: 1.3 }}>
                    {label(item)}
                  </div>
                  <div
                    className="nc-truncate nc-mono"
                    style={{ fontSize: 'var(--nc-fs-2xs)', color: 'var(--nc-dim)' }}
                  >
                    COLLECTION
                  </div>
                </div>
                <Icon name="caretRight" size={14} color="var(--nc-faint)" />
              </button>
            ))}
          </div>
        </>
      )}

      <h2 className="nc-section-title" style={{ fontSize: 'var(--nc-fs-xs)', marginBottom: 'var(--nc-space-3)' }}>
        {needle ? 'Playlists' : 'Recently synced'}
      </h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {playlistMatches.length === 0 && (
          <EmptyState
            icon={needle ? 'search' : 'music'}
            title={needle ? 'Nothing matches that' : 'Nothing synced yet'}
            hint={needle ? 'Try a shorter word, or part of a name.' : undefined}
          />
        )}
        {playlistMatches.map((item) => (
          <button
            key={item.id}
            onClick={() => library.openPlaylist(item)}
            className="nc-row-hover"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--nc-space-3)',
              padding: 10,
              borderRadius: 'var(--nc-r-lg)',
              minHeight: 52,
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              textAlign: 'left',
              fontFamily: 'inherit',
              color: 'var(--nc-text)',
            }}
          >
            <div className="nc-art" style={{ width: 38, height: 38, borderRadius: 'var(--nc-r)' }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="nc-clamp2" dir="auto" style={{ fontSize: 'var(--nc-fs-md)', lineHeight: 1.3 }}>
                {label(item)}
              </div>
              <div
                className="nc-truncate nc-mono"
                style={{ fontSize: 'var(--nc-fs-2xs)', color: 'var(--nc-dim)' }}
              >
                {(item.folderPath || 'PLAYLIST').toUpperCase()}
              </div>
            </div>
            <span className="nc-mono" style={{ fontSize: 'var(--nc-fs-2xs)', color: 'var(--nc-dim)' }}>
              {item.totalTracks ?? ''}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};
