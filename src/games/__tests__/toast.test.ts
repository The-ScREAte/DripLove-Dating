import { describe, expect, it } from 'vitest';
import type { Scenario } from '../../data/games/types';
import { ALL_PACKS } from '../../data/games/scenarios';
import { seeded } from '../random';
import {
  LEVEL_NUMBERS, TIERS, TOAST_LEVELS, buildToastRound, isGoodToast, levelConfig, planTiers, rateToast,
  shuffleOptions, splitByWeight, streakBonus, tierOf, toastPercentage, type Tier,
} from '../toast';

const BANK: Scenario[] = ALL_PACKS.flatMap((p) => p.scenarios);

const scenario = (id: number, tier?: Tier): Scenario => ({
  id, personality: 'P', situation: `S${id}`, options: ['a', 'b', 'c', 'd'], correctIndex: id % 4, tier,
  feedback: { correct: 'yes', incorrect: 'no' },
});
const tierCounts = (round: Scenario[]) => TIERS.map((t) => round.filter((s) => tierOf(s) === t).length);

describe('splitByWeight', () => {
  it('always adds up to the total', () => {
    for (const total of [1, 5, 7, 8, 10, 13]) {
      for (const weights of [[0.8, 0.2, 0], [0.55, 0.45, 0], [0.25, 0.5, 0.25], [0.1, 0.4, 0.5], [0, 0.3, 0.7], [1, 1, 1]]) {
        expect(splitByWeight(total, weights).reduce((a, b) => a + b, 0)).toBe(total);
      }
    }
  });
  it('follows the weights', () => {
    expect(splitByWeight(10, [0.1, 0.4, 0.5])).toEqual([1, 4, 5]);
    expect(splitByWeight(8, [0.25, 0.5, 0.25])).toEqual([2, 4, 2]);
    expect(splitByWeight(5, [0.8, 0.2, 0])).toEqual([4, 1, 0]);
  });
  it('gives nothing when there is nothing to split', () => {
    expect(splitByWeight(0, [1, 1])).toEqual([0, 0]);
    expect(splitByWeight(5, [0, 0])).toEqual([0, 0]);
  });
});

describe('planTiers', () => {
  it('uses the level mix when every tier is big enough', () => {
    expect(planTiers({ 1: 90, 2: 30, 3: 20 }, 10, { 1: 0.1, 2: 0.4, 3: 0.5 })).toEqual({ 1: 1, 2: 4, 3: 5 });
  });
  it('never asks a tier for more than it has, and moves the rest to the tiers the level likes', () => {
    expect(planTiers({ 1: 50, 2: 50, 3: 2 }, 10, { 1: 0, 2: 0.3, 3: 0.7 })).toEqual({ 1: 0, 2: 8, 3: 2 });
    expect(planTiers({ 1: 3, 2: 50, 3: 50 }, 8, { 1: 0.8, 2: 0.2, 3: 0 })).toEqual({ 1: 3, 2: 5, 3: 0 });
  });
  it('uses what there is when the whole bank is smaller than the round', () => {
    expect(planTiers({ 1: 1, 2: 1, 3: 1 }, 10, { 1: 0.1, 2: 0.4, 3: 0.5 })).toEqual({ 1: 1, 2: 1, 3: 1 });
    expect(planTiers({ 1: 0, 2: 0, 3: 0 }, 5, { 1: 1, 2: 0, 3: 0 })).toEqual({ 1: 0, 2: 0, 3: 0 });
  });
});

describe('shuffleOptions', () => {
  it('keeps every option and points correctIndex at the same answer', () => {
    for (let seed = 0; seed < 30; seed++) {
      const s = BANK[seed % BANK.length];
      const out = shuffleOptions(s, seeded(seed));
      expect(out.options.slice().sort()).toEqual(s.options.slice().sort());
      expect(out.options[out.correctIndex]).toBe(s.options[s.correctIndex]);
      expect(s.options[s.correctIndex]).toBe(BANK[seed % BANK.length].options[BANK[seed % BANK.length].correctIndex]);
    }
  });
  it('does not mutate the original and handles repeated option text', () => {
    const s: Scenario = { ...scenario(1), options: ['same', 'same', 'x', 'y'], correctIndex: 1 };
    const out = shuffleOptions(s, seeded(9));
    expect(s.options).toEqual(['same', 'same', 'x', 'y']);
    expect(out.options[out.correctIndex]).toBe('same');
  });
  it('moves the right answer around', () => {
    const spots = new Set(Array.from({ length: 40 }, (_, i) => shuffleOptions(scenario(0), seeded(i)).correctIndex));
    expect(spots.size).toBe(4);
  });
});

describe('levels', () => {
  it('have a mix, a question count and sudden death only at the top', () => {
    expect(LEVEL_NUMBERS).toEqual([1, 2, 3, 4, 5]);
    for (const n of LEVEL_NUMBERS) {
      const cfg = TOAST_LEVELS[n];
      expect(cfg.questionCount).toBeGreaterThan(0);
      expect(cfg.mix[1] + cfg.mix[2] + cfg.mix[3]).toBeCloseTo(1, 5);
    }
    expect(LEVEL_NUMBERS.filter((n) => TOAST_LEVELS[n].suddenDeath)).toEqual([4, 5]);
    expect(LEVEL_NUMBERS.filter((n) => TOAST_LEVELS[n].instantFeedback)).toEqual([1, 2]);
    expect(levelConfig(99)).toBe(TOAST_LEVELS[1]);
  });
  it('get harder: the share of tier 3 never goes down', () => {
    const shares = LEVEL_NUMBERS.map((n) => TOAST_LEVELS[n].mix[3]);
    expect(shares).toEqual(shares.slice().sort((a, b) => a - b));
  });
});

