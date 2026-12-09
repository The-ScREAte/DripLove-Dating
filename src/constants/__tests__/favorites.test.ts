import { describe, expect, it } from 'vitest';
import {
  findFavoriteWithLink,
  findMusicHighlight,
  findPlayableMusic,
  musicChipLabel,
  parseFavorites,
  type FavoriteEntry,
} from '../favorites';

const SPOTIFY = 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT';
const YOUTUBE = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const MOVIE = 'https://www.imdb.com/title/tt0111161/';
const BOOMPLAY = 'https://www.boomplay.com/songs/123';

describe('findPlayableMusic: only music the player can really play', () => {
  it('prefers a Music favorite with a playable link', () => {
    const favorites: FavoriteEntry[] = [
      { category: 'Movies', link: YOUTUBE },
      { category: 'Music', detail: 'Burna Boy', link: SPOTIFY },
    ];
    expect(findPlayableMusic(favorites)?.category).toBe('Music');
  });

  it('falls back to any other favorite with a playable link', () => {
    const favorites: FavoriteEntry[] = [{ category: 'Dancing', link: YOUTUBE }, { category: 'Music', detail: 'Tems' }];
    expect(findPlayableMusic(favorites)?.category).toBe('Dancing');
  });

  it('a movie link, a Boomplay link or a non-https link never counts as music', () => {
    expect(findPlayableMusic([{ category: 'Movies', link: MOVIE }])).toBeNull();
    expect(findPlayableMusic([{ category: 'Music', link: BOOMPLAY }])).toBeNull();
    expect(findPlayableMusic([{ category: 'Music', link: SPOTIFY.replace('https', 'http') }])).toBeNull();
  });

  it('skips an unplayable Music link to reach a playable one further down', () => {
    const favorites: FavoriteEntry[] = [{ category: 'Movies', link: MOVIE }, { category: 'Singing', link: YOUTUBE }];
    expect(findPlayableMusic(favorites)?.link).toBe(YOUTUBE);
  });

  it('tolerates whatever the database hands back', () => {
    expect(findPlayableMusic(null)).toBeNull();
    expect(findPlayableMusic(undefined)).toBeNull();
    expect(findPlayableMusic({} as unknown)).toBeNull();
    expect(findPlayableMusic([null, 7, 'x', { category: 3 }, { category: 'Music', link: 42 }])).toBeNull();
  });
});

describe('findMusicHighlight / findFavoriteWithLink: what a card shows as "their music"', () => {
  it('a playable link wins, and the entry is returned as is (link included)', () => {
    const favorites: FavoriteEntry[] = [{ category: 'Music', detail: 'Burna Boy - Last Last', topArtists: ['Tems'], link: SPOTIFY }];
    expect(findMusicHighlight(favorites)).toBe(favorites[0]);
  });

  it('the old name keeps working for every call site (MatchCard, Liked Me, the Circle deck, the info cards)', () => {
    const favorites: FavoriteEntry[] = [{ category: 'Music', link: SPOTIFY }];
    expect(findFavoriteWithLink(favorites)).toBe(findMusicHighlight(favorites));
    expect(findFavoriteWithLink(null)).toBeNull();
    expect(findFavoriteWithLink(undefined)).toBeNull();
  });

  it('a movie link is NOT music any more - it used to become the music badge and open a dead end', () => {
    expect(findFavoriteWithLink([{ category: 'Movies', link: MOVIE }])).toBeNull();
  });

  it('without a playable link: their artists / album become an info entry with no link', () => {
    const highlight = findMusicHighlight([{ category: 'Music', detail: 'Scorpion (album)', topArtists: ['Drake', 'Tems'], link: BOOMPLAY }]);
    expect(highlight).toEqual({ category: 'Music', detail: 'Scorpion (album)', topArtists: ['Drake', 'Tems'], genres: undefined });
    expect(highlight?.link).toBeUndefined(); // the unplayable link is not carried along
  });

  it('their vibe genres count as music too (the reserved Vibe entry), even without a Music favorite', () => {
    const highlight = findMusicHighlight([{ category: 'Vibe', genres: ['afrobeats', 'amapiano'], values: ['honesty'] }]);
    expect(highlight).toMatchObject({ category: 'Music', genres: ['afrobeats', 'amapiano'] });
    expect(highlight?.link).toBeUndefined();
  });

  it('works on parsed favorites exactly as Liked Me hands them over (vibe entry last)', () => {
    const parsed = parseFavorites([
      { category: 'Music', topArtists: ['Burna Boy'] },
      { category: 'Vibe', genres: ['rnb'] },
    ]);
    expect(findFavoriteWithLink(parsed)).toMatchObject({ category: 'Music', topArtists: ['Burna Boy'], genres: ['rnb'] });
  });

  it('is null when there is no music at all', () => {
    expect(findMusicHighlight([])).toBeNull();
    expect(findMusicHighlight([{ category: 'Movies' }, { category: 'Sports', detail: 'Football' }])).toBeNull();
    expect(findMusicHighlight([{ category: 'Music' }])).toBeNull(); // a bare category says nothing
    expect(findMusicHighlight('nope')).toBeNull();
  });
});

describe('musicChipLabel', () => {
  it('uses what they typed as their favorite artist / album', () => {
    expect(musicChipLabel({ category: 'Music', detail: '  Burna Boy   -  Last Last ' })).toBe('Burna Boy - Last Last');
  });

  it('falls back to their top artists (two at most)', () => {
    expect(musicChipLabel({ category: 'Music', topArtists: ['Burna Boy', 'Tems', 'Wizkid'] })).toBe('Burna Boy · Tems');
  });

  it('is empty when there is nothing to say (the chip then reads "Play their song")', () => {
    expect(musicChipLabel({ category: 'Music' })).toBe('');
    expect(musicChipLabel(null)).toBe('');
    expect(musicChipLabel(undefined)).toBe('');
  });

  it('keeps long and right-to-left text intact (truncation is the chip\'s CSS job)', () => {
    const long = 'A very long song title that goes on and on - featuring a very long artist name';
    expect(musicChipLabel({ category: 'Music', detail: long })).toBe(long);
    expect(musicChipLabel({ category: 'Music', detail: 'عمرو دياب - نور العين' })).toBe('عمرو دياب - نور العين');
  });
});
