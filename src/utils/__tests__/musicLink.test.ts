import { describe, expect, it } from 'vitest';
import {
  getMusicProvider,
  isOpenableLink,
  isPlayableMusicLink,
  linkHostLabel,
  playerHeight,
  resolvePlayableMusic,
} from '../musicLink';
import { getMusicEmbedUrl, resolveMusicEmbed } from '../musicEmbed';
import { getSpotifyUri, parseSpotifyLink } from '../spotifyIframeApi';

const ID = '4cOdK2wGLETKBW3PvgPWqT'; // a 22-char Spotify id
const VIDEO = 'dQw4w9WgXcQ'; // an 11-char YouTube id
const LIST = 'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI';

describe('Spotify links', () => {
  it.each([
    ['track', `https://open.spotify.com/track/${ID}`],
    ['album', `https://open.spotify.com/album/${ID}`],
    ['playlist', `https://open.spotify.com/playlist/${ID}`],
    ['episode', `https://open.spotify.com/episode/${ID}`],
    ['show', `https://open.spotify.com/show/${ID}`],
    ['artist', `https://open.spotify.com/artist/${ID}`],
  ])('reads a %s link', (type, link) => {
    expect(parseSpotifyLink(link)).toEqual({ type, id: ID, uri: `spotify:${type}:${ID}` });
    expect(getSpotifyUri(link)).toBe(`spotify:${type}:${ID}`);
  });

  it('ignores the query string people share (si, utm_source, context)', () => {
    expect(getSpotifyUri(`https://open.spotify.com/track/${ID}?si=abc123&utm_source=copy-link&context=spotify%3Aalbum%3Ax`)).toBe(`spotify:track:${ID}`);
    expect(getSpotifyUri(`https://open.spotify.com/track/${ID}#frag`)).toBe(`spotify:track:${ID}`);
  });

  it('reads the intl-xx locale form (open.spotify.com/intl-fr/track/ID)', () => {
    expect(getSpotifyUri(`https://open.spotify.com/intl-fr/track/${ID}?si=x`)).toBe(`spotify:track:${ID}`);
    expect(getSpotifyUri(`https://open.spotify.com/intl-pt/playlist/${ID}`)).toBe(`spotify:playlist:${ID}`);
    expect(getSpotifyUri(`https://open.spotify.com/intl-zh-tw/album/${ID}`)).toBe(`spotify:album:${ID}`);
  });

  it('reads an embed link and the legacy user/NAME/playlist form', () => {
    expect(getSpotifyUri(`https://open.spotify.com/embed/track/${ID}?utm_source=generator`)).toBe(`spotify:track:${ID}`);
    expect(getSpotifyUri(`https://open.spotify.com/user/someone/playlist/${ID}`)).toBe(`spotify:playlist:${ID}`);
  });

  it('accepts www. and is case-insensitive on the host and the type', () => {
    expect(getSpotifyUri(`https://www.OPEN.spotify.com/Track/${ID}`)).toBe(`spotify:track:${ID}`);
  });

  it('rejects what it cannot play: unknown type, no id, odd id, other host, short links, http', () => {
    expect(getSpotifyUri(`https://open.spotify.com/user/someone`)).toBeNull();
    expect(getSpotifyUri(`https://open.spotify.com/track`)).toBeNull();
    expect(getSpotifyUri(`https://open.spotify.com/track/`)).toBeNull();
    expect(getSpotifyUri(`https://open.spotify.com/podcast/${ID}`)).toBeNull();
    expect(getSpotifyUri(`https://open.spotify.com/track/${ID}%20x`)).toBeNull();
    expect(getSpotifyUri(`https://spotify.com/track/${ID}`)).toBeNull();
    expect(getSpotifyUri(`https://spotify.link/AbCdEf123`)).toBeNull();
    expect(getSpotifyUri(`http://open.spotify.com/track/${ID}`)).toBeNull();
  });
});