describe('buildToastRound (the real bank)', () => {
  it('has enough of every tier to build the hardest and the easiest rounds', () => {
    expect(BANK.filter((s) => tierOf(s) === 1).length).toBeGreaterThanOrEqual(60);
    expect(BANK.filter((s) => tierOf(s) === 2).length).toBeGreaterThanOrEqual(20);
    expect(BANK.filter((s) => tierOf(s) === 3).length).toBeGreaterThanOrEqual(20);
  });

  it('is exactly as long as the level says, every time (never a short round)', () => {
    for (const level of LEVEL_NUMBERS) {
      let seen: string[] = [];
      for (let round = 0; round < 25; round++) {
        const out = buildToastRound(BANK, level, seen, seeded(round * 7 + level));
        expect(out.scenarios).toHaveLength(TOAST_LEVELS[level].questionCount);
        expect(new Set(out.scenarios.map((s) => s.id)).size).toBe(out.scenarios.length);
        seen = out.seen;
      }
    }
  });

  it('takes the tier mix the level asks for and orders the questions easiest first', () => {
    const expected: Record<number, number[]> = { 1: [4, 1, 0], 2: [4, 3, 0], 3: [2, 4, 2], 4: [1, 4, 5], 5: [0, 3, 7] };
    for (const level of LEVEL_NUMBERS) {
      const out = buildToastRound(BANK, level, [], seeded(level));
      expect(tierCounts(out.scenarios)).toEqual(expected[level]);
      const tiers = out.scenarios.map(tierOf);
      expect(tiers).toEqual(tiers.slice().sort());
    }
  });

  it('keeps every right answer intact after shuffling the options', () => {
    const original = new Map(BANK.map((s) => [s.id, s.options[s.correctIndex]]));
    for (const level of LEVEL_NUMBERS) {
      for (const s of buildToastRound(BANK, level, [], seeded(level + 40)).scenarios) {
        expect(s.options).toHaveLength(4);
        expect(s.options[s.correctIndex]).toBe(original.get(s.id));
      }
    }
  });

  it('never repeats a scenario until a tier has been used up, then reshuffles and says so', () => {
    // Level 5 takes 3 + 7 per round; tier 3 has the fewest scenarios so it runs out first.
    const tier3 = BANK.filter((s) => tierOf(s) === 3).length;
    const cleanRounds = Math.floor(tier3 / 7);
    let seen: string[] = [];
    const shown = new Set<number>();
    for (let round = 0; round < cleanRounds; round++) {
      const out = buildToastRound(BANK, 5, seen, seeded(round));
      expect(out.fresh).toBe(false);
      for (const s of out.scenarios) {
        expect(shown.has(s.id)).toBe(false);
        shown.add(s.id);
      }
      seen = out.seen;
    }
    const next = buildToastRound(BANK, 5, seen, seeded(99));
    expect(next.fresh).toBe(true);
    expect(next.scenarios).toHaveLength(10);
    // The scenarios nobody had seen yet are all in this round before anything is repeated.
    const unseen3 = BANK.filter((s) => tierOf(s) === 3 && !shown.has(s.id)).map((s) => s.id);
    for (const id of unseen3) expect(next.scenarios.map((s) => s.id)).toContain(id);
  });

  it('two rounds in a row of the same level share nothing while the pool allows it', () => {
    let seen: string[] = [];
    let previous = new Set<number>();
    for (let round = 0; round < 3; round++) {
      const out = buildToastRound(BANK, 3, seen, seeded(round + 5));
      expect(out.scenarios.some((s) => previous.has(s.id))).toBe(false);
      previous = new Set(out.scenarios.map((s) => s.id));
      seen = out.seen;
    }
  });

  it('works with a tiny bank and an empty one', () => {
    const tiny = [scenario(1, 1), scenario(2, 2), scenario(3, 3)];
    const out = buildToastRound(tiny, 5, [], seeded(1));
    expect(out.scenarios.map((s) => s.id).sort()).toEqual([1, 2, 3]);
    expect(buildToastRound([], 1, [], seeded(1)).scenarios).toEqual([]);
  });
});

describe('scoring', () => {
  it('gives a bonus point on every third correct answer in a row', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 9].map(streakBonus)).toEqual([0, 0, 1, 0, 0, 1, 0, 1]);
  });
  it('never lets the percentage go past 100, and handles an empty round', () => {
    expect(toastPercentage(5, 5)).toBe(100);
    expect(toastPercentage(7, 5)).toBe(100);
    expect(toastPercentage(3, 4)).toBe(75);
    expect(toastPercentage(0, 0)).toBe(0);
    expect(toastPercentage(-2, 5)).toBe(0);
  });
  it('rates a perfect run as perfect (a streak bonus cannot break that)', () => {
    expect(rateToast(5, 5, false).title).toBe('Perfect run');
    expect(rateToast(4, 5, false).title).toBe('Smooth');
    expect(rateToast(3, 5, false).title).toBe('Solid');
    expect(rateToast(1, 5, false).title).toBe('Still learning');
    expect(rateToast(2, 10, true).title).toBe('Sudden death');
  });
  it('celebrates only finished rounds at 60 percent or better', () => {
    expect(isGoodToast(3, 5, false)).toBe(true);
    expect(isGoodToast(2, 5, false)).toBe(false);
    expect(isGoodToast(9, 10, true)).toBe(false);
  });
});
