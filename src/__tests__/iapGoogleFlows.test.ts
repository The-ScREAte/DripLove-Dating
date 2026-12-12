import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canSwitchTo } from '@/constants/premiumPlans';

// Simulation of the Android (Google Play Billing) purchase flows in src/iap-google.ts against a fake
// cordova-plugin-purchase store and a scripted Supabase client. No network, no native layer.

type Answer = { data: unknown; error: unknown };
type AnswerSource = Answer | Promise<Answer> | (() => Answer | Promise<Answer>);

const h = vi.hoisted(() => {
  const state = {
    user: { id: 'user-1' } as { id: string } | null,
    /** The member's latest user_subscriptions row (both selects read it). */
    subRow: null as Record<string, unknown> | null,
    /** Scripted validator answers, consumed in order; then `defaultAnswer`. */
    answers: [] as unknown[],
    defaultAnswer: { data: { valid: true, active: true }, error: null } as unknown,
  };
  const invoke = vi.fn(async (_name: string, _opts: { body: Record<string, unknown> }) => {
    const next = state.answers.length > 0 ? state.answers.shift() : state.defaultAnswer;
    return typeof next === 'function' ? (next as () => unknown)() : next;
  });
  const selects: string[] = [];
  const supabase = {
    auth: { getUser: vi.fn(async () => ({ data: { user: state.user }, error: null })) },
    from: vi.fn((table: string) => {
      const q: Record<string, unknown> = {};
      q.select = vi.fn((cols: string) => {
        selects.push(`${table}:${cols}`);
        return q;
      });
      q.eq = vi.fn(() => q);
      q.order = vi.fn(() => q);
      q.limit = vi.fn(() => q);
      q.maybeSingle = vi.fn(async () => ({ data: table === 'user_subscriptions' ? state.subRow : null, error: null }));
      return q;
    }),
    functions: { invoke },
  };
  return { state, supabase, invoke, selects, toast: vi.fn() };
});

vi.mock('cordova-plugin-purchase', () => ({}));
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android', isNativePlatform: () => true } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: h.supabase }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));

const SUCCESS_URL = '/payment-success?status=successful&payment_type=iap';
const CANCELLED = 6777006;
const ANDROID_PRODUCTS = ['premium_monthly', 'premium_silver_weekly', 'premium_gold', 'premium_gold_weekly'];
const NOW = new Date('2026-12-10T12:00:00Z');
const ENTITLED_ROW = { plan_name: 'premium', status: 'active', expires_at: '2027-01-10T12:00:00Z' };

const ok = (data: Record<string, unknown> = { valid: true, active: true }): Answer => ({ data, error: null });
const http503 = (): Answer => ({ data: null, error: { name: 'FunctionsHttpError', message: 'Edge Function returned a non-2xx status code', context: { status: 503 } } });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    key: (i: number) => Array.from(m.keys())[i] ?? null,
    removeItem: (k: string) => void m.delete(k),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
  };
}

/** Lets the code under test run its awaits (dynamic imports, mocked I/O) to completion. setImmediate is not faked. */
async function settle(rounds = 30) {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
}

interface FakeReceipt {
  purchaseToken: string;
  transactions: FakeTx[];
}
interface FakeTx {
  transactionId: string;
  products: { id: string }[];
  isAcknowledged: boolean;
  parentReceipt: FakeReceipt;
  finish: ReturnType<typeof vi.fn>;
}
interface FakeOffer {
  id: string;
  productId: string;
  pricingPhases: { paymentMode: string }[];
  order: ReturnType<typeof vi.fn>;
}
interface FakeProduct {
  id: string;
  canPurchase: boolean;
  owned: boolean;
  offers: FakeOffer[];
  getOffer: () => FakeOffer | undefined;
}

let txSeq = 0;

