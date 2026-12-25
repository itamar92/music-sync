import { useState, useRef, useCallback, useEffect } from 'react';
import { Track, AudioPlayerState } from '../types';
import { dropboxService } from '../services/dropboxService';
import { cachedTrackService } from '../services/cachedTrackService';
import { playlistPreloader } from '../services/playlistPreloader';
import { publicReader } from '../services/publicReader';
import { isServerMode } from '../services/dataMode';
import { useOptionalUser } from './useOptionalUser';
import { useToast } from './useToast';
import { useDocumentTitle } from './useDocumentTitle';
import { trackEvent, trackError } from '../utils/monitoring';
import { audioUrlFor, isExternalTrack, streamablePath } from '../utils/externalSources';
import {
  PLAYLIST_RESYNC_REQUESTED,
  PLAYLIST_TRACKS_STALE,
  StaleTrackError,
} from '../services/staleTrack';

/**
 * A player outside the <audio> element (the YouTube embed) that the transport
 * drives while one of its tracks is current. It registers itself on mount.
 */
export interface ExternalPlayer {
  play: () => void;
  pause: () => void;
  seek: (seconds: number) => void;
  setVolume: (volume: number) => void;
}

/**
 * 25 ms of silence (8 kHz, 8-bit mono WAV): something real for the unlocking
 * play() to start when no track has been loaded yet.
 */
const SILENT_WAV =
  'data:audio/wav;base64,UklGRuwAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YcgAAACA' +
  'gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==';

const isEmbedTrack = (track: Track | null | undefined): boolean => track?.sourceType === 'youtube';

