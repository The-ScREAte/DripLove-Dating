import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Music2, RotateCw, WifiOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { loadSpotifyIframeApi } from '@/utils/spotifyIframeApi';
import { playerHeight, type PlayableMusic } from '@/utils/musicLink';
import { pressHandlers } from './press';
import { brandStyle } from './brand';
import './music.css';

/** How long a player gets to say it is ready before we offer a way out (the player keeps loading underneath). */
export const EMBED_SLOW_MS = 10000;

type Status = 'loading' | 'ready' | 'slow' | 'error';

interface MusicEmbedViewProps {
  playable: PlayableMusic;
  /** Spotify only: the provider tells us when playback really starts / stops. */
  onPlayingChange: (playing: boolean) => void;
  /** "Open in Spotify" / "Open link" - the way out when the player will not load. */
  onOpenExternal: () => void;
  externalLabel: string;
  /** Tells the sheet when a message with its own "Open in ..." button is showing (so the quiet footer link steps aside). */
  onMessageChange?: (showing: boolean) => void;
}

const isOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

/**
 * The player itself: the Spotify controller (real play/pause state) or a plain provider iframe, with a skeleton while
 * it loads and a calm message - with "Try again" and "Open in ..." - when it will not (blocked script, offline, a
 * provider that never answers). Unmounting it destroys the controller / removes the iframe, so audio always stops.
 * Providers cannot load their real content in a sandbox, so the states here are driven by load / ready events and timers.
 */
export const MusicEmbedView: React.FC<MusicEmbedViewProps> = ({ playable, onPlayingChange, onOpenExternal, externalLabel, onMessageChange }) => {
  const { t } = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>(() => (isOffline() ? 'error' : 'loading'));
  const hostRef = useRef<HTMLDivElement | null>(null);
  const playingRef = useRef(onPlayingChange);
  useEffect(() => {
    playingRef.current = onPlayingChange;
  });

  const height = useMemo(
    () => playerHeight(playable, typeof window !== 'undefined' ? window.innerHeight : 800),
    [playable]
  );
  const isSpotify = playable.kind === 'spotify';
  const isVideo = playable.kind === 'iframe' && playable.embed.shape === 'video';
  const spotifyUri = playable.kind === 'spotify' ? playable.ref.uri : '';

  const retry = useCallback(() => {
    setStatus(isOffline() ? 'error' : 'loading');
    setAttempt((n) => n + 1);
  }, []);

  // Back online: try again without being asked.
  useEffect(() => {
    if (status !== 'error') return undefined;
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [status, retry]);

  // Anything still loading after a while gets the "slow" way out (it is not cancelled: if it lands, the message goes).
  useEffect(() => {
    if (status !== 'loading') return undefined;
    const timer = window.setTimeout(() => setStatus((s) => (s === 'loading' ? 'slow' : s)), EMBED_SLOW_MS);
    return () => window.clearTimeout(timer);
  }, [status, attempt]);

  // Spotify: the Embed IFrame API.
  useEffect(() => {
    if (!isSpotify) return undefined;
    const host = hostRef.current;
    if (!host) return undefined;
    // Offline: the state is already 'error' (initial state / retry), and the 'online' listener retries.
    if (isOffline()) return undefined;
    let cancelled = false;
    let controller: { destroy: () => void } | null = null;
    playingRef.current(false);

    loadSpotifyIframeApi()
      .then((api) => {
        if (cancelled) return;
        // createController replaces the element it is given, so hand it a node React knows nothing about.
        const mount = document.createElement('div');
        host.appendChild(mount);
        api.createController(mount, { uri: spotifyUri, width: '100%', height }, (c) => {
          if (cancelled) {
            c.destroy();
            return;
          }
          controller = c;
          const ready = () => {
            if (!cancelled) setStatus('ready');
          };
          c.addListener('ready', ready);
          c.addListener('playback_update', (e) => {
            ready();
            if (!cancelled) playingRef.current(!e.data.isPaused);
          });
        });
      })
      .catch(() => {
        if (!cancelled) setStatus('error');
      });

    return () => {
      cancelled = true;
      try {
        controller?.destroy();
      } catch {
        /* already gone */
      }
      host.replaceChildren();
    };
  }, [isSpotify, spotifyUri, height, attempt]);

  const title = playable.provider.name;
  const showOverlay = status === 'slow' || status === 'error';
  useEffect(() => {
    onMessageChange?.(showOverlay);
    return () => onMessageChange?.(false);
  }, [showOverlay, onMessageChange]);
  // --dl-embed-h is the player's own height; while a message is showing, the box may grow past it (never clip the message)
  const style = isVideo ? undefined : ({ height, ['--dl-embed-h' as string]: `${height}px` } as React.CSSProperties);

  return (
    <div
      className="dl-music-embed"
      data-shape={playable.kind === 'iframe' ? playable.embed.shape : playable.shape}
      data-status={status}
      style={style}
      aria-busy={status === 'loading'}
    >
      {playable.kind === 'spotify' ? (
        <div ref={hostRef} className="dl-music-spotify" style={{ height }} />
      ) : (
        <iframe
          key={attempt}
          src={playable.embed.src}
          title={t('music.playerTitle', { defaultValue: '{{provider}} player', provider: title })}
          allow={playable.embed.allow}
          allowFullScreen={playable.embed.shape === 'video'}
          referrerPolicy="strict-origin-when-cross-origin"
          // (an offline iframe still fires `load` for the browser's own error page - that is not a player)
          onLoad={() => setStatus((s) => (isOffline() ? s : 'ready'))}
        />
      )}

      {status !== 'ready' && !showOverlay && (
        <div className="dl-music-loading" role="status" aria-label={t('music.loading', 'Loading the player')}>
          <span className="dl-music-mark" style={brandStyle(playable.provider.brand)}>
            <Music2 aria-hidden="true" />
          </span>
        </div>
      )}

      {showOverlay && (
        <div className="dl-music-state" role="status">
          <span className="dl-music-state__icon" aria-hidden="true">
            {status === 'error' ? <WifiOff /> : <Music2 />}
          </span>
          <div className="dl-music-state__title">
            {status === 'error'
              ? t('music.loadError', "Couldn't load the player")
              : t('music.loadSlow', 'This is taking a while')}
          </div>
          <div className="dl-music-state__hint">
            {status === 'error'
              ? t('music.loadErrorHint', 'Check your connection and try again.')
              : t('music.loadSlowHint', { defaultValue: 'Check your connection, or listen in {{provider}} instead.', provider: title })}
          </div>
          <div className="dl-music-state__actions">
            <button type="button" className="dl-music-btn" data-primary="" onClick={retry} {...pressHandlers}>
              <RotateCw aria-hidden="true" />
              {t('music.retry', 'Try again')}
            </button>
            <button type="button" className="dl-music-btn" onClick={onOpenExternal} {...pressHandlers}>
              <ExternalLink aria-hidden="true" />
              {externalLabel}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default MusicEmbedView;
