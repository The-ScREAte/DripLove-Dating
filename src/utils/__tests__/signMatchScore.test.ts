import { describe, expect, it } from 'vitest';
import { AFRICAN_SYMBOL_GROUPS } from '@/constants/africanSymbols';
import { SIGN_COMPATIBILITY } from '@/constants/signCompatibility';
import { compatibleSigns, primarySign, signMatchScore } from '../signCompatibility';

const ALL = AFRICAN_SYMBOL_GROUPS.flatMap((g) => g.symbols.map((s) => s.name));

describe('Sign Match closeness', () => {
  it('every sign has its own compatibility list', () => {
    for (const name of ALL) expect(SIGN_COMPATIBILITY[name]?.length ?? 0, name).toBeGreaterThan(0);
  });

  it('every sign gets a score against every other sign (nobody is left with no matches)', () => {
    for (const mine of ALL) {
      const list = compatibleSigns(mine);
      expect(list.length).toBeGreaterThanOrEqual(ALL.length);
      expect(list[0]).toEqual({ sign: mine, score: 100 });
      for (const { score } of list) expect(score).toBeGreaterThanOrEqual(25);
      // closest first
      for (let i = 1; i < list.length; i++) expect(list[i - 1].score).toBeGreaterThanOrEqual(list[i].score);
    }
  });

  it('is symmetric', () => {
    for (const a of ALL.slice(0, 60)) for (const b of ALL) expect(signMatchScore(a, b), `${a}/${b}`).toBe(signMatchScore(b, a));
  });

  it('follows the zodiac rules', () => {
    expect(signMatchScore('Aries', 'Leo')).toBe(88); // fire + fire
    expect(signMatchScore('Aries', 'Gemini')).toBeGreaterThanOrEqual(78); // fire + air
    expect(signMatchScore('Taurus', 'Cancer')).toBeGreaterThanOrEqual(78); // earth + water
    expect(signMatchScore('Rat', 'Monkey')).toBe(88); // same trine
    expect(signMatchScore('Rat', 'Ox')).toBeGreaterThanOrEqual(85); // secret friends
    expect(signMatchScore('Rat', 'Horse')).toBeLessThan(signMatchScore('Rat', 'Dragon'));
  });

  it('ranks the curated list above everyone else', () => {
    expect(signMatchScore('Gye Nyame', 'Ankh')).toBeGreaterThanOrEqual(85);
    expect(signMatchScore('Gye Nyame', 'Gye Nyame')).toBe(100);
    expect(signMatchScore('Gye Nyame', 'Ankh')).toBeGreaterThan(signMatchScore('Gye Nyame', 'Aries'));
  });

  it('uses one sign per member', () => {
    expect(primarySign(['', 'Sankofa', 'Akoma'])).toBe('Sankofa');
    expect(primarySign([])).toBeNull();
  });
});