describe('YouTube / YouTube Music links', () => {
  it('watch, youtu.be, shorts and embed links all become the same player', () => {
    const expected = `https://www.youtube.com/embed/${VIDEO}?playsinline=1&rel=0`;
    expect(getMusicEmbedUrl(`https://www.youtube.com/watch?v=${VIDEO}`)).toBe(expected);
    expect(getMusicEmbedUrl(`https://youtube.com/watch?v=${VIDEO}&t=42s`)).toBe(expected);
    expect(getMusicEmbedUrl(`https://m.youtube.com/watch?v=${VIDEO}`)).toBe(expected);
    expect(getMusicEmbedUrl(`https://youtu.be/${VIDEO}?si=abc`)).toBe(expected);
    expect(getMusicEmbedUrl(`https://www.youtube.com/shorts/${VIDEO}`)).toBe(expected);
    expect(getMusicEmbedUrl(`https://www.youtube.com/embed/${VIDEO}`)).toBe(expected);
    expect(getMusicEmbedUrl(`https://www.youtube-nocookie.com/embed/${VIDEO}`)).toBe(expected);
  });

  it('YouTube Music watch links play as the video', () => {
    expect(getMusicEmbedUrl(`https://music.youtube.com/watch?v=${VIDEO}&si=abc`)).toBe(`https://www.youtube.com/embed/${VIDEO}?playsinline=1&rel=0`);
    expect(resolveMusicEmbed(`https://music.youtube.com/watch?v=${VIDEO}`)?.provider).toBe('youtubeMusic');
  });

  it('a playlist link plays as a playlist (embed/videoseries?list=)', () => {
    expect(getMusicEmbedUrl(`https://www.youtube.com/playlist?list=${LIST}`)).toBe(
      `https://www.youtube.com/embed/videoseries?list=${LIST}&playsinline=1&rel=0`
    );
    expect(getMusicEmbedUrl(`https://music.youtube.com/playlist?list=${LIST}&si=x`)).toBe(
      `https://www.youtube.com/embed/videoseries?list=${LIST}&playsinline=1&rel=0`
    );
  });

  it('a video shared from inside a playlist plays as that one video', () => {
    expect(getMusicEmbedUrl(`https://www.youtube.com/watch?v=${VIDEO}&list=${LIST}&index=3`)).toBe(`https://www.youtube.com/embed/${VIDEO}?playsinline=1&rel=0`);
  });

  it('is a 16:9 video player, not a fixed-height strip', () => {
    const embed = resolveMusicEmbed(`https://www.youtube.com/watch?v=${VIDEO}`);
    expect(embed?.shape).toBe('video');
    expect(embed?.height).toBe(0);
  });

  it('rejects ids that are not real ids, channel pages and the home page', () => {
    expect(getMusicEmbedUrl('https://www.youtube.com/watch?v=short')).toBeNull();
    expect(getMusicEmbedUrl('https://www.youtube.com/watch?v=../../x')).toBeNull();
    expect(getMusicEmbedUrl('https://www.youtube.com/watch?v=abc"onload="x')).toBeNull();
    expect(getMusicEmbedUrl('https://www.youtube.com/@artist')).toBeNull();
    expect(getMusicEmbedUrl('https://www.youtube.com/')).toBeNull();
    expect(getMusicEmbedUrl('https://music.youtube.com/browse/MPREb_abc123')).toBeNull();
    expect(getMusicEmbedUrl(`https://www.youtube.com/watch?list=${LIST}`)).toBeNull(); // a watch page without a video
  });
});

describe('SoundCloud links', () => {
  it('a track plays in the SoundCloud widget (canonical page url, no tracking params)', () => {
    const embed = resolveMusicEmbed('https://soundcloud.com/burnaboy/last-last?si=abc&utm_source=clipboard');
    expect(embed?.src).toBe(
      `https://w.soundcloud.com/player/?url=${encodeURIComponent('https://soundcloud.com/burnaboy/last-last')}&color=%23ec4899&visual=false`
    );
    expect(embed?.height).toBe(166);
    expect(embed?.shape).toBe('single');
  });

  it('a set (playlist) gets the taller list player; the mobile host works too', () => {
    const set = resolveMusicEmbed('https://m.soundcloud.com/someone/sets/my-favs');
    expect(set?.shape).toBe('list');
    expect(set?.height).toBe(300);
    expect(set?.src).toContain(encodeURIComponent('https://soundcloud.com/someone/sets/my-favs'));
  });

  it('rejects pages that are not music: the home page, discover, short links', () => {
    expect(getMusicEmbedUrl('https://soundcloud.com/')).toBeNull();
    expect(getMusicEmbedUrl('https://soundcloud.com/discover')).toBeNull();
    expect(getMusicEmbedUrl('https://soundcloud.com/search?q=x')).toBeNull();
    expect(getMusicEmbedUrl('https://on.soundcloud.com/AbCd')).toBeNull();
  });
});

