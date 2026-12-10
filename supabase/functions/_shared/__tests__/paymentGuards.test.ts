import { describe, expect, it } from 'vitest';
import { claimPaymentReference, computeMinimumGhs, evaluateGhsPayment, evaluateGoldAmount, classifyWebPayment, expectedGhs, priceFor, webPeriodDays } from '../payment-guards';
import type { WebPriceTable } from '../payment-guards';

describe('computeMinimumGhs', () => {
  it('uses the larger of the absolute floor and price x fx floor', () => {
    expect(computeMinimumGhs(5, 5, 3)).toBe(15);
    expect(computeMinimumGhs(1, 5, 3)).toBe(5);
    expect(computeMinimumGhs(0, 5, 3)).toBe(5);
  });
  it('falls back to safe defaults for bad inputs', () => {
    expect(computeMinimumGhs(Number.NaN, Number.NaN, Number.NaN)).toBe(5);
    expect(computeMinimumGhs(5, 5, Number.NaN)).toBe(15);
  });
  it('rounds to pesewas', () => {
    expect(computeMinimumGhs(4.99, 5, 3)).toBe(14.97);
  });
});

describe('evaluateGhsPayment', () => {
  it('accepts a real-priced GHS payment', () => {
    expect(evaluateGhsPayment(55, 'GHS', 15).ok).toBe(true);
    expect(evaluateGhsPayment(55, 'ghs', 15).ok).toBe(true);
  });
  it('rejects one-pesewa style abuse payments', () => {
    expect(evaluateGhsPayment(0.01, 'GHS', 15).ok).toBe(false);
    expect(evaluateGhsPayment(14.99, 'GHS', 15).ok).toBe(false);
  });
  it('rejects other currencies and invalid amounts', () => {
    expect(evaluateGhsPayment(100, 'NGN', 15).ok).toBe(false);
    expect(evaluateGhsPayment(Number.NaN, 'GHS', 15).ok).toBe(false);
  });
});

