import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import {
  activateBoost,
  checkBoostResult,
  getBoostBestTimes,
  getBoostResult,
  getBoostResultCard,
  getBoostStatus,
  isBoostQueued,
  loadBoost,
  mapBestTimes,
  mapBoostResult,
  onBoostResult,
  queuedMinutesLeft,
  resetBoostState,
  setBoostUser,
} from '../boost';

const iso = (ms: number) => new Date(ms).toISOString();
const mem = new Map<string, string>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-13T19:00:00Z'));
  mem.clear();
  vi.stubGlobal('window', {
    localStorage: { getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null), setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) },
  });
  rpc.mockReset();
  resetBoostState();
  setBoostUser('me');
});
afterEach(() => {
  resetBoostState();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const myBoost = (extra: Record<string, unknown> = {}) => ({
  data: { active: false, is_premium: false, duration_minutes: 30, can_activate: true, next_free_at: null, reward_credits: 0, ...extra },
  error: null,
});

describe('get_my_boost extra keys', () => {
  it('an old server (no extra keys) maps exactly as before', async () => {
    rpc.mockResolvedValueOnce(myBoost());
    const s = await loadBoost(true);
    expect(s).toEqual({ active: false, boostId: null, kind: null, endsAt: null, isPremium: false, durationMinutes: 30, canActivate: true, nextFreeAt: null, rewardCredits: 0 });
  });

  it('reads queued / starts_in_minutes / scheduled_for / overloaded', async () => {
    const at = Date.now() + 10 * 60_000;
    rpc.mockResolvedValueOnce(myBoost({ can_activate: false, queued: true, starts_in_minutes: 10, scheduled_for: iso(at), overloaded: false }));
    const s = await loadBoost(true);
    expect(s).toMatchObject({ queued: true, startsInMinutes: 10, scheduledFor: at, overloaded: false });
    expect(isBoostQueued(s)).toBe(true);
    expect(queuedMinutesLeft(s)).toBe(10);
    expect(queuedMinutesLeft(s, at - 90_000)).toBe(2);
  });
});

describe('activate_boost: queued and overloaded', () => {
  it('queued: nothing is launched, the status shows it waiting, and it is read once more', async () => {
    rpc.mockResolvedValueOnce(myBoost());
    await loadBoost(true);
    const at = Date.now() + 10 * 60_000;
    rpc.mockResolvedValueOnce({ data: { ok: true, queued: true, starts_in_minutes: 10, scheduled_for: iso(at), baseline_views: 4 }, error: null });
    rpc.mockResolvedValueOnce(myBoost()); // the quiet re-read: an older get_my_boost says nothing about the queue
    const r = await activateBoost({ launchFrom: { x: 1, y: 2, size: 3 } });
    expect(r).toMatchObject({ kind: 'queued', startsInMinutes: 10, scheduledFor: at });
    expect(getBoostStatus()).toMatchObject({ active: false, queued: true, canActivate: false });
    await vi.advanceTimersByTimeAsync(0);
    // the re-read did not wipe the queue
    expect(isBoostQueued(getBoostStatus())).toBe(true);
  });

  it('a queued Boost is read again when it is due, and turns into a running one', async () => {
    rpc.mockResolvedValueOnce(myBoost());
    await loadBoost(true);
    const at = Date.now() + 10 * 60_000;
    rpc.mockResolvedValueOnce({ data: { ok: true, queued: true, starts_in_minutes: 10, scheduled_for: iso(at) }, error: null });
    rpc.mockResolvedValueOnce(myBoost({ queued: true, can_activate: false, scheduled_for: iso(at), starts_in_minutes: 10 }));
    await activateBoost();
    await vi.advanceTimersByTimeAsync(0);
    rpc.mockResolvedValue({ data: { active: true, boost_id: 'b9', kind: 'free', ends_at: iso(at + 30 * 60_000), is_premium: false, duration_minutes: 30, can_activate: false }, error: null });
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 4_000);
    expect(getBoostStatus()).toMatchObject({ active: true, boostId: 'b9' });
    expect(isBoostQueued(getBoostStatus())).toBe(false);
  });

  it('queued retries are 30 s apart at the fastest and then stop', async () => {
    rpc.mockResolvedValueOnce(myBoost());
    await loadBoost(true);
    const at = Date.now() + 60_000;
    rpc.mockResolvedValueOnce({ data: { ok: true, queued: true, starts_in_minutes: 1, scheduled_for: iso(at) }, error: null });
    rpc.mockResolvedValue(myBoost({ queued: true, can_activate: false, scheduled_for: iso(at) }));
    await activateBoost();
    await vi.advanceTimersByTimeAsync(0);
    rpc.mockClear();
    await vi.advanceTimersByTimeAsync(60_000 + 3_000 + 29_000);
    expect(rpc.mock.calls.length).toBe(1);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(rpc.mock.calls.length).toBeLessThanOrEqual(8);
  });

  it('overloaded: a clear answer and the flag on the status', async () => {
    rpc.mockResolvedValueOnce(myBoost());
    await loadBoost(true);
    rpc.mockResolvedValueOnce({ data: { ok: false, error: 'overloaded' }, error: null });
    expect(await activateBoost()).toEqual({ kind: 'overloaded' });
    expect(getBoostStatus()?.overloaded).toBe(true);
    expect(getBoostStatus()?.active).toBe(false);
  });

  it('an ordinary start still works and is not queued', async () => {
    rpc.mockResolvedValueOnce({ data: { ok: true, boost_id: 'b1', kind: 'free', started_at: iso(Date.now()), ends_at: iso(Date.now() + 30 * 60_000), duration_minutes: 30 }, error: null });
    const r = await activateBoost();
    expect(r.kind).toBe('ok');
    expect(getBoostStatus()).toMatchObject({ active: true, durationMinutes: 30 });
    expect(getBoostStatus()?.queued).toBeUndefined();
  });
});

describe('get_boost_result', () => {
  const row = { boost_id: 'b1', seen: 142, likes: 9, multiple: 6, extended: false, returned: false, ended_at: '2026-12-13T19:30:00Z' };

  it('maps seen / likes / multiple / returned / extended', () => {
    expect(mapBoostResult(row)).toEqual({ key: 'b1', seen: 142, likes: 9, multiple: 6, extendedMinutes: null, returned: false, endedAt: Date.parse('2026-12-13T19:30:00Z') });
    expect(mapBoostResult({ ...row, extended: true })?.extendedMinutes).toBe(0);
    expect(mapBoostResult({ ...row, extended: 30 })?.extendedMinutes).toBe(30);
    expect(mapBoostResult({ ...row, extended: true, extended_minutes: 20 })?.extendedMinutes).toBe(20);
    expect(mapBoostResult({ ...row, returned: true, multiple: 1.4 })).toMatchObject({ returned: true, multiple: 1.4 });
    expect(mapBoostResult({ seen: -3, likes: 'x' as unknown as number })).toMatchObject({ seen: 0, likes: 0, multiple: null, endedAt: null });
    expect(mapBoostResult(null)).toBeNull();
  });

  it('asks with p_boost_id and treats a missing RPC as "no result"', async () => {
    rpc.mockResolvedValueOnce({ data: row, error: null });
    expect((await getBoostResult('b1'))?.seen).toBe(142);
    expect(rpc).toHaveBeenCalledWith('get_boost_result', { p_boost_id: 'b1' });
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.get_boost_result' } });
    expect(await getBoostResult('b1')).toBeNull();
  });

  it('a missing result RPC never hides the Boost button', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: '42883', message: 'function get_boost_result does not exist' } });
    await getBoostResult();
    rpc.mockResolvedValueOnce(myBoost());
    expect(await loadBoost(true)).not.toBeNull();
  });

  it('the result card fires ONCE per Boost (also across "by id" and "latest" asks)', async () => {
    const seen = vi.fn();
    const off = onBoostResult(seen);
    rpc.mockResolvedValue({ data: row, error: null });
    expect(await checkBoostResult('b1')).toBe('shown');
    expect(getBoostResultCard()).toMatchObject({ seen: 142, likes: 9 });
    expect(await checkBoostResult('b1')).toBe('none');
    expect(await checkBoostResult(null)).toBe('none');
    expect(seen).toHaveBeenCalledTimes(1);
    expect(mem.get('dl_boost_result_shown:me')).toContain('b1');
    off();
  });

  it('is remembered across a restart (localStorage), per member', async () => {
    rpc.mockResolvedValue({ data: row, error: null });
    await checkBoostResult('b1');
    resetBoostState();
    setBoostUser('me');
    expect(await checkBoostResult(null)).toBe('none');
    setBoostUser('someone-else');
    expect(await checkBoostResult(null)).toBe('shown');
  });

  it('still being decided (no ended_at) -> pending, nothing shown; the "latest" ask ignores it', async () => {
    rpc.mockResolvedValue({ data: { ...row, ended_at: null }, error: null });
    expect(await checkBoostResult('b1')).toBe('pending');
    expect(await checkBoostResult(null)).toBe('none');
    expect(getBoostResultCard()).toBeNull();
  });

  it('"latest" ignores a Boost that ended long ago', async () => {
    rpc.mockResolvedValue({ data: { ...row, ended_at: '2026-12-10T10:00:00Z' }, error: null });
    expect(await checkBoostResult(null)).toBe('none');
  });

  it('localStorage blocked: still works (may ask again, never throws)', async () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } } });
    rpc.mockResolvedValue({ data: row, error: null });
    expect(await checkBoostResult('b1')).toBe('shown');
  });
});

