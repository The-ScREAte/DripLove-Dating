// Loads Spotify's official Embed IFrame API once and resolves with the
// IFrameAPI object, so we can create a real player controller (play/pause,
// and a playback_update event to know if it's actually playing) instead of
// a dumb <iframe> we have no visibility or control over.
// Docs: https://developer.spotify.com/documentation/embeds/references/iframe-api
//
// The loader REJECTS when the script is blocked / offline / never answers, so the player can show a friendly
// error with an "Open in Spotify" way out instead of an empty box forever. A failed attempt is forgotten (the
// script tag is removed and the cached promise cleared), so "Try again" really tries again.

declare global {
  interface Window {
    onSpotifyIframeApiReady?: (IFrameAPI: SpotifyIFrameAPI) => void;
    __spotifyIframeApiPromise?: Promise<SpotifyIFrameAPI>;
  }
}

export interface SpotifyPlaybackUpdate {
  data: { isPaused: boolean; isBuffering: boolean; playingURI?: string; duration?: number; position?: number };
}

export interface SpotifyEmbedController {
  play: () => void;
  pause: () => void;
  destroy: () => void;
  addListener: (event: 'ready' | 'playback_update' | 'playback_started', cb: (e: SpotifyPlaybackUpdate) => void) => void;
}

export interface SpotifyIFrameAPI {
  createController: (
    element: HTMLElement,
    options: { uri: string; width?: string | number; height?: string | number },
    callback: (controller: SpotifyEmbedController) => void
  ) => void;
}

/** How long the API script gets to load before we give up (blocked, offline, captive portal). */
export const SPOTIFY_API_TIMEOUT_MS = 8000;
export const SPOTIFY_API_SRC = 'https://open.spotify.com/embed/iframe-api/v1';

export const loadSpotifyIframeApi = (timeoutMs: number = SPOTIFY_API_TIMEOUT_MS): Promise<SpotifyIFrameAPI> => {
  if (window.__spotifyIframeApiPromise) return window.__spotifyIframeApiPromise;

  const attempt = new Promise<SpotifyIFrameAPI>((resolve, reject) => {
    const script = document.createElement('script');
    let settled = false;

    const fail = (reason: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Forget this attempt completely so the next call starts clean.
      window.onSpotifyIframeApiReady = undefined;
      window.__spotifyIframeApiPromise = undefined;
      try {
        script.remove();
      } catch {
        /* already gone */
      }
      reject(new Error(reason));
    };
    // (only ever fires later, so `fail` above reaching for it is safe)
    const timer = setTimeout(() => fail('spotify-api-timeout'), timeoutMs);

    window.onSpotifyIframeApiReady = (IFrameAPI) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(IFrameAPI);
    };
    script.src = SPOTIFY_API_SRC;
    script.async = true;
    script.onerror = () => fail('spotify-api-blocked');
    document.body.appendChild(script);
  });

  window.__spotifyIframeApiPromise = attempt;
  return attempt;
};

// Spotify content types the embed player can show.
const SPOTIFY_TYPES = ['track', 'album', 'playlist', 'episode', 'show', 'artist'] as const;
export type SpotifyType = (typeof SPOTIFY_TYPES)[number];
// Share links carry a locale prefix for some regions: open.spotify.com/intl-fr/track/ID
const INTL_SEGMENT = /^intl-[a-z]{2}(?:-[a-z]{2,4})?$/i;
// Spotify ids are base62 (22 chars in practice); only the charset is enforced so nothing odd reaches the player.
const SPOTIFY_ID = /^[A-Za-z0-9]{1,64}$/;

export interface SpotifyRef {
  type: SpotifyType;
  id: string;
  uri: string;
}

/**
 * Reads a Spotify share link into { type, id, uri }. Handles every form people paste:
 *   open.spotify.com/track/ID?si=...&utm_source=...        (query is ignored)
 *   open.spotify.com/intl-fr/track/ID                       (locale prefix)
 *   open.spotify.com/embed/track/ID                         (an embed link)
 *   open.spotify.com/user/NAME/playlist/ID                  (legacy playlist link)
 * https only. Short links (spotify.link/...) cannot be resolved in the browser, so they are not playable.
 */
export const parseSpotifyLink = (link: string): SpotifyRef | null => {
  try {
    const url = new URL(link.trim());
    if (url.protocol !== 'https:') return null;
    if (url.hostname.toLowerCase().replace(/^www\./, '') !== 'open.spotify.com') return null;
    const parts = url.pathname.split('/').filter(Boolean);
    while (parts.length > 0 && (INTL_SEGMENT.test(parts[0]) || parts[0].toLowerCase() === 'embed')) parts.shift();
    if (parts[0]?.toLowerCase() === 'user' && parts[2]?.toLowerCase() === 'playlist') parts.splice(0, 2);
    if (parts.length < 2) return null;
    const type = parts[0].toLowerCase() as SpotifyType;
    const id = parts[1];
    if (!SPOTIFY_TYPES.includes(type) || !SPOTIFY_ID.test(id)) return null;
    return { type, id, uri: `spotify:${type}:${id}` };
  } catch {
    return null;
  }
};

// Extracts a Spotify URI ("spotify:track:ID") from a share link like
// https://open.spotify.com/track/ID?si=...&utm_source=... - query params
// (si, utm_source, etc.) are ignored since they live after the path.
export const getSpotifyUri = (link: string): string | null => parseSpotifyLink(link)?.uri ?? null;
