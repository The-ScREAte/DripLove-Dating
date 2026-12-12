/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles for the Deno handler */
// The real google-play-webhook handler with a fake database and a fake Google. What must hold: the push is authenticated, the
// state is re-read from Google on every notification and decides Premium, a grace period keeps the member in, a hold / revoke /
// void / expiry takes it away, and the same Pub/Sub message twice is applied once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER = '11111111-1111-4111-8111-111111111111';
const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;
const TOKEN = 'purchase-token-aaaaaaaaaaaaaaaaaaaa';

const state = {
  handler: null as null | ((req: Request) => Promise<Response>),
  updates: [] as { row: Record<string, any>; filters: Record<string, unknown> }[],
  rpcCalls: [] as { fn: string; args: any }[],
  rpcResult: true as boolean,
  log: new Set<string>(),
  subscription: null as null | Record<string, any>,
  google: null as null | { state: string; expiryMs: number; autoRenew: boolean; replaced?: boolean },
  oidcOk: false,
  updateError: null as null | { message: string },
};

function makeDb() {
  const q = (table: string) => {
    const b: any = { filters: {} as Record<string, unknown>, op: 'select', row: null as any };
    b.select = () => b;
    b.eq = (k: string, v: unknown) => { b.filters[k] = v; return b; };
    b.order = () => b;
    b.limit = () => b;
    b.update = (row: any) => { b.op = 'update'; b.row = row; return b; };
    b.upsert = async (row: any) => { if (table === 'iap_notification_log') state.log.add(`${row.provider}:${row.notification_id}`); return { error: null }; };
    b.insert = () => b;
    b.single = async () => ({ data: null, error: null });
    b.maybeSingle = async () => {
      if (table === 'iap_notification_log') return { data: state.log.has(`${b.filters.provider}:${b.filters.notification_id}`) ? { notification_id: 'x' } : null, error: null };
      if (table === 'user_subscriptions') return { data: b.filters.provider_transaction_id === TOKEN ? state.subscription : null, error: null };
      return { data: null, error: null };
    };
    b.then = (resolve: (v: unknown) => void) => {
      if (b.op === 'update') { state.updates.push({ row: b.row, filters: b.filters }); return resolve({ error: state.updateError }); }
      return resolve({ data: [], error: null });
    };
    return b;
  };
  return { from: q, rpc: async (fn: string, args: any) => { state.rpcCalls.push({ fn, args }); return { data: state.rpcResult, error: null }; } };
}

