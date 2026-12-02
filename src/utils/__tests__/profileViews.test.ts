import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }));

describe('recordProfileView', () => {
  beforeEach(() => {
    vi.resetModules();
    rpc.mockReset();
    rpc.mockResolvedValue({ error: null });
  });

  it('asks the server once per profile, with the source', async () => {
    const { recordProfileView } = await import('../profileViews');
    recordProfileView('user-a', 'dripcheck');
    recordProfileView('user-a', 'circle');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('record_profile_view', { p_viewed_id: 'user-a', p_source: 'dripcheck' });
  });

  it('treats different profiles separately and ignores empty ids', async () => {
    const { recordProfileView } = await import('../profileViews');
    recordProfileView('user-a', 'liked');
    recordProfileView('user-b', 'liked');
    recordProfileView(null, 'liked');
    recordProfileView('', 'liked');
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('tries again later when the server call failed, and never throws', async () => {
    rpc.mockResolvedValueOnce({ error: { message: 'offline' } });
    const { recordProfileView } = await import('../profileViews');
    expect(() => recordProfileView('user-a', 'chat')).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    recordProfileView('user-a', 'chat');
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
