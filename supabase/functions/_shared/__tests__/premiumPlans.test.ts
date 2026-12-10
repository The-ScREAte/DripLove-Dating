import { afterEach, describe, expect, it } from 'vitest';

// the helper reads a Deno env setting; give the test runner a tiny stand-in
const setEnv = (value?: string) => {
  (globalThis as unknown as { Deno: unknown }).Deno = { env: { get: () => value } };
};

afterEach(() => {
  delete (globalThis as unknown as { Deno?: unknown }).Deno;
});

const APPLE = {
  silverMonth: 'com.driplove.dating.premium.monthlysub2',
  silverWeek: 'com.driplove.dating.premium.silverweekly',
  goldMonth: 'com.driplove.dating.premium.monthlysub3',
  goldWeek: 'com.driplove.dating.premium.goldweekly',
};
const GOOGLE = {
  silverMonth: 'premium_monthly',
  silverWeek: 'premium_silver_weekly',
  goldMonth: 'premium_gold',
  goldWeek: 'premium_gold_weekly',
};

describe('tierForProduct / periodForProduct', () => {
  it.each([
    ['silverMonth', 'silver', 'month'],
    ['silverWeek', 'silver', 'week'],
    ['goldMonth', 'gold', 'month'],
    ['goldWeek', 'gold', 'week'],
  ] as const)('%s on both stores is %s / %s', async (key, tier, period) => {
    const { tierForProduct, periodForProduct } = await import('../premium-plans');
    for (const id of [APPLE[key], GOOGLE[key]]) {
      expect(tierForProduct(id)).toBe(tier);
      expect(periodForProduct(id)).toBe(period);
    }
  });

  it('keeps the legacy Silver aliases and composite ids working, and defaults to Silver month', async () => {
    const { tierForProduct, periodForProduct } = await import('../premium-plans');
    for (const id of ['monthly', 'com.driplove.dating.premium.monthly', 'premium_monthly:monthly']) {
      expect(tierForProduct(id)).toBe('silver');
      expect(periodForProduct(id)).toBe('month');
    }
    expect(tierForProduct('premium_gold:gold-monthly')).toBe('gold');
    expect(periodForProduct('premium_gold_weekly:weekly')).toBe('week');
    expect(tierForProduct(undefined)).toBe('silver');
    expect(periodForProduct(undefined)).toBe('month');
    expect(periodForProduct('something_unknown')).toBe('month');
  });

  it('whitelists all eight store ids plus the legacy aliases', async () => {
    const { APPLE_PRODUCT_IDS, GOOGLE_SUBSCRIPTION_IDS, GOLD_PRODUCT_IDS, isKnownProduct } = await import('../premium-plans');
    expect([...APPLE_PRODUCT_IDS].sort()).toEqual(Object.values(APPLE).sort());
    for (const id of Object.values(GOOGLE)) expect(GOOGLE_SUBSCRIPTION_IDS).toContain(id);
    expect(GOOGLE_SUBSCRIPTION_IDS).toContain('monthly');
    expect(GOLD_PRODUCT_IDS).toContain(APPLE.goldWeek);
    expect(GOLD_PRODUCT_IDS).toContain(GOOGLE.goldWeek);
    expect(isKnownProduct('premium_monthly:monthly')).toBe(true);
    expect(isKnownProduct('com.driplove.dating.premium.monthly')).toBe(true);
    expect(isKnownProduct('nope')).toBe(false);
  });
});

describe('usdPriceForProduct / amountForProduct', () => {
  it('knows the four USD prices', async () => {
    setEnv();
    const { usdPriceForProduct } = await import('../premium-plans');
    expect(usdPriceForProduct(GOOGLE.silverMonth)).toBe(19.99);
    expect(usdPriceForProduct(APPLE.silverWeek)).toBe(7.99);
    expect(usdPriceForProduct(GOOGLE.goldMonth)).toBe(34.99);
    expect(usdPriceForProduct(APPLE.goldWeek)).toBe(12.99);
  });

  it('scales the Silver monthly amount by price ratio for all four products', async () => {
    setEnv();
    const { amountForProduct } = await import('../premium-plans');
    for (const ids of [APPLE, GOOGLE]) {
      expect(amountForProduct(19.99, ids.silverMonth)).toBe(19.99);
      expect(amountForProduct(19.99, ids.silverWeek)).toBe(7.99);
      expect(amountForProduct(19.99, ids.goldWeek)).toBe(12.99);
      expect(amountForProduct(19.99, ids.goldMonth)).toBe(34.99);
    }
    expect(amountForProduct(19.99, 'monthly')).toBe(19.99);
    expect(amountForProduct(19.99, undefined)).toBe(19.99);
  });

  it('scales proportionally when the configured Silver monthly amount differs', async () => {
    setEnv();
    const { amountForProduct } = await import('../premium-plans');
    expect(amountForProduct(10, GOOGLE.goldMonth)).toBe(17.5);
    expect(amountForProduct(10, GOOGLE.silverMonth)).toBe(10);
  });

  it('honours IAP_PRICE_USD_JSON and ignores bad values', async () => {
    const { amountForProduct, usdPriceForProduct } = await import('../premium-plans');
    setEnv('{"premium_gold":39.99,"premium_silver_weekly":"abc"}');
    expect(usdPriceForProduct('premium_gold')).toBe(39.99);
    expect(usdPriceForProduct('premium_silver_weekly')).toBe(7.99);
    expect(amountForProduct(19.99, 'premium_gold')).toBe(39.99);
    setEnv('not json');
    expect(usdPriceForProduct('premium_gold')).toBe(34.99);
  });
});

describe('store payment amounts follow the database prices', () => {
  it('uses the prices set in payment_config when they are there', async () => {
    const { amountForProduct, planPricesFromConfig } = await import('../premium-plans');
    const prices = planPricesFromConfig({ default_international_price: '20', silver_week_price: '8', gold_price: '40', gold_week_price: '15' });
    expect(amountForProduct(20, 'premium_gold', prices)).toBe(40);
    expect(amountForProduct(20, 'com.driplove.dating.premium.goldweekly', prices)).toBe(15);
    expect(amountForProduct(20, 'premium_silver_weekly', prices)).toBe(8);
    expect(amountForProduct(20, 'premium_monthly', prices)).toBe(20);
  });
  it('falls back to the built-in list only for a price the database does not have', async () => {
    const { amountForProduct, planPricesFromConfig } = await import('../premium-plans');
    const prices = planPricesFromConfig({ default_international_price: 19.99, gold_price: null });
    expect(amountForProduct(19.99, 'premium_gold', prices)).toBe(34.99);
  });
});
