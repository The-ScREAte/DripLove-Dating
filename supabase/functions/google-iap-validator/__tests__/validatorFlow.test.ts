/* eslint-disable @typescript-eslint/no-explicit-any -- test doubles for the Deno handler */
// The real google-iap-validator handler with a fake database and a fake Google. What must hold: a purchase that Google still
// has PENDING is never granted (and never acknowledged), a paid one is granted and then acknowledged by the server, and a
// purchase already live on another account is refused.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER = '11111111-1111-4111-8111-111111111111';
const NOW = Date.now();
const DAY = 24 * 60 * 60 * 1000;
const TOKEN = 'purchase-token-bbbbbbbbbbbbbbbbbbbb';

const state = {
  handler: null as null | ((req: Request) => Promise<Response>),
  upserts: [] as Record<string, any>[],
  linkedError: false,
  google: { state: 'ACTIVE', expiryMs: NOW + 7 * DAY, autoRenew: true, ack: 'PENDING' as 'PENDING' | 'ACKNOWLEDGED', paymentState: 1 as number | undefined },
  acks: [] as string[],
};

function makeDb() {
  const q = (table: string) => {
    const b: any = {};
    b.select = () => b; b.eq = () => b; b.in = () => b; b.limit = () => b;
    b.single = async () => (table === 'payment_config' ? { data: { premium_price_monthly: 56, currency: 'GHS' }, error: null } : { data: null, error: null });
    b.maybeSingle = async () => ({ data: null, error: null });
    b.upsert = async (row: Record<string, any>) => {
      if (table === 'user_subscriptions') state.upserts.push(row);
      return { error: state.linkedError ? { message: 'IAP_SUBSCRIPTION_ALREADY_LINKED' } : null };
    };
    b.insert = () => b;
    b.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null });
    return b;
  };
  return {
    from: q,
    rpc: async () => ({ data: null, error: null }),
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
  };
}

vi.mock('https://deno.land/std@0.177.0/http/server.ts', () => ({ serve: (h: (req: Request) => Promise<Response>) => { state.handler = h; } }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.45.0', () => ({ createClient: () => makeDb() }));
vi.mock('../../_shared/tier-column.ts', () => ({ tierColumnFields: async () => ({ tier: 'gold', billing_period: 'month' }) }));

async function rsaPem() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  let bin = '';
  for (const b of der) bin += String.fromCharCode(b);
  return `-----BEGIN PRIVATE KEY-----\n${btoa(bin)}\n-----END PRIVATE KEY-----`;
}

const googleFetch = async (url: string, init?: RequestInit) => {
  const u = String(url);
  if (u.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
  if (u.endsWith(':acknowledge') && init?.method === 'POST') { state.acks.push(u); return new Response('{}', { status: 200 }); }
  if (u.includes('/subscriptionsv2/tokens/')) {
    return new Response(JSON.stringify({
      subscriptionState: `SUBSCRIPTION_STATE_${state.google.state}`,
      acknowledgementState: `ACKNOWLEDGEMENT_STATE_${state.google.ack}`,
      startTime: new Date(NOW - DAY).toISOString(),
      lineItems: [{ productId: 'premium_gold', expiryTime: new Date(state.google.expiryMs).toISOString(), autoRenewingPlan: { autoRenewEnabled: state.google.autoRenew } }],
    }), { status: 200 });
  }
  return new Response(JSON.stringify({ paymentState: state.google.paymentState }), { status: 200 });
};

async function load() {
  vi.resetModules();
  state.handler = null;
  const sa = btoa(JSON.stringify({ client_email: 'svc@x.iam', private_key: await rsaPem() }));
  const env: Record<string, string> = { GOOGLE_PLAY_SERVICE_ACCOUNT: sa, GOOGLE_PACKAGE_NAME: 'com.driplove.dating' };
  (globalThis as any).Deno = { env: { get: (k: string) => env[k] } };
  await import('../index');
  return state.handler!;
}

const validate = async (h: (r: Request) => Promise<Response>) => {
  const res = await h(new Request('https://x.test/v', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer good' },
    body: JSON.stringify({ productId: 'premium_gold', purchaseToken: TOKEN, transactionId: 'GPA.1' }),
  }));
  return { status: res.status, json: await res.json() as Record<string, any> };
};

beforeEach(() => {
  Object.assign(state, { upserts: [], linkedError: false, acks: [], google: { state: 'ACTIVE', expiryMs: NOW + 7 * DAY, autoRenew: true, ack: 'PENDING', paymentState: 1 } });
  vi.stubGlobal('fetch', vi.fn(googleFetch));
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('google-iap-validator: only a paid purchase is granted', () => {
  it('an ACTIVE purchase is granted, then acknowledged by the server', async () => {
    const r = await validate(await load());
    expect(r.json).toMatchObject({ valid: true, active: true });
    expect(state.upserts).toHaveLength(1);
    expect(state.upserts[0]).toMatchObject({ status: 'active', plan_name: 'premium', provider_transaction_id: TOKEN, payment_method: 'google' });
    expect(state.acks).toHaveLength(1);
    expect(state.acks[0]).toContain('/subscriptions/premium_gold/tokens/');
  });
  it('a purchase Google still has PENDING is NOT granted and NOT acknowledged, and the app is told to wait (not to finish it)', async () => {
    state.google.state = 'PENDING';
    const r = await validate(await load());
    expect(r.json).toMatchObject({ valid: false, active: false, pending: true });
    expect(r.json.definitive).toBeUndefined();
    expect(state.upserts).toHaveLength(0);
    expect(state.acks).toHaveLength(0);
  });
  it('the older answer with paymentState 0 (pending) is not granted either', async () => {
    state.google.state = 'UNKNOWN_STATE';
    state.google.paymentState = 0;
    const r = await validate(await load());
    expect(r.json).toMatchObject({ valid: false, pending: true });
    expect(state.upserts).toHaveLength(0);
  });
  it('a subscription on hold or expired is not Premium', async () => {
    for (const s of ['ON_HOLD', 'EXPIRED', 'PAUSED']) {
      state.google.state = s;
      const r = await validate(await load());
      expect(r.json).toMatchObject({ valid: true, active: false });
    }
    expect(state.upserts).toHaveLength(0);
  });
  it('a purchase already acknowledged is not acknowledged again', async () => {
    state.google.ack = 'ACKNOWLEDGED';
    await validate(await load());
    expect(state.upserts).toHaveLength(1);
    expect(state.acks).toHaveLength(0);
  });
  it('a purchase already live on another account is refused, and not acknowledged', async () => {
    state.linkedError = true;
    const r = await validate(await load());
    expect(r.json.valid).toBe(false);
    expect(r.json.error).toContain('already linked');
    expect(state.acks).toHaveLength(0);
  });
});