function createFakeStore(productIds: string[] = ANDROID_PRODUCTS) {
  const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  const chain: Record<string, (cb: (...args: unknown[]) => void) => unknown> = {};
  for (const ev of ['productUpdated', 'approved', 'pending', 'verified', 'unverified', 'finished', 'receiptUpdated']) {
    chain[ev] = (cb) => {
      handlers.set(ev, [...(handlers.get(ev) ?? []), cb]);
      return chain;
    };
  }
  const products = new Map<string, FakeProduct>();
  const localReceipts: FakeReceipt[] = [];
  /** What every offer.order() resolves with (undefined = Google Play UI completed). */
  let orderResult: unknown = undefined;
  /** When set, restorePurchases() waits on it before replaying the owned purchases. */
  let restoreGate: Promise<void> | null = null;

  const fire = (ev: string, ...args: unknown[]) => (handlers.get(ev) ?? []).forEach((cb) => cb(...args));

  for (const id of productIds) {
    const offer: FakeOffer = {
      id: `${id}@base`,
      productId: id,
      pricingPhases: [{ paymentMode: 'PayAsYouGo' }],
      order: vi.fn(async (_additionalData?: unknown) => orderResult),
    };
    products.set(id, { id, canPurchase: true, owned: false, offers: [offer], getOffer: () => offer });
  }

  const store = {
    register: vi.fn(),
    error: vi.fn(),
    // a relaunch (fresh module) subscribes again; the previous app instance is gone
    when: vi.fn(() => {
      handlers.clear();
      return chain;
    }),
    initialize: vi.fn(),
    ready: vi.fn((cb: () => void) => cb()),
    refresh: vi.fn(),
    // Like the plugin: re-reads Google's purchases and reports each unacknowledged one as approved again.
    restorePurchases: vi.fn(async () => {
      if (restoreGate) await restoreGate;
      for (const r of localReceipts) for (const t of r.transactions) if (!t.isAcknowledged) fire('approved', t);
    }),
    get: vi.fn((id: string) => products.get(id)),
    get products() {
      return [...products.values()];
    },
    localReceipts,
  };

  /** A purchase Google reported for `productId` (not yet in the local receipts). */
  const tx = (productId: string, token: string, opts: { acknowledged?: boolean } = {}): FakeTx => {
    const receipt: FakeReceipt = { purchaseToken: token, transactions: [] };
    const t: FakeTx = {
      transactionId: `GPA.${++txSeq}`,
      products: [{ id: productId }],
      isAcknowledged: opts.acknowledged ?? false,
      parentReceipt: receipt,
      finish: vi.fn(() => {
        t.isAcknowledged = true;
      }),
    };
    receipt.transactions.push(t);
    return t;
  };

  return {
    store,
    products,
    offerOf: (id: string) => (products.get(id) as FakeProduct).offers[0],
    tx,
    /** The member owns `productId` (in the local receipts, product.owned = true). */
    own(productId: string, token: string, opts: { acknowledged?: boolean } = {}) {
      const t = tx(productId, token, opts);
      localReceipts.push(t.parentReceipt);
      (products.get(productId) as FakeProduct).owned = true;
      return t;
    },
    approve: (t: unknown) => fire('approved', t),
    setOrderResult(r: unknown) {
      orderResult = r;
    },
    setRestoreGate(p: Promise<void> | null) {
      restoreGate = p;
    },
  };
}

type Fake = ReturnType<typeof createFakeStore>;

let win: any;
let redirects: string[];

/** Fresh app launch: new module state, new window, store initialised through initGoogleIAP(). */
async function launch(fake: Fake | null = createFakeStore(), opts: { keepStorage?: boolean; replacementModeEnum?: boolean } = {}) {
  vi.resetModules();
  redirects = [];
  const location = {
    pathname: '/premium',
    hostname: 'app.driplove.test',
    get href() {
      return `https://app.driplove.test${this.pathname}`;
    },
    set href(v: string) {
      redirects.push(v);
    },
  };
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  win = {
    addEventListener: (type: string, cb: (e: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), cb]),
    removeEventListener: (type: string, cb: (e: unknown) => void) => listeners.set(type, (listeners.get(type) ?? []).filter((x) => x !== cb)),
    dispatchEvent: (e: { type: string }) => {
      (listeners.get(e.type) ?? []).forEach((cb) => cb(e));
      return true;
    },
    cordova: { platformId: 'android' },
    location,
    CdvPurchase: fake
      ? {
          store: fake.store,
          Platform: { GOOGLE_PLAY: 'android-playstore' },
          ProductType: { PAID_SUBSCRIPTION: 'paid subscription' },
          ErrorCode: { PAYMENT_CANCELLED: CANCELLED },
          ...(opts.replacementModeEnum === false
            ? {}
            : { GooglePlay: { ReplacementMode: { WITH_TIME_PRORATION: 'IMMEDIATE_WITH_TIME_PRORATION' } } }),
        }
      : undefined,
  };
  vi.stubGlobal('window', win);
  if (!opts.keepStorage) vi.stubGlobal('localStorage', memoryStorage());
  const iap = await import('@/iap-google');
  await iap.initGoogleIAP();
  return iap;
}