/** Minimal in-memory stand-in for the subscription_payments table + the query chain the guard uses. */
function fakeSupabase(opts: { uniqueIndex?: boolean } = {}) {
  type Row = { id: string; created_at: string; transaction_id: string; [k: string]: unknown };
  const rows: Row[] = [];
  let seq = 0;
  const api = {
    rows,
    from(_table: string) {
      let mode: 'insert' | 'select' | 'delete' = 'select';
      let pending: Record<string, unknown> | null = null;
      let eqCol: string | null = null;
      let eqVal: unknown = null;
      let limitN = Infinity;
      const q: Record<string, unknown> = {
        insert(row: Record<string, unknown>) { mode = 'insert'; pending = row; return q; },
        select(_cols?: string) { return q; },
        delete() { mode = 'delete'; return q; },
        eq(col: string, val: unknown) { eqCol = col; eqVal = val; return q; },
        order() { return q; },
        limit(n: number) { limitN = n; return q; },
        async single() {
          if (mode === 'insert' && pending) {
            if (opts.uniqueIndex && rows.some((r) => r.transaction_id === pending!.transaction_id)) {
              return { data: null, error: { code: '23505' } };
            }
            seq += 1;
            const row = { id: `id-${seq}`, created_at: new Date(1_700_000_000_000 + seq).toISOString(), ...pending } as Row;
            rows.push(row);
            return { data: { id: row.id }, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve: (v: unknown) => void) {
          if (mode === 'select') {
            const found = rows
              .filter((r) => (eqCol ? r[eqCol] === eqVal : true))
              .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
              .slice(0, limitN);
            resolve({ data: found, error: null });
          } else if (mode === 'delete') {
            const idx = rows.findIndex((r) => (eqCol ? r[eqCol] === eqVal : false));
            if (idx >= 0) rows.splice(idx, 1);
            resolve({ data: null, error: null });
          } else {
            resolve({ data: null, error: null });
          }
        },
      };
      return q;
    },
  };
  return api;
}

const input = (ref: string) => ({
  user_id: 'u1',
  amount: 55,
  currency: 'GHS',
  payment_method: 'paystack',
  transaction_id: ref,
});

describe('claimPaymentReference', () => {
  it('first caller claims, a duplicate delivery of the same reference does not', async () => {
    const db = fakeSupabase();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const first = await claimPaymentReference(db as any, input('ref-1'));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const second = await claimPaymentReference(db as any, input('ref-1'));
    expect(first.claimed).toBe(true);
    expect(second.claimed).toBe(false);
    expect(db.rows).toHaveLength(1);
  });

  it('different references are independent', async () => {
    const db = fakeSupabase();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((await claimPaymentReference(db as any, input('a'))).claimed).toBe(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((await claimPaymentReference(db as any, input('b'))).claimed).toBe(true);
  });

  it('treats a unique-index violation (23505) as already claimed', async () => {
    const db = fakeSupabase({ uniqueIndex: true });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await claimPaymentReference(db as any, input('ref-2'));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dup = await claimPaymentReference(db as any, input('ref-2'));
    expect(dup.claimed).toBe(false);
  });

  it('with no reference there is nothing to dedupe on (legacy behaviour)', async () => {
    const db = fakeSupabase();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await claimPaymentReference(db as any, input(''));
    expect(res.claimed).toBe(true);
    expect(db.rows).toHaveLength(0);
  });
});

describe('evaluateGoldAmount (web tiers)', () => {
  // Silver $11.99, Gold $16.99, 14 GHS per USD
  const rate = 14;
  it('recognises a Gold-sized charge and refuses a Silver-sized one', () => {
    expect(evaluateGoldAmount(Math.round(16.99 * rate), 16.99, rate)).toBe(true);
    expect(evaluateGoldAmount(Math.round(11.99 * rate), 16.99, rate)).toBe(false);
  });
  it('tolerates a small rate drift on a genuine Gold payment (10%)', () => {
    expect(evaluateGoldAmount(Math.round(16.99 * rate * 0.92), 16.99, rate)).toBe(true);
  });
  it('is never Gold when no Gold price is set or the inputs are nonsense', () => {
    expect(evaluateGoldAmount(500, null, rate)).toBe(false);
    expect(evaluateGoldAmount(500, 0, rate)).toBe(false);
    expect(evaluateGoldAmount(500, 16.99, 0)).toBe(false);
    expect(evaluateGoldAmount(Number.NaN, 16.99, rate)).toBe(false);
  });
});

describe('web price table: classifyWebPayment / expectedGhs', () => {
  const rate = 14;
  const table: WebPriceTable = { currency: 'USD', silverMonth: 19.99, goldMonth: 34.99, silverWeek: 7.99, goldWeek: 12.99 };

  it('expectedGhs converts each price point to whole cedis', () => {
    expect(expectedGhs(table, 'silver', 'week', rate)).toBe(Math.round(7.99 * rate));
    expect(expectedGhs(table, 'gold', 'week', rate)).toBe(Math.round(12.99 * rate));
    expect(expectedGhs(table, 'silver', 'month', rate)).toBe(Math.round(19.99 * rate));
    expect(expectedGhs(table, 'gold', 'month', rate)).toBe(Math.round(34.99 * rate));
    expect(expectedGhs({ ...table, goldWeek: null }, 'gold', 'week', rate)).toBeNull();
    expect(expectedGhs(table, 'gold', 'week', 0)).toBeNull();
    expect(priceFor(table, 'gold', 'month')).toBe(34.99);
  });

  it('recognises each of the four price points and never confuses them', () => {
    const cases: Array<['silver' | 'gold', 'week' | 'month', number]> = [
      ['silver', 'week', 7.99],
      ['gold', 'week', 12.99],
      ['silver', 'month', 19.99],
      ['gold', 'month', 34.99],
    ];
    for (const [tier, period, usd] of cases) {
      const exact = Math.round(usd * rate);
      expect(classifyWebPayment(exact, table, rate)).toEqual({ tier, period });
      // 8% below (rate drift) and a few cedis above still land on the same point
      expect(classifyWebPayment(Math.round(exact * 0.92), table, rate)).toEqual({ tier, period });
      expect(classifyWebPayment(exact + 3, table, rate)).toEqual({ tier, period });
    }
  });

  it('a charge that does not reach a price point never buys it', () => {
    // 20% under Gold week is not Gold week, it is the cheaper Silver week
    expect(classifyWebPayment(Math.round(12.99 * rate * 0.8), table, rate)).toEqual({ tier: 'silver', period: 'week' });
    // 20% under Silver month is Gold week territory (more than 90% of it), never Silver month
    expect(classifyWebPayment(Math.round(19.99 * rate * 0.8), table, rate)).toEqual({ tier: 'gold', period: 'week' });
    // 20% under Gold month is Silver month, not Gold
    expect(classifyWebPayment(Math.round(34.99 * rate * 0.8), table, rate)).toEqual({ tier: 'silver', period: 'month' });
  });

  it('returns null for nonsense and for amounts below the cheapest plan', () => {
    expect(classifyWebPayment(0, table, rate)).toBeNull();
    expect(classifyWebPayment(-50, table, rate)).toBeNull();
    expect(classifyWebPayment(Number.NaN, table, rate)).toBeNull();
    expect(classifyWebPayment(5, table, rate)).toBeNull();
    expect(classifyWebPayment(500, table, 0)).toBeNull();
    expect(classifyWebPayment(500, table, Number.NaN)).toBeNull();
  });

  it('skips plans that are not offered', () => {
    const noWeekly: WebPriceTable = { ...table, silverWeek: null, goldWeek: null };
    expect(classifyWebPayment(Math.round(7.99 * rate), noWeekly, rate)).toBeNull();
    expect(classifyWebPayment(Math.round(19.99 * rate), noWeekly, rate)).toEqual({ tier: 'silver', period: 'month' });
    const noGold: WebPriceTable = { ...table, goldMonth: null, goldWeek: null };
    expect(classifyWebPayment(Math.round(34.99 * rate), noGold, rate)).toEqual({ tier: 'silver', period: 'month' });
  });

  it('webPeriodDays is 7 for a week and 30 for a month', () => {
    expect(webPeriodDays('week')).toBe(7);
    expect(webPeriodDays('month')).toBe(30);
  });
});

// ---- regional discount + server-signed plans ----
import { AFRICAN_COUNTRY_CODES, cheapestPrice, discountedTable, isAfricanCountry, isValidWebPlanSignature, signWebPlan, webPlanSignatureMessage } from '../payment-guards';
import { AFRICAN_COUNTRY_CODES as APP_AFRICAN_CODES } from '../../../../src/constants/premiumPlans';

describe('web prices for members in Africa', () => {
  const full: WebPriceTable = { currency: 'USD', silverMonth: 19.99, goldMonth: 34.99, silverWeek: 7.99, goldWeek: 12.99 };
  const africa = discountedTable(full, 1.5);
  it('takes 1.50 off every plan', () => {
    expect(africa).toEqual({ currency: 'USD', silverMonth: 18.49, goldMonth: 33.49, silverWeek: 6.49, goldWeek: 11.49 });
    expect(discountedTable(full, 0)).toBe(full);
  });
  it('never cuts a price below half of itself, and leaves missing plans missing', () => {
    expect(discountedTable({ ...full, silverWeek: 2, goldWeek: null }, 1.5)).toMatchObject({ silverWeek: 1, goldWeek: null });
  });
  it('knows the African countries (Ghana, Nigeria, Cote d Ivoire, South Africa...) and nothing else', () => {
    for (const c of ['GH', 'gh', 'NG', 'CI', 'ZA', 'KE', 'EG', 'SN']) expect(isAfricanCountry(c)).toBe(true);
    for (const c of ['US', 'GB', 'DE', 'FR', '', null, undefined]) expect(isAfricanCountry(c as string)).toBe(false);
  });
  it('uses the same country list as the app', () => {
    expect([...APP_AFRICAN_CODES].sort()).toEqual([...AFRICAN_COUNTRY_CODES].sort());
  });
  it('every discounted price is recognised as its own plan, and no two plans collide', () => {
    const rate = 11.2;
    for (const [tier, period] of [['silver', 'week'], ['silver', 'month'], ['gold', 'week'], ['gold', 'month']] as const) {
      expect(classifyWebPayment(expectedGhs(africa, tier, period, rate)!, africa, rate)).toEqual({ tier, period });
      // a member in Africa paying the full (undiscounted) price still gets exactly that plan
      expect(classifyWebPayment(expectedGhs(full, tier, period, rate)!, africa, rate)).toEqual({ tier, period });
    }
  });
  it('the cheapest plan sets the minimum', () => {
    expect(cheapestPrice(africa)).toBe(6.49);
    expect(cheapestPrice({ currency: 'USD', silverMonth: 19.99, goldMonth: null, silverWeek: null, goldWeek: null })).toBe(19.99);
  });
});

describe('server-signed web plans', () => {
  const key = 'test-signing-key';
  const plan = { userId: '11111111-1111-4111-8111-111111111111', tier: 'gold', period: 'week', amountMinor: 14500, currency: 'GHS' } as const;
  it('a signature made by the server verifies', async () => {
    const sig = await signWebPlan(key, plan);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(await isValidWebPlanSignature(key, plan, sig)).toBe(true);
  });
  it('changing the plan, the period, the amount, the member or the key breaks it', async () => {
    const sig = await signWebPlan(key, plan);
    expect(await isValidWebPlanSignature(key, { ...plan, tier: 'silver' }, sig)).toBe(false);
    expect(await isValidWebPlanSignature(key, { ...plan, period: 'month' }, sig)).toBe(false);
    expect(await isValidWebPlanSignature(key, { ...plan, amountMinor: 14400 }, sig)).toBe(false);
    expect(await isValidWebPlanSignature(key, { ...plan, userId: '22222222-2222-4222-8222-222222222222' }, sig)).toBe(false);
    expect(await isValidWebPlanSignature('other-key', plan, sig)).toBe(false);
  });
  it('rejects missing or malformed signatures and an empty key', async () => {
    expect(await isValidWebPlanSignature(key, plan, undefined)).toBe(false);
    expect(await isValidWebPlanSignature(key, plan, 'abc')).toBe(false);
    expect(await isValidWebPlanSignature('', plan, await signWebPlan(key, plan))).toBe(false);
    expect(webPlanSignatureMessage(plan)).toBe('dlplan1|11111111-1111-4111-8111-111111111111|gold|week|14500|GHS');
  });
});