describe('Apple Music links', () => {
  it('replaces the host with embed.music.apple.com and keeps the path and ?i= track selector', () => {
    expect(getMusicEmbedUrl('https://music.apple.com/us/album/last-last/1234?i=5678')).toBe('https://embed.music.apple.com/us/album/last-last/1234?i=5678');
    expect(getMusicEmbedUrl('https://music.apple.com/gh/playlist/afrobeats/pl.abc')).toBe('https://embed.music.apple.com/gh/playlist/afrobeats/pl.abc');
  });

  it('a song (or an album link with ?i=) is the compact player, an album the list one', () => {
    expect(resolveMusicEmbed('https://music.apple.com/us/song/x/1')?.shape).toBe('single');
    expect(resolveMusicEmbed('https://music.apple.com/us/album/x/1?i=2')?.shape).toBe('single');
    expect(resolveMusicEmbed('https://music.apple.com/us/album/x/1')?.shape).toBe('list');
  });

  it('rejects the home page and paths that are not music', () => {
    expect(getMusicEmbedUrl('https://music.apple.com/')).toBeNull();
    expect(getMusicEmbedUrl('https://music.apple.com/us/browse')).toBeNull();
    expect(getMusicEmbedUrl('https://apps.apple.com/us/app/driplove/id1')).toBeNull();
  });
});

describe('Deezer, Audiomack and TIDAL links (formats from each provider\'s own oEmbed endpoint)', () => {
  it('Deezer track / album / playlist, with or without a locale segment', () => {
    expect(getMusicEmbedUrl('https://www.deezer.com/track/3135556')).toBe('https://widget.deezer.com/widget/dark/track/3135556?radius=true&autoplay=false');
    expect(getMusicEmbedUrl('https://www.deezer.com/en/album/302127')).toBe('https://widget.deezer.com/widget/dark/album/302127?radius=true&autoplay=false');
    expect(getMusicEmbedUrl('https://deezer.com/fr/playlist/1479458365?utm_source=x')).toBe('https://widget.deezer.com/widget/dark/playlist/1479458365?radius=true&autoplay=false');
    expect(getMusicEmbedUrl('https://link.deezer.com/s/abc')).toBeNull(); // short links cannot be resolved
    expect(getMusicEmbedUrl('https://www.deezer.com/artist/27')).toBeNull();
  });

  it('Audiomack song / album / playlist -> audiomack.com/embed/{type}/{artist}/{slug}', () => {
    expect(resolveMusicEmbed('https://audiomack.com/innercatmusic/song/allegro-in-b-flat-k-3')).toMatchObject({
      src: 'https://audiomack.com/embed/song/innercatmusic/allegro-in-b-flat-k-3',
      height: 252,
      shape: 'single',
    });
    expect(resolveMusicEmbed('https://audiomack.com/innercatmusic/album/mozart-the-genius')).toMatchObject({
      src: 'https://audiomack.com/embed/album/innercatmusic/mozart-the-genius',
      height: 352,
      shape: 'list',
    });
    expect(getMusicEmbedUrl('https://audiomack.com/audiomack/playlist/botw')).toBe('https://audiomack.com/embed/playlist/audiomack/botw');
    expect(getMusicEmbedUrl('https://audiomack.com/embed/song/a/b')).toBe('https://audiomack.com/embed/song/a/b');
    expect(getMusicEmbedUrl('https://audiomack.com/innercatmusic')).toBeNull(); // an artist page is not embeddable
  });

  it('TIDAL track / album / playlist(uuid) -> embed.tidal.com/{tracks|albums|playlists}/{id}', () => {
    expect(resolveMusicEmbed('https://tidal.com/browse/track/137457240')).toMatchObject({ src: 'https://embed.tidal.com/tracks/137457240', height: 120, shape: 'single' });
    expect(getMusicEmbedUrl('https://tidal.com/track/137457240/u')).toBe('https://embed.tidal.com/tracks/137457240');
    expect(getMusicEmbedUrl('https://tidal.com/browse/album/59727856')).toBe('https://embed.tidal.com/albums/59727856');
    expect(getMusicEmbedUrl('https://tidal.com/browse/playlist/45da7f2d-4bde-4859-aefa-28971026920e')).toBe(
      'https://embed.tidal.com/playlists/45da7f2d-4bde-4859-aefa-28971026920e'
    );
    expect(getMusicEmbedUrl('https://tidal.com/browse/playlist/not-a-uuid')).toBeNull();
    expect(getMusicEmbedUrl('https://tidal.com/browse/artist/4831953')).toBeNull();
  });
});