describe('get_boost_best_times', () => {
  it('maps quiet_now, the busiest hours (best first) and the wait', () => {
    expect(mapBestTimes({ quiet_now: true, busiest: [{ hour_local: 20, score: 0.5 }, { hour_local: 21, score: 0.9 }, { hour_local: 99, score: 1 }], starts_in_minutes: 12 })).toEqual({
      quietNow: true,
      busiest: [{ hourLocal: 21, score: 0.9 }, { hourLocal: 20, score: 0.5 }],
      startsInMinutes: 12,
    });
    expect(mapBestTimes({})).toEqual({ quietNow: false, busiest: [], startsInMinutes: null });
    expect(mapBestTimes(null)).toBeNull();
  });

  it('is cached for five minutes, and null when the RPC is missing', async () => {
    rpc.mockResolvedValue({ data: { quiet_now: false, busiest: [{ hour_local: 20, score: 1 }], starts_in_minutes: null }, error: null });
    expect((await getBoostBestTimes())?.busiest[0].hourLocal).toBe(20);
    await getBoostBestTimes();
    expect(rpc).toHaveBeenCalledTimes(1);
    resetBoostState();
    rpc.mockReset();
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    expect(await getBoostBestTimes()).toBeNull();
  });
});

describe('the local end timer waits for the server', () => {
  const runningBoost = (endsAt: number) => ({ data: { ok: true, boost_id: 'b1', kind: 'free', ends_at: iso(endsAt), duration_minutes: 30 }, error: null });

  it('an extended Boost never "ends": the server\'s later end time just moves the timer', async () => {
    const { onBoostEnded } = await import('../boost');
    const ended = vi.fn();
    const off = onBoostEnded(ended);
    const endsAt = Date.now() + 30 * 60_000;
    rpc.mockResolvedValueOnce(runningBoost(endsAt));
    await activateBoost();
    const extended = endsAt + 20 * 60_000;
    rpc.mockResolvedValue({ data: { active: true, boost_id: 'b1', kind: 'free', ends_at: iso(extended), is_premium: false, duration_minutes: 30, can_activate: false }, error: null });
    await vi.advanceTimersByTimeAsync(30 * 60_000 + 500);
    expect(ended).not.toHaveBeenCalled();
    expect(getBoostStatus()).toMatchObject({ active: true, endsAt: extended });
    // and it does end, once, at the new time
    rpc.mockResolvedValue({ data: { active: false, is_premium: false, can_activate: false }, error: null });
    await vi.advanceTimersByTimeAsync(20 * 60_000 + 500);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(getBoostStatus()?.active).toBe(false);
    off();
  });

  it('the server confirming it is over ends it (once)', async () => {
    const { onBoostEnded } = await import('../boost');
    const ended = vi.fn();
    const off = onBoostEnded(ended);
    rpc.mockResolvedValueOnce(runningBoost(Date.now() + 60_000));
    await activateBoost();
    rpc.mockResolvedValue({ data: { active: false, is_premium: false, can_activate: false }, error: null });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(ended).toHaveBeenCalledTimes(1);
    off();
  });

  it('a failed read falls back to the clock; a hung one after a few seconds', async () => {
    rpc.mockResolvedValueOnce(runningBoost(Date.now() + 60_000));
    await activateBoost();
    rpc.mockResolvedValue({ data: null, error: { code: '500', message: 'boom' } });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(getBoostStatus()?.active).toBe(false);

    resetBoostState();
    setBoostUser('me');
    rpc.mockResolvedValueOnce(runningBoost(Date.now() + 60_000));
    await activateBoost();
    rpc.mockImplementation(() => new Promise(() => undefined));
    await vi.advanceTimersByTimeAsync(61_000);
    expect(getBoostStatus()?.active).toBe(true);
    await vi.advanceTimersByTimeAsync(4_100);
    expect(getBoostStatus()?.active).toBe(false);
  });
});

describe('a read-side RPC the server lacks is asked for once per session', () => {
  it('result and best times stop re-asking after a missing answer (a new session tries again)', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.get_boost_result' } });
    await getBoostResult('b1');
    await getBoostResult('b1');
    await checkBoostResult(null);
    expect(rpc).toHaveBeenCalledTimes(1);
    rpc.mockClear();
    rpc.mockResolvedValue({ data: null, error: { code: '42883', message: 'function get_boost_best_times does not exist' } });
    await getBoostBestTimes(true);
    await getBoostBestTimes(true);
    expect(rpc).toHaveBeenCalledTimes(1);
    // other functions are unaffected, and a fresh start asks again
    rpc.mockClear();
    resetBoostState();
    rpc.mockResolvedValue({ data: null, error: null });
    await getBoostResult('b1');
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('a transient error is not remembered as missing', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '500', message: 'boom' } });
    await getBoostResult('b1');
    await getBoostResult('b1');
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
