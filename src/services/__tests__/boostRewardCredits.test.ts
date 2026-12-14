import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import { activateBoost, getBoostStatus, loadBoost, resetBoostState } from '../boost';

beforeEach(() => {
  resetBoostState();
  rpc.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

const used = (extra: Record<string, unknown> = {}) => ({
  active: false, is_premium: false, duration_minutes: 30, can_activate: false,
  next_free_at: new Date(Date.now() + 5 * 3600_000).toISOString(), ...extra,
});

describe('Boosts saved up from the login streak', () => {
  it('get_my_boost: reads reward_credits; an older server without the key means 0', async () => {
    rpc.mockResolvedValue({ data: used({ can_activate: true, reward_credits: 2 }), error: null });
    expect((await loadBoost(true))?.rewardCredits).toBe(2);
    resetBoostState();
    rpc.mockResolvedValue({ data: used(), error: null });
    expect((await loadBoost(true))?.rewardCredits).toBe(0);
  });

  it('nonsense credit counts are 0', async () => {
    for (const bad of [null, 'x', -3, Number.NaN]) {
      resetBoostState();
      rpc.mockResolvedValue({ data: used({ reward_credits: bad }), error: null });
      expect((await loadBoost(true))?.rewardCredits).toBe(0);
    }
  });

  it("a 'reward' boost is understood: kind reward, the daily free wait is NOT restarted, credits update from the server", async () => {
    const next = new Date(Date.now() + 5 * 3600_000).toISOString();
    rpc.mockResolvedValueOnce({ data: used({ can_activate: true, reward_credits: 2, next_free_at: next }), error: null });
    await loadBoost(true);
    const ends = new Date(Date.now() + 30 * 60_000).toISOString();
    rpc.mockResolvedValueOnce({ data: { ok: true, boost_id: 'r1', kind: 'reward', started_at: new Date().toISOString(), ends_at: ends, duration_minutes: 30, reward_credits: 1 }, error: null });
    const res = await activateBoost();
    expect(res.kind).toBe('ok');
    const s = getBoostStatus();
    expect(s?.kind).toBe('reward');
    expect(s?.active).toBe(true);
    expect(s?.nextFreeAt).toBe(new Date(next).getTime()); // the free Boost's wait is untouched
    expect(s?.rewardCredits).toBe(1);
    expect(s?.canActivate).toBe(false);
  });

  it('when the answer carries no credit count, a reward boost still uses one up locally', async () => {
    rpc.mockResolvedValueOnce({ data: used({ can_activate: true, reward_credits: 3 }), error: null });
    await loadBoost(true);
    rpc.mockResolvedValueOnce({ data: { ok: true, boost_id: 'r2', kind: 'reward', ends_at: new Date(Date.now() + 900_000).toISOString(), duration_minutes: 30 }, error: null });
    await activateBoost();
    expect(getBoostStatus()?.rewardCredits).toBe(2);
  });

  it('the free daily Boost still starts the 24-hour wait and leaves credits alone', async () => {
    rpc.mockResolvedValueOnce({ data: { active: false, is_premium: false, duration_minutes: 30, can_activate: true, next_free_at: null, reward_credits: 2 }, error: null });
    await loadBoost(true);
    rpc.mockResolvedValueOnce({ data: { ok: true, boost_id: 'f1', kind: 'free', ends_at: new Date(Date.now() + 900_000).toISOString(), duration_minutes: 30, reward_credits: 2 }, error: null });
    await activateBoost();
    const s = getBoostStatus();
    expect(s?.kind).toBe('free');
    expect(s?.nextFreeAt).not.toBeNull();
    expect(s?.rewardCredits).toBe(2);
  });

  it('free used and nothing saved: free_used with the wait, credits 0, cannot activate', async () => {
    rpc.mockResolvedValueOnce({ data: used({ can_activate: true, reward_credits: 1 }), error: null });
    await loadBoost(true);
    const next = new Date(Date.now() + 4 * 3600_000).toISOString();
    rpc.mockResolvedValueOnce({ data: { ok: false, error: 'free_used', next_free_at: next }, error: null });
    expect(await activateBoost()).toEqual({ kind: 'free_used', nextFreeAt: new Date(next).getTime() });
    expect(getBoostStatus()).toMatchObject({ canActivate: false, rewardCredits: 0 });
  });

  it('when a boost runs out, a free member with credits left can Boost again right away; without credits they wait', async () => {
    vi.useFakeTimers();
    rpc.mockResolvedValueOnce({ data: used({ can_activate: true, reward_credits: 2 }), error: null });
    await loadBoost(true);
    rpc.mockResolvedValueOnce({ data: { ok: true, boost_id: 'r3', kind: 'reward', ends_at: new Date(Date.now() + 60_000).toISOString(), duration_minutes: 30, reward_credits: 1 }, error: null });
    await activateBoost();
    rpc.mockResolvedValue({ data: used({ can_activate: true, reward_credits: 1 }), error: null });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(getBoostStatus()).toMatchObject({ active: false, canActivate: true, rewardCredits: 1 });

    resetBoostState();
    rpc.mockResolvedValueOnce({ data: used({ can_activate: true, reward_credits: 1 }), error: null });
    await loadBoost(true);
    rpc.mockResolvedValueOnce({ data: { ok: true, boost_id: 'r4', kind: 'reward', ends_at: new Date(Date.now() + 60_000).toISOString(), duration_minutes: 30, reward_credits: 0 }, error: null });
    await activateBoost();
    rpc.mockResolvedValue({ data: used({ can_activate: false, reward_credits: 0 }), error: null });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(getBoostStatus()).toMatchObject({ active: false, canActivate: false, rewardCredits: 0 });
  });
});
