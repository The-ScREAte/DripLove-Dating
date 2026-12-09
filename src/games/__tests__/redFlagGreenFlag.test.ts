import { describe, expect, it } from 'vitest';
import { seeded } from '../random';
import {
  FLAG_LEVELS, FLAG_LEVEL_NUMBERS, FLAG_TIERS, SCENARIOS, buildFlagRound, flagLevel, flagPercentage, isGoodFlags,
  rateFlags, tierOfFlag, type FlagScenario, type FlagTier,
} from '../redFlagGreenFlag';

const tiersOf = (round: FlagScenario[]) => round.map(tierOfFlag);
const reds = (round: FlagScenario[]) => round.filter((s) => s.isRedFlag).length;

describe('the scenario bank', () => {
  it('gives every scenario a tier and keeps the three tiers well stocked', () => {
    for (const s of SCENARIOS) expect(FLAG_TIERS).toContain(tierOfFlag(s));
    for (const t of FLAG_TIERS) {
      const inTier = SCENARIOS.filter((s) => tierOfFlag(s) === t);
      expect(inTier.length).toBeGreaterThanOrEqual(30);
      expect(inTier.some((s) => s.isRedFlag)).toBe(true);
      expect(inTier.some((s) => !s.isRedFlag)).toBe(true);
      // both colours are well stocked in every tier, or a round could not be balanced
      expect(inTier.filter((s) => s.isRedFlag).length).toBeGreaterThanOrEqual(12);
      expect(inTier.filter((s) => !s.isRedFlag).length).toBeGreaterThanOrEqual(12);
    }
  });
  it('is close to an even split between red and green flags', () => {
    const red = reds(SCENARIOS);
    expect(Math.abs(red - (SCENARIOS.length - red))).toBeLessThanOrEqual(Math.ceil(SCENARIOS.length * 0.1));
  });
  it('has no contradictory pair about preferring to meet in person (the original 43 and 70)', () => {
    const a = SCENARIOS.find((s) => s.id === 43)!;
    const b = SCENARIOS.find((s) => s.id === 70)!;
    expect(a.isRedFlag).toBe(true);
    expect(b.isRedFlag).toBe(false);
    expect(a.content).not.toMatch(/prefer to meet in person/i);
  });
});

describe('levels', () => {
  it('get harder: the share of tier 3 never goes down, and the counts grow', () => {
    const t3 = FLAG_LEVEL_NUMBERS.map((n) => FLAG_LEVELS[n].mix[3]);
    expect(t3).toEqual(t3.slice().sort((a, b) => a - b));
    const counts = FLAG_LEVEL_NUMBERS.map((n) => FLAG_LEVELS[n].scenarios);
    expect(counts).toEqual(counts.slice().sort((a, b) => a - b));
    for (const n of FLAG_LEVEL_NUMBERS) {
      const m = FLAG_LEVELS[n].mix;
      expect(m[1] + m[2] + m[3]).toBeCloseTo(1, 5);
    }
    expect(flagLevel(77)).toBe(FLAG_LEVELS[1]);
  });
});