const validatorBodies = () => h.invoke.mock.calls.map((c) => c[1].body);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  h.state.user = { id: 'user-1' };
  h.state.subRow = { ...ENTITLED_ROW };
  h.state.answers = [];
  h.state.defaultAnswer = ok();
  h.invoke.mockClear();
  h.supabase.from.mockClear();
  h.supabase.auth.getUser.mockClear();
  h.selects.length = 0;
  h.toast.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('initGoogleIAP', () => {
  it('registers every Android plan as a Google Play subscription and resolves once the store is ready', async () => {
    const fake = createFakeStore();
    await launch(fake);
    const registered = (fake.store.register.mock.calls[0][0] as Array<{ id: string; platform: string; type: string }>).map((p) => p.id);
    expect(registered).toEqual(expect.arrayContaining(ANDROID_PRODUCTS));
    expect(fake.store.initialize).toHaveBeenCalledWith([{ platform: 'android-playstore' }]);
    expect(win.googleIapInitialized).toBe(true);
  });
});

describe('1. buying each plan', () => {
  it.each([
    ['silver', 'month', 'premium_monthly'],
    ['silver', 'week', 'premium_silver_weekly'],
    ['gold', 'month', 'premium_gold'],
    ['gold', 'week', 'premium_gold_weekly'],
  ] as const)('%s / %s orders %s, finishes once after the validator confirms, redirects once', async (plan, period, productId) => {
    const fake = createFakeStore();
    const iap = await launch(fake);

    await iap.buyGooglePlan(plan, period);

    expect(fake.offerOf(productId).order).toHaveBeenCalledTimes(1);
    expect(fake.offerOf(productId).order).toHaveBeenCalledWith(undefined); // owns nothing: nothing to replace
    for (const other of ANDROID_PRODUCTS.filter((id) => id !== productId)) expect(fake.offerOf(other).order).not.toHaveBeenCalled();
    expect(localStorage.getItem('driplove_google_iap_pending')).toBe('1');
    expect(localStorage.getItem('driplove_iap_user_id')).toBe('user-1');

    const t = fake.tx(productId, `tok-${productId}`);
    fake.approve(t);
    await settle();

    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledWith('google-iap-validator', {
      body: { receiptData: `tok-${productId}`, productId, purchaseToken: `tok-${productId}`, transactionId: t.transactionId, user_id: 'user-1' },
    });
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([SUCCESS_URL]);
    expect(localStorage.getItem('driplove_google_iap_pending')).toBeNull();
    expect(localStorage.getItem('driplove_iap_user_id')).toBeNull();
    expect(localStorage.getItem('driplove_google_iap_completed')).toBe('1');
    expect(h.toast).not.toHaveBeenCalled();
    expect(win.googleIapValidationInProgress).toBe(false);
  });

  it('still goes to the success page when the validator says valid but the member row is not readable yet (it waits for the row)', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    h.state.subRow = { plan_name: 'free', status: 'active', expires_at: null };
    await iap.buyGooglePlan('gold', 'month');
    const t = fake.tx('premium_gold', 'tok-g');
    fake.approve(t);
    await settle();
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual(['/payment-success?status=successful&payment_type=iap']);
    // and it tells the success page which tier was bought, so a Silver member upgrading to Gold is not shown the old tier
    expect(JSON.parse(localStorage.getItem('driplove_iap_expected_plan') ?? 'null')?.plan).toBe('gold');
  });
});

describe('2. user cancels', () => {
  it.each([
    ['USER_CANCELED'],
    ['BillingResponse 1'], // a message without "cancel": the code alone identifies it
    [''],
  ])('order resolving {isError, code 6777006, message %j} throws a cancellation, clears pending, no finish, no redirect', async (message) => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    fake.setOrderResult({ isError: true, code: CANCELLED, message });

    const err = await iap.buyGooglePlan('gold', 'month').then(
      () => null,
      (e: unknown) => e as Error & { code?: unknown },
    );

    expect(err).toBeInstanceOf(Error);
    expect(err?.message.toLowerCase()).toContain('cancel');
    expect(err?.code).toBe(CANCELLED);
    expect(localStorage.getItem('driplove_google_iap_pending')).toBeNull();
    expect(localStorage.getItem('driplove_google_iap_pending_ts')).toBeNull();
    expect(win.googleIapPurchaseInitiated).toBe(false);
    await settle();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(redirects).toEqual([]);
  });

  it('a non-cancel order failure throws its own message (not a cancellation)', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    fake.setOrderResult({ isError: true, code: 6777003, message: 'Item unavailable' });
    await expect(iap.buyGooglePlan('silver', 'month')).rejects.toThrow('Item unavailable');
    expect(localStorage.getItem('driplove_google_iap_pending')).toBeNull();
  });
});