describe('isPlayableMusicLink', () => {
  it('is true for every provider we can play', () => {
    for (const link of [
      `https://open.spotify.com/track/${ID}`,
      `https://www.youtube.com/watch?v=${VIDEO}`,
      'https://soundcloud.com/a/b',
      'https://music.apple.com/us/album/x/1',
      'https://www.deezer.com/track/1',
      'https://audiomack.com/a/song/b',
      'https://tidal.com/browse/track/1',
    ]) {
      expect(isPlayableMusicLink(link), link).toBe(true);
    }
  });

  it('is false for http, garbage, unknown providers and links we only recognise', () => {
    for (const link of [
      `http://open.spotify.com/track/${ID}`,
      '',
      '   ',
      'not a link',
      'javascript:alert(1)',
      'https://example.com/song',
      'https://www.boomplay.com/songs/123',
      'https://music.amazon.com/albums/B000',
      'https://spotify.link/abc',
      'ftp://soundcloud.com/a/b',
    ]) {
      expect(isPlayableMusicLink(link), link).toBe(false);
    }
  });

  it('trims the link and survives non-strings', () => {
    expect(isPlayableMusicLink(`  https://open.spotify.com/track/${ID}  `)).toBe(true);
    expect(isPlayableMusicLink(undefined as unknown as string)).toBe(false);
    expect(isPlayableMusicLink(null as unknown as string)).toBe(false);
  });
});

describe('getMusicProvider', () => {
  it('names the service even when we can only open it externally', () => {
    expect(getMusicProvider(`https://open.spotify.com/track/${ID}`)?.name).toBe('Spotify');
    expect(getMusicProvider('https://music.youtube.com/watch?v=x')?.name).toBe('YouTube Music');
    expect(getMusicProvider('https://www.boomplay.com/songs/123')?.name).toBe('Boomplay');
    expect(getMusicProvider('https://music.amazon.co.uk/albums/B1')?.name).toBe('Amazon Music');
    expect(getMusicProvider('https://artist.bandcamp.com/track/x')?.name).toBe('Bandcamp');
    expect(getMusicProvider('https://audiomack.com/a/song/b')?.name).toBe('Audiomack');
    expect(getMusicProvider('https://www.deezer.com/track/1')?.name).toBe('Deezer');
  });

  it('is null for an unknown host, plain http and garbage', () => {
    expect(getMusicProvider('https://example.com/x')).toBeNull();
    expect(getMusicProvider('http://open.spotify.com/track/x')).toBeNull();
    expect(getMusicProvider('nope')).toBeNull();
  });

  it('carries a #rrggbb brand colour for the small provider mark', () => {
    expect(getMusicProvider(`https://open.spotify.com/track/${ID}`)?.brand).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe('resolvePlayableMusic / playerHeight', () => {
  it('Spotify tracks are the compact 152px player; albums and playlists get room to browse, shrunk on short screens', () => {
    const track = resolvePlayableMusic(`https://open.spotify.com/track/${ID}`);
    const album = resolvePlayableMusic(`https://open.spotify.com/album/${ID}`);
    expect(track?.kind).toBe('spotify');
    expect(playerHeight(track!, 844)).toBe(152);
    expect(playerHeight(album!, 844)).toBe(352);
    expect(playerHeight(album!, 568)).toBe(238); // 42% of a 320x568 phone
    expect(playerHeight(album!, 300)).toBe(232); // never below the smallest useful list player
  });

  it('other providers keep their natural height but never taller than 42% of the screen', () => {
    const sc = resolvePlayableMusic('https://soundcloud.com/a/sets/b')!;
    expect(playerHeight(sc, 844)).toBe(300);
    expect(playerHeight(sc, 568)).toBe(238);
    const tidal = resolvePlayableMusic('https://tidal.com/browse/track/1')!;
    expect(playerHeight(tidal, 568)).toBe(120);
  });

  it('is null for what cannot play', () => {
    expect(resolvePlayableMusic('https://example.com/x')).toBeNull();
    expect(resolvePlayableMusic('http://open.spotify.com/track/abc')).toBeNull();
  });
});

describe('isOpenableLink / linkHostLabel', () => {
  it('only well-formed https links may leave the app', () => {
    expect(isOpenableLink('https://www.boomplay.com/songs/1')).toBe(true);
    expect(isOpenableLink('http://example.com')).toBe(false);
    expect(isOpenableLink('javascript:alert(1)')).toBe(false);
    expect(isOpenableLink('tel:123')).toBe(false);
    expect(isOpenableLink('')).toBe(false);
  });

  it('shows a friendly host', () => {
    expect(linkHostLabel('https://www.boomplay.com/songs/1')).toBe('boomplay.com');
    expect(linkHostLabel('garbage')).toBe('');
  });
});
