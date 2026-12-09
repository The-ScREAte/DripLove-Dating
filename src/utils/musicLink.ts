import {
  detectMusicProviderId,
  parseHttpsUrl,
  resolveMusicEmbed,
  type MusicEmbed,
  type MusicProviderId,
} from '@/utils/musicEmbed';
import { parseSpotifyLink, type SpotifyRef } from '@/utils/spotifyIframeApi';

/** A music service: its name for the UI and a brand colour (used sparingly - the small provider mark only). */
export interface MusicProvider {
  id: MusicProviderId;
  name: string;
  /** #rrggbb */
  brand: string;
}

const PROVIDERS: Record<MusicProviderId, MusicProvider> = {
  spotify: { id: 'spotify', name: 'Spotify', brand: '#1DB954' },
  youtube: { id: 'youtube', name: 'YouTube', brand: '#FF2D2D' },
  youtubeMusic: { id: 'youtubeMusic', name: 'YouTube Music', brand: '#FF2D2D' },
  soundcloud: { id: 'soundcloud', name: 'SoundCloud', brand: '#FF5500' },
  appleMusic: { id: 'appleMusic', name: 'Apple Music', brand: '#FA586A' },
  deezer: { id: 'deezer', name: 'Deezer', brand: '#A238FF' },
  audiomack: { id: 'audiomack', name: 'Audiomack', brand: '#FFA200' },
  tidal: { id: 'tidal', name: 'TIDAL', brand: '#22D3EE' },
  boomplay: { id: 'boomplay', name: 'Boomplay', brand: '#2DB9F0' },
  amazonMusic: { id: 'amazonMusic', name: 'Amazon Music', brand: '#25D1DA' },
  anghami: { id: 'anghami', name: 'Anghami', brand: '#B14EFF' },
  bandcamp: { id: 'bandcamp', name: 'Bandcamp', brand: '#1DA0C3' },
  mixcloud: { id: 'mixcloud', name: 'Mixcloud', brand: '#5000FF' },
  audius: { id: 'audius', name: 'Audius', brand: '#CC0FE0' },
};

export type PlayableMusic =
  | { kind: 'spotify'; provider: MusicProvider; ref: SpotifyRef; shape: 'single' | 'list' }
  | { kind: 'iframe'; provider: MusicProvider; embed: MusicEmbed };

/**
 * How the in-app player will play this share link (Spotify via the Embed IFrame API, everything else as an
 * iframe), or null when it cannot play in-app. https only.
 */
export const resolvePlayableMusic = (link: string): PlayableMusic | null => {
  if (typeof link !== 'string') return null;
  const spotify = parseSpotifyLink(link);
  if (spotify) {
    return {
      kind: 'spotify',
      provider: PROVIDERS.spotify,
      ref: spotify,
      shape: spotify.type === 'track' || spotify.type === 'episode' ? 'single' : 'list',
    };
  }
  const embed = resolveMusicEmbed(link);
  if (embed) return { kind: 'iframe', provider: PROVIDERS[embed.provider], embed };
  return null;
};

/** True when the in-app player can play this share link (Spotify, Apple Music, YouTube, SoundCloud, Deezer, Audiomack, TIDAL), https only. */
export const isPlayableMusicLink = (link: string): boolean => {
  if (typeof link !== 'string') return false;
  const trimmed = link.trim();
  if (!/^https:\/\//i.test(trimmed)) return false;
  return resolvePlayableMusic(trimmed) !== null;
};

/**
 * The music service a link belongs to - by host, so it also names services we can only open externally
 * (Boomplay, Amazon Music ...). Null for a link we do not recognise (or that is not https).
 */
export const getMusicProvider = (link: string): MusicProvider | null => {
  if (typeof link !== 'string') return null;
  const id = detectMusicProviderId(link);
  return id ? PROVIDERS[id] : null;
};

/** A link that is safe to hand to the system browser/app: a well-formed https URL. */
export const isOpenableLink = (link: string): boolean => typeof link === 'string' && parseHttpsUrl(link) !== null;

/** Friendly host for an unrecognised link ("example.com"), for an honest "Open link" label. */
export const linkHostLabel = (link: string): string => {
  const url = typeof link === 'string' ? parseHttpsUrl(link) : null;
  return url ? url.hostname.replace(/^www\./i, '') : '';
};

/**
 * Pixel height for the player body. Compact players keep their natural height; albums / playlists / podcasts shrink
 * on short screens so the sheet always fits above the keyboard-free viewport. Video (YouTube) is sized by aspect ratio.
 */
export const playerHeight = (playable: PlayableMusic, viewportHeight = 800): number => {
  const room = Math.max(152, Math.floor(viewportHeight * 0.42));
  if (playable.kind === 'spotify') return playable.shape === 'single' ? 152 : Math.min(352, Math.max(232, room));
  return Math.min(playable.embed.height, room);
};