describe('3. validator transient failure', () => {
  it('503 on every retry: not finished, no redirect, "purchase is safe" toast; a later redelivery that succeeds finishes it once', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('gold', 'month');
    h.state.answers = [http503(), http503(), http503(), http503(), http503(), http503()];

    const t = fake.tx('premium_gold', 'tok-gold');
    fake.approve(t);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1500);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(3); // first try + 2 retries
    // not settled: one more look after a moment (3 s), again with its own brief retries
    await vi.advanceTimersByTimeAsync(3000);
    await settle();
    await vi.advanceTimersByTimeAsync(1500);
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    await settle();

    expect(h.invoke).toHaveBeenCalledTimes(6);
    expect(t.finish).not.toHaveBeenCalled();
    expect(redirects).toEqual([]);
    expect(h.toast).toHaveBeenCalledTimes(1);
    expect(h.toast.mock.calls[0][0].title).toBe('Your purchase is safe');
    expect(localStorage.getItem('driplove_google_iap_pending')).toBe('1'); // still waiting for this purchase

    // The plugin redelivers the still-unacknowledged purchase (receipt refresh); the server is back.
    fake.approve(t);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(7);
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([SUCCESS_URL]);
  });

  it('a 503 followed by success within the retry window finishes once', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('silver', 'week');
    h.state.answers = [http503(), ok()];
    const t = fake.tx('premium_silver_weekly', 'tok-sw');
    fake.approve(t);
    await settle();
    await vi.advanceTimersByTimeAsync(1500);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(2);
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([SUCCESS_URL]);
  });

  it('{valid:false, transient:true} as data is not settled: not finished, no redirect', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('gold', 'week');
    h.state.answers = [ok({ valid: false, active: false, transient: true, error: 'Google verification is temporarily unavailable.' })];
    const t = fake.tx('premium_gold_weekly', 'tok-gw');
    fake.approve(t);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(t.finish).not.toHaveBeenCalled();
    expect(redirects).toEqual([]);
  });

  it('the validator call throwing (network) leaves it unacknowledged', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('gold', 'month');
    h.state.answers = [() => Promise.reject(new Error('boom'))];
    const t = fake.tx('premium_gold', 'tok-throw');
    fake.approve(t);
    await settle();
    expect(t.finish).not.toHaveBeenCalled();
    expect(redirects).toEqual([]);
  });
});

describe('4. validator definitive "not ours"', () => {
  it('{valid:false, definitive:true}: finished, no redirect', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('silver', 'month');
    h.state.answers = [ok({ valid: false, active: false, definitive: true, error: 'Google verification failed' })];
    const t = fake.tx('premium_monthly', 'tok-foreign');
    fake.approve(t);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([]);
    expect(h.toast.mock.calls[0][0].title).toBe("Couldn't confirm your purchase yet");
  });

  it('"already linked to a different account": finished, no redirect, explains it', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('gold', 'month');
    h.state.answers = [ok({ valid: false, active: false, error: 'This subscription is already linked to a different account.' })];
    const t = fake.tx('premium_gold', 'tok-linked');
    fake.approve(t);
    await settle();
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([]);
    expect(h.toast.mock.calls[0][0].title).toBe('Linked to another account');
  });
});

