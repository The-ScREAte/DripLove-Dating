import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  selects: [] as string[],
  row: null as Record<string, unknown> | null,
  missingColumn: false,
}));

vi.mock('@/integrations/supabase/client', () => {
  const query = () => {
    let columns = '';
    const q: Record<string, unknown> = {};
    q.select = (c: string) => { columns = c; h.selects.push(c); return q; };
    for (const m of ['eq', 'order', 'limit']) q[m] = () => q;
    q.maybeSingle = async () => (h.missingColumn && columns.includes('billing_period')
      ? { data: null, error: { message: 'column user_subscriptions.billing_period does not exist' } }
      : { data: h.row, error: null });
    return q;
  };
  return { supabase: { from: () => query(), channel: vi.fn(), removeChannel: vi.fn() } };
});

type Mod = typeof import('../useGoldMember');
const base = { plan_name: 'premium', status: 'active', expires_at: '2099-01-01T00:00:00Z', payment_method: 'apple' };

async function load(): Promise<{ mod: Mod; last: () => import('../useGoldMember').MemberTier }> {
  vi.resetModules();
  const mod = await import('../useGoldMember');
  let latest = {} as import('../useGoldMember').MemberTier;
  mod.onMemberTierChange((t) => { latest = t; });
  return { mod, last: () => latest };
}
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

beforeEach(() => { h.selects.length = 0; h.row = null; h.missingColumn = false; });

describe('member tier billing period', () => {
  it('a confirmed weekly row gives period "week" and needs no second read', async () => {
    const { mod, last } = await load();
    mod.applyConfirmedMemberTier('u1', { ...base, tier: 'gold', billing_period: 'week' });
    await flush();
    expect(last()).toMatchObject({ gold: true, period: 'week' });
    expect(h.selects).toHaveLength(0);
  });

  it('a confirmed row without a billing period is read again (the shared plan read does not select it), so a weekly member is not taken for a monthly one', async () => {
    h.row = { ...base, tier: 'silver', billing_period: 'week' };
    const { mod, last } = await load();
    mod.applyConfirmedMemberTier('u1', { ...base, tier: 'silver' });
    expect(last()).toMatchObject({ silver: true, period: 'month' }); // until the read lands
    await flush();
    expect(h.selects[0]).toContain('billing_period');
    expect(last()).toMatchObject({ silver: true, period: 'week' });
  });

  it('a row with a null billing period is monthly (no re-read)', async () => {
    const { mod, last } = await load();
    mod.applyConfirmedMemberTier('u1', { ...base, tier: 'gold', billing_period: null });
    await flush();
    expect(last().period).toBe('month');
    expect(h.selects).toHaveLength(0);
  });

  it('a database without the billing_period column: read again without it, everything is monthly, the tier still loads', async () => {
    h.missingColumn = true;
    h.row = { ...base, tier: 'gold' };
    const { mod, last } = await load();
    mod.applyConfirmedMemberTier('u1', { ...base, tier: 'gold' });
    await flush();
    await mod.refreshMemberTier();
    expect(h.selects.some((c) => c.includes('billing_period'))).toBe(true);
    expect(h.selects.some((c) => !c.includes('billing_period'))).toBe(true);
    expect(last()).toMatchObject({ loaded: true, gold: true, period: 'month' });
  });

  it('a Free member keeps a monthly default period and nothing is re-read', async () => {
    const { mod, last } = await load();
    mod.applyConfirmedMemberTier('u1', { ...base, plan_name: 'free', status: 'active', expires_at: null });
    await flush();
    expect(last()).toMatchObject({ premium: false, period: 'month' });
    expect(h.selects).toHaveLength(0);
  });
});