vi.mock('https://deno.land/std@0.177.0/http/server.ts', () => ({ serve: (h: (req: Request) => Promise<Response>) => { state.handler = h; } }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.45.0', () => ({ createClient: () => makeDb() }));
vi.mock('../../_shared/tier-column.ts', () => ({ tierColumnFields: async () => ({ tier: 'gold', billing_period: 'month' }) }));
vi.mock('../../_shared/pubsub-push-auth.ts', () => ({ isAuthenticPubSubPush: async () => state.oidcOk }));

async function rsaPem() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  let bin = '';
  for (const b of der) bin += String.fromCharCode(b);
  return `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;
}

const googleFetch = async (url: string) => {
  const u = String(url);
  if (u.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
  if (!state.google) return new Response('{}', { status: 404 });
  if (u.includes('/subscriptionsv2/tokens/')) {
    return new Response(JSON.stringify({
      subscriptionState: `SUBSCRIPTION_STATE_${state.google.state}`,
      startTime: new Date(NOW - 3 * DAY).toISOString(),
      lineItems: [{ productId: 'premium_gold', expiryTime: new Date(state.google.expiryMs).toISOString(), autoRenewingPlan: { autoRenewEnabled: state.google.autoRenew } }],
      ...(state.google.replaced ? { canceledStateContext: { replacementCancellation: {} } } : {}),
    }), { status: 200 });
  }
  return new Response(JSON.stringify({ paymentState: 1 }), { status: 200 });
};

async function load(extraEnv: Record<string, string> = {}) {
  vi.resetModules();
  state.handler = null;
  const sa = btoa(JSON.stringify({ client_email: 'svc@x.iam', private_key: await rsaPem() }));
  const env: Record<string, string> = { GOOGLE_PLAY_SERVICE_ACCOUNT: sa, GOOGLE_PACKAGE_NAME: 'com.driplove.dating', ...extraEnv };
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] } };
  await import('../index');
  return state.handler!;
}

const TYPE = { RECOVERED: 1, RENEWED: 2, CANCELED: 3, PURCHASED: 4, ON_HOLD: 5, IN_GRACE_PERIOD: 6, PAUSED: 10, REVOKED: 12, EXPIRED: 13 } as const;
const push = async (h: (r: Request) => Promise<Response>, rtdn: Record<string, any>, opts: { messageId?: string; headers?: Record<string, string>; url?: string } = {}) => {
  const body = { message: { data: btoa(JSON.stringify({ packageName: 'com.driplove.dating', ...rtdn })), messageId: opts.messageId ?? 'm-1' } };
  const res = await h(new Request(opts.url ?? 'https://x.test/hook', { method: 'POST', headers: { 'content-type': 'application/json', ...opts.headers }, body: JSON.stringify(body) }));
  return { status: res.status, json: await res.json() as Record<string, any> };
};
const sub = (type: number) => ({ subscriptionNotification: { version: '1.0', notificationType: type, purchaseToken: TOKEN, subscriptionId: 'premium_gold' } });
const lastUpdate = () => state.updates[state.updates.length - 1]?.row;

beforeEach(() => {
  Object.assign(state, { updates: [], rpcCalls: [], rpcResult: true, log: new Set(), oidcOk: false, updateError: null,
    subscription: { id: 's1', user_id: USER, status: 'active', plan_name: 'premium', expires_at: new Date(NOW + 2 * DAY).toISOString(), auto_renew: true, payment_attempts: 0, provider_transaction_id: TOKEN },
    google: { state: 'ACTIVE', expiryMs: NOW + 5 * DAY, autoRenew: true } });
  vi.stubGlobal('fetch', vi.fn(googleFetch));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('who may call the webhook', () => {
  it('with an audience configured, a push with no valid Google token is rejected and nothing changes', async () => {
    const r = await push(await load({ RTDN_PUSH_AUDIENCE: 'https://x.test/hook' }), sub(TYPE.REVOKED));
    expect(r.status).toBe(401);
    expect(state.updates).toEqual([]);
    expect(state.rpcCalls).toEqual([]);
  });
  it('a push with a valid Google token is accepted', async () => {
    state.oidcOk = true;
    const r = await push(await load({ RTDN_PUSH_AUDIENCE: 'https://x.test/hook' }), sub(TYPE.REVOKED), { headers: { authorization: 'Bearer good' } });
    expect(r.status).toBe(200);
    expect(state.rpcCalls[0]?.fn).toBe('handle_payment_failure');
  });
  it('the shared secret still works, and a wrong one is rejected', async () => {
    const h = await load({ RTDN_PUSH_SECRET: 's3cret' });
    expect((await push(h, sub(TYPE.REVOKED), { url: 'https://x.test/hook?token=wrong' })).status).toBe(401);
    expect((await push(h, sub(TYPE.REVOKED), { url: 'https://x.test/hook?token=s3cret', messageId: 'm-2' })).status).toBe(200);
  });
});

describe('Google\'s own subscriptionState decides, on every notification', () => {
  it('a grace period keeps the member in (payment_pending, still Premium)', async () => {
    state.google = { state: 'IN_GRACE_PERIOD', expiryMs: NOW + 3 * DAY, autoRenew: true };
    const r = await push(await load(), sub(TYPE.IN_GRACE_PERIOD));
    expect(r.status).toBe(200);
    expect(lastUpdate()).toMatchObject({ status: 'payment_pending', plan_name: 'premium' });
    expect(state.rpcCalls.find((c) => c.fn === 'handle_payment_failure')).toBeUndefined();
  });
  it('ON_HOLD takes Premium off', async () => {
    state.google = { state: 'ON_HOLD', expiryMs: NOW - DAY, autoRenew: true };
    await push(await load(), sub(TYPE.ON_HOLD));
    expect(lastUpdate()).toMatchObject({ status: 'payment_failed', plan_name: 'free', auto_renew: false });
  });
  it('PAUSED takes Premium off', async () => {
    state.google = { state: 'PAUSED', expiryMs: NOW - DAY, autoRenew: false };
    await push(await load(), sub(TYPE.PAUSED));
    expect(lastUpdate()).toMatchObject({ status: 'expired', plan_name: 'free' });
  });
  it('EXPIRED takes Premium off, even if our own end date was still ahead', async () => {
    state.google = { state: 'EXPIRED', expiryMs: NOW - DAY, autoRenew: false };
    await push(await load(), sub(TYPE.EXPIRED));
    expect(lastUpdate()).toMatchObject({ status: 'expired', plan_name: 'free' });
  });
  it('CANCELED keeps Premium until the expiry time', async () => {
    state.google = { state: 'CANCELED', expiryMs: NOW + 4 * DAY, autoRenew: false };
    await push(await load(), sub(TYPE.CANCELED));
    expect(lastUpdate()).toMatchObject({ status: 'cancelled', plan_name: 'premium', expires_at: new Date(NOW + 4 * DAY).toISOString() });
  });
  it('a stale "on hold" notice for a subscription Google now says is ACTIVE leaves the member in', async () => {
    state.google = { state: 'ACTIVE', expiryMs: NOW + 20 * DAY, autoRenew: true };
    await push(await load(), sub(TYPE.ON_HOLD));
    expect(lastUpdate()).toMatchObject({ status: 'active', plan_name: 'premium' });
  });
  it('a token Google replaced (plan switch) is not the member\'s end: nothing is taken off', async () => {
    state.google = { state: 'EXPIRED', expiryMs: NOW - DAY, autoRenew: false, replaced: true };
    await push(await load(), sub(TYPE.EXPIRED));
    expect(state.updates.some((u) => u.row.plan_name === 'free')).toBe(false);
  });
});

describe('refunds', () => {
  it('SUBSCRIPTION_REVOKED removes Premium now', async () => {
    const r = await push(await load(), sub(TYPE.REVOKED));
    expect(r.status).toBe(200);
    expect(state.rpcCalls).toEqual([{ fn: 'handle_payment_failure', args: expect.objectContaining({ p_user_id: USER }) }]);
  });
  it('a voided purchase removes Premium now', async () => {
    const r = await push(await load(), { voidedPurchaseNotification: { purchaseToken: TOKEN, orderId: 'GPA.1', productType: 1, refundType: 1 } });
    expect(r.status).toBe(200);
    expect(state.rpcCalls).toEqual([{ fn: 'handle_payment_failure', args: expect.objectContaining({ p_user_id: USER }) }]);
  });
  it('a voided one-time purchase is not ours to act on', async () => {
    await push(await load(), { voidedPurchaseNotification: { purchaseToken: TOKEN, orderId: 'GPA.2', productType: 2 } });
    expect(state.rpcCalls).toEqual([]);
  });
  it('a refund that could not be applied asks Pub/Sub to deliver it again', async () => {
    state.rpcResult = false;
    const r = await push(await load(), sub(TYPE.REVOKED));
    expect(r.status).toBe(500);
    expect(state.log.size).toBe(0);
  });
});

describe('the same notification twice changes nothing', () => {
  it('the second delivery of one Pub/Sub message is acknowledged and not applied', async () => {
    const h = await load();
    state.google = { state: 'ON_HOLD', expiryMs: NOW - DAY, autoRenew: true };
    await push(h, sub(TYPE.ON_HOLD), { messageId: 'same' });
    const writes = state.updates.length;
    expect(writes).toBeGreaterThan(0);
    const second = await push(h, sub(TYPE.ON_HOLD), { messageId: 'same' });
    expect(second.status).toBe(200);
    expect(second.json.message).toContain('already processed');
    expect(state.updates).toHaveLength(writes);
  });
});

describe('failures are not swallowed', () => {
  it('a body that is not JSON at all is acknowledged (a retry can never make it valid)', async () => {
    const res = await (await load())(new Request('https://x.test/hook', { method: 'POST', body: 'not json' }));
    expect(res.status).toBe(200);
  });
  it('a crash in the middle of handling a notification is answered 500', async () => {
    state.rpcResult = true;
    const h = await load();
    state.subscription = { id: 's1', user_id: USER, status: 'active', plan_name: 'premium', expires_at: new Date(NOW + DAY).toISOString(), auto_renew: true, payment_attempts: 0, provider_transaction_id: TOKEN };
    // make the database blow up for good: Google answers, then the write throws
    const original = state.updateError;
    Object.defineProperty(state, 'updateError', { configurable: true, get() { throw new Error('database exploded'); } });
    try {
      const r = await push(h, sub(TYPE.IN_GRACE_PERIOD));
      expect(r.status).toBe(500);
      expect(state.log.size).toBe(0);
    } finally {
      Object.defineProperty(state, 'updateError', { configurable: true, writable: true, value: original });
    }
  });
});
