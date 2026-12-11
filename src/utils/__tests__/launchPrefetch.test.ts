import { describe, it, expect, vi, beforeEach } from 'vitest';

const rpcMock = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: (...a: unknown[]) => rpcMock(...a), from: vi.fn() },
}));

import { clearSharedReads, fetchSubscriptionStatus } from '@/utils/launchPrefetch';

beforeEach(() => {
  rpcMock.mockReset();
  clearSharedReads();
});

describe('shared plan reads', () => {
  it('an old free-plan request cannot overwrite the purchase refresh', async () => {
    let resolveOld: ((result: { data: unknown; error: null }) => void) | undefined;
    rpcMock.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    const old = fetchSubscriptionStatus('u1');
    rpcMock.mockResolvedValue({ data: [{ plan_name: 'premium' }], error: null });
    await fetchSubscriptionStatus('u1', { fresh: true });
    resolveOld?.({ data: [{ plan_name: 'free' }], error: null });
    expect((await old).data).toEqual([{ plan_name: 'premium' }]);
  });
  it('callers asking at the same time share one request', async () => {
    rpcMock.mockResolvedValue({ data: [{ plan_name: 'free' }], error: null });
    const [a, b, c] = await Promise.all([fetchSubscriptionStatus('u1'), fetchSubscriptionStatus('u1'), fetchSubscriptionStatus('u1')]);
    expect(rpcMock).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it('reuses a fresh answer for a few seconds, but fresh:true always asks again', async () => {
    rpcMock.mockResolvedValue({ data: [{ plan_name: 'free' }], error: null });
    await fetchSubscriptionStatus('u1');
    await fetchSubscriptionStatus('u1');
    expect(rpcMock).toHaveBeenCalledTimes(1);
    rpcMock.mockResolvedValue({ data: [{ plan_name: 'premium' }], error: null });
    const fresh = await fetchSubscriptionStatus('u1', { fresh: true });
    expect(rpcMock).toHaveBeenCalledTimes(2);
    expect(fresh.data).toEqual([{ plan_name: 'premium' }]);
    // the fresh answer is what later callers share
    expect((await fetchSubscriptionStatus('u1')).data).toEqual([{ plan_name: 'premium' }]);
    expect(rpcMock).toHaveBeenCalledTimes(2);
  });

  it('never reuses a failed answer, and keeps accounts apart', async () => {
    rpcMock.mockResolvedValueOnce({ data: null, error: { message: 'network' } });
    expect((await fetchSubscriptionStatus('u1')).error).toBeTruthy();
    rpcMock.mockResolvedValue({ data: [{ plan_name: 'free' }], error: null });
    expect((await fetchSubscriptionStatus('u1')).error).toBeNull();
    await fetchSubscriptionStatus('u2');
    expect(rpcMock).toHaveBeenCalledTimes(3);
  });

  it('turns a thrown request into an error result (not a rejection)', async () => {
    rpcMock.mockRejectedValueOnce(new Error('offline'));
    const r = await fetchSubscriptionStatus('u1');
    expect(r.data).toBeNull();
    expect(r.error).toBeInstanceOf(Error);
  });
});
