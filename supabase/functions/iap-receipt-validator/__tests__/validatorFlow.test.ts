/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles for the Deno handler */
// End-to-end tests of the real iap-receipt-validator handler: a fake database, a fake Apple and a fake JWS verifier.
// The guarantee under test: confirming a purchase NEVER downgrades a member, a stale receipt is "not yet" (never a
// failure), and Restore + old installed app versions keep behaving as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NOW = Date.now();
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;

// ---- fakes ------------------------------------------------------------------------------------------------------
const state = {
  handler: null as null | ((req: Request) => Promise<Response>),
  upserts: [] as Record<string, unknown>[],
  rpcCalls: [] as { fn: string; args: unknown }[],
  payments: [] as Record<string, unknown>[],
  existingSub: null as Record<string, unknown> | null,
  linkedError: false,
  verifyImpl: (async () => { throw new Error('no verifier'); }) as (jws: string) => Promise<unknown>,
};

function makeDb() {
  const q = (table: string) => {
    const b: any = { table, filters: {} as Record<string, unknown> };
    b.select = () => b;
    b.eq = (k: string, v: unknown) => { b.filters[k] = v; return b; };
    b.in = () => b;
    b.limit = () => b;
    b.maybeSingle = async () => ({ data: table === 'user_subscriptions' ? state.existingSub : null, error: null });
    b.single = async () => {
      if (table === 'profiles') return { data: { id: USER, country_code: 'GH' }, error: null };
      if (table === 'payment_config') return { data: { premium_price_monthly: 56, currency: 'GHS' }, error: null };
      if (table === 'subscription_payments') return { data: { id: 'pay1' }, error: null };
      return { data: null, error: null };
    };
    b.upsert = async (row: Record<string, unknown>) => {
      state.upserts.push(row);
      return { error: state.linkedError ? { message: 'IAP_SUBSCRIPTION_ALREADY_LINKED' } : null };
    };
    b.insert = (row: Record<string, unknown>) => { state.payments.push(row); return b; };
    b.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null }); // awaited .in().limit()
    return b;
  };
  return {
    from: q,
    rpc: async (fn: string, args: unknown) => { state.rpcCalls.push({ fn, args }); return { data: null, error: null }; },
    auth: { getUser: async (token: string) => (token === 'good' ? { data: { user: { id: USER } }, error: null } : { data: { user: null }, error: new Error('bad') }) },
  };
}