export const useAudioPlayer = () => {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playlist, setPlaylistState] = useState<Track[]>([]);
  const [user] = useOptionalUser();
  const { showAuthError, showError, toasts, removeToast } = useToast();
  const [state, setState] = useState<AudioPlayerState>({
    currentTrack: null,
    currentTrackIndex: 0,
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: 0.8,
  });

  const isPlayingRef = useRef(state.isPlaying);
  useEffect(() => {
    isPlayingRef.current = state.isPlaying;
  }, [state.isPlaying]);

  // Read by the metadata listener, which is registered once and would otherwise
  // close over a stale track.
  const currentTrackRef = useRef(state.currentTrack);
  useEffect(() => {
    currentTrackRef.current = state.currentTrack;
  }, [state.currentTrack]);

  // Path of the track a dead-link recovery was already attempted for, so a
  // track that is genuinely broken fails once instead of retrying forever.
  const retriedPathRef = useRef<string | null>(null);

  // Set by the YouTube embed while a YouTube track is current.
  const externalPlayerRef = useRef<ExternalPlayer | null>(null);
  const registerExternalPlayer = useCallback((player: ExternalPlayer | null) => {
    externalPlayerRef.current = player;
  }, []);

  // 🎵 Dynamic document title for mobile users
  useDocumentTitle({
    currentTrack: state.currentTrack,
    isPlaying: state.isPlaying,
    defaultTitle: 'Music Sync'
  });

  const updateState = useCallback((updates: Partial<AudioPlayerState>) => {
    setState(prev => ({ ...prev, ...updates }));
  }, []);

  // True from the moment a track starts loading until it plays or fails. The
  // reset at the top of loadTrack can make the browser report a 'pause'; that
  // must not cancel the play the listener just asked for.
  const loadingRef = useRef(false);

  // Safari, and every browser on iOS, lets an <audio> element start playing
  // only once play() has been called on it during a tap or click. Playback here
  // starts after the stream URL is fetched, long after the tap has ended, so the
  // element is unlocked with a play() call inside the tap itself (see
  // unlockAudio). WebKit lifts the restriction on the call, whatever it plays.
  const unlockedRef = useRef(false);
  const unlockAudio = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || unlockedRef.current) return;
    unlockedRef.current = true;
    const src = audio.currentSrc || audio.src;
    if (!src || src === window.location.href) audio.src = SILENT_WAV;
    const attempt = audio.play();
    if (attempt) attempt.catch(() => {});
  }, []);

  // The engine's error toasts, read through a ref by listeners that are
  // registered once.
  const showErrorRef = useRef(showError);
  useEffect(() => {
    showErrorRef.current = showError;
  }, [showError]);

  /**
   * A track that won't play: stop showing it as playing, and say so. In
   * container mode the message offers a re-sync, because the usual reason a
   * Dropbox track won't play is that its file changed since the last sync.
   */
  const reportPlaybackFailure = useCallback(() => {
    loadingRef.current = false;
    isPlayingRef.current = false;
    updateState({ isPlaying: false });
    showErrorRef.current(
      "Couldn't play this track",
      isServerMode
        ? 'Re-sync the playlist to pick up any files that changed in Dropbox, then try again.'
        : 'Try again, or pick another track.',
      isServerMode
        ? {
            label: 'Re-sync playlist',
            onClick: () => window.dispatchEvent(new CustomEvent(PLAYLIST_RESYNC_REQUESTED)),
          }
        : undefined
    );
  }, [updateState]);

  /**
   * Start the <audio> element, without waiting for it to buffer: the browser
   * buffers and then plays. A refusal (an autoplay policy, a source the browser
   * can't decode) puts the button back to play instead of leaving it stuck.
   */
  const startPlayback = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const attempt = audio.play();
    if (!attempt) return;
    attempt.catch((e: unknown) => {
      // Swapping the source mid-start rejects the old play() with AbortError;
      // the new source starts on its own.
      if (e instanceof DOMException && e.name === 'AbortError') return;
      console.error('Error playing audio:', e);
      trackError(e as Error, 'medium', {
        track_id: currentTrackRef.current?.id,
        ready_state: audio.readyState,
      });
      reportPlaybackFailure();
    });
  }, [reportPlaybackFailure]);

  // Enhanced setPlaylist with preloader integration
  const setPlaylist = useCallback(async (newPlaylist: Track[]) => {
    setPlaylistState(newPlaylist);
    
    // Initialize preloader with new playlist
    if (user?.uid && newPlaylist.length > 0) {
      console.log('🎯 Initializing playlist preloader with', newPlaylist.length, 'tracks');
      await playlistPreloader.initializePlaylist(newPlaylist, state.currentTrackIndex, user.uid);
    }
  }, [user?.uid, state.currentTrackIndex]);

  const loadTrack = useCallback(async (track: Track, index: number) => {
    console.log('Loading track:', track.name, 'Duration:', track.duration, 'DurationSeconds:', track.durationSeconds);

    // A deliberate (re)load gets a clean slate: the dead-link guard only has to
    // stop the error handler from retrying in a loop within one load cycle.
    retriedPathRef.current = null;
    loadingRef.current = !isEmbedTrack(track);

    // Reset state BEFORE loading new source to prevent race conditions
    updateState({
      currentTrack: track,
      currentTrackIndex: index,
      currentTime: 0,
      duration: 0, // Reset to 0, let metadata loading set the real duration
    });

    if (audioRef.current) {
      audioRef.current.src = '';
      audioRef.current.load();
    }

    // Links that aren't in the connected Dropbox play straight from their own
    // address and never touch the stream endpoints.
    if (isExternalTrack(track)) {
      // YouTube can't feed an <audio> element; the embed picks it up from
      // state.currentTrack and plays it itself.
      if (isEmbedTrack(track)) return;

      const url = audioUrlFor(track);
      if (!url || !audioRef.current) {
        reportPlaybackFailure();
        return;
      }
      // Arbitrary hosts don't send CORS headers, and a crossorigin element
      // refuses to play their audio at all. Nothing reads the samples, so
      // plain playback is all that's needed.
      audioRef.current.removeAttribute('crossorigin');
      audioRef.current.src = url;
      audioRef.current.preload = 'metadata';
      audioRef.current.load();
      if (isPlayingRef.current) startPlayback();
      return;
    }
    if (audioRef.current) audioRef.current.crossOrigin = 'anonymous';

    try {
      if (track.path) {
        let streamUrl: string;

        if (isServerMode) {
          // Containerized deployment: the backend resolves and caches
          // Dropbox temporary links; prefetch the next tracks so skips
          // start instantly. Inside a share link this resolves through the
          // token-scoped endpoints instead of the public ones.
          const reader = publicReader();
          streamUrl = await reader.getTrackStreamUrl(track.path);
          const upcoming = playlist
            .slice(index + 1, index + 4)
            .map(streamablePath)
            .filter(Boolean);
          if (upcoming.length) {
            reader.prefetchStreamUrls(upcoming);
          }
        // 🚀 PERFORMANCE: Try preloader first for instant playback
        } else if (user?.uid && track.id) {
          try {
            streamUrl = await playlistPreloader.getValidatedStreamUrl(track.id, track.path);
            console.log('⚡ Using preloaded stream URL for instant playback');
          } catch (preloadError) {
            console.warn('Preloader failed, falling back to direct fetch:', preloadError);
            streamUrl = await cachedTrackService.getStreamUrl(user.uid, track.id, track.path);
          }
        } else if (dropboxService.isAuthenticated()) {
          // Fallback to direct Dropbox call
          streamUrl = await dropboxService.getFileStreamUrl(track.path);
        } else {
          // If no authentication, check if track has a cached URL
          if (track.url) {
            streamUrl = track.url;
          } else {
            throw new Error('No stream URL available and not authenticated');
          }
        }
        
        if (audioRef.current) {
          console.log('Setting audio source:', streamUrl);
          console.log('Audio element before loading:', {
            src: audioRef.current.src,
            readyState: audioRef.current.readyState,
            duration: audioRef.current.duration,
            currentTime: audioRef.current.currentTime
          });
          
          audioRef.current.src = streamUrl;
          audioRef.current.preload = 'metadata'; // Force metadata loading
          audioRef.current.load();
          // The listener may have tapped another track while the URL was being
          // fetched; only the one still current should start.
          if (isPlayingRef.current && currentTrackRef.current?.id === track.id) startPlayback();
          
          // Check immediately after setting src
          setTimeout(() => {
            console.log('Audio element after loading:', {
              src: audioRef.current?.src,
              readyState: audioRef.current?.readyState,
              duration: audioRef.current?.duration,
              networkState: audioRef.current?.networkState,
              error: audioRef.current?.error
            });
          }, 100);
        }
      }
    } catch (error) {
      console.error('Failed to load track:', error);

      // Renamed or moved in Dropbox. The server has already re-synced the
      // playlist, so the fix is a fresh list, not a retry of the old path.
      if (error instanceof StaleTrackError) {
        loadingRef.current = false;
        isPlayingRef.current = false;
        updateState({ isPlaying: false });
        window.dispatchEvent(new CustomEvent(PLAYLIST_TRACKS_STALE));
        showErrorRef.current(
          'This song changed in Dropbox',
          'The playlist has been refreshed. Tap the song again to play it.'
        );
        return;
      }
      
      // 📊 Track error for monitoring
      trackError(error as Error, 'medium', {
        track_id: track.id,
        track_path: track.path,
        user_authenticated: !!user?.uid,
        preloader_available: user?.uid && track.id
      });
      
      // 🔄 RETRY LOGIC: If URL fetch fails, try refreshing nearby URLs and retry
      if (user?.uid && track.id && error instanceof Error && error.message.includes('expired')) {
        console.log('🔄 URL appears expired, refreshing and retrying...');
        try {
          await playlistPreloader.refreshNearbyUrls(2);
          // Retry loading the track
          const retryUrl = await playlistPreloader.getValidatedStreamUrl(track.id, track.path || '');
          if (audioRef.current) {
            audioRef.current.src = retryUrl;
            audioRef.current.load();
            if (isPlayingRef.current) startPlayback();
          }
          trackEvent('track_retry_success', { track_id: track.id });
          return; // Exit early if retry succeeds
        } catch (retryError) {
          console.error('Retry also failed:', retryError);
          trackError(retryError as Error, 'high', {
            retry_attempt: true,
            track_id: track.id
          });
        }
      }
      
      // 📢 Show user-friendly authentication error
      if (error instanceof Error && error.message.includes('authentication')) {
        trackEvent('auth_error', {
          error_message: error.message,
          context: 'track_loading'
        });
        
        showAuthError(error.message, () => {
          // Retry connection by attempting to re-authenticate
          if (dropboxService.authenticate) {
            dropboxService.authenticate();
          }
        });
        loadingRef.current = false;
        isPlayingRef.current = false;
        updateState({ isPlaying: false });
        return;
      }

      reportPlaybackFailure();
    }
  }, [updateState, user, playlist, reportPlaybackFailure, startPlayback]);

  const play = useCallback(() => {
    if (isEmbedTrack(state.currentTrack)) {
      externalPlayerRef.current?.play();
      updateState({ isPlaying: true });
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;
    // The play button is a tap, so this play() also unlocks Safari and iOS.
    unlockedRef.current = true;
    isPlayingRef.current = true;
    updateState({ isPlaying: true });
    const src = audio.currentSrc || audio.src;
    if (!src || src === window.location.href || src === SILENT_WAV) {
      // Still fetching the stream URL: loadTrack starts playback once it is in.
      if (loadingRef.current) return;
      // Nothing loaded (an earlier load failed): load the current track again.
      if (state.currentTrack) loadTrack(state.currentTrack, state.currentTrackIndex);
      return;
    }

    startPlayback();
    if (state.currentTrack) {
      trackEvent('track_play', {
        track_id: state.currentTrack.id,
        track_name: state.currentTrack.name,
        artist: state.currentTrack.artist,
        playlist_position: state.currentTrackIndex,
        duration: audio.duration,
      });
    }
  }, [updateState, startPlayback, loadTrack, state.currentTrack, state.currentTrackIndex]);

  const pause = useCallback(() => {
    if (isEmbedTrack(state.currentTrack)) {
      externalPlayerRef.current?.pause();
      updateState({ isPlaying: false });
      return;
    }
    if (audioRef.current) {
      loadingRef.current = false;
      isPlayingRef.current = false;
      audioRef.current.pause();
      updateState({ isPlaying: false });
    }
  }, [updateState, state.currentTrack]);

  const togglePlayPause = useCallback(() => {
    if (state.isPlaying) {
      pause();
    } else {
      play();
    }
  }, [state.isPlaying, play, pause]);

  const playNext = useCallback(async () => {
    const nextIndex = state.currentTrackIndex + 1;
    if (nextIndex < playlist.length) {
      console.log('Auto-playing next track:', playlist[nextIndex].name);
      
      // Update preloader position
      if (user?.uid) {
        await playlistPreloader.moveToTrack(nextIndex);
      }
      
      // Ensure the track will auto-play when loaded
      isPlayingRef.current = true;
      updateState({ isPlaying: true });
      loadTrack(playlist[nextIndex], nextIndex);
    } else {
      console.log('Reached end of playlist, stopping playback');
      isPlayingRef.current = false;
      updateState({ isPlaying: false });
    }
  }, [playlist, loadTrack, updateState, state.currentTrackIndex, user?.uid]);

  const playPrevious = useCallback(async () => {
    const prevIndex = state.currentTrackIndex - 1;
    if (prevIndex >= 0) {
      // Update preloader position
      if (user?.uid) {
        await playlistPreloader.moveToTrack(prevIndex);
      }
      
      loadTrack(playlist[prevIndex], prevIndex);
    }
  }, [playlist, loadTrack, state.currentTrackIndex, user?.uid]);

  const setVolume = useCallback((volume: number) => {
    externalPlayerRef.current?.setVolume(volume);
    if (audioRef.current) {
      audioRef.current.volume = volume;
      updateState({ volume });
    }
  }, [updateState]);

  const seek = useCallback((time: number) => {
    if (isEmbedTrack(state.currentTrack)) {
      const clampedTime = Math.max(0, state.duration > 0 ? Math.min(time, state.duration) : time);
      externalPlayerRef.current?.seek(clampedTime);
      updateState({ currentTime: clampedTime });
      return;
    }
    if (audioRef.current && isFinite(audioRef.current.duration)) {
      const clampedTime = Math.max(0, Math.min(time, audioRef.current.duration));
      audioRef.current.currentTime = clampedTime;
      updateState({ currentTime: clampedTime });
    }
  }, [updateState, state.currentTrack, state.duration]);

  const playTrackFromPlaylist = useCallback(async (track: Track, index: number) => {
    // Before any await: this still runs inside the listener's tap.
    unlockAudio();
    isPlayingRef.current = true;

    // Update preloader position when jumping to specific track
    if (user?.uid) {
      await playlistPreloader.moveToTrack(index);
    }
    
    updateState({ isPlaying: true });
    loadTrack(track, index);
  }, [loadTrack, updateState, unlockAudio, user?.uid]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleEnded = () => {
      playNext();
    };

    // A backstop for browsers that refused the start in loadTrack but will
    // play once enough is buffered.
    const handleCanPlayThrough = () => {
      if (isPlayingRef.current && audio.paused) {
        startPlayback();
      }
    };

    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('canplaythrough', handleCanPlayThrough);

    return () => {
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('canplaythrough', handleCanPlayThrough);
    };
  }, [playNext, startPlayback]);

  // Listen for custom events from React audio element
  useEffect(() => {
    const handleMetadataLoaded = (event: CustomEvent) => {
      console.log('🎯 Custom audioMetadataLoaded event:', event.detail.duration);
      updateState({ duration: event.detail.duration });

      // Container mode stores durations but can't measure them server-side, so
      // the first listener to load a track tells the backend what it found.
      // (A share link reports nothing — its reader's version is a no-op.)
      const track = currentTrackRef.current;
      if (isServerMode && track?.id && !track.durationSeconds) {
        publicReader().reportTrackDuration(track.id, event.detail.duration);
      }
    };

    const handleTimeUpdate = (event: CustomEvent) => {
      updateState({ currentTime: event.detail.currentTime });
    };

    window.addEventListener('audioMetadataLoaded', handleMetadataLoaded as EventListener);
    window.addEventListener('audioTimeUpdate', handleTimeUpdate as EventListener);

    return () => {
      window.removeEventListener('audioMetadataLoaded', handleMetadataLoaded as EventListener);
      window.removeEventListener('audioTimeUpdate', handleTimeUpdate as EventListener);
    };
  }, [updateState]);

  // Handle time updates during playback (keep as fallback)
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const handleTimeUpdate = () => {
      if (audio && !isNaN(audio.currentTime)) {
        console.log('Time update:', audio.currentTime, 'Duration:', audio.duration);
        updateState({ currentTime: audio.currentTime });
      }
    };

    // Simplified duration detection - use only the most reliable events
    const handleDurationReady = (eventName: string) => {
      console.log(`${eventName} event fired - duration:`, audio?.duration, 'readyState:', audio?.readyState);
      if (audio && !isNaN(audio.duration) && audio.duration > 0) {
        console.log(`✅ Duration found on ${eventName}:`, audio.duration);
        updateState({ duration: audio.duration });
      } else {
        console.log(`❌ Duration not ready on ${eventName} - duration:`, audio?.duration);
      }
    };

    const handleLoadedMetadata = () => handleDurationReady('loadedmetadata');
    const handleDurationChange = () => handleDurationReady('durationchange');
    
    // Add more diagnostic events temporarily
    const handleLoadStart = () => console.log('🔄 Audio loadstart event');
    const handleLoadedData = () => console.log('📊 Audio loadeddata event - duration:', audio?.duration);
    const handleCanPlay = () => console.log('▶️ Audio canplay event - duration:', audio?.duration);
    const handleError = (e: Event) => {
      console.error('❌ Audio error event:', e);

      // loadTrack clears the element (`src = ''` + load()) before the real URL
      // is fetched; some browsers report that reset as an error. It must not
      // consume the one dead-link retry the real source is entitled to.
      const src = audio.currentSrc || audio.src;
      if (!src || src === window.location.href) return;

      // Dropbox temporary links are bound to a file revision — replacing the
      // file in Dropbox 404s every cached link before it expires. Recover by
      // re-requesting the URL with every cache tier bypassed, once per track.
      const track = currentTrackRef.current;
      // A link outside Dropbox has no fresher URL to ask for: it just failed.
      if (isExternalTrack(track)) {
        reportPlaybackFailure();
        return;
      }
      if (!isServerMode || !track?.path || retriedPathRef.current === track.path) {
        // Out of retries (or nothing to retry with): the track is broken.
        if (track) reportPlaybackFailure();
        return;
      }
      retriedPathRef.current = track.path;

      publicReader()
        .getTrackStreamUrl(track.path, true)
        .then((freshUrl) => {
          if (currentTrackRef.current?.path !== track.path || !audio) return;
          console.log('🔄 Cached stream link was dead — retrying with a fresh one');
          audio.src = freshUrl;
          audio.load();
          if (isPlayingRef.current) startPlayback();
        })
        .catch((refreshError) => {
          console.error('Fresh stream link also failed:', refreshError);
          trackError(refreshError as Error, 'high', { track_id: track.id, fresh_retry: true });
          // The user may have moved on to another track while this fetch was
          // in flight — only surface the failure if it's still the one loaded.
          if (currentTrackRef.current?.path === track.path) {
            reportPlaybackFailure();
          }
        });
    };

    // Detect browser capabilities for time update strategy
    const userAgent = navigator.userAgent.toLowerCase();
    const isSafari = userAgent.includes('safari') && !userAgent.includes('chrome');
    const useNativeTimeUpdate = !isSafari; // Safari has timeupdate issues

    // Add core event listeners
    audio.addEventListener('loadedmetadata', handleLoadedMetadata);
    audio.addEventListener('durationchange', handleDurationChange);
    
    // Add diagnostic event listeners temporarily
    audio.addEventListener('loadstart', handleLoadStart);
    audio.addEventListener('loadeddata', handleLoadedData);
    audio.addEventListener('canplay', handleCanPlay);
    audio.addEventListener('error', handleError);

    // Use either native timeupdate events OR interval timer based on browser
    let intervalId: number | null = null;
    
    const startTimeTracking = () => {
      if (intervalId) clearInterval(intervalId);
      intervalId = setInterval(() => {
        if (audio && !audio.paused && !audio.ended && !isNaN(audio.currentTime)) {
          console.log('Interval time update:', audio.currentTime);
          updateState({ currentTime: audio.currentTime });
        }
      }, 100); // Update every 100ms for smooth progress
    };

    const stopTimeTracking = () => {
      if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    const handlePlay = () => {
      // A 'play' that was already undone by the time it arrived, such as the
      // unlocking play() of the silent clip, whose source loadTrack replaced.
      if (audio.paused) return;
      updateState({ isPlaying: true });
      if (!useNativeTimeUpdate) {
        startTimeTracking();
      }
    };

    const handlePause = () => {
      // The reset at the start of a track load, not the listener pausing.
      if (loadingRef.current) return;
      updateState({ isPlaying: false });
      if (!useNativeTimeUpdate) {
        stopTimeTracking();
      }
    };

    const handleEnded = () => {
      if (!useNativeTimeUpdate) {
        stopTimeTracking();
      }
    };

    // Add time update listener based on browser capability
    if (useNativeTimeUpdate) {
      audio.addEventListener('timeupdate', handleTimeUpdate);
    }

    // 'playing', not 'play': the unlocking play() of the silent clip fires a
    // 'play' after the real track has already started loading.
    const handlePlaying = () => {
      loadingRef.current = false;
    };
    audio.addEventListener('playing', handlePlaying);
    audio.addEventListener('play', handlePlay);
    audio.addEventListener('pause', handlePause);
    audio.addEventListener('ended', handleEnded);

    // Start tracking if already playing and using interval method
    if (!audio.paused && !useNativeTimeUpdate) {
      startTimeTracking();
    }

    return () => {
      // Stop timers FIRST, then remove event listeners
      stopTimeTracking();
      
      if (useNativeTimeUpdate) {
        audio.removeEventListener('timeupdate', handleTimeUpdate);
      }
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('durationchange', handleDurationChange);
      audio.removeEventListener('loadstart', handleLoadStart);
      audio.removeEventListener('loadeddata', handleLoadedData);
      audio.removeEventListener('canplay', handleCanPlay);
      audio.removeEventListener('error', handleError);
      audio.removeEventListener('playing', handlePlaying);
      audio.removeEventListener('play', handlePlay);
      audio.removeEventListener('pause', handlePause);
      audio.removeEventListener('ended', handleEnded);
    };
  }, [updateState, reportPlaybackFailure, startPlayback]);

  /** The embed reports play/pause that happened inside its own frame. */
  const setExternalPlaying = useCallback(
    (isPlaying: boolean) => updateState({ isPlaying }),
    [updateState]
  );

  // Cleanup preloader on unmount
  useEffect(() => {
    return () => {
      playlistPreloader.destroy();
    };
  }, []);

  return {
    audioRef,
    state,
    playlist,
    setPlaylist,
    loadTrack,
    play,
    pause,
    togglePlayPause,
    playNext,
    playPrevious,
    setVolume,
    seek,
    playTrackFromPlaylist,
    registerExternalPlayer,
    setExternalPlaying,
    // Toast notifications for UI feedback
    toasts,
    removeToast
  };
};