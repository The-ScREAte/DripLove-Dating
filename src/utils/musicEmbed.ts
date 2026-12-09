// Turns a favorite's raw share link into an embeddable player, so a tap plays it inside the app instead of
// opening the link in an external app/tab. Spotify links are handled separately via the Spotify Embed
// IFrame API (see spotifyIframeApi.ts) since that's the only provider we can get real play/pause state and
// control from.
//
// No autoplay params on purpose - every provider only starts once the user presses that provider's own
// play button.
//
// Every embed URL format below was checked against the provider's own documentation or its official oEmbed
// endpoint (api.deezer.com/oembed, creators.audiomack.com/oembed, oembed.tidal.com, Spotify oEmbed), not
// guessed. A provider we cannot embed with certainty is only RECOGNISED (named), and opens externally.

export type MusicProviderId =
  | 'spotify'
  | 'youtube'
  | 'youtubeMusic'
  | 'soundcloud'
  | 'appleMusic'
  | 'deezer'
  | 'audiomack'
  | 'tidal'
  | 'boomplay'
  | 'amazonMusic'
  | 'anghami'
  | 'bandcamp'
  | 'mixcloud'
  | 'audius';

/** single = one track/episode (compact player); list = album/playlist (taller, scrolls inside); video = 16:9. */
export type MusicEmbedShape = 'single' | 'list' | 'video';

export interface MusicEmbed {
  provider: MusicProviderId;
  src: string;
  /** Pixel height of the player; 0 for 'video' (sized by aspect ratio instead). */
  height: number;
  shape: MusicEmbedShape;
  /** The iframe `allow` attribute the provider's own embed code asks for. */
  allow: string;
}

/** https only - a plain http link is never embedded (mixed content, and nothing legitimate shares one). */
export const parseHttpsUrl = (link: string): URL | null => {
  try {
    const url = new URL(link.trim());
    return url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
};

export const normalizeHost = (url: URL): string => url.hostname.toLowerCase().replace(/^www\./, '');

// ---------------------------------------------------------------------------
// Which provider does this host belong to (playable in-app or not)
// ---------------------------------------------------------------------------

const EXACT_HOSTS: Record<string, MusicProviderId> = {
  'open.spotify.com': 'spotify',
  'spotify.link': 'spotify',
  'youtube.com': 'youtube',
  'm.youtube.com': 'youtube',
  'youtube-nocookie.com': 'youtube',
  'youtu.be': 'youtube',
  'music.youtube.com': 'youtubeMusic',
  'soundcloud.com': 'soundcloud',
  'm.soundcloud.com': 'soundcloud',
  'on.soundcloud.com': 'soundcloud',
  'music.apple.com': 'appleMusic',
  'embed.music.apple.com': 'appleMusic',
  'deezer.com': 'deezer',
  'link.deezer.com': 'deezer',
  'deezer.page.link': 'deezer',
  'audiomack.com': 'audiomack',
  'tidal.com': 'tidal',
  'embed.tidal.com': 'tidal',
  'boomplay.com': 'boomplay',
  'm.boomplay.com': 'boomplay',
  'music.amazon.com': 'amazonMusic',
  'anghami.com': 'anghami',
  'play.anghami.com': 'anghami',
  'bandcamp.com': 'bandcamp',
  'mixcloud.com': 'mixcloud',
  'audius.co': 'audius',
};

/** The provider a link belongs to by host alone (even when we cannot play that exact link), or null. */
export const detectMusicProviderId = (link: string): MusicProviderId | null => {
  const url = parseHttpsUrl(link);
  if (!url) return null;
  const host = normalizeHost(url);
  if (EXACT_HOSTS[host]) return EXACT_HOSTS[host];
  if (host.endsWith('.bandcamp.com')) return 'bandcamp';
  if (/^music\.amazon\.[a-z.]+$/.test(host)) return 'amazonMusic';
  return null;
};

// ---------------------------------------------------------------------------
// YouTube / YouTube Music
// ---------------------------------------------------------------------------

const YT_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const YT_LIST_ID = /^[A-Za-z0-9_-]{10,64}$/;
const YT_PARAMS = 'playsinline=1&rel=0';
const YT_ALLOW = 'encrypted-media; picture-in-picture; clipboard-write; fullscreen';

const youtubeVideoId = (url: URL, host: string): string | null => {
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    return id && YT_VIDEO_ID.test(id) ? id : null;
  }
  const v = url.searchParams.get('v');
  if (v && YT_VIDEO_ID.test(v)) return v;
  const m = url.pathname.match(/^\/(?:shorts|embed)\/([A-Za-z0-9_-]{11})(?:\/|$)/);
  return m ? m[1] : null;
};

const youtubeEmbed = (url: URL, host: string, provider: MusicProviderId): MusicEmbed | null => {
  const id = youtubeVideoId(url, host);
  if (id) {
    // A video that was shared from inside a playlist plays as that single video (a playlist context is not needed
    // to listen, and auto-generated "Mix" lists cannot be embedded at all).
    return { provider, src: `https://www.youtube.com/embed/${id}?${YT_PARAMS}`, height: 0, shape: 'video', allow: YT_ALLOW };
  }
  const list = url.searchParams.get('list');
  const isPlaylistPage = url.pathname === '/playlist' || url.pathname === '/playlist/';
  if (list && YT_LIST_ID.test(list) && isPlaylistPage) {
    return {
      provider,
      src: `https://www.youtube.com/embed/videoseries?list=${encodeURIComponent(list)}&${YT_PARAMS}`,
      height: 0,
      shape: 'video',
      allow: YT_ALLOW,
    };
  }
  return null;
};

// ---------------------------------------------------------------------------
// SoundCloud
// ---------------------------------------------------------------------------

// First path segments that are SoundCloud pages, not a person's profile (so nothing playable behind them).
const SOUNDCLOUD_RESERVED = new Set([
  'discover', 'stream', 'search', 'you', 'upload', 'pages', 'charts', 'jobs', 'popular', 'tags', 'people', 'feed',
  'notifications', 'messages', 'settings', 'premium', 'go', 'creators', 'mobile', 'terms-of-use', 'imprint',
]);

const soundcloudEmbed = (url: URL, host: string): MusicEmbed | null => {
  if (host !== 'soundcloud.com' && host !== 'm.soundcloud.com') return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length === 0 || SOUNDCLOUD_RESERVED.has(parts[0].toLowerCase())) return null;
  // The widget wants the canonical page URL; tracking query strings (?si=...) are dropped.
  const page = `https://soundcloud.com/${parts.join('/')}`;
  const isSet = parts[1] === 'sets';
  return {
    provider: 'soundcloud',
    src: `https://w.soundcloud.com/player/?url=${encodeURIComponent(page)}&color=%23ec4899&visual=false`,
    height: isSet ? 300 : 166,
    shape: isSet ? 'list' : 'single',
    allow: 'autoplay',
  };
};

// ---------------------------------------------------------------------------
// Apple Music
// ---------------------------------------------------------------------------

// music.apple.com/{storefront}/{type}/... -> embed.music.apple.com/{same path}  (Apple's documented transform)
const APPLE_PATH = /^\/[a-z]{2}\/(album|playlist|song|music-video|artist)\//i;

const appleMusicEmbed = (url: URL, host: string): MusicEmbed | null => {
  if (host !== 'music.apple.com' && host !== 'embed.music.apple.com') return null;
  const m = url.pathname.match(APPLE_PATH);
  if (!m) return null;
  const type = m[1].toLowerCase();
  // ?i=TRACKID on an album link selects one song of it.
  const single = type === 'song' || (type === 'album' && url.searchParams.has('i'));
  return {
    provider: 'appleMusic',
    src: `https://embed.music.apple.com${url.pathname}${url.search}`,
    height: single ? 175 : 300,
    shape: single ? 'single' : 'list',
    allow: 'autoplay *; encrypted-media *; clipboard-write',
  };
};

// ---------------------------------------------------------------------------
// Deezer  (widget.deezer.com/widget/{theme}/{type}/{id} - widget.deezer.com + api.deezer.com/oembed)
// ---------------------------------------------------------------------------

const DEEZER_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(track|album|playlist)\/(\d{1,20})(?:\/|$)/i;

const deezerEmbed = (url: URL, host: string): MusicEmbed | null => {
  if (host !== 'deezer.com') return null;
  const m = url.pathname.match(DEEZER_PATH);
  if (!m) return null;
  const type = m[1].toLowerCase();
  return {
    provider: 'deezer',
    // 300 is the height in Deezer's own embed example; the widget lays itself out inside it.
    src: `https://widget.deezer.com/widget/dark/${type}/${m[2]}?radius=true&autoplay=false`,
    height: 300,
    shape: type === 'track' ? 'single' : 'list',
    allow: 'encrypted-media; clipboard-write',
  };
};