describe('5. plan switch replaces only the member\'s own subscription', () => {
  const replacement = (oldPurchaseToken: string) => ({ googlePlay: { oldPurchaseToken, replacementMode: 'IMMEDIATE_WITH_TIME_PRORATION' } });

  it('owns premium_monthly with their own token: Gold is ordered replacing it with IMMEDIATE_WITH_TIME_PRORATION', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    fake.own('premium_monthly', 'tok-silver', { acknowledged: true });
    h.state.subRow = { ...ENTITLED_ROW, provider_transaction_id: 'tok-silver', payment_method: 'google' };

    await iap.buyGooglePlan('gold', 'month');

    expect(fake.offerOf('premium_gold').order).toHaveBeenCalledTimes(1);
    expect(fake.offerOf('premium_gold').order).toHaveBeenCalledWith(replacement('tok-silver'));
    expect(h.selects).toContain('user_subscriptions:provider_transaction_id, payment_method');
  });

  it('falls back to the literal mode name when the plugin enum is missing', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake, { replacementModeEnum: false });
    fake.own('premium_monthly', 'tok-silver', { acknowledged: true });
    h.state.subRow = { ...ENTITLED_ROW, provider_transaction_id: 'tok-silver', payment_method: 'google' };
    await iap.buyGooglePlan('gold', 'week');
    expect(fake.offerOf('premium_gold_weekly').order).toHaveBeenCalledWith(replacement('tok-silver'));
  });

  it('weekly -> monthly on the same tier also replaces', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    fake.own('premium_silver_weekly', 'tok-sw', { acknowledged: true });
    h.state.subRow = { ...ENTITLED_ROW, provider_transaction_id: 'tok-sw', payment_method: 'google' };
    await iap.buyGooglePlan('silver', 'month');
    expect(fake.offerOf('premium_monthly').order).toHaveBeenCalledWith(replacement('tok-sw'));
  });

  // Every switch the Premium page offers (canSwitchTo) replaces the member's OWN purchase, whatever the tier or period change.
  const ANDROID_ID = {
    silver: { week: 'premium_silver_weekly', month: 'premium_monthly' },
    gold: { week: 'premium_gold_weekly', month: 'premium_gold' },
  } as const;
  const TIERS = ['silver', 'gold'] as const;
  const PERIODS_ALL = ['week', 'month'] as const;
  const allowedSwitches = TIERS.flatMap((hp) =>
    PERIODS_ALL.flatMap((hper) =>
      TIERS.flatMap((tp) =>
        PERIODS_ALL.filter((tper) => canSwitchTo({ plan: hp, period: hper }, tp, tper)).map((tper) => [hp, hper, tp, tper] as const),
      ),
    ),
  );

  it('the table of switches is the one the owner agreed (6 in all)', () => {
    expect(allowedSwitches.map((x) => x.join(' ')).sort()).toEqual([
      'gold week gold month',
      'gold week silver month',
      'silver month gold month',
      'silver week gold month',
      'silver week gold week',
      'silver week silver month',
    ].sort());
  });

  it.each(allowedSwitches)('holding %s %s and switching to %s %s orders the new plan REPLACING only the member\'s own purchase', async (heldPlan, heldPeriod, plan, period) => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    fake.own(ANDROID_ID[heldPlan][heldPeriod], 'tok-mine', { acknowledged: true });
    fake.own(heldPlan === 'gold' ? ANDROID_ID.silver.month : ANDROID_ID.gold.month, 'tok-someone-else', { acknowledged: true }); // another account's plan on this phone
    h.state.subRow = { ...ENTITLED_ROW, provider_transaction_id: 'tok-mine', payment_method: 'google' };

    await iap.buyGooglePlan(plan, period);

    expect(fake.offerOf(ANDROID_ID[plan][period]).order).toHaveBeenCalledTimes(1);
    expect(fake.offerOf(ANDROID_ID[plan][period]).order).toHaveBeenCalledWith(replacement('tok-mine'));
  });

  it('a member holding an older alias of Silver monthly (monthly) switching to Gold weekly is replaced too', async () => {
    const fake = createFakeStore(['monthly', ...ANDROID_PRODUCTS]);
    const iap = await launch(fake);
    fake.own('monthly', 'tok-alias', { acknowledged: true });
    h.state.subRow = { ...ENTITLED_ROW, provider_transaction_id: 'tok-alias', payment_method: 'google' };
    await iap.buyGooglePlan('gold', 'week');
    expect(fake.offerOf('premium_gold_weekly').order).toHaveBeenCalledWith(replacement('tok-alias'));
  });

  it('picks the owned subscription that is theirs when the phone holds two', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    fake.own('premium_monthly', 'tok-other-account', { acknowledged: true });
    fake.own('premium_gold_weekly', 'tok-mine', { acknowledged: true });
    h.state.subRow = { ...ENTITLED_ROW, provider_transaction_id: 'tok-mine', payment_method: 'google' };
    await iap.buyGooglePlan('gold', 'month');
    expect(fake.offerOf('premium_gold').order).toHaveBeenCalledWith(replacement('tok-mine'));
  });

  it.each([
    ['the owned token belongs to a different account', { provider_transaction_id: 'tok-someone-else', payment_method: 'google' }],
    ['the member pays by card (not Google)', { provider_transaction_id: 'tok-silver', payment_method: 'paystack' }],
    ['the member has no subscription row', null],
  ])('no replacement data when %s', async (_label, row) => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    fake.own('premium_monthly', 'tok-silver', { acknowledged: true });
    h.state.subRow = row ? { ...ENTITLED_ROW, ...row } : null;
    await iap.buyGooglePlan('gold', 'month');
    expect(fake.offerOf('premium_gold').order).toHaveBeenCalledTimes(1);
    expect(fake.offerOf('premium_gold').order).toHaveBeenCalledWith(undefined);
  });

  it('no replacement data when signed out (cannot tell whose it is)', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    fake.own('premium_monthly', 'tok-silver', { acknowledged: true });
    h.state.subRow = { ...ENTITLED_ROW, provider_transaction_id: 'tok-silver', payment_method: 'google' };
    h.state.user = null;
    await iap.buyGooglePlan('gold', 'month');
    expect(fake.offerOf('premium_gold').order).toHaveBeenCalledWith(undefined);
  });
});

