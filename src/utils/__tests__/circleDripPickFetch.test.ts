import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
let imageRows: Array<{ user_id?: string; image_url: string; image_order?: number }> = [];
const chain: Record<string, unknown> = {};
['select', 'eq', 'neq', 'in', 'order', 'limit'].forEach((m) => { chain[m] = () => chain; });
(chain as { then: unknown }).then = (res: (v: unknown) => unknown) => Promise.resolve({ data: imageRows, error: null }).then(res);
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: (...a: unknown[]) => rpc(...a), from: () => chain },
}));

import { fetchCircleRankedV2, fetchMyDripPick, resetCircleRankedCache } from '../circlePoolFetch';

beforeEach(() => {
  rpc.mockReset();
  resetCircleRankedCache();
  imageRows = [{ user_id: 'p1', image_url: 'https://img/p1.jpg', image_order: 0 }];
});

describe('Drip Pick on its own', () => {
  it('reads get_my_drip_pick every time (never cached) and returns the open pick with its photo', async () => {
    rpc.mockResolvedValue({ data: { id: 'dp', expires_at: '2099-01-01T00:00:00Z', state: 'open', profile: { id: 'p1', first_name: 'Flora' } }, error: null });
    const a = await fetchMyDripPick();
    const b = await fetchMyDripPick();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith('get_my_drip_pick');
    expect(a?.pick.id).toBe('p1');
    expect(a?.pick.firstImage).toBe('https://img/p1.jpg');
    expect(b?.expiresAt).toBe('2099-01-01T00:00:00Z');
  });

  it('a pick that appears after an earlier empty answer shows on the next open', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await fetchMyDripPick()).toBeNull();
    rpc.mockResolvedValueOnce({ data: { id: 'dp', state: 'open', profile: { id: 'p1' } }, error: null });
    expect((await fetchMyDripPick())?.pick.id).toBe('p1');
  });

  it('no open pick, an error or no photo gives null', async () => {
    rpc.mockResolvedValueOnce({ data: { id: 'dp', state: 'expired', profile: { id: 'p1' } }, error: null });
    expect(await fetchMyDripPick()).toBeNull();
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'x' } });
    expect(await fetchMyDripPick()).toBeNull();
    rpc.mockResolvedValueOnce({ data: { id: 'dp', state: 'open', profile: { id: 'p1' } }, error: null });
    imageRows = [];
    expect(await fetchMyDripPick()).toBeNull();
  });
});

describe('ranked answer cache', () => {
  const ranked = (withPick: boolean) => ({
    data: {
      drip_pick: withPick ? { expires_at: '2099-01-01T00:00:00Z', profile: { id: 'p1' } } : null,
      candidates: [{ profile_id: 'p1', slot: 'best_fit', rank: 1, profile: { id: 'p1' } }],
    },
    error: null,
  });

  it('shares one call while it is fresh, but an answer WITHOUT a pick is not kept for a minute', async () => {
    vi.useFakeTimers();
    rpc.mockResolvedValue(ranked(false));
    await fetchCircleRankedV2('me');
    await fetchCircleRankedV2('me');
    expect(rpc).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 6000);
    rpc.mockResolvedValue(ranked(true));
    const again = await fetchCircleRankedV2('me');
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(again?.dripPick?.id).toBe('p1');
    vi.useRealTimers();
  });
});