describe('buildFlagRound', () => {
  it('is exactly as long as the level says, with no repeats inside a round', () => {
    for (const level of FLAG_LEVEL_NUMBERS) {
      let seen: string[] = [];
      for (let round = 0; round < 20; round++) {
        const out = buildFlagRound(level, seen, seeded(round * 3 + level));
        expect(out.scenarios).toHaveLength(FLAG_LEVELS[level].scenarios);
        expect(new Set(out.scenarios.map((s) => s.id)).size).toBe(out.scenarios.length);
        seen = out.seen;
      }
    }
  });

  it('takes the tier mix the level asks for, easiest first', () => {
    const expected: Record<number, number[]> = { 1: [4, 1, 0], 2: [4, 3, 0], 3: [3, 5, 2], 4: [1, 5, 6], 5: [0, 5, 10] };
    for (const level of FLAG_LEVEL_NUMBERS) {
      const out = buildFlagRound(level, [], seeded(level)).scenarios;
      expect(FLAG_TIERS.map((t: FlagTier) => out.filter((s) => tierOfFlag(s) === t).length)).toEqual(expected[level]);
      const tiers = tiersOf(out);
      expect(tiers).toEqual(tiers.slice().sort());
    }
  });

  it('splits every round evenly between red and green flags (never more than one apart)', () => {
    for (const level of FLAG_LEVEL_NUMBERS) {
      for (let seed = 0; seed < 30; seed++) {
        const out = buildFlagRound(level, [], seeded(seed + level * 100)).scenarios;
        expect(Math.abs(reds(out) - (out.length - reds(out))), `level ${level} seed ${seed}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('mixes the three kinds of scenario in a bigger round', () => {
    const out = buildFlagRound(5, [], seeded(2)).scenarios;
    expect(new Set(out.map((s) => s.type)).size).toBe(3);
  });

  it('never repeats a scenario until a group has been used up, then reshuffles and says so', () => {
    let seen: string[] = [];
    const shown = new Set<number>();
    let freshAt = -1;
    for (let round = 0; round < 12; round++) {
      const out = buildFlagRound(5, seen, seeded(round + 50));
      if (out.fresh && freshAt < 0) freshAt = round;
      if (freshAt < 0) {
        for (const s of out.scenarios) {
          expect(shown.has(s.id)).toBe(false);
          shown.add(s.id);
        }
      }
      seen = out.seen;
    }
    expect(freshAt).toBeGreaterThan(0);
  });

  it('two rounds in a row of the same level share nothing while the bank allows it', () => {
    let seen: string[] = [];
    let previous = new Set<number>();
    for (let round = 0; round < 3; round++) {
      const out = buildFlagRound(3, seen, seeded(round + 9));
      expect(out.scenarios.some((s) => previous.has(s.id))).toBe(false);
      previous = new Set(out.scenarios.map((s) => s.id));
      seen = out.seen;
    }
  });

  it('copes with a tiny or one-sided bank', () => {
    const tiny: FlagScenario[] = [
      { id: 1, type: 'text', content: 'a', isRedFlag: true, explanation: '🚩 x', tier: 1 },
      { id: 2, type: 'text', content: 'b', isRedFlag: true, explanation: '🚩 y', tier: 2 },
      { id: 3, type: 'text', content: 'c', isRedFlag: false, explanation: '💚 z', tier: 3 },
    ];
    const out = buildFlagRound(5, [], seeded(1), tiny);
    expect(out.scenarios.map((s) => s.id).sort()).toEqual([1, 2, 3]);
    expect(buildFlagRound(1, [], seeded(1), []).scenarios).toEqual([]);
    const oneSided = Array.from({ length: 30 }, (_, i): FlagScenario => ({ id: i, type: 'text', content: 'a', isRedFlag: true, explanation: '🚩', tier: 2 }));
    expect(buildFlagRound(3, [], seeded(1), oneSided).scenarios).toHaveLength(10);
  });
});

describe('rating', () => {
  it('rates by share correct', () => {
    expect(rateFlags(9, 10).title).toBe('Dating guru');
    expect(rateFlags(8, 10).title).toBe('Sharp observer');
    expect(rateFlags(6, 10).title).toBe('Learning fast');
    expect(rateFlags(2, 10).title).toBe('Student mode');
    expect(rateFlags(0, 0).title).toBe('Student mode');
  });
  it('gives percentages in range and celebrates 60 percent or better', () => {
    expect(flagPercentage(3, 4)).toBe(75);
    expect(flagPercentage(0, 0)).toBe(0);
    expect(flagPercentage(9, 4)).toBe(100);
    expect(isGoodFlags(3, 5)).toBe(true);
    expect(isGoodFlags(2, 5)).toBe(false);
  });
});