describe('6. approved purchase the member did not just start (relaunch)', () => {
  it('validated silently: finished only on success, no redirect, no toast', async () => {
    const fake = createFakeStore();
    await launch(fake);
    const t = fake.own('premium_gold', 'tok-relaunch');
    fake.approve(t);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(validatorBodies()[0]).toMatchObject({ productId: 'premium_gold', purchaseToken: 'tok-relaunch', user_id: 'user-1' });
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([]);
    expect(h.toast).not.toHaveBeenCalled();
    expect(h.selects).not.toContain('user_subscriptions:plan_name, status, expires_at');
  });

  it('silent transient failure: not finished, no toast, no redirect', async () => {
    const fake = createFakeStore();
    await launch(fake);
    h.state.answers = [http503(), http503(), http503()];
    const t = fake.own('premium_monthly', 'tok-relaunch-2');
    fake.approve(t);
    await settle();
    await vi.advanceTimersByTimeAsync(1500);
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(3);
    expect(t.finish).not.toHaveBeenCalled();
    expect(h.toast).not.toHaveBeenCalled();
    expect(redirects).toEqual([]);
  });

  it('a purchase started more than 15 minutes ago (pending expired) is silent too', async () => {
    const fake = createFakeStore();
    let iap = await launch(fake);
    fake.setOrderResult(undefined);
    await iap.buyGooglePlan('silver', 'month'); // the app is then killed behind the Play UI
    vi.setSystemTime(new Date(NOW.getTime() + 20 * 60 * 1000));
    iap = await launch(fake, { keepStorage: true });
    const t = fake.own('premium_monthly', 'tok-late');
    fake.approve(t);
    await settle();
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([]);
    expect(localStorage.getItem('driplove_google_iap_pending')).toBeNull();
  });

  it('within the pending window (WebView reloaded behind the Play UI) it is interactive: one redirect', async () => {
    const fake = createFakeStore();
    let iap = await launch(fake);
    await iap.buyGooglePlan('gold', 'month');
    vi.setSystemTime(new Date(NOW.getTime() + 2 * 60 * 1000));
    iap = await launch(fake, { keepStorage: true });
    const t = fake.own('premium_gold', 'tok-reload');
    fake.approve(t);
    await settle();
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([SUCCESS_URL]);
  });

  it('a purchase another account on this phone started is left alone', async () => {
    const fake = createFakeStore();
    await launch(fake);
    localStorage.setItem('driplove_iap_user_id', 'user-2');
    const t = fake.own('premium_gold', 'tok-user2');
    fake.approve(t);
    await settle();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(t.finish).not.toHaveBeenCalled();
  });

  it('signed out: left unacknowledged, no validator call', async () => {
    const fake = createFakeStore();
    await launch(fake);
    h.state.user = null;
    const t = fake.own('premium_gold', 'tok-signed-out');
    fake.approve(t);
    await settle();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(t.finish).not.toHaveBeenCalled();
  });

  it('already acknowledged or not ours: no validator call', async () => {
    const fake = createFakeStore();
    await launch(fake);
    const acked = fake.own('premium_monthly', 'tok-acked', { acknowledged: true });
    const foreign = fake.tx('some_other_app_product', 'tok-foreign');
    fake.approve(acked);
    fake.approve(foreign);
    await settle();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(redirects).toEqual([]);
  });

  it('no purchase token: left unacknowledged, no validator call', async () => {
    const fake = createFakeStore();
    await launch(fake);
    const t = { transactionId: 'GPA.x', products: [{ id: 'premium_gold' }], isAcknowledged: false, finish: vi.fn() };
    fake.approve(t);
    await settle();
    expect(h.invoke).not.toHaveBeenCalled();
    expect(t.finish).not.toHaveBeenCalled();
  });
});

