import { describe, expect, it } from 'vitest';
import { DEFAULT_PLAN_ID, GOLD_PERKS, PREMIUM_PLANS, allProductIds, formatMicros, planForProductId, planProductIds } from '../premiumPlans';

describe('premium tiers', () => {
  it('sells Silver and Gold, with Gold preselected', () => {
    expect(PREMIUM_PLANS.map((p) => p.id)).toEqual(['silver', 'gold']);
    expect(DEFAULT_PLAN_ID).toBe('gold');
    expect(GOLD_PERKS.length).toBeGreaterThan(0);
  });

  it('keeps the subscription every Android member already has as Silver', () => {
    expect(planProductIds('silver', 'android')[0]).toBe('premium_monthly');
    expect(planProductIds('gold', 'android')).toEqual(['premium_gold']);
  });

  it('uses the two existing iOS products, one per tier', () => {
    expect(planProductIds('silver', 'ios')).toEqual(['com.driplove.dating.premium.monthlysub2']);
    expect(planProductIds('gold', 'ios')).toEqual(['com.driplove.dating.premium.monthlysub3']);
  });

  it('never shares a product between tiers, per platform', () => {
    for (const platform of ['ios', 'android'] as const) {
      const all = allProductIds(platform);
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it('maps a store product back to its tier', () => {
    expect(planForProductId('premium_gold')).toBe('gold');
    expect(planForProductId('com.driplove.dating.premium.monthlysub3')).toBe('gold');
    expect(planForProductId('premium_monthly')).toBe('silver');
    expect(planForProductId('premium_monthly:monthly')).toBe('silver');
    expect(planForProductId('something_else')).toBeUndefined();
  });

  it('formats a store price in its own currency', () => {
    expect(formatMicros(16_990_000, 'USD', 'en-US')).toBe('$16.99');
    expect(formatMicros(11_990_000, 'NOT_A_CURRENCY')).toBe('11.99');
  });
});
