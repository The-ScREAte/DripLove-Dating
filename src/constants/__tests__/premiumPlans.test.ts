import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PERIOD, DEFAULT_PLAN_ID, GOLD_PERKS, PREMIUM_PLANS, SAMPLE_PRICE_USD, allProductIds, formatMicros, monthlySavingPercent,
  perDayMicros, periodForProductId, planForProductId, planProductIds,
} from '../premiumPlans';

describe('premium tiers and billing periods', () => {
  it('sells Silver and Gold, with Gold preselected and monthly the default period', () => {
    expect(PREMIUM_PLANS.map((p) => p.id)).toEqual(['silver', 'gold']);
    expect(DEFAULT_PLAN_ID).toBe('gold');
    expect(DEFAULT_PERIOD).toBe('month');
    expect(GOLD_PERKS.length).toBeGreaterThan(0);
  });

  it('has the agreed prices for the dev preview: Silver 7.99 / 19.99, Gold 12.99 / 34.99', () => {
    expect(SAMPLE_PRICE_USD).toEqual({ silver: { week: 7.99, month: 19.99 }, gold: { week: 12.99, month: 34.99 } });
  });

  it('keeps today\'s monthly products exactly where they were', () => {
    expect(planProductIds('silver', 'android', 'month')[0]).toBe('premium_monthly');
    expect(planProductIds('gold', 'android', 'month')).toEqual(['premium_gold']);
    expect(planProductIds('silver', 'ios', 'month')).toEqual(['com.driplove.dating.premium.monthlysub2']);
    expect(planProductIds('gold', 'ios', 'month')).toEqual(['com.driplove.dating.premium.monthlysub3']);
  });

  it('has one weekly product per tier and platform', () => {
    expect(planProductIds('silver', 'ios', 'week')).toEqual(['com.driplove.dating.premium.silverweekly']);
    expect(planProductIds('gold', 'ios', 'week')).toEqual(['com.driplove.dating.premium.goldweekly']);
    expect(planProductIds('silver', 'android', 'week')).toEqual(['premium_silver_weekly']);
    expect(planProductIds('gold', 'android', 'week')).toEqual(['premium_gold_weekly']);
  });

  it('lists both periods (monthly first) when no period is asked for', () => {
    expect(planProductIds('gold', 'ios')).toEqual(['com.driplove.dating.premium.monthlysub3', 'com.driplove.dating.premium.goldweekly']);
    expect(allProductIds('ios')).toHaveLength(4);
  });

  it('never shares a product between tiers or periods, per platform', () => {
    for (const platform of ['ios', 'android'] as const) {
      const all = allProductIds(platform);
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it('maps a store product back to its tier and period', () => {
    expect(planForProductId('premium_gold')).toBe('gold');
    expect(planForProductId('premium_gold_weekly')).toBe('gold');
    expect(planForProductId('com.driplove.dating.premium.silverweekly')).toBe('silver');
    expect(planForProductId('premium_monthly:monthly')).toBe('silver');
    expect(planForProductId('something_else')).toBeUndefined();
    expect(periodForProductId('premium_silver_weekly')).toBe('week');
    expect(periodForProductId('com.driplove.dating.premium.goldweekly')).toBe('week');
    expect(periodForProductId('premium_gold')).toBe('month');
    expect(periodForProductId('nope')).toBe('month');
  });

  it('works out the real monthly saving versus paying weekly, from the store prices', () => {
    // Silver: $7.99 a week = $34.24 for 30 days; $19.99 a month saves 42%. Gold: 12.99 -> 55.67 vs 34.99 saves 37%.
    expect(monthlySavingPercent(7_990_000, 19_990_000)).toBe(42);
    expect(monthlySavingPercent(12_990_000, 34_990_000)).toBe(37);
    expect(monthlySavingPercent(0, 19_990_000)).toBeNull();
    expect(monthlySavingPercent(7_990_000, 40_000_000)).toBeNull(); // dearer than weekly: no badge
  });

  it('spreads a price over the days it covers and formats it', () => {
    expect(perDayMicros(7_000_000, 'week')).toBe(1_000_000);
    expect(perDayMicros(30_000_000, 'month')).toBe(1_000_000);
    expect(perDayMicros(0, 'week')).toBe(0);
    expect(formatMicros(34_990_000, 'USD', 'en-US')).toBe('$34.99');
    expect(formatMicros(11_990_000, 'NOT_A_CURRENCY')).toBe('11.99');
  });
});
