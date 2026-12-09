import { describe, expect, it } from 'vitest';
import { displayFavorites, parseFavorites } from '../favorites';
import { VIBE_CATEGORY, withVibe } from '../vibe';
import {
  DIET_OPTIONS,
  FAITH_OPTIONS,
  MAX_HOMETOWN,
  MAX_PRONOUNS,
  ZODIAC_SIGNS,
  isAboutEmpty,
  normalizeAbout,
  optionLabel,
  sanitizeHometown,
  savedAbout,
  zodiacLabel,
  zodiacOf,
} from '../aboutMe';

describe('zodiacOf: the star sign comes from the birthday, never from a question', () => {
  it('gets every sign on the last day before and the first day of its cutoff', () => {
    const cases: Array<[string, string]> = [
      ['2000-01-19', 'capricorn'], ['2000-01-20', 'aquarius'],
      ['2000-02-18', 'aquarius'], ['2000-02-19', 'pisces'],
      ['2000-03-20', 'pisces'], ['2000-03-21', 'aries'],
      ['2000-04-19', 'aries'], ['2000-04-20', 'taurus'],
      ['2000-05-20', 'taurus'], ['2000-05-21', 'gemini'],
      ['2000-06-20', 'gemini'], ['2000-06-21', 'cancer'],
      ['2000-07-22', 'cancer'], ['2000-07-23', 'leo'],
      ['2000-08-22', 'leo'], ['2000-08-23', 'virgo'],
      ['2000-09-22', 'virgo'], ['2000-09-23', 'libra'],
      ['2000-10-22', 'libra'], ['2000-10-23', 'scorpio'],
      ['2000-11-21', 'scorpio'], ['2000-11-22', 'sagittarius'],
      ['2000-12-21', 'sagittarius'], ['2000-12-22', 'capricorn'],
      ['1995-12-31', 'capricorn'], ['1995-01-01', 'capricorn'],
    ];
    for (const [dob, sign] of cases) expect(zodiacOf(dob), dob).toBe(sign);
  });

  it('is null for anything that is not a date', () => {
    for (const bad of [null, undefined, '', 'soon', '2000-13-01', '2000-00-10', '2000-05-00', 42 as unknown as string]) {
      expect(zodiacOf(bad as string | null | undefined), String(bad)).toBeNull();
    }
  });

  it('every sign has an emoji and an English name', () => {
    expect(ZODIAC_SIGNS).toHaveLength(12);
    for (const z of ZODIAC_SIGNS) {
      expect(z.emoji.length).toBeGreaterThan(0);
      expect(zodiacLabel(z.id)).toBe(z.label);
    }
    expect(zodiacLabel('libra', (k, d) => `${k}|${d}`)).toBe('traits.zodiac.libra|Libra');
  });
});

describe('sanitizeHometown', () => {
  it('keeps place names in any script', () => {
    for (const place of ['Kumasi, Ghana', 'São Paulo', 'Dakar (Sénégal)', "Côte d'Ivoire", 'القاهرة', '北京', 'Port-au-Prince', 'St. John’s']) {
      expect(sanitizeHometown(place, { trim: true }), place).toBe(place);
    }
  });

  it('drops digits, links, handles and markup so it can never carry a phone number or an address', () => {
    expect(sanitizeHometown('Accra 0244 123 456', { trim: true })).toBe('Accra');
    expect(sanitizeHometown('<b>Lagos</b>', { trim: true })).toBe('Lagos');
    expect(sanitizeHometown('me@mail.com', { trim: true })).not.toMatch(/[@.]com|\d/);
    expect(sanitizeHometown('https://x.example/a', { trim: true })).not.toMatch(/[:/]/);
  });

  it('caps the length and keeps one trailing space while typing', () => {
    expect(sanitizeHometown('a'.repeat(200))).toHaveLength(MAX_HOMETOWN);
    expect(sanitizeHometown('Cape  Town ')).toBe('Cape Town ');
    expect(sanitizeHometown('Cape  Town ', { trim: true })).toBe('Cape Town');
    expect(sanitizeHometown(5)).toBe('');
  });
});

describe('normalizeAbout', () => {
  it('keeps known ids, at most two pronouns, and a clean hometown', () => {
    expect(
      normalizeAbout({ faith: 'muslim', diet: 'halal', pronouns: ['she_her', 'they_them', 'he_him', 'she_her'], hometown: ' Tamale ' }),
    ).toEqual({ faith: 'muslim', diet: 'halal', pronouns: ['she_her', 'they_them'], hometown: 'Tamale' });
    expect(MAX_PRONOUNS).toBe(2);
  });

  it('drops unknown ids and empty fields, and returns undefined when nothing is left', () => {
    expect(normalizeAbout({ faith: 'jedi', diet: 'rocks', pronouns: ['xe'], hometown: '1' })).toBeUndefined();
    expect(normalizeAbout({ faith: 'atheist', hometown: '' })).toEqual({ faith: 'atheist' });
    for (const bad of [null, undefined, 'x', 3, [], { pronouns: 'she_her' }]) expect(normalizeAbout(bad)).toBeUndefined();
    expect(isAboutEmpty({})).toBe(true);
    expect(isAboutEmpty({ diet: 'vegan' })).toBe(false);
  });

  it('offers a sensible list of options, each with a label', () => {
    expect(FAITH_OPTIONS.map((o) => o.id)).toContain('traditional');
    expect(DIET_OPTIONS.map((o) => o.id)).toContain('halal');
    expect(optionLabel('faith', 'muslim')).toBe('Muslim');
    expect(optionLabel('faith', 'muslim', (k, d) => `${k}|${d}`)).toBe('traits.faith.muslim|Muslim');
    expect(optionLabel('pronouns', 'she_her', (k, d) => `${k}|${d}`)).toBe('she/her'); // pronouns are never translated
    expect(optionLabel('diet', 'unknown')).toBe('');
  });
});

describe('about me inside the favorites list', () => {
  it('survives the favorites parser and never shows as a favorite', () => {
    const base = parseFavorites([{ category: 'Movies' }, { category: 'Sports' }, { category: 'Art' }]);
    const next = withVibe(base, { about: { faith: 'christian', hometown: 'Kumasi, Ghana', pronouns: ['she_her'] } });
    const parsed = parseFavorites(JSON.parse(JSON.stringify(next)));
    expect(displayFavorites(parsed)).toHaveLength(3);
    expect(savedAbout(parsed)).toEqual({ faith: 'christian', hometown: 'Kumasi, Ghana', pronouns: ['she_her'] });
    expect(parsed[parsed.length - 1]?.category).toBe(VIBE_CATEGORY);
  });

  it('is kept when the values change, and cleared on request', () => {
    const one = withVibe([], { about: { diet: 'vegan' } });
    expect(savedAbout(withVibe(one, { values: ['humor'] }))).toEqual({ diet: 'vegan' });
    expect(withVibe(one, { about: null })).toEqual([]);
  });

  it('reads raw jsonb and garbage without throwing', () => {
    expect(savedAbout(null)).toEqual({});
    expect(savedAbout([{ category: VIBE_CATEGORY, about: 'x' }])).toEqual({});
    expect(savedAbout('nope')).toEqual({});
  });
});
