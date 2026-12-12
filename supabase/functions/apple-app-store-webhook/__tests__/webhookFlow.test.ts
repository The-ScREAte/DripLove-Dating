/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles for the Deno handler */
// The real apple-app-store-webhook handler with a fake database and a fake JWS verifier. What must hold: a forged or foreign
// notification changes nothing, a grace period keeps the member in, a refund / revoke / expiry takes Premium away, and the
// same notification twice is applied once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER = '11111111-1111-4111-8111-111111111111';
const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;

const state = {
  handler: null as null | ((req: Request) => Promise<Response>),
  updates: [] as { table: string; row: Record<string, any>; filters: Record<string, unknown>; matched: boolean }[],
  // the member's one user_subscriptions row (an Apple subscription unless a test says otherwise)
  sub: { user_id: USER, payment_method: 'apple', original_transaction_id: '2000000200000001', provider_transaction_id: '2000000200000002', status: 'active', plan_name: 'premium' } as Record<string, any>,
  upserts: [] as { table: string; row: Record<string, any> }[],
  rpcCalls: [] as string[],
  log: new Set<string>(),
  hasLogTable: true,
  updateError: null as null | { message: string },
  claims: {} as Record<string, any>,
};

function makeDb() {
  const q = (table: string) => {
    const b: any = { filters: {} as Record<string, unknown>, op: 'select', row: null as any };
    b.select = () => b;
    b.eq = (k: string, v: unknown) => { b.filters[k] = v; return b; };
    b.or = (expr: string) => { b.orExpr = expr; return b; };
    b.lte = () => b;
    b.in = () => b;
    b.limit = () => b;
    b.update = (row: any) => { b.op = 'update'; b.row = row; return b; };
    b.upsert = async (row: any) => {
      if (table === 'iap_notification_log') { if (!state.hasLogTable) return { error: { message: 'no table' } }; state.log.add(`${row.provider}:${row.notification_id}`); return { error: null }; }
      state.upserts.push({ table, row });
      return { error: null };
    };
    b.maybeSingle = async () => {
      if (table === 'iap_notification_log') {
        if (!state.hasLogTable) return { data: null, error: { message: 'no table' } };
        return { data: state.log.has(`${b.filters.provider}:${b.filters.notification_id}`) ? { notification_id: 'x' } : null, error: null };
      }
      if (table === 'user_subscriptions') return { data: { user_id: USER }, error: null }; // (found by the original id the row still carries)
      return { data: null, error: null };
    };
    b.single = async () => ({ data: null, error: null });
    b.then = (resolve: (v: unknown) => void) => {
      if (b.op === 'update') {
        // does the update reach the member's row? every eq() must hold, and the or() must name one of its ids
        const eqOk = Object.entries(b.filters).every(([k, v]) => state.sub[k] === v);
        const orOk = !b.orExpr || String(b.orExpr).split(',').some((part: string) => {
          const [col, , val] = part.split('.');
          return state.sub[col] === val;
        });
        const matched = table === 'user_subscriptions' && eqOk && orOk;
        state.updates.push({ table, row: b.row, filters: b.filters, matched });
        if (matched) Object.assign(state.sub, b.row);
        return resolve({ error: state.updateError });
      }
      return resolve({ data: [], error: null });
    };
    return b;
  };
  return { from: q, rpc: async (fn: string) => { state.rpcCalls.push(fn); return { data: null, error: null }; } };
}

vi.mock('https://deno.land/std@0.177.0/http/server.ts', () => ({ serve: (h: (req: Request) => Promise<Response>) => { state.handler = h; } }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.45.0', () => ({ createClient: () => makeDb() }));
vi.mock('../../_shared/apple-jws-verify.ts', () => ({
  verifyAppleSignedPayload: async (jws: string) => {
    if (!(jws in state.claims)) throw new Error('forged: signature does not verify');
    return state.claims[jws];
  },
}));
vi.mock('../../_shared/tier-column.ts', () => ({ tierColumnFields: async () => ({ tier: 'gold', billing_period: 'week' }) }));

async function load(env: Record<string, string> = {}) {
  vi.resetModules();
  state.handler = null;
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] } };
  await import('../index');
  return state.handler!;
}

