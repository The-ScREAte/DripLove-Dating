import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock('@/rating/ratingMoments', () => ({ recordRatingMoment: vi.fn() }));
const takeStreakReward = vi.fn();
vi.mock('@/services/streakRewards', () => ({ takeStreakReward: () => takeStreakReward() }));

import { loadDailyStreak } from '../useDailyStreak';

const row = (over: Record<string, unknown> = {}) => ({ data: [{ current_streak: 3, longest_streak: 3, is_new_day: true, ...over }], error: null });

beforeEach(() => {
  rpc.mockReset();
  takeStreakReward.mockReset();
});

describe('loadDailyStreak', () => {
  it('records the login for this member and, on a new day, brings back the reward to announce', async () => {
    rpc.mockResolvedValue(row());
    takeStreakReward.mockResolvedValue({ reward: { milestone: 3, boosts: 1 }, available: 1, eligible: true });
    const r = await loadDailyStreak('u1');
    expect(rpc).toHaveBeenCalledWith('record_daily_login', { p_user_id: 'u1' });
    expect(r).toEqual({ currentStreak: 3, longestStreak: 3, isNewDay: true, reward: { milestone: 3, boosts: 1 }, rewardEligible: true });
  });

  it('is_new_day false (a second call the same day): no reward lookup at all', async () => {
    rpc.mockResolvedValue(row({ is_new_day: false }));
    const r = await loadDailyStreak('u1');
    expect(takeStreakReward).not.toHaveBeenCalled();
    expect(r).toMatchObject({ isNewDay: false, reward: null, rewardEligible: false });
  });

  it('a new day with nothing to announce (day 2): eligible members still know rewards apply', async () => {
    rpc.mockResolvedValue(row({ current_streak: 2 }));
    takeStreakReward.mockResolvedValue({ reward: null, available: 0, eligible: true });
    expect(await loadDailyStreak('u1')).toMatchObject({ currentStreak: 2, reward: null, rewardEligible: true });
  });

  it('DEGRADES: the reward lookup missing (old database) leaves a normal streak card', async () => {
    rpc.mockResolvedValue(row());
    takeStreakReward.mockResolvedValue({ reward: null, available: 0, eligible: false });
    expect(await loadDailyStreak('u1')).toEqual({ currentStreak: 3, longestStreak: 3, isNewDay: true, reward: null, rewardEligible: false });
  });

  it('a login that could not be recorded is null (and never asks for a reward)', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'x' } });
    expect(await loadDailyStreak('u1')).toBeNull();
    rpc.mockResolvedValue({ data: [], error: null });
    expect(await loadDailyStreak('u1')).toBeNull();
    expect(takeStreakReward).not.toHaveBeenCalled();
  });
});