describe('7. restore', () => {
  it('owns Silver and Gold: Gold validated first and alone, no redirect, approved handler stays out of it', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    const silver = fake.own('premium_monthly', 'tok-silver');
    const gold = fake.own('premium_gold', 'tok-gold');

    const result = await iap.restoreGooglePurchases();
    await settle();

    expect(result).toEqual({ restored: true, message: 'Your Premium is back.' });
    expect(fake.store.restorePurchases).toHaveBeenCalledTimes(1);
    expect(h.invoke).toHaveBeenCalledTimes(1); // replayed approved events did not validate in parallel
    expect(validatorBodies()[0]).toMatchObject({ productId: 'premium_gold', purchaseToken: 'tok-gold', transactionId: gold.transactionId });
    expect(gold.finish).toHaveBeenCalledTimes(1);
    expect(silver.finish).not.toHaveBeenCalled();
    expect(redirects.length).toBeLessThanOrEqual(1);
    expect(redirects).toEqual([]);
    expect(win.googleIapFlow).toBeUndefined();
  });

  it('Gold expired: then Silver; Gold acknowledged (settled answer), Silver restores', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    const silver = fake.own('premium_monthly', 'tok-silver');
    const gold = fake.own('premium_gold', 'tok-gold');
    h.state.answers = [ok({ valid: true, active: false }), ok()];

    const result = await iap.restoreGooglePurchases();

    expect(result.restored).toBe(true);
    expect(validatorBodies().map((b) => b.productId)).toEqual(['premium_gold', 'premium_monthly']);
    expect(gold.finish).toHaveBeenCalledTimes(1);
    expect(silver.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([]);
  });

  it('server unreachable: nothing finished, says so', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    const gold = fake.own('premium_gold', 'tok-gold');
    h.state.defaultAnswer = http503();
    const pending = iap.restoreGooglePurchases();
    await settle();
    await vi.advanceTimersByTimeAsync(10_000); // the brief transient retries
    await settle();
    const result = await pending;
    expect(result.restored).toBe(false);
    expect(result.message).toContain("couldn't reach our server");
    expect(gold.finish).not.toHaveBeenCalled();
  });

  it('a purchase validation ending mid-restore does not re-open the approved handler (no parallel validation)', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('gold', 'month');
    // The Gold purchase came back but the server is down: the interactive validation is retrying.
    h.state.answers = [http503(), http503(), http503()];
    const gold = fake.own('premium_gold', 'tok-gold');
    fake.approve(gold);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(1);

    // The member taps Restore while it retries; Google's purchase list is slow to come back.
    const gate = deferred<void>();
    fake.setRestoreGate(gate.promise);
    const restoring = iap.restoreGooglePurchases();
    await settle();
    expect(win.googleIapFlow).toBe('restore');

    // The purchase validation gives up during the restore.
    await vi.advanceTimersByTimeAsync(1500);
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(3);
    expect(win.googleIapFlow).toBe('restore'); // still the restore's: the approved handler stays out

    // Google answers; the plugin replays the unacknowledged Gold purchase as approved; the server is back.
    h.state.answers = [];
    gate.resolve();
    const result = await restoring;
    await settle();

    expect(result.restored).toBe(true);
    expect(h.invoke).toHaveBeenCalledTimes(4); // only the restore's own validation
    expect(gold.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([]);
  });
});