const GOLD_WEEK = 'com.driplove.dating.premium.goldweekly';
const notify = (type: string, opts: { subtype?: string; uuid?: string; bundleId?: string; environment?: string; renewal?: Record<string, any>; tx?: Record<string, any> } = {}) => {
  state.claims = {
    OUTER: {
      notificationType: type,
      subtype: opts.subtype,
      notificationUUID: opts.uuid ?? 'uuid-1',
      data: { bundleId: opts.bundleId ?? 'com.driplove.dating', environment: opts.environment ?? 'Sandbox', signedTransactionInfo: 'TX', ...(opts.renewal ? { signedRenewalInfo: 'RENEWAL' } : {}) },
    },
    TX: { transactionId: '2000000200000002', originalTransactionId: '2000000200000001', productId: GOLD_WEEK, expiresDate: NOW + 7 * DAY, environment: opts.environment ?? 'Sandbox', bundleId: opts.bundleId ?? 'com.driplove.dating', ...opts.tx },
    ...(opts.renewal ? { RENEWAL: { originalTransactionId: '2000000200000001', ...opts.renewal } } : {}),
  };
};
const post = async (h: (r: Request) => Promise<Response>, signedPayload = 'OUTER') => {
  const res = await h(new Request('https://x.test/hook', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ signedPayload }) }));
  return { status: res.status, json: await res.json() as Record<string, any> };
};
const written = () => state.updates.length + state.upserts.length;

beforeEach(() => {
  Object.assign(state, { updates: [], upserts: [], rpcCalls: [], log: new Set(), hasLogTable: true, updateError: null, claims: {},
    sub: { user_id: USER, payment_method: 'apple', original_transaction_id: '2000000200000001', provider_transaction_id: '2000000200000002', status: 'active', plan_name: 'premium' } });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

describe('forged or foreign notifications change nothing', () => {
  it('an unsigned / forged payload is rejected: acknowledged, nothing written', async () => {
    const r = await post(await load(), 'FORGED');
    expect(r.status).toBe(200);
    expect(r.json.message).toContain('Signature verification failed');
    expect(written()).toBe(0);
    expect(state.rpcCalls).toEqual([]);
  });
  it('a forged nested transaction inside a genuine envelope is rejected too', async () => {
    notify('REFUND');
    delete state.claims.TX;
    const r = await post(await load());
    expect(r.status).toBe(200);
    expect(written()).toBe(0);
  });
  it('a notification for another app (bundleId) is ignored', async () => {
    notify('REFUND', { bundleId: 'com.someone.else' });
    const r = await post(await load());
    expect(r.status).toBe(200);
    expect(r.json.message).toContain('not for this app');
    expect(written()).toBe(0);
  });
  it('an envelope and transaction that disagree on the environment are ignored', async () => {
    notify('REFUND', { tx: { environment: 'Production' } });
    expect(written()).toBe(0);
    const r = await post(await load());
    expect(r.json.message).toContain('not for this app or environment');
    expect(written()).toBe(0);
  });
  it('with APPLE_WEBHOOK_ENVIRONMENT=Production a Sandbox notification is ignored', async () => {
    notify('REFUND', { environment: 'Sandbox' });
    await post(await load({ APPLE_WEBHOOK_ENVIRONMENT: 'Production' }));
    expect(written()).toBe(0);
  });
});

describe('what each notification does to the member', () => {
  it('billing retry with a grace period keeps the member in until the grace period ends', async () => {
    const graceEnd = NOW + 6 * DAY;
    notify('DID_FAIL_TO_RENEW', { subtype: 'GRACE_PERIOD', renewal: { gracePeriodExpiresDate: graceEnd } });
    const r = await post(await load());
    expect(r.status).toBe(200);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].row).toMatchObject({ status: 'payment_pending', plan_name: 'premium', expires_at: new Date(graceEnd).toISOString() });
  });
  it('REFUND removes Premium now', async () => {
    notify('REFUND');
    const r = await post(await load());
    expect(r.status).toBe(200);
    expect(state.updates[0].row).toMatchObject({ status: 'refunded', plan_name: 'free', auto_renew: false });
  });
  it('REVOKE removes Premium now', async () => {
    notify('REVOKE');
    await post(await load());
    expect(state.updates[0].row).toMatchObject({ status: 'refunded', plan_name: 'free' });
  });
  it('a refund that could not be saved asks Apple to deliver it again (and is not remembered as done)', async () => {
    notify('REFUND');
    state.updateError = { message: 'db down' };
    const r = await post(await load());
    expect(r.status).toBe(500);
    expect(state.log.size).toBe(0);
  });
  it('EXPIRED ends the subscription right away (not left for the 30-minute sweep)', async () => {
    notify('EXPIRED', { subtype: 'VOLUNTARY' });
    await post(await load());
    expect(state.updates[0].row).toMatchObject({ status: 'expired', plan_name: 'free', auto_renew: false });
    expect(state.rpcCalls).toContain('handle_subscription_expiry');
  });
  it('GRACE_PERIOD_EXPIRED ends it as a payment failure', async () => {
    notify('GRACE_PERIOD_EXPIRED');
    await post(await load());
    expect(state.updates[0].row).toMatchObject({ status: 'payment_failed', plan_name: 'free' });
  });
  it('DID_RENEW updates tier, period, expiry and status', async () => {
    notify('DID_RENEW', { renewal: { autoRenewStatus: 1 } });
    await post(await load());
    expect(state.updates[0].row).toMatchObject({ status: 'active', plan_name: 'premium', tier: 'gold', billing_period: 'week', auto_renew: true, original_transaction_id: '2000000200000001' });
  });
  it('turning auto-renew off marks it cancelled but keeps the access until it ends', async () => {
    notify('DID_CHANGE_RENEWAL_STATUS', { subtype: 'AUTO_RENEW_DISABLED', renewal: { autoRenewStatus: 0 } });
    await post(await load());
    expect(state.updates[0].row).toMatchObject({ status: 'cancelled', auto_renew: false });
    expect(state.updates[0].row.plan_name).toBeUndefined();
  });
});

