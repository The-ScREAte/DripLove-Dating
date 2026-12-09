import { describe, expect, it } from 'vitest';
import type { FavoriteEntry } from '@/constants/favorites';
import { findFavoriteWithLink } from '@/constants/favorites';
import { buildCaptionModel } from '../captionModel';

const SPOTIFY = 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT';
const labels = (chips: { label: string }[]) => chips.map((c) => c.label);

describe('buildCaptionModel: the music chip', () => {
  it('a playable link -> a play chip, whatever else the profile has', () => {
    const fav: FavoriteEntry = { category: 'Music', detail: 'Burna Boy - Last Last', link: SPOTIFY };
    const model = buildCaptionModel({ highlights: ['Reading', 'Movies'], musicHighlight: fav, viewerInterests: [] });
    expect(model.music).toEqual({ kind: 'play', link: SPOTIFY, label: 'Burna Boy - Last Last', shared: false });
  });

  it('a playable link with no label still plays (the chip then says "Play their song")', () => {
    const model = buildCaptionModel({ highlights: [], musicHighlight: { category: 'Music', link: SPOTIFY } });
    expect(model.music).toMatchObject({ kind: 'play', label: '' });
  });

  it('no link but artists -> an informational chip with their names (never a play chip)', () => {
    const model = buildCaptionModel({
      highlights: [],
      musicHighlight: { category: 'Music', detail: 'Scorpion', topArtists: ['Drake', 'Tems'] },
    });
    expect(model.music).toEqual({ kind: 'info', names: ['Scorpion', 'Drake', 'Tems'], genres: [], shared: false });
  });

  it('no link but genres -> an informational chip with the genres', () => {
    const model = buildCaptionModel({ highlights: [], musicHighlight: { category: 'Music', genres: ['afrobeats', 'rnb'] } });
    expect(model.music).toEqual({ kind: 'info', names: [], genres: ['afrobeats', 'rnb'], shared: false });
  });

  it('an unplayable link is never shown as a play chip', () => {
    const model = buildCaptionModel({
      highlights: [],
      musicHighlight: { category: 'Music', detail: 'Rema', link: 'https://www.boomplay.com/songs/1' },
    });
    expect(model.music?.kind).toBe('info');
  });

  it('no music anywhere -> no music chip at all (nothing to draw, no empty space)', () => {
    expect(buildCaptionModel({ highlights: ['Reading', 'Movies'], musicHighlight: null }).music).toBeNull();
    expect(buildCaptionModel({ highlights: [], musicHighlight: undefined }).music).toBeNull();
    // a plain Music interest that nobody shares is just a chip in the rotation, as it always was
    const plain = buildCaptionModel({ highlights: ['Music', 'Reading'], musicHighlight: null, viewerInterests: ['Travel'] });
    expect(plain.music).toBeNull();
    expect(labels(plain.chips)).toEqual(['Music', 'Reading']);
  });

  it('survives garbage from the database', () => {
    const model = buildCaptionModel({
      highlights: ['Reading', '', '  ', 7 as unknown as string],
      musicHighlight: { category: 'Music', topArtists: [3, null, '  Tems '] as unknown as string[] },
      viewerInterests: 'nope',
    });
    expect(labels(model.chips)).toEqual(['Reading']);
    expect(model.music).toEqual({ kind: 'info', names: ['Tems'], genres: [], shared: false });
  });
});

describe('buildCaptionModel: the redundant "Music" chip', () => {
  it('drops the plain Music interest chip and the 🎵 favorite chip when the music chip is shown', () => {
    const model = buildCaptionModel({
      highlights: ['Music', '🎵 Burna Boy', 'Reading'],
      musicHighlight: { category: 'Music', detail: 'Burna Boy', link: SPOTIFY },
    });
    expect(labels(model.chips)).toEqual(['Reading']);
  });

  it('keeps them when there is no music chip (they are all we know)', () => {
    const model = buildCaptionModel({ highlights: ['Music', 'Reading'], musicHighlight: null });
    expect(labels(model.chips)).toEqual(['Music', 'Reading']);
  });
});

describe('buildCaptionModel: what you both like', () => {
  const viewerInterests = ['Music', 'Reading', 'Photography', 'Chess'];

  it('marks the highlights the viewer picked too (exact match, like the overview card)', () => {
    const model = buildCaptionModel({ highlights: ['Reading', 'Movies', 'Photography', 'reading'], viewerInterests });
    expect(model.chips.map((c) => [c.label, c.shared])).toEqual([
      ['Reading', true],
      ['Movies', false],
      ['Photography', true],
      ['reading', false],
    ]);
    expect(labels(model.sharedChips)).toEqual(['Reading', 'Photography']);
  });

  it('a shared Music interest is the music chip with the shared look - and NOT also a plain chip', () => {
    const model = buildCaptionModel({ highlights: ['Music', 'Reading', 'Photography', 'Movies'], viewerInterests });
    expect(model.music).toEqual({ kind: 'info', names: [], genres: [], shared: true });
    expect(labels(model.chips)).toEqual(['Reading', 'Photography', 'Movies']);
    expect(labels(model.sharedChips)).toEqual(['Reading', 'Photography']);
  });

  it('a shared Music interest on top of a playable link: the play chip carries the shared look', () => {
    const model = buildCaptionModel({
      highlights: ['Music', 'Reading'],
      musicHighlight: { category: 'Music', detail: 'Tems', link: SPOTIFY },
      viewerInterests,
    });
    expect(model.music).toMatchObject({ kind: 'play', shared: true });
  });

  it('with the viewer not loaded, nothing is marked', () => {
    const model = buildCaptionModel({ highlights: ['Music', 'Reading'], viewerInterests: undefined });
    expect(model.sharedChips).toEqual([]);
    expect(model.music).toBeNull();
  });
});

describe('buildCaptionModel with the real findFavoriteWithLink (what MatchCard, Liked Me and the Circle deck pass)', () => {
  it('a Music favorite with a playable link', () => {
    const favorites: FavoriteEntry[] = [{ category: 'Movies' }, { category: 'Music', detail: 'Wizkid', link: SPOTIFY }];
    expect(buildCaptionModel({ highlights: [], musicHighlight: findFavoriteWithLink(favorites) }).music).toMatchObject({ kind: 'play', label: 'Wizkid' });
  });

  it('a movie link is not music', () => {
    const favorites: FavoriteEntry[] = [{ category: 'Movies', link: 'https://www.imdb.com/title/tt1/' }];
    expect(buildCaptionModel({ highlights: [], musicHighlight: findFavoriteWithLink(favorites) }).music).toBeNull();
  });
});
