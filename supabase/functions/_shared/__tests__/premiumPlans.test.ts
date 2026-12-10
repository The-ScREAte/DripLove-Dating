import { afterEach, describe, expect, it } from 'vitest';

// the helper reads a Deno env setting; give the test runner a tiny stand-in
const setEnv = (value?: string) => {
  (globalThis as unknown as { Deno: unknown }).Deno = { env: { get: () => value } };
};

afterEach(() => {
  delete (globalThis as unknown as { Deno?: unknown }).Deno;
});

describe('tierForProduct', () => {
  it('knows Gold, and treats everything else as Silver so existing members keep what they have', async () => {
    const { tierForProduct } = await import('../premium-plans');
    expect(tierForProduct('com.driplove.dating.premium.monthlysub3')).toBe('gold');
    expect(tierForProduct('premium_gold')).toBe('gold');
    expect(tierForProduct('premium_gold:gold-monthly')).toBe('gold');
    expect(tierForProduct('com.driplove.dating.premium.monthlysub2')).toBe('silver');
    expect(tierForProduct('premium_monthly')).toBe('silver');
    expect(tierForProduct(undefined)).toBe('silver');
  });
});

describe('amountForProduct', () => {
  it('records Silver at the configured amount and Gold at the default 1.42x', async () => {
    setEnv();
    const { amountForProduct } = await import('../premium-plans');
    expect(amountForProduct(11.99, 'premium_monthly')).toBe(11.99);
    expect(amountForProduct(11.99, 'premium_gold')).toBe(17.03);
  });

  it('honours IAP_GOLD_PRICE_RATIO and ignores nonsense values', async () => {
    const { amountForProduct } = await import('../premium-plans');
    setEnv('1.5');
    expect(amountForProduct(10, 'premium_gold')).toBe(15);
    setEnv('9');
    expect(amountForProduct(10, 'premium_gold')).toBe(14.2);
    setEnv('abc');
    expect(amountForProduct(10, 'premium_gold')).toBe(14.2);
  });
});
