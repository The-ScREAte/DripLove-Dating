import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const reload = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/utils/storeProducts', () => ({ reloadStoreProducts: reload }));
vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>();
  return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: () => true, getPlatform: () => 'ios' } };
});
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: vi.fn() }, from: vi.fn() } }));

import { reloadPlanOffers } from '../usePlanOffers';

const product = (id: string, price: string) => ({ id, canPurchase: true, pricing: { price, priceMicros: 1_000_000, currency: 'USD' } });
const setStore = (products: Record<string, unknown>) => {
  (globalThis as unknown as { window: unknown }).window = { location: { search: '' }, CdvPurchase: { store: { get: (id: string) => products[id] } } };
};

describe('"Try again" on the plan prices', () => {
  beforeEach(() => reload.mockClear());
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it('asks the store to reload (past its 10-minute throttle) BEFORE it reads the prices', async () => {
    let readAfterReload = false;
    reload.mockImplementationOnce(async () => {
      setStore({ 'com.driplove.dating.premium.monthlysub3': product('com.driplove.dating.premium.monthlysub3', '$34.99') });
      readAfterReload = true;
    });
    setStore({});
    const next = await reloadPlanOffers();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(readAfterReload).toBe(true);
    expect(next?.byPeriod.month.offers.gold?.price).toBe('$34.99');
  });

  it('returns null while the store still sells nothing', async () => {
    setStore({});
    expect(await reloadPlanOffers()).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
