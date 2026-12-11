import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ query: vi.fn(), status: vi.fn(), row: vi.fn(), apply: vi.fn(), publish: vi.fn(), cache: vi.fn(), userId: 'buyer' }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  from: () => { const q: Record<string, unknown> = {}; for (const key of ['select', 'eq', 'order', 'limit']) q[key] = () => q; q.maybeSingle = h.query; return q; },
  auth: { getSession: async () => ({ data: { session: { user: { id: h.userId } } } }) },
} }));
vi.mock('@/utils/launchPrefetch', () => ({ fetchSubscriptionStatus: h.status, fetchLatestSubscriptionRow: h.row }));
vi.mock('@/hooks/useGoldMember', () => ({ applyConfirmedMemberTier: h.apply }));
vi.mock('@/utils/subscriptionUpdates', () => ({ publishSubscriptionUpdate: h.publish }));
vi.mock('@/utils/premiumStatusCache', () => ({ writeCachedPremiumStatus: h.cache }));
import { syncAppToNewPlan, waitForPremiumActivation } from '../premiumActivation';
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
