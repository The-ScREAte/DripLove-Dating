import { afterEach, describe, expect, it } from 'vitest';
import type { PotentialMatch } from '@/types';
import { setViewerVibe } from '@/utils/viewerVibe';
import { buildHighlightPool, getPreviewHighlights, mulberry32, seedFromString } from '../MatchCardHelpers';

const person = (over: Partial<PotentialMatch> = {}): PotentialMatch =>
  ({
    id: 'p-goddy',
    first_name: 'Goddy',
    last_name: 'Mensah',
    bio: '',
    city: 'Accra',
    country: 'Ghana',
    country_code: 'GH',
    occupation: 'Designer',
    education_level: 'some_college',
    date_of_birth: '1994-03-10',
    images: [],
    gender: 'male',
    languages: ['English', 'Twi'],
    drinking: 'socially',
    smoking: 'no',
    introvert_extrovert: 70,
    interests: ['Music', 'Reading', 'Photography', 'Movies', 'Cooking', 'Travel', 'Chess'],
    favorites: [],
    ...over,
  }) as PotentialMatch;

afterEach(() => setViewerVibe(null));

// The algorithm exactly as it was before shared interests were pinned (the paging over the shuffled pool).
const legacyHighlights = (match: PotentialMatch, variant: number): string[] => {
  const pool = buildHighlightPool(match);
  if (pool.length === 0) return [];
  const rand = mulberry32(seedFromString(`${match.id || match.first_name || ''}_highlight`));
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const pageSize = 4;
  const pageCount = Math.ceil(pool.length / pageSize);
  const start = (variant % pageCount) * pageSize;
  return shuffled.slice(start, start + pageSize);
};

describe('getPreviewHighlights without a viewer (nothing loaded / nothing in common)', () => {
  it('is exactly what it always was, on every page', () => {
    const p = person();
    for (let variant = 0; variant < 12; variant++) {
      expect(getPreviewHighlights(p, variant, []), `page ${variant}`).toEqual(legacyHighlights(p, variant));
    }
  });

  it('reads the viewer from the shared store by default (empty store = unchanged)', () => {
    const p = person();
    setViewerVibe(null);
    expect(getPreviewHighlights(p, 2)).toEqual(legacyHighlights(p, 2));
  });

  it('nothing in common = nothing pinned', () => {
    const p = person();
    expect(getPreviewHighlights(p, 1, ['Gaming', 'Fashion'])).toEqual(legacyHighlights(p, 1));
  });

  it('a profile with no highlights at all gives none', () => {
    const bare = person({ interests: [], occupation: '', education_level: '', languages: [], drinking: undefined, smoking: undefined, introvert_extrovert: undefined });
    expect(getPreviewHighlights(bare, 0, ['Music'])).toEqual([]);
  });
});

