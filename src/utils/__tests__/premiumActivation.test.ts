import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ query: vi.fn(), status: vi.fn(), row: vi.fn(), apply: vi.fn(), publish: vi.fn(), cache: vi.fn(), userId: 'buyer' }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  from: () => { const q: Record<string, unknown> = {}; for (const key of ['select', 'eq', 'order', 'limit']) q[key] = () => q; q.maybeSingle = h.query; return q; },
  auth: { getSession: async () => ({ data: { session: { user: { id: h.userId } } } }) },
} }));
vi.mock('@/utils/launchPrefetch', () => ({ fetchSubscriptionStatus: h.status, fetchLatestSubscriptionRow: h.row }));
vi.mock('@/hooks/useGoldMember', () => ({ applyConfirmedMemberTier: h.apply }));
vi.mock('@/utils/subscriptionUpdates', () => ({ publishSubscriptionUpdate: h.publish }));
vi.mock('@/utils/premiumStatusCache', () => ({ writeCachedPremiumStatus: h.cache }));
import { ACTIVATION_POLL_DELAYS_MS, clearExpectedPlan, readExpectedPlan, readExpectedPlanDetails, syncAppToNewPlan, waitForPremiumActivation, writeExpectedPlan } from '../premiumActivation';
const silver = { plan_name: 'premium', status: 'active', expires_at: '2099-01-01T00:00:00Z', payment_method: 'apple', tier: 'silver' };
beforeEach(() => { vi.clearAllMocks(); h.userId = 'buyer'; h.row.mockResolvedValue({ data: silver, error: null }); h.status.mockResolvedValue({ data: [{ ...silver, is_active: true }], error: null }); });
describe('confirmed purchase activation', () => {
  it('confirms an available plan immediately without a polling delay', async () => {
    h.query.mockResolvedValue({ data: silver, error: null });
    expect(await waitForPremiumActivation('buyer', 'silver')).toEqual({ activated: true, tier: 'silver' });
    expect(h.query).toHaveBeenCalledTimes(1);
  });
  it('never celebrates Silver as the purchased Gold plan after the wait expires', async () => {
    vi.useFakeTimers();
    try { h.query.mockResolvedValue({ data: silver, error: null }); const result = waitForPremiumActivation('buyer', 'gold', 1000); await vi.advanceTimersByTimeAsync(2000); expect(await result).toEqual({ activated: false, tier: 'gold' }); } finally { vi.useRealTimers(); }
  });
  it('updates mounted screens and member tier before resolving success', async () => {
    await syncAppToNewPlan('buyer', 'silver');
    expect(h.publish).toHaveBeenCalledWith({ userId: 'buyer', subscription: silver });
    expect(h.apply).toHaveBeenCalledWith('buyer', silver);
    expect(h.cache).toHaveBeenCalledWith('buyer', true);
  });
  it('cannot report all set when the access refresh fails', async () => {
    h.status.mockResolvedValue({ data: null, error: new Error('offline') });
    await expect(syncAppToNewPlan('buyer', 'silver')).rejects.toThrow('not finished');
    expect(h.publish).not.toHaveBeenCalled();
  });
  it('cannot publish a stale free plan as ready', async () => {
    h.status.mockResolvedValue({ data: [{ plan_name: 'free', status: 'active' }], error: null });
    await expect(syncAppToNewPlan('buyer')).rejects.toThrow('not finished');
    expect(h.apply).not.toHaveBeenCalled();
  });
  it('cannot unlock another signed-in account after payment', async () => {
    h.userId = 'other';
    await expect(syncAppToNewPlan('buyer')).rejects.toThrow('account');
    expect(h.publish).not.toHaveBeenCalled();
  });
  it('requires the purchased tier to be present before synchronization', async () => {
    await expect(syncAppToNewPlan('buyer', 'gold')).rejects.toThrow('not finished');
    expect(h.publish).not.toHaveBeenCalled();
  });
});