// ---------------------------------------------------------------------------
// Audiomack  (audiomack.com/embed/{song|album|playlist}/{artist}/{slug} - creators.audiomack.com/oembed)
// ---------------------------------------------------------------------------

const AM_SEG = '([\\w.~-]+)';
const AUDIOMACK_PAGE = new RegExp(`^/${AM_SEG}/(song|album|playlist)/${AM_SEG}/?$`, 'i');
const AUDIOMACK_EMBED = new RegExp(`^/embed/(song|album|playlist)/${AM_SEG}/${AM_SEG}/?$`, 'i');

const audiomackEmbed = (url: URL, host: string): MusicEmbed | null => {
  if (host !== 'audiomack.com') return null;
  let type: string;
  let artist: string;
  let slug: string;
  const embedded = url.pathname.match(AUDIOMACK_EMBED);
  if (embedded) {
    [, type, artist, slug] = embedded;
  } else {
    const page = url.pathname.match(AUDIOMACK_PAGE);
    if (!page) return null;
    [, artist, type, slug] = page;
  }
  type = type.toLowerCase();
  return {
    provider: 'audiomack',
    src: `https://audiomack.com/embed/${type}/${artist}/${slug}`,
    height: type === 'song' ? 252 : 352,
    shape: type === 'song' ? 'single' : 'list',
    allow: 'encrypted-media; clipboard-write',
  };
};

// ---------------------------------------------------------------------------
// TIDAL  (embed.tidal.com/{tracks|albums|playlists}/{id} - oembed.tidal.com; needs allow=encrypted-media)
// ---------------------------------------------------------------------------

const TIDAL_PAGE = /^\/(?:browse\/)?(track|album|playlist)\/([0-9a-f-]+)(?:\/|$)/i;
const TIDAL_EMBED = /^\/(tracks|albums|playlists)\/([0-9a-f-]+)(?:\/|$)/i;
const TIDAL_NUMERIC = /^\d{1,20}$/;
const TIDAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const tidalEmbed = (url: URL, host: string): MusicEmbed | null => {
  let kind: 'track' | 'album' | 'playlist';
  let id: string;
  if (host === 'embed.tidal.com') {
    const m = url.pathname.match(TIDAL_EMBED);
    if (!m) return null;
    kind = m[1].toLowerCase().slice(0, -1) as typeof kind;
    id = m[2];
  } else if (host === 'tidal.com') {
    const m = url.pathname.match(TIDAL_PAGE);
    if (!m) return null;
    kind = m[1].toLowerCase() as typeof kind;
    id = m[2];
  } else {
    return null;
  }
  if (kind === 'playlist' ? !TIDAL_UUID.test(id) : !TIDAL_NUMERIC.test(id)) return null;
  return {
    provider: 'tidal',
    src: `https://embed.tidal.com/${kind}s/${id.toLowerCase()}`,
    height: kind === 'track' ? 120 : 275,
    shape: kind === 'track' ? 'single' : 'list',
    allow: 'encrypted-media',
  };
};

/**
 * The embeddable player for a NON-Spotify share link (YouTube, YouTube Music, SoundCloud, Apple Music, Deezer,
 * Audiomack, TIDAL), or null. https only.
 */
export const resolveMusicEmbed = (link: string): MusicEmbed | null => {
  const url = parseHttpsUrl(link);
  if (!url) return null;
  const host = normalizeHost(url);
  switch (EXACT_HOSTS[host]) {
    case 'youtube':
      return youtubeEmbed(url, host, 'youtube');
    case 'youtubeMusic':
      return youtubeEmbed(url, host, 'youtubeMusic');
    case 'soundcloud':
      return soundcloudEmbed(url, host);
    case 'appleMusic':
      return appleMusicEmbed(url, host);
    case 'deezer':
      return deezerEmbed(url, host);
    case 'audiomack':
      return audiomackEmbed(url, host);
    case 'tidal':
      return tidalEmbed(url, host);
    default:
      return null;
  }
};

/** The iframe src for a NON-Spotify share link, or null (kept for existing callers). */
export const getMusicEmbedUrl = (link: string): string | null => resolveMusicEmbed(link)?.src ?? null;
