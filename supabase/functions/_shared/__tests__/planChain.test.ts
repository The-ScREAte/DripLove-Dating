import { describe, expect, it } from 'vitest';
import {
  PERIODS,
  PREMIUM_PLANS,
  planForProductId,
  periodForProductId,
  planProductIds,
  type PremiumPeriod,
  type PremiumPlanId,
  type StorePlatform,
} from '../../../../src/constants/premiumPlans';
import {
  ALL_PRODUCT_IDS,
  APPLE_PRODUCT_IDS,
  GOOGLE_SUBSCRIPTION_IDS,
  isKnownProduct,
  periodForProduct,
  tierForProduct,
} from '../premium-plans';
import { classifyWebPayment, discountedTable, expectedGhs, type WebPriceTable } from '../payment-guards';

// The whole chain a purchase travels, for every plan a member can pick: the product the app orders on each store, then what
// the server (receipt validators, store webhooks, hourly checker) records for that product. Whatever a member chooses must
// arrive at the server as exactly that tier and billing period, on every platform.
const PLATFORMS: StorePlatform[] = ['ios', 'android'];
const PLANS: PremiumPlanId[] = PREMIUM_PLANS.map((p) => p.id);

describe('what a member picks is exactly what the server records', () => {
  for (const platform of PLATFORMS) {
    for (const plan of PLANS) {
      for (const period of PERIODS) {
        it(`${platform}: ${plan} ${period}`, () => {
          const ordered = planProductIds(plan, platform, period);
          expect(ordered.length).toBeGreaterThan(0);
          for (const productId of ordered) {
            // the app's own reading of the product
            expect(planForProductId(productId)).toBe(plan);
            expect(periodForProductId(productId)).toBe(period);
            // the server's reading of the same product
            expect(isKnownProduct(productId)).toBe(true);
            expect(tierForProduct(productId)).toBe(plan);
            expect(periodForProduct(productId)).toBe(period);
          }
        });
      }
    }
  }

  it('Google Play composite ids (subscription:basePlan) read the same as the subscription', () => {
    for (const plan of PLANS) {
      for (const period of PERIODS) {
        const id = planProductIds(plan, 'android', period)[0];
        const composite = `${id}:${period === 'week' ? 'weekly' : 'monthly'}`;
        expect(tierForProduct(composite)).toBe(plan);
        expect(periodForProduct(composite)).toBe(period);
      }
    }
  });

  it('the server knows every product the app can order, and the app every product the server accepts', () => {
    const appIds = new Set(PLATFORMS.flatMap((p) => PLANS.flatMap((plan) => planProductIds(plan, p))));
    for (const id of appIds) expect(ALL_PRODUCT_IDS).toContain(id);
    for (const id of [...APPLE_PRODUCT_IDS, ...GOOGLE_SUBSCRIPTION_IDS]) {
      if (id === 'monthly') continue; // a bare Google base-plan id from older Silver receipts, never ordered by the app
      expect(appIds.has(id)).toBe(true);
    }
  });

  it('exactly four distinct products per store: no two plans share a product', () => {
    for (const platform of PLATFORMS) {
      const first = PLANS.flatMap((plan) => PERIODS.map((period) => planProductIds(plan, platform, period)[0]));
      expect(new Set(first).size).toBe(4);
    }
  });
});

describe('web card checkout: every plan is charged and recorded as itself', () => {
  const table: WebPriceTable = { currency: 'USD', silverMonth: 19.99, goldMonth: 34.99, silverWeek: 7.99, goldWeek: 12.99 };
  for (const label of ['rest of the world', 'Africa ($1.50 off)'] as const) {
    const t = label === 'rest of the world' ? table : discountedTable(table, 1.5);
    for (const rate of [10.5, 11.98, 14]) {
      it(`${label} at ${rate} GHS per USD`, () => {
        for (const plan of PLANS) {
          for (const period of PERIODS as readonly PremiumPeriod[]) {
            const charged = expectedGhs(t, plan, period, rate)!;
            expect(classifyWebPayment(charged, t, rate)).toEqual({ tier: plan, period });
          }
        }
      });
    }
  }
});