describe('expected plan memory', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it('remembers the tier and the billing period that was bought', () => {
    writeExpectedPlan('gold', 'week');
    expect(readExpectedPlanDetails()).toEqual({ plan: 'gold', period: 'week' });
    expect(readExpectedPlan()).toBe('gold');
  });
  it('an older writer without a period still gives the tier', () => {
    writeExpectedPlan('silver');
    expect(readExpectedPlanDetails()).toEqual({ plan: 'silver', period: null });
  });
  it('forgets it after ten minutes, or when cleared', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T10:00:00Z'));
    writeExpectedPlan('gold', 'month');
    vi.setSystemTime(new Date('2026-12-10T10:09:00Z'));
    expect(readExpectedPlan()).toBe('gold');
    vi.setSystemTime(new Date('2026-12-10T10:11:00Z'));
    expect(readExpectedPlan()).toBeNull();
    writeExpectedPlan('gold', 'month');
    clearExpectedPlan();
    expect(readExpectedPlanDetails()).toBeNull();
  });
  it('junk in storage is ignored', () => {
    store.set('driplove_iap_expected_plan', '{not json');
    expect(readExpectedPlanDetails()).toBeNull();
    store.set('driplove_iap_expected_plan', JSON.stringify({ plan: 'platinum', at: Date.now() }));
    expect(readExpectedPlanDetails()).toBeNull();
  });
});
describe('waiting for the purchased plan', () => {
  afterEach(() => { vi.useRealTimers(); });
  const gold = { ...silver, tier: 'gold', billing_period: 'week' };
  it('polls quickly at first, then once a second', () => {
    expect(ACTIVATION_POLL_DELAYS_MS[0]).toBeLessThanOrEqual(150);
    expect(Math.max(...ACTIVATION_POLL_DELAYS_MS)).toBeLessThanOrEqual(1000);
  });
  it('a Silver member buying Gold is not "all set" until the Gold row shows, then it is', async () => {
    vi.useFakeTimers();
    h.query.mockResolvedValueOnce({ data: silver, error: null }).mockResolvedValueOnce({ data: silver, error: null }).mockResolvedValue({ data: gold, error: null });
    const result = waitForPremiumActivation('buyer', 'gold', 20000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toEqual({ activated: true, tier: 'gold' });
    expect(h.query.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
  it('the right tier but the wrong billing period (monthly while weekly was bought) is not yet the purchase', async () => {
    vi.useFakeTimers();
    h.query.mockResolvedValue({ data: { ...gold, billing_period: 'month' }, error: null });
    const result = waitForPremiumActivation('buyer', 'gold', 1000, { period: 'week' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toEqual({ activated: false, tier: 'gold' });
  });
  it('a row without a billing period counts as monthly', async () => {
    h.query.mockResolvedValue({ data: { ...gold, billing_period: null }, error: null });
    expect(await waitForPremiumActivation('buyer', 'gold', 1000, { period: 'month' })).toEqual({ activated: true, tier: 'gold' });
  });
  it('a database without the billing_period / tier columns is read again without them, and still confirms the tier it can see', async () => {
    h.query
      .mockResolvedValueOnce({ data: null, error: new Error('column billing_period does not exist') })
      .mockResolvedValueOnce({ data: gold, error: null });
    expect(await waitForPremiumActivation('buyer', 'gold', 1000, { period: 'month' })).toEqual({ activated: true, tier: 'gold' }); // period unknown: not compared
    expect(h.query).toHaveBeenCalledTimes(2);
  });
  it('stops waiting at once when told to (the popup closed or a new run started)', async () => {
    vi.useFakeTimers();
    h.query.mockResolvedValue({ data: null, error: null });
    const controller = new AbortController();
    const result = waitForPremiumActivation('buyer', 'gold', 60000, { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({ activated: false, tier: 'gold' });
    const calls = h.query.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.query.mock.calls.length).toBe(calls);
  });
});
