import { describe, expect, it } from 'vitest';
import {
  NO_STREAK_REWARD,
  STREAK_REWARD_BOOSTS,
  STREAK_REWARD_MILESTONES,
  daysToNextReward,
  nextRewardMilestone,
  parseStreakReward,
} from '../streakRewards';

describe('streak reward milestones', () => {
  it('pays on day 3, 7 and 30: 1, 1 and 3 Boosts', () => {
    expect([...STREAK_REWARD_MILESTONES]).toEqual([3, 7, 30]);
    expect(STREAK_REWARD_BOOSTS).toEqual({ 3: 1, 7: 1, 30: 3 });
  });

  it('nextRewardMilestone is the next reward day after today', () => {
    expect([0, 1, 2].map(nextRewardMilestone)).toEqual([3, 3, 3]);
    expect([3, 4, 6].map(nextRewardMilestone)).toEqual([7, 7, 7]);
    expect([7, 8, 29].map(nextRewardMilestone)).toEqual([30, 30, 30]);
  });

  it('nothing is left to earn from day 30 on', () => {
    expect([30, 31, 400].map(nextRewardMilestone)).toEqual([null, null, null]);
    expect(daysToNextReward(30)).toBeNull();
  });

  it('never throws on nonsense input', () => {
    expect(nextRewardMilestone(Number.NaN)).toBe(3);
    expect(nextRewardMilestone(-5)).toBe(3);
    expect(nextRewardMilestone(2.9)).toBe(3);
  });

  it('daysToNextReward says how far the next reward is and what it is worth', () => {
    expect(daysToNextReward(1)).toEqual({ milestone: 3, days: 2, boosts: 1 });
    expect(daysToNextReward(2)).toEqual({ milestone: 3, days: 1, boosts: 1 });
    expect(daysToNextReward(3)).toEqual({ milestone: 7, days: 4, boosts: 1 });
    expect(daysToNextReward(6)).toEqual({ milestone: 7, days: 1, boosts: 1 });
    expect(daysToNextReward(7)).toEqual({ milestone: 30, days: 23, boosts: 3 });
    expect(daysToNextReward(29)).toEqual({ milestone: 30, days: 1, boosts: 3 });
  });
});

describe('parseStreakReward (the server answer of take_streak_reward)', () => {
  it('reads a reward to announce, the saved-up Boosts and eligibility', () => {
    const s = parseStreakReward({ rewards: [{ milestone: 3, credits: 1, granted_at: '2026-12-11T10:00:00Z' }], credits_available: 1, eligible: true });
    expect(s).toEqual({ reward: { milestone: 3, boosts: 1 }, available: 1, eligible: true });
  });

  it('day 30 is three Boosts', () => {
    expect(parseStreakReward({ rewards: [{ milestone: 30, credits: 3 }], credits_available: 5, eligible: true })).toEqual({
      reward: { milestone: 30, boosts: 3 },
      available: 5,
      eligible: true,
    });
  });

  it('several rewards at once add up and the highest day names the card', () => {
    expect(parseStreakReward({ rewards: [{ milestone: 3, credits: 1 }, { milestone: 7, credits: 1 }], credits_available: 2, eligible: true }).reward).toEqual({ milestone: 7, boosts: 2 });
  });

  it('nothing to announce: no reward, but the rest still comes through', () => {
    expect(parseStreakReward({ rewards: [], credits_available: 2, eligible: true })).toEqual({ reward: null, available: 2, eligible: true });
  });

  it('a Silver / Gold member is not eligible', () => {
    expect(parseStreakReward({ rewards: [], credits_available: 0, eligible: false }).eligible).toBe(false);
  });

  it('accepts the row as an array (some clients wrap a single json value)', () => {
    expect(parseStreakReward([{ rewards: [{ milestone: 7, credits: 1 }], credits_available: 1, eligible: true }]).reward).toEqual({ milestone: 7, boosts: 1 });
  });

  it('anything unexpected is "no reward" and never throws', () => {
    for (const bad of [null, undefined, 'x', 12, [], {}, { rewards: 'no' }, { rewards: [null, { milestone: 'a' }, { milestone: 3, credits: 0 }] }]) {
      expect(() => parseStreakReward(bad)).not.toThrow();
      expect(parseStreakReward(bad).reward).toBeNull();
    }
    expect(parseStreakReward(null)).toEqual(NO_STREAK_REWARD);
    expect(parseStreakReward({ eligible: 'true' }).eligible).toBe(false); // only a real true counts
  });
});