describe('getPreviewHighlights pins what you both like (the promise the Circle overview card made)', () => {
  const viewer = ['Reading', 'Photography', 'Music', 'Chess', 'Gaming'];

  it('the shared interests that have an icon lead EVERY page, in the order of the person\'s own list, max 3', () => {
    const p = person();
    // the person lists Music, Reading, Photography first: exactly the overview badges (music note, book, camera)
    for (let variant = 0; variant < 10; variant++) {
      expect(getPreviewHighlights(p, variant, viewer).slice(0, 3), `page ${variant}`).toEqual(['Music', 'Reading', 'Photography']);
    }
  });

  it('then the rotating chips, which never repeat a pinned one', () => {
    const p = person();
    for (let variant = 0; variant < 10; variant++) {
      const page = getPreviewHighlights(p, variant, viewer);
      const rest = page.slice(3);
      expect(rest.length).toBeLessThanOrEqual(4);
      expect(rest.filter((c) => ['Music', 'Reading', 'Photography'].includes(c))).toEqual([]);
      expect(new Set(page).size).toBe(page.length); // no duplicates on one page
    }
  });

  it('still pages through EVERYTHING else: each remaining highlight shows once per cycle', () => {
    const p = person();
    const pinned = new Set(['Music', 'Reading', 'Photography']);
    const everything = buildHighlightPool(p).filter((c) => !pinned.has(c));
    const pages = Math.ceil(everything.length / 4);
    const seen: string[] = [];
    for (let variant = 0; variant < pages; variant++) seen.push(...getPreviewHighlights(p, variant, viewer).slice(3));
    expect([...seen].sort()).toEqual([...everything].sort());
    // and the cycle then starts over from page 0
    expect(getPreviewHighlights(p, pages, viewer)).toEqual(getPreviewHighlights(p, 0, viewer));
  });

  it('a shared interest WITHOUT an icon (Chess) is not pinned - the overview shows no badge for it either', () => {
    const p = person({ interests: ['Chess', 'Travel', 'Music'] });
    expect(getPreviewHighlights(p, 0, ['Chess', 'Music']).slice(0, 1)).toEqual(['Music']);
    for (let variant = 0; variant < 6; variant++) {
      expect(getPreviewHighlights(p, variant, ['Chess', 'Music']).slice(0, 2)[1]).not.toBe('Chess');
    }
  });

  it('more than three in common: only the first three (the overview shows three badges); the rest rotate normally', () => {
    const p = person({ interests: ['Travel', 'Music', 'Reading', 'Photography', 'Movies'] });
    const v = ['Movies', 'Photography', 'Reading', 'Music', 'Travel'];
    for (let variant = 0; variant < 6; variant++) {
      expect(getPreviewHighlights(p, variant, v).slice(0, 3), `page ${variant}`).toEqual(['Travel', 'Music', 'Reading']);
    }
    const everywhere = new Set<string>();
    for (let variant = 0; variant < 8; variant++) getPreviewHighlights(p, variant, v).slice(3).forEach((c) => everywhere.add(c));
    expect(everywhere.has('Photography')).toBe(true);
    expect(everywhere.has('Movies')).toBe(true);
  });

  it('matches interest labels exactly (the overview compares raw strings): "music" is not "Music"', () => {
    const p = person({ interests: ['Music', 'Reading'] });
    expect(getPreviewHighlights(p, 0, ['music', 'reading']).slice(0, 2)).not.toEqual(['Music', 'Reading']);
  });

  it('a profile whose ONLY highlights are the pinned ones just shows them', () => {
    const onlyShared = person({ interests: ['Music', 'Reading'], occupation: '', education_level: '', languages: [], drinking: undefined, smoking: undefined, introvert_extrovert: undefined });
    for (let variant = 0; variant < 3; variant++) {
      expect(getPreviewHighlights(onlyShared, variant, ['Music', 'Reading'])).toEqual(['Music', 'Reading']);
    }
  });

  it('duplicates in either list do not double a chip', () => {
    const p = person({ interests: ['Music', 'Music', 'Reading'] });
    const page = getPreviewHighlights(p, 0, ['Music', 'Music', 'Reading']);
    expect(page.filter((c) => c === 'Music')).toHaveLength(1);
  });

  it('reads the viewer from the shared store (MainApp fills it from the signed-in profile)', () => {
    const p = person();
    setViewerVibe({ id: 'me', interests: viewer, favorites: [] });
    expect(getPreviewHighlights(p, 0).slice(0, 3)).toEqual(['Music', 'Reading', 'Photography']);
    setViewerVibe({ id: 'me', interests: ['Cooking'], favorites: [] });
    expect(getPreviewHighlights(p, 0)[0]).toBe('Cooking');
  });

  it('garbage in the viewer\'s interests changes nothing', () => {
    const p = person();
    expect(getPreviewHighlights(p, 0, 'Music')).toEqual(legacyHighlights(p, 0));
    expect(getPreviewHighlights(p, 0, { 0: 'Music' })).toEqual(legacyHighlights(p, 0));
    expect(getPreviewHighlights(p, 0, [null, 4, undefined])).toEqual(legacyHighlights(p, 0));
  });
});
