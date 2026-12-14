import React, { useEffect, useRef, useState } from 'react';
import type { ExternalPlayer } from '../../hooks/useAudioPlayer';

/**
 * Plays the current track when it's a YouTube video.
 *
 * YouTube can't be streamed into an <audio> element, so a YouTube track plays
 * in YouTube's own embedded player, shown as a small floating window while the
 * track is current. The transport still drives it: play, pause, seek, volume
 * and "next when it ends" all go through the IFrame API, and position and
 * duration are reported back through the same window events the <audio>
 * element uses.
 *
 * Limits that come from YouTube, not from here: the video must be on screen
 * (YouTube's terms), playback stops when a phone locks its screen or the tab
 * goes to the background, some browsers (iOS Safari especially) need a tap on
 * the video itself before the first play, and owners can disable embedding,
 * in which case the window offers a link to open the video on YouTube.
 */

interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setVolume(volume: number): void;
  getCurrentTime(): number;
  getDuration(): number;
  loadVideoById(id: string): void;
  cueVideoById(id: string): void;
  destroy(): void;
}

interface YTNamespace {
  Player: new (
    element: HTMLElement,
    options: {
      videoId: string;
      host?: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YTPlayer }) => void;
        onStateChange?: (event: { data: number; target: YTPlayer }) => void;
        onError?: (event: { data: number }) => void;
      };
    }
  ) => YTPlayer;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

const STATE_ENDED = 0;
const STATE_PLAYING = 1;
const STATE_PAUSED = 2;

let apiPromise: Promise<YTNamespace> | null = null;

function loadYouTubeApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!apiPromise) {
    apiPromise = new Promise((resolve, reject) => {
      const previous = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        previous?.();
        if (window.YT) resolve(window.YT);
      };
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => {
        apiPromise = null;
        reject(new Error('Could not load the YouTube player'));
      };
      document.head.appendChild(script);
    });
  }
  return apiPromise;
}

interface YouTubeEmbedProps {
  videoId: string;
  isPlaying: boolean;
  volume: number;
  register: (player: ExternalPlayer | null) => void;
  onPlayingChange: (isPlaying: boolean) => void;
  onEnded: () => void;
}

export const YouTubeEmbed: React.FC<YouTubeEmbedProps> = ({
  videoId,
  isPlaying,
  volume,
  register,
  onPlayingChange,
  onEnded,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YTPlayer | null>(null);
  const [failed, setFailed] = useState(false);

  // Callbacks change identity every render; the player is built once, so it
  // reads them through refs.
  const latest = useRef({ isPlaying, volume, onPlayingChange, onEnded });
  latest.current = { isPlaying, volume, onPlayingChange, onEnded };

  // Build the player once; later videos reuse it.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const host = hostRef.current;
    if (!host) return;

    const mount = document.createElement('div');
    host.appendChild(mount);

    loadYouTubeApi()
      .then((YT) => {
        if (cancelled) return;
        playerRef.current = new YT.Player(mount, {
          videoId,
          host: 'https://www.youtube-nocookie.com',
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: latest.current.isPlaying ? 1 : 0,
            playsinline: 1,
            rel: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: ({ target }) => {
              target.setVolume(Math.round(latest.current.volume * 100));
              register({
                play: () => target.playVideo(),
                pause: () => target.pauseVideo(),
                seek: (seconds) => target.seekTo(seconds, true),
                setVolume: (v) => target.setVolume(Math.round(v * 100)),
              });
              if (latest.current.isPlaying) target.playVideo();
              timer = window.setInterval(() => {
                const currentTime = target.getCurrentTime?.();
                if (typeof currentTime === 'number' && !isNaN(currentTime)) {
                  window.dispatchEvent(new CustomEvent('audioTimeUpdate', { detail: { currentTime } }));
                }
              }, 500);
            },
            onStateChange: ({ data, target }) => {
              if (data === STATE_PLAYING) {
                setFailed(false);
                latest.current.onPlayingChange(true);
                const duration = target.getDuration();
                if (duration > 0) {
                  window.dispatchEvent(new CustomEvent('audioMetadataLoaded', { detail: { duration } }));
                }
              } else if (data === STATE_PAUSED) {
                latest.current.onPlayingChange(false);
              } else if (data === STATE_ENDED) {
                latest.current.onEnded();
              }
            },
            onError: () => {
              setFailed(true);
              latest.current.onPlayingChange(false);
            },
          },
        });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
      register(null);
      playerRef.current?.destroy();
      playerRef.current = null;
      host.innerHTML = '';
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- built once; videoId changes are handled below.
  }, []);

  // Next video in the playlist: swap it into the existing player.
  const shownVideo = useRef(videoId);
  useEffect(() => {
    if (shownVideo.current === videoId) return;
    shownVideo.current = videoId;
    setFailed(false);
    const player = playerRef.current;
    if (!player) return;
    if (latest.current.isPlaying) player.loadVideoById(videoId);
    else player.cueVideoById(videoId);
  }, [videoId]);

  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  return (
    <div
      style={{
        position: 'fixed',
        right: 16,
        bottom: 120,
        width: 'min(320px, 60vw)',
        zIndex: 60,
        borderRadius: 10,
        overflow: 'hidden',
        background: '#000',
        boxShadow: '0 8px 30px rgba(0,0,0,0.5)',
      }}
    >
      <div ref={hostRef} style={{ width: '100%', aspectRatio: '16 / 9' }} />
      {failed && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 8,
            padding: 12,
            textAlign: 'center',
            fontSize: 13,
            background: 'rgba(0,0,0,0.85)',
            color: '#fff',
          }}
        >
          This video can't be played here.
          <a href={watchUrl} target="_blank" rel="noopener noreferrer" style={{ color: '#9db4ff' }}>
            Open on YouTube
          </a>
        </div>
      )}
    </div>
  );
};