describe('the same notification twice changes nothing', () => {
  it('the second delivery is acknowledged and not applied', async () => {
    const h = await load();
    notify('REFUND', { uuid: 'once-only' });
    const first = await post(h);
    expect(first.status).toBe(200);
    expect(state.updates).toHaveLength(1);
    const second = await post(h);
    expect(second.status).toBe(200);
    expect(second.json.message).toContain('already processed');
    expect(state.updates).toHaveLength(1);
  });
  it('a different notification is still applied', async () => {
    const h = await load();
    notify('REFUND', { uuid: 'a' });
    await post(h);
    notify('REFUND', { uuid: 'b' });
    await post(h);
    expect(state.updates).toHaveLength(2);
  });
  it('without the log table the webhook still works as before', async () => {
    state.hasLogTable = false;
    notify('REFUND');
    const r = await post(await load());
    expect(r.status).toBe(200);
    expect(state.updates).toHaveLength(1);
  });
});

describe('a notification only touches the member\'s row while it is still THIS Apple subscription', () => {
  const googlePaid = () => ({ user_id: USER, payment_method: 'google', original_transaction_id: '2000000200000001', provider_transaction_id: 'google-purchase-token', status: 'active', plan_name: 'premium' });

  it('an old Apple refund does not remove Premium from a member who now pays through Google', async () => {
    state.sub = googlePaid();
    notify('REFUND');
    const r = await post(await load());
    expect(r.status).toBe(200);
    expect(state.updates.filter((u) => u.matched)).toEqual([]);
    expect(state.sub).toMatchObject({ payment_method: 'google', status: 'active', plan_name: 'premium' });
  });
  it('a refund for a different Apple subscription (another originalTransactionId) does not touch the row either', async () => {
    notify('REFUND', { tx: { originalTransactionId: '9999999999999999' } });
    await post(await load());
    expect(state.updates.filter((u) => u.matched)).toEqual([]);
    expect(state.sub).toMatchObject({ status: 'active', plan_name: 'premium' });
  });
  it('the same goes for turning auto-renew off', async () => {
    state.sub = googlePaid();
    notify('DID_CHANGE_RENEWAL_STATUS', { subtype: 'AUTO_RENEW_DISABLED', renewal: { autoRenewStatus: 0 } });
    await post(await load());
    expect(state.sub).toMatchObject({ payment_method: 'google', status: 'active' });
  });
  it('the real refund for this very subscription still removes Premium', async () => {
    notify('REFUND');
    await post(await load());
    expect(state.sub).toMatchObject({ status: 'refunded', plan_name: 'free' });
  });
  it('a failed auto-renew update or a failed grace-period update asks Apple to deliver it again', async () => {
    state.updateError = { message: 'db down' };
    notify('DID_CHANGE_RENEWAL_STATUS', { subtype: 'AUTO_RENEW_DISABLED', renewal: { autoRenewStatus: 0 } });
    expect((await post(await load())).status).toBe(500);
    notify('DID_FAIL_TO_RENEW', { subtype: 'GRACE_PERIOD', renewal: { gracePeriodExpiresDate: NOW + 6 * DAY } });
    expect((await post(await load())).status).toBe(500);
    expect(state.log.size).toBe(0);
  });
});
