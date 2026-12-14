import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import { discoverSwipeRpc, resetDiscoverSwipeState, swipeMetaArgs } from '../discoverSwipe';

beforeEach(() => {
  resetDiscoverSwipeState();
  rpc.mockReset();
});

describe('discover swipe wrapper', () => {
  it('keeps the plain two-argument call when the card has no deck facts', async () => {
    rpc.mockResolvedValue({ data: { current_usage: 3 }, error: null });
    const r = await discoverSwipeRpc('like', 'p1');
    expect(rpc).toHaveBeenCalledWith('discover_swipe', { kind_param: 'like', target_param: 'p1' });
    expect(r.usage).toBe(3);
    await discoverSwipeRpc('pass', 'p2', {});
    expect(rpc).toHaveBeenLastCalledWith('discover_swipe', { kind_param: 'pass', target_param: 'p2' });
  });

  it('passes slot / position / chance / deck when the card came from the server deck', async () => {
    rpc.mockResolvedValue({ data: { current_usage: 1 }, error: null });
    await discoverSwipeRpc('like', 'p1', { slot: 'boost', position: 11, chance: 0.25, deckId: 'd-1' });
    expect(rpc).toHaveBeenCalledWith('discover_swipe', {
      kind_param: 'like', target_param: 'p1', p_slot: 'boost', p_position: 11, p_chance: 0.25, p_deck_id: 'd-1',
    });
  });

  it('leaves out what is not known', () => {
    expect(swipeMetaArgs({ slot: 'best_fit', position: null, chance: undefined, deckId: null })).toEqual({ p_slot: 'best_fit' });
    expect(swipeMetaArgs(undefined)).toEqual({});
    expect(swipeMetaArgs({ position: 3.6 })).toEqual({ p_position: 4 });
  });

  it('when the extended function is not deployed yet the swipe is retried plainly (and remembered), never lost', async () => {
    rpc
      .mockResolvedValueOnce({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.discover_swipe(kind_param, p_slot) in the schema cache' } })
      .mockResolvedValueOnce({ data: { current_usage: 5 }, error: null });
    const r = await discoverSwipeRpc('like', 'p1', { slot: 'boost', position: 3 });
    expect(r.available).toBe(true);
    expect(r.usage).toBe(5);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenLastCalledWith('discover_swipe', { kind_param: 'like', target_param: 'p1' });
    rpc.mockResolvedValue({ data: {}, error: null });
    await discoverSwipeRpc('pass', 'p2', { slot: 'best_fit' });
    expect(rpc).toHaveBeenLastCalledWith('discover_swipe', { kind_param: 'pass', target_param: 'p2' });
  });

  it('a function that is missing altogether still falls back to the two-call path', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    expect((await discoverSwipeRpc('like', 'p1', { slot: 'x' })).available).toBe(false);
    expect((await discoverSwipeRpc('like', 'p2')).available).toBe(false);
  });
});

describe('like path with deck facts', () => {
  const meta = { slot: 'fair_share', position: 8, chance: 0.31, deckId: 'd-9' };

  it('a like goes out ONCE through discover_swipe with slot / position / chance / deck', async () => {
    rpc.mockResolvedValue({ data: { match: false, current_usage: 4 }, error: null });
    const r = await discoverSwipeRpc('like', 'liked-1', meta);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('discover_swipe', {
      kind_param: 'like', target_param: 'liked-1', p_slot: 'fair_share', p_position: 8, p_chance: 0.31, p_deck_id: 'd-9',
    });
    expect(r.error).toBeUndefined();
  });

  it('if the server refuses the swipe WITH the extras, it is sent plain at once (not left to the slow fallback)', async () => {
    rpc
      .mockResolvedValueOnce({ data: null, error: { code: '22P02', message: 'invalid input syntax' } })
      .mockResolvedValueOnce({ data: { current_usage: 2 }, error: null });
    const r = await discoverSwipeRpc('like', 'liked-1', meta);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenLastCalledWith('discover_swipe', { kind_param: 'like', target_param: 'liked-1' });
    expect(r.error).toBeUndefined();
    expect(r.usage).toBe(2);
  });

  it('a network failure (no database code) is never sent twice', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '', message: 'Failed to fetch' } });
    const r = await discoverSwipeRpc('like', 'liked-1', meta);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(r.error).toBeTruthy();
  });

  it('a refused daily limit is not retried', async () => {
    rpc.mockResolvedValue({ data: { limit_reached: true, current_usage: 29 }, error: null });
    const r = await discoverSwipeRpc('like', 'liked-1', meta);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(r.limitReached).toBe(true);
  });

  it('after 3 server refusals in a row the extras are dropped for the session', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '22P02', message: 'bad' } });
    for (let i = 0; i < 3; i += 1) await discoverSwipeRpc('like', `l${i}`, meta);
    rpc.mockClear();
    rpc.mockResolvedValue({ data: {}, error: null });
    await discoverSwipeRpc('like', 'l9', meta);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('discover_swipe', { kind_param: 'like', target_param: 'l9' });
  });
});
