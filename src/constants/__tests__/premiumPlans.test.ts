import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PERIOD, DEFAULT_PLAN_ID, GOLD_PERKS, PREMIUM_PLANS, SAMPLE_PRICE_USD, allProductIds, formatMicros, monthlySavingPercent,
  canSwitchTo, hasUpgradePath, planHasEnded, profileCrown, isPlanOffered, perDayMicros, periodForProductId, planForProductId, planProductIds,
  type HeldPlan, type PremiumPeriod, type PremiumPlanId,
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

describe('which plans a member may switch to', () => {
  const PLANS: Array<[PremiumPlanId, PremiumPeriod]> = [['silver', 'week'], ['gold', 'week'], ['silver', 'month'], ['gold', 'month']];
  const key = (plan: PremiumPlanId, period: PremiumPeriod) => `${plan} ${period}`;
  const offeredTo = (held: HeldPlan | null, renewing: boolean) => PLANS.filter(([plan, period]) => isPlanOffered(held, renewing, plan, period)).map(([plan, period]) => key(plan, period));

  it('the agreed table, while the plan renews', () => {
    expect(offeredTo({ plan: 'silver', period: 'week' }, true)).toEqual(['gold week', 'silver month', 'gold month']);
    expect(offeredTo({ plan: 'gold', period: 'week' }, true)).toEqual(['silver month', 'gold month']);
    expect(offeredTo({ plan: 'silver', period: 'month' }, true)).toEqual(['gold month']);
    expect(offeredTo({ plan: 'gold', period: 'month' }, true)).toEqual([]);
  });

  it('rule 1: a longer period is allowed for any tier', () => {
    expect(canSwitchTo({ plan: 'gold', period: 'week' }, 'silver', 'month')).toBe(true);
    expect(canSwitchTo({ plan: 'silver', period: 'week' }, 'silver', 'month')).toBe(true);
    expect(canSwitchTo({ plan: 'silver', period: 'week' }, 'gold', 'month')).toBe(true);
  });

  it('rule 2: the same period at a higher tier is allowed', () => {
    expect(canSwitchTo({ plan: 'silver', period: 'week' }, 'gold', 'week')).toBe(true);
    expect(canSwitchTo({ plan: 'silver', period: 'month' }, 'gold', 'month')).toBe(true);
  });

  it('rule 3: a shorter period is never allowed (a downgrade would only start at the next renewal)', () => {
    expect(canSwitchTo({ plan: 'silver', period: 'month' }, 'gold', 'week')).toBe(false);
    expect(canSwitchTo({ plan: 'gold', period: 'month' }, 'silver', 'week')).toBe(false);
    expect(canSwitchTo({ plan: 'silver', period: 'month' }, 'silver', 'week')).toBe(false);
  });

  it('rule 4: the same plan, or the same period at a lower tier, is never allowed', () => {
    for (const [plan, period] of PLANS) expect(canSwitchTo({ plan, period }, plan, period)).toBe(false);
    expect(canSwitchTo({ plan: 'gold', period: 'week' }, 'silver', 'week')).toBe(false);
    expect(canSwitchTo({ plan: 'gold', period: 'month' }, 'silver', 'month')).toBe(false);
  });

  it('no paid plan: everything is offered', () => {
    expect(offeredTo(null, true)).toHaveLength(4);
    expect(offeredTo(null, false)).toHaveLength(4);
  });

  it('cancelled but still running: the SAME switches as a renewing member (a cheaper plan would not start until the end on iOS, and drop the tier at once on Android)', () => {
    for (const [plan, period] of PLANS) {
      const held = { plan, period } as HeldPlan;
      expect(offeredTo(held, false)).toEqual(offeredTo(held, true));
    }
    expect(offeredTo({ plan: 'gold', period: 'month' }, false)).toEqual([]);
    expect(offeredTo({ plan: 'silver', period: 'week' }, false)).toEqual(['gold week', 'silver month', 'gold month']);
  });

  it('once the plan has ended there is no held plan, so everything is offered again', () => {
    expect(offeredTo(null, false)).toHaveLength(4);
  });

  it('every switch it allows ranks higher in the App Store group (Gold Monthly > Silver Monthly > Gold Weekly > Silver Weekly), so Apple applies it at once', () => {
    const group = ['gold month', 'silver month', 'gold week', 'silver week']; // highest first
    for (const [hp, hper] of PLANS) {
      for (const [plan, period] of PLANS) {
        if (canSwitchTo({ plan: hp, period: hper }, plan, period)) expect(group.indexOf(key(plan, period))).toBeLessThan(group.indexOf(key(hp, hper)));
      }
    }
  });
});

describe('the Profile upgrade crown (hasUpgradePath)', () => {
  it('stays for every plan that still has something above it, and goes only on Gold monthly', () => {
    expect(hasUpgradePath({ plan: 'silver', period: 'week' })).toBe(true);
    expect(hasUpgradePath({ plan: 'silver', period: 'month' })).toBe(true);
    expect(hasUpgradePath({ plan: 'gold', period: 'week' })).toBe(true); // Gold weekly can still go to Gold monthly
    expect(hasUpgradePath({ plan: 'gold', period: 'month' })).toBe(false);
  });

  it('a member with no paid plan always has somewhere to go', () => {
    expect(hasUpgradePath(null)).toBe(true);
  });
});

describe('planHasEnded', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  it('a past end date is ended, even by a minute', () => {
    expect(planHasEnded('2026-12-11T11:46:00Z', now)).toBe(true);
    expect(planHasEnded('2026-12-11T11:59:00Z', now)).toBe(true);
    expect(planHasEnded('2026-12-11T12:00:00Z', now)).toBe(true);
  });
  it('a future end date is not ended', () => {
    expect(planHasEnded('2026-12-11T12:00:01Z', now)).toBe(false);
    expect(planHasEnded('2027-01-10T10:00:00Z', now)).toBe(false);
  });
  it('no end date, or one that cannot be read, is not ended', () => {
    expect(planHasEnded(null, now)).toBe(false);
    expect(planHasEnded(undefined, now)).toBe(false);
    expect(planHasEnded('', now)).toBe(false);
    expect(planHasEnded('not a date', now)).toBe(false);
  });
  it('uses the real clock when none is given', () => {
    expect(planHasEnded(new Date(Date.now() - 1000).toISOString())).toBe(true);
    expect(planHasEnded(new Date(Date.now() + 60_000).toISOString())).toBe(false);
  });
});

describe('profileCrown', () => {
  const future = new Date(Date.now() + 86_400_000).toISOString();
  const past = new Date(Date.now() - 14 * 60_000).toISOString();
  it('a free member (or one whose plan ended, even inside the entitlement grace) sees the normal upgrade crown', () => {
    expect(profileCrown(false, true, null, null)).toBe('upgrade');
    expect(profileCrown(true, true, { plan: 'gold', period: 'week' }, past)).toBe('upgrade');
  });
  it('a paid member who can still move up sees the switch crown; Gold monthly sees none', () => {
    expect(profileCrown(true, true, { plan: 'silver', period: 'week' }, future)).toBe('switch');
    expect(profileCrown(true, true, { plan: 'gold', period: 'week' }, future)).toBe('switch');
    expect(profileCrown(true, true, { plan: 'gold', period: 'month' }, future)).toBeNull();
  });
  it('nothing while premium or the plan is still loading, and nothing for a legacy Premium member', () => {
    expect(profileCrown(undefined, true, null, null)).toBeNull();
    expect(profileCrown(true, false, null, null)).toBeNull();
    expect(profileCrown(true, true, null, future)).toBeNull();
  });
});