vi.mock('https://deno.land/std@0.177.0/http/server.ts', () => ({ serve: (h: (req: Request) => Promise<Response>) => { state.handler = h; } }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.45.0', () => ({ createClient: () => makeDb() }));
vi.mock('../../_shared/apple-jws-verify.ts', () => ({ verifyAppleSignedPayload: (jws: string) => state.verifyImpl(jws) }));
vi.mock('../../_shared/tier-column.ts', () => ({ tierColumnFields: async () => ({}) }));

// ---- Apple fake -------------------------------------------------------------------------------------------------
type Tx = Record<string, string | undefined>;
const apple = {
  verifyStatus: 0,
  bundleId: 'com.driplove.dating' as string | undefined,
  inApp: [] as Tx[],
  pendingRenewal: [] as Record<string, string>[],
  serverApi: { status: 404, body: {} as unknown },
  calls: [] as string[],
};

const tx = (o: Tx = {}): Tx => ({
  product_id: 'com.driplove.dating.premium.monthlysub2',
  transaction_id: '2000000100000001',
  original_transaction_id: '2000000100000001',
  purchase_date_ms: String(NOW - 5 * MIN),
  expires_date_ms: String(NOW + 30 * DAY),
  ...o,
});
const OLD_EXPIRED = (): Tx => tx({ transaction_id: '1000000000000001', original_transaction_id: '1000000000000001', purchase_date_ms: String(NOW - 90 * DAY), expires_date_ms: String(NOW - 60 * DAY) });

const defaultFetch = async (url: string) => {
  apple.calls.push(String(url));
  if (String(url).includes('verifyReceipt')) {
    return new Response(JSON.stringify({
      status: apple.verifyStatus,
      receipt: { bundle_id: apple.bundleId, in_app: apple.inApp },
      latest_receipt_info: apple.inApp,
      pending_renewal_info: apple.pendingRenewal,
    }), { status: 200 });
  }
  return new Response(JSON.stringify(apple.serverApi.body), { status: apple.serverApi.status });
};
const fetchMock = vi.fn(defaultFetch);

async function p256Pem() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  let bin = '';
  for (const b of der) bin += String.fromCharCode(b);
  return `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;
}

async function load(env: Record<string, string> = {}) {
  vi.resetModules();
  state.handler = null;
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] } };
  await import('../index');
  return state.handler!;
}

const call = async (h: (r: Request) => Promise<Response>, body: Record<string, unknown>, opts: { token?: string | null } = {}) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.token !== null) headers.Authorization = `Bearer ${opts.token ?? 'good'}`;
  const res = await h(new Request('https://x.test/f', { method: 'POST', headers, body: JSON.stringify(body) }));
  return { status: res.status, json: await res.json() as Record<string, any> };
};

const downgraded = () => state.rpcCalls.some((c) => c.fn === 'handle_payment_failure');

beforeEach(() => {
  Object.assign(state, { upserts: [], rpcCalls: [], payments: [], existingSub: null, linkedError: false, verifyImpl: async () => { throw new Error('no verifier'); } });
  Object.assign(apple, { verifyStatus: 0, bundleId: 'com.driplove.dating', inApp: [], pendingRenewal: [], serverApi: { status: 404, body: {} }, calls: [] });
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(defaultFetch);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const newApp = (extra: Record<string, unknown> = {}) => ({
  receiptData: 'RECEIPT', productId: 'com.driplove.dating.premium.monthlysub2', transactionId: '2000000100000001',
  purchaseToken: '2000000100000001', user_id: USER, match_transaction: true, ...extra,
});
const oldApp = () => ({ receiptData: 'RECEIPT', productId: 'com.driplove.dating.premium.monthlysub2', transactionId: '2000000100000001', purchaseToken: '2000000100000001', user_id: USER });

describe('purchase check: the purchase IS in the receipt', () => {
  it('activates exactly that purchase and returns tier + period', async () => {
    apple.inApp = [OLD_EXPIRED(), tx()];
    const r = await call(await load(), newApp());
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ valid: true, active: true, transaction_id: '2000000100000001', tier: 'silver', period: 'month' });
    expect(state.upserts).toHaveLength(1);
    expect(state.upserts[0]).toMatchObject({ provider_transaction_id: '2000000100000001', plan_name: 'premium', status: 'active', payment_method: 'apple', latest_receipt_data: 'RECEIPT' });
    expect(downgraded()).toBe(false);
  });
  it('records the payment once', async () => {
    apple.inApp = [tx()];
    await call(await load(), newApp());
    expect(state.payments).toHaveLength(1);
    expect(state.payments[0]).toMatchObject({ transaction_id: 'iap_2000000100000001', payment_method: 'apple' });
    expect(state.rpcCalls.some((c) => c.fn === 'process_referral_commission')).toBe(true);
  });
  it('a trial/intro purchase is activated but earns no commission', async () => {
    apple.inApp = [tx({ is_trial_period: 'true' })];
    const r = await call(await load(), newApp());
    expect(r.json).toMatchObject({ valid: true, active: true });
    expect(state.upserts[0]).toMatchObject({ is_trial: true });
    expect(state.payments).toHaveLength(0);
  });
  it('a Gold weekly purchase reports gold / week', async () => {
    apple.inApp = [tx({ product_id: 'com.driplove.dating.premium.goldweekly' })];
    const r = await call(await load(), newApp({ productId: 'com.driplove.dating.premium.goldweekly' }));
    expect(r.json).toMatchObject({ active: true, tier: 'gold', period: 'week' });
  });
  it('cancelled auto-renew is stored as cancelled but still active', async () => {
    apple.inApp = [tx()];
    apple.pendingRenewal = [{ original_transaction_id: '2000000100000001', auto_renew_status: '0' }];
    await call(await load(), newApp());
    expect(state.upserts[0]).toMatchObject({ status: 'cancelled', auto_renew: false });
  });
  it('already processed: no second write, flagged', async () => {
    apple.inApp = [tx()];
    state.existingSub = { id: 's', provider_transaction_id: '2000000100000001', plan_name: 'premium', status: 'active', expires_at: new Date(NOW + 30 * DAY).toISOString() };
    const r = await call(await load(), newApp());
    expect(r.json).toMatchObject({ valid: true, active: true, already_processed: true });
    expect(state.upserts).toHaveLength(0);
  });
  it('a matched OLD period of a renewed subscription activates the newest period', async () => {
    const p1 = tx({ transaction_id: '3000000000000001', original_transaction_id: '3000000000000001', purchase_date_ms: String(NOW - 40 * DAY), expires_date_ms: String(NOW - 10 * DAY) });
    const p2 = tx({ transaction_id: '3000000000000002', original_transaction_id: '3000000000000001', purchase_date_ms: String(NOW - 10 * DAY), expires_date_ms: String(NOW + 20 * DAY) });
    apple.inApp = [p1, p2];
    const r = await call(await load(), newApp({ transactionId: '3000000000000001' }));
    expect(r.json).toMatchObject({ active: true, transaction_id: '3000000000000002' });
  });
  it('the "already linked to another account" trigger is a normal 200 answer', async () => {
    apple.inApp = [tx()];
    state.linkedError = true;
    const r = await call(await load(), newApp());
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ valid: false, active: false });
    expect(String(r.json.error).toLowerCase()).toContain('already linked');
  });
});

describe('purchase check: a STALE receipt (the bug) never fails the member and never downgrades', () => {
  it('new app: the purchase is not in the receipt -> pending, nothing written, no downgrade', async () => {
    apple.inApp = [OLD_EXPIRED()];
    const r = await call(await load(), newApp());
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ valid: false, active: false, pending: true, code: 'TRANSACTION_NOT_IN_RECEIPT' });
    expect(state.upserts).toHaveLength(0);
    expect(downgraded()).toBe(false);
  });
  it('OLD installed app: an expired newest transaction answers "not active" WITHOUT downgrading (was: downgrade)', async () => {
    apple.inApp = [OLD_EXPIRED()];
    const r = await call(await load(), oldApp());
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ valid: true, active: false, pending: true });
    expect(downgraded()).toBe(false);
    expect(state.upserts).toHaveLength(0);
  });
  it('OLD installed app: an ACTIVE newest transaction is still activated (previous behaviour)', async () => {
    apple.inApp = [tx({ transaction_id: '9000000000000009', original_transaction_id: '9000000000000009' })];
    const r = await call(await load(), oldApp()); // asks for ...0001, receipt has ...0009
    expect(r.json).toMatchObject({ valid: true, active: true, transaction_id: '9000000000000009' });
  });
  it('allow_unmatched keeps the newest-active behaviour for the last re-check', async () => {
    apple.inApp = [tx({ transaction_id: '9000000000000009', original_transaction_id: '9000000000000009' })];
    const r = await call(await load(), newApp({ allow_unmatched: true }));
    expect(r.json).toMatchObject({ active: true });
  });
  it('an empty receipt is "not yet" (200 pending), not a 400', async () => {
    apple.inApp = [];
    const r = await call(await load(), newApp());
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ valid: false, active: false, pending: true });
    expect(downgraded()).toBe(false);
  });
  it('an expired purchase that IS matched is inactive+pending and never downgrades', async () => {
    apple.inApp = [OLD_EXPIRED()];
    const r = await call(await load(), newApp({ transactionId: '1000000000000001' }));
    expect(r.json).toMatchObject({ valid: true, active: false, pending: true });
    expect(downgraded()).toBe(false);
  });
  it('a refunded purchase is inactive and never downgrades', async () => {
    apple.inApp = [tx({ cancellation_date_ms: String(NOW - DAY) })];
    const r = await call(await load(), newApp());
    expect(r.json).toMatchObject({ valid: true, active: false, pending: true });
    expect(downgraded()).toBe(false);
  });
  it('Apple answering "try again" (21002) is a transient 503, never a failure', async () => {
    apple.verifyStatus = 21002;
    const r = await call(await load(), newApp());
    expect(r.status).toBe(503);
    expect(r.json).toMatchObject({ transient: true });
    expect(downgraded()).toBe(false);
  });
  it('a receipt Apple cannot read (21004) on a purchase check is pending, with no downgrade', async () => {
    apple.verifyStatus = 21004;
    const r = await call(await load(), newApp());
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ pending: true });
    expect(downgraded()).toBe(false);
  });
  it('even a DEFINITIVE failure (21006) on a purchase check never downgrades', async () => {
    apple.verifyStatus = 21006;
    const r = await call(await load(), newApp());
    expect(r.json).toMatchObject({ pending: true });
    expect(downgraded()).toBe(false);
  });
  it('Apple unreachable (network) on a purchase check is a transient 503', async () => {
    fetchMock.mockImplementationOnce(async () => { throw new Error('offline'); });
    const r = await call(await load(), newApp());
    expect(r.status).toBe(503);
    expect(r.json).toMatchObject({ transient: true });
  });
});

describe('purchase check: asking Apple for the transaction by id (needs the four Apple secrets)', () => {
  const secrets = async () => ({ APPLE_IAP_KEY_ID: 'K', APPLE_IAP_ISSUER_ID: 'I', APPLE_IAP_PRIVATE_KEY: await p256Pem(), APPLE_BUNDLE_ID: 'com.driplove.dating' });
  const signedPayload = (o: Record<string, unknown> = {}) => ({
    transactionId: '2000000100000001', originalTransactionId: '2000000100000001', productId: 'com.driplove.dating.premium.monthlysub2',
    bundleId: 'com.driplove.dating', purchaseDate: NOW - 2 * MIN, expiresDate: NOW + 30 * DAY, appAccountToken: USER, ...o,
  });

  it('a stale receipt + the Server API confirms the purchase -> activated, receipt not required', async () => {
    apple.inApp = [OLD_EXPIRED()];
    apple.serverApi = { status: 200, body: { signedTransactionInfo: 'jws' } };
    state.verifyImpl = async () => signedPayload();
    const r = await call(await load(await secrets()), newApp());
    expect(r.json).toMatchObject({ valid: true, active: true, transaction_id: '2000000100000001', tier: 'silver' });
    expect(apple.calls.some((u) => u.includes('/inApps/v1/transactions/2000000100000001'))).toBe(true);
    expect(state.upserts[0]).not.toHaveProperty('latest_receipt_data');
    expect(downgraded()).toBe(false);
  });
  it('the sandbox is tried when production says 404', async () => {
    apple.inApp = [];
    fetchMock.mockImplementation(async (url: string) => {
      apple.calls.push(String(url));
      if (String(url).includes('verifyReceipt')) return new Response(JSON.stringify({ status: 0, receipt: { bundle_id: apple.bundleId, in_app: [] }, latest_receipt_info: [] }), { status: 200 });
      return String(url).includes('sandbox') ? new Response(JSON.stringify({ signedTransactionInfo: 'jws' }), { status: 200 }) : new Response('{}', { status: 404 });
    });
    state.verifyImpl = async () => signedPayload();
    const r = await call(await load(await secrets()), newApp());
    expect(r.json).toMatchObject({ active: true });
    expect(apple.calls.filter((u) => u.includes('/inApps/')).length).toBe(2);
  });
  it('Apple 5xx on the Server API is a transient 503', async () => {
    apple.inApp = [];
    apple.serverApi = { status: 503, body: {} };
    const r = await call(await load(await secrets()), newApp());
    expect(r.status).toBe(503);
    expect(r.json).toMatchObject({ transient: true });
  });
  it('a purchase tied to a different member is "already linked" (the app shows the right toast)', async () => {
    apple.inApp = [];
    apple.serverApi = { status: 200, body: { signedTransactionInfo: 'jws' } };
    state.verifyImpl = async () => signedPayload({ appAccountToken: OTHER });
    const r = await call(await load(await secrets()), newApp());
    expect(r.status).toBe(200);
    expect(String(r.json.error).toLowerCase()).toContain('already linked');
    expect(state.upserts).toHaveLength(0);
  });
  it("another app's bundle in the signed transaction is rejected", async () => {
    apple.inApp = [];
    apple.serverApi = { status: 200, body: { signedTransactionInfo: 'jws' } };
    state.verifyImpl = async () => signedPayload({ bundleId: 'com.other.app' });
    const r = await call(await load(await secrets()), newApp());
    expect(r.status).toBe(400);
    expect(state.upserts).toHaveLength(0);
  });
  it('without an account token it needs a proven session and a fresh purchase', async () => {
    apple.inApp = [];
    apple.serverApi = { status: 200, body: { signedTransactionInfo: 'jws' } };
    state.verifyImpl = async () => signedPayload({ appAccountToken: undefined, purchaseDate: NOW - 2 * DAY });
    const stale = await call(await load(await secrets()), newApp());
    expect(stale.json).toMatchObject({ pending: true });
    expect(state.upserts).toHaveLength(0);
    state.verifyImpl = async () => signedPayload({ appAccountToken: undefined });
    const noSession = await call(await load(await secrets()), newApp(), { token: null });
    expect(noSession.json.valid).toBe(false);
    expect(state.upserts).toHaveLength(0);
    const ok = await call(await load(await secrets()), newApp());
    expect(ok.json).toMatchObject({ active: true });
  });
  it('a refused Apple key is a setup problem: pending, never a failure', async () => {
    apple.inApp = [];
    apple.serverApi = { status: 401, body: {} };
    const r = await call(await load(await secrets()), newApp());
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ pending: true });
    expect(downgraded()).toBe(false);
  });
  it('WITHOUT the Apple secrets the Server API is never called: the answer is pending', async () => {
    apple.inApp = [OLD_EXPIRED()];
    const r = await call(await load({}), newApp());
    expect(r.json).toMatchObject({ pending: true, code: 'TRANSACTION_NOT_IN_RECEIPT' });
    expect(apple.calls.some((u) => u.includes('/inApps/'))).toBe(false);
  });
});

describe('StoreKit 2 signedTransaction', () => {
  const payload = (o: Record<string, unknown> = {}) => ({
    transactionId: '2000000100000001', originalTransactionId: '2000000100000001', productId: 'com.driplove.dating.premium.monthlysub2',
    bundleId: 'com.driplove.dating', purchaseDate: NOW - 2 * MIN, expiresDate: NOW + 30 * DAY, appAccountToken: USER, ...o,
  });
  it('verifies and activates, without touching the stored receipt', async () => {
    state.verifyImpl = async () => payload();
    const r = await call(await load(), { signedTransaction: 'a.b.c', user_id: USER });
    expect(r.json).toMatchObject({ valid: true, active: true, tier: 'silver', period: 'month' });
    expect(state.upserts[0]).not.toHaveProperty('latest_receipt_data');
    expect(apple.calls).toHaveLength(0);
  });
  it('a JWS that fails verification is a 400', async () => {
    const r = await call(await load(), { signedTransaction: 'forged', user_id: USER });
    expect(r.status).toBe(400);
    expect(state.upserts).toHaveLength(0);
  });
  it('an expired or revoked signed transaction is inactive, with no downgrade', async () => {
    state.verifyImpl = async () => payload({ revocationDate: NOW - MIN });
    const r = await call(await load(), { signedTransaction: 'a.b.c' });
    expect(r.json).toMatchObject({ valid: true, active: false, pending: true });
    expect(downgraded()).toBe(false);
  });
  it('offerType 1 is stored as a trial', async () => {
    state.verifyImpl = async () => payload({ offerType: 1 });
    await call(await load(), { signedTransaction: 'a.b.c' });
    expect(state.upserts[0]).toMatchObject({ is_trial: true });
  });
  it('a different member\'s purchase is "already linked"', async () => {
    state.verifyImpl = async () => payload({ appAccountToken: OTHER });
    const r = await call(await load(), { signedTransaction: 'a.b.c' });
    expect(String(r.json.error).toLowerCase()).toContain('already linked');
  });
});

describe('Restore (a receipt without a transaction id): behaviour unchanged', () => {
  it('activates the newest active subscription', async () => {
    apple.inApp = [OLD_EXPIRED(), tx()];
    const r = await call(await load(), { receiptData: 'RECEIPT', productId: 'x', user_id: USER });
    expect(r.json).toMatchObject({ valid: true, active: true, transaction_id: '2000000100000001' });
  });
  it('an expired newest subscription still downgrades a proven session (restore only)', async () => {
    apple.inApp = [OLD_EXPIRED()];
    const r = await call(await load(), { receiptData: 'RECEIPT', user_id: USER });
    expect(r.json).toMatchObject({ valid: true, active: false, message: 'Subscription expired' });
    expect(downgraded()).toBe(true);
  });
  it('...but not through the unauthenticated body user_id fallback', async () => {
    apple.inApp = [OLD_EXPIRED()];
    await call(await load(), { receiptData: 'RECEIPT', user_id: USER }, { token: null });
    expect(downgraded()).toBe(false);
  });
  it('...and not inside a billing grace period', async () => {
    apple.inApp = [OLD_EXPIRED()];
    apple.pendingRenewal = [{ original_transaction_id: '1000000000000001', grace_period_expires_date_ms: String(NOW + DAY) }];
    await call(await load(), { receiptData: 'RECEIPT', user_id: USER });
    expect(downgraded()).toBe(false);
  });
  it('Apple 21006 (expired) downgrades a proven session; 21005 is a transient 503 with no downgrade', async () => {
    apple.verifyStatus = 21006;
    const gone = await call(await load(), { receiptData: 'RECEIPT', user_id: USER });
    expect(gone.status).toBe(400);
    expect(downgraded()).toBe(true);
    state.rpcCalls = [];
    apple.verifyStatus = 21005;
    const retry = await call(await load(), { receiptData: 'RECEIPT', user_id: USER });
    expect(retry.status).toBe(503);
    expect(downgraded()).toBe(false);
  });
  it('no relevant transactions is still a 400 for a restore', async () => {
    apple.inApp = [];
    const r = await call(await load(), { receiptData: 'RECEIPT', user_id: USER });
    expect(r.status).toBe(400);
  });
  it('a non-numeric fallback transaction id (iap_<time>) is treated as a restore', async () => {
    apple.inApp = [OLD_EXPIRED()];
    await call(await load(), { receiptData: 'RECEIPT', transactionId: 'iap_1765000000000', user_id: USER });
    expect(downgraded()).toBe(true);
  });
});

describe('request hygiene', () => {
  it('no receipt and no signed transaction is a 400', async () => {
    const r = await call(await load(), { user_id: USER });
    expect(r.status).toBe(400);
  });
  it('no identity at all is a 401', async () => {
    const r = await call(await load(), { receiptData: 'R' }, { token: null });
    expect(r.status).toBe(401);
  });
  it('a receipt for another app is rejected when APPLE_BUNDLE_ID is configured', async () => {
    apple.bundleId = 'com.other.app';
    apple.inApp = [tx()];
    const r = await call(await load({ APPLE_BUNDLE_ID: 'com.driplove.dating' }), newApp());
    expect(r.status).toBe(400);
    expect(state.upserts).toHaveLength(0);
  });
  it('...and is not checked when it is not configured (previous behaviour)', async () => {
    apple.bundleId = 'com.other.app';
    apple.inApp = [tx()];
    const r = await call(await load({}), newApp());
    expect(r.json).toMatchObject({ active: true });
  });
});