describe('8. duplicate approved events', () => {
  it('the same purchase reported several times: one validator call in flight, finished once, one redirect', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('gold', 'month');
    const answer = deferred<Answer>();
    h.state.answers = [() => answer.promise];

    const t = fake.tx('premium_gold', 'tok-dup');
    const sameTokenNewObject = { ...t, finish: vi.fn() }; // a receipt refresh builds a new Transaction object
    fake.approve(t);
    fake.approve(t);
    fake.approve(sameTokenNewObject);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(1);

    answer.resolve(ok());
    await settle();
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(sameTokenNewObject.finish).not.toHaveBeenCalled();
    expect(redirects).toEqual([SUCCESS_URL]);

    // Reported again after the acknowledgement: nothing to do.
    fake.approve(t);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([SUCCESS_URL]);
  });
});

describe('9. no product available', () => {
  it('the store has none of the plan\'s products: clear error, pending cleared, nothing ordered', async () => {
    const fake = createFakeStore(['premium_monthly']); // Gold not set up in Play Console
    const iap = await launch(fake);
    await expect(iap.buyGooglePlan('gold', 'month')).rejects.toThrow(/No valid subscription product available/);
    expect(localStorage.getItem('driplove_google_iap_pending')).toBeNull();
    expect(win.googleIapPurchaseInitiated).toBe(false);
    expect(fake.offerOf('premium_monthly').order).not.toHaveBeenCalled();
  });

  it('the product exists but cannot be purchased: same clear error', async () => {
    const fake = createFakeStore();
    for (const p of fake.products.values()) p.canPurchase = false;
    const iap = await launch(fake);
    await expect(iap.buyGooglePlan('silver', 'week')).rejects.toThrow(/No valid subscription product available/);
    expect(localStorage.getItem('driplove_google_iap_pending')).toBeNull();
  });

  it('no store at all: "Store not initialized"', async () => {
    const iap = await launch(null);
    await expect(iap.buyGooglePlan('gold', 'month')).rejects.toThrow('Store not initialized');
  });
});

describe('10. "not yet" is never a failure, and the purchase is never lost', () => {
  const notYet = (): Answer => ok({ valid: false, active: false, pending: true, code: 'PURCHASE_NOT_VISIBLE_YET' });

  it('Google\'s side lags a few seconds: the second look 3 s later confirms, finished once, one redirect, nothing scary said', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('gold', 'week');
    h.state.answers = [notYet(), ok()];
    const t = fake.tx('premium_gold_weekly', 'tok-lag');
    fake.approve(t);
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(1);
    expect(t.finish).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3000);
    await settle();

    expect(h.invoke).toHaveBeenCalledTimes(2);
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([SUCCESS_URL]);
    expect(h.toast).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('driplove_iap_expected_plan') ?? 'null')).toMatchObject({ plan: 'gold', period: 'week' });
  });

  it('still "not yet" after both looks: never acknowledged, one calm message (not "couldn\'t confirm"), and "check again" confirms it', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('silver', 'month');
    h.state.answers = [notYet(), notYet()];
    const t = fake.tx('premium_monthly', 'tok-slow');
    fake.approve(t);
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    await settle();

    expect(h.invoke).toHaveBeenCalledTimes(2);
    expect(t.finish).not.toHaveBeenCalled();
    expect(redirects).toEqual([]);
    expect(localStorage.getItem('driplove_google_iap_pending')).toBe('1');
    expect(h.toast.mock.calls.map((c) => c[0].title)).toEqual(['Your payment went through']);

    win.dispatchEvent(new Event('driplove:purchase-recheck')); // "Check access again" on the progress page
    await settle();

    expect(h.invoke).toHaveBeenCalledTimes(3);
    expect(t.finish).toHaveBeenCalledTimes(1);
    expect(redirects).toEqual([SUCCESS_URL]);
    expect(localStorage.getItem('driplove_google_iap_pending')).toBeNull();
  });

  it('a purchase settled by a re-check is not asked about again by the next re-check', async () => {
    const fake = createFakeStore();
    const iap = await launch(fake);
    await iap.buyGooglePlan('silver', 'month');
    h.state.answers = [notYet(), notYet(), ok()];
    fake.approve(fake.tx('premium_monthly', 'tok-once'));
    await settle();
    await vi.advanceTimersByTimeAsync(3000);
    await settle();
    win.dispatchEvent(new Event('driplove:purchase-recheck'));
    await settle();
    win.dispatchEvent(new Event('driplove:purchase-recheck'));
    await settle();
    expect(h.invoke).toHaveBeenCalledTimes(3);
  });
});
