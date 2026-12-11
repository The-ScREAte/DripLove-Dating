import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
const openBoostSheet = vi.fn();
const loadBoost = vi.fn(() => Promise.resolve(null));
vi.mock('@/services/boost', async (importActual) => ({
  ...(await importActual<typeof import('@/services/boost')>()),
  openBoostSheet: () => openBoostSheet(),
  loadBoost: (...a: unknown[]) => loadBoost(...(a as [])),
}));

import { getStreakRewardsEligible, openBoostFromStreak, resetStreakRewards, takeStreakReward } from '../streakRewards';

beforeEach(() => {
  resetStreakRewards();
  rpc.mockReset();
  openBoostSheet.mockClear();
  loadBoost.mockClear();
});

describe('takeStreakReward', () => {
  it('asks the server and returns the parsed reward; remembers whether rewards apply to this member', async () => {
    expect(getStreakRewardsEligible()).toBe(false); // unknown until the server answers: nothing is promised
    rpc.mockResolvedValue({ data: { rewards: [{ milestone: 7, credits: 1 }], credits_available: 3, eligible: true }, error: null });
    const s = await takeStreakReward();
    expect(rpc).toHaveBeenCalledWith('take_streak_reward');
    expect(s).toEqual({ reward: { milestone: 7, boosts: 1 }, available: 3, eligible: true });
    expect(getStreakRewardsEligible()).toBe(true);
  });

  it('a Silver / Gold answer turns the promise off again', async () => {
    rpc.mockResolvedValueOnce({ data: { rewards: [], credits_available: 0, eligible: true }, error: null });
    await takeStreakReward();
    rpc.mockResolvedValueOnce({ data: { rewards: [], credits_available: 0, eligible: false }, error: null });
    await takeStreakReward();
    expect(getStreakRewardsEligible()).toBe(false);
  });

  it('DEGRADES SILENTLY when the migration is not applied: no reward, nothing promised, and the network is not asked again', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.take_streak_reward' } });
    expect(await takeStreakReward()).toEqual({ reward: null, available: 0, eligible: false });
    expect(await takeStreakReward()).toEqual({ reward: null, available: 0, eligible: false });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(getStreakRewardsEligible()).toBe(false);
  });

  it('a network failure is "no reward" this time but is retried next time', async () => {
    rpc.mockRejectedValueOnce(new Error('network'));
    expect((await takeStreakReward()).reward).toBeNull();
    rpc.mockResolvedValueOnce({ data: { rewards: [{ milestone: 3, credits: 1 }], credits_available: 1, eligible: true }, error: null });
    expect((await takeStreakReward()).reward).toEqual({ milestone: 3, boosts: 1 });
  });

  it('an error that is not "missing" (e.g. a permission or server error) is no reward and not a permanent shut-off', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: '500', message: 'boom' } });
    expect((await takeStreakReward()).reward).toBeNull();
    rpc.mockResolvedValueOnce({ data: { rewards: [{ milestone: 3, credits: 1 }], credits_available: 1, eligible: true }, error: null });
    expect((await takeStreakReward()).reward).not.toBeNull();
  });
});

describe('openBoostFromStreak ("Use it now")', () => {
  it('refreshes the Boost state, then opens the Boost sheet', async () => {
    await openBoostFromStreak();
    expect(loadBoost).toHaveBeenCalledWith(true);
    expect(openBoostSheet).toHaveBeenCalledTimes(1);
  });

  it('still opens the sheet when the refresh fails', async () => {
    loadBoost.mockRejectedValueOnce(new Error('offline'));
    await openBoostFromStreak();
    expect(openBoostSheet).toHaveBeenCalledTimes(1);
  });
});
