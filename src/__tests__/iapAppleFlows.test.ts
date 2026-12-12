/**
 * Simulated App Store purchase flows for src/iap.ts (iOS, cordova-plugin-purchase 13.x).
 *
 * The plugin is replaced by a small fake store that behaves like v13's StoreKit 1 adapter where it matters:
 * - offer.order() RESOLVES: undefined once paid, {isError, code, message} otherwise (6777006 = sheet closed);
 * - approved() handlers are fired by the test, only for transactions still in the APPROVED state, and finish()
 *   moves a transaction to FINISHED (the plugin never re-reports a finished transaction as approved);
 * - transactions carry the app receipt on parentReceipt.nativeData.appStoreReceipt;
 * - with needAppReceipt the plugin also reports a virtual 'appstore.application' approved transaction.
 * The validator (supabase.functions.invoke('iap-receipt-validator')) answers with scripted results shaped like the
 * real functions-js ones (FunctionsHttpError carrying the Response for non-2xx answers).
 *
 * "Relaunch" = fresh copy of the module and a fresh fake plugin over the same localStorage (the page and its timers die).
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';

const h = vi.hoisted(() => ({
  user: null as { id: string } | null,
  subRow: null as Record<string, unknown> | null,
  invoke: vi.fn(),
  toast: vi.fn(),
  recordRatingNegative: vi.fn(),
}));

vi.mock('cordova-plugin-purchase', () => ({}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' },
}));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));
vi.mock('@/rating/ratingMoments', () => ({ recordRatingNegative: h.recordRatingNegative }));
vi.mock('@/integrations/supabase/client', () => {
  const query = () => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'order', 'limit']) q[m] = () => q;
    q.maybeSingle = async () => ({ data: h.subRow, error: null });
    return q;
  };
  return {
    supabase: {
      auth: {
        getUser: async () => ({ data: { user: h.user }, error: null }),
        getSession: async () => ({ data: { session: h.user ? { user: h.user } : null }, error: null }),
      },
      functions: { invoke: (name: string, options: unknown) => h.invoke(name, options) },
      from: () => query(),
    },
  };
});

// ---------------------------------------------------------------------------------------------------------------
// Fixtures

const IOS = {
  silver: { month: 'com.driplove.dating.premium.monthlysub2', week: 'com.driplove.dating.premium.silverweekly' },
  gold: { month: 'com.driplove.dating.premium.monthlysub3', week: 'com.driplove.dating.premium.goldweekly' },
} as const;
const ALL_IOS = [IOS.silver.month, IOS.silver.week, IOS.gold.month, IOS.gold.week];
const BUNDLE_ID = 'com.driplove.dating';
const APP_RECEIPT = 'MIIUBASE64APPRECEIPT==';
const USER_ID = '4f1c2d3e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const SUCCESS_URL = '/payment-success?status=successful&payment_type=iap';
const CANCELLED = 6777006;
const VALIDATOR = 'iap-receipt-validator';
const NOT_FOUND = "We couldn't find an active subscription. If you bought one before, it may have ended.";

const FAKE_TIMERS = { toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] } as Parameters<
  typeof vi.useFakeTimers
>[0];

// Captured before any faking: a real macrotask turn, so lazy imports and promise chains can settle.
const realSetTimeout = globalThis.setTimeout;
const tick = () => new Promise<void>((resolve) => realSetTimeout(resolve, 0));
async function settle(rounds = 20) {
  for (let i = 0; i < rounds; i++) await tick();
}
async function advance(ms: number) {
  await settle();
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

// Validator answers, shaped like supabase.functions.invoke results.
// (no transaction_id: the answer is not about a specific transaction. A real server echoes the one it was asked about; the tests of
// answers about a DIFFERENT transaction pass `okFor`.)
const ok = () => ({
  data: { valid: true, active: true, expires_at: '2027-01-10T10:00:00.000Z' },
  error: null,
});
const okFor = (transactionId: string) => ({
  data: { valid: true, active: true, expires_at: '2027-01-10T10:00:00.000Z', transaction_id: transactionId },
  error: null,
});
const http = (status: number, body: unknown) => ({
  data: null,
  error: new FunctionsHttpError(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })),
});
const unavailable503 = () => http(503, { valid: false, transient: true, status: 21005, error: 'Apple is temporarily unavailable' });
const invalid400 = () => http(400, { valid: false, status: 21003, error: 'Invalid receipt' });
const offline = () => ({ data: null, error: new FunctionsFetchError(new TypeError('Load failed')) });
const linkedElsewhere = () => ({
  data: {
    valid: false,
    active: false,
    error: 'This subscription is already linked to a different account. Please use the original account, or contact support.',
  },
  error: null,
});
const expired = () => ({ data: { valid: true, active: false, message: 'Subscription expired' }, error: null });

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

const pendingFlag = () => localStorage.getItem('driplove_iap_pending');
const validatorCalls = () => h.invoke.mock.calls.filter(([name]) => name === VALIDATOR);
const toastTitles = () => h.toast.mock.calls.map(([t]) => (t as { title?: unknown })?.title);

// ---------------------------------------------------------------------------------------------------------------
// Fake plugin

type OrderResult = undefined | { isError: true; code: number; message: string; productId?: string };

interface FakeTx {
  transactionId: string;
  state: 'approved' | 'finished';
  products: { id: string }[];
  parentReceipt: { nativeData: { appStoreReceipt?: string; bundleIdentifier: string } };
  finish: Mock;
}

let txSeq = 0;

function makeFakeStore() {
  const approvedHandlers: Array<(t: FakeTx) => void> = [];
  const errorHandlers: Array<(e: unknown) => void> = [];
  const orders: Array<{ productId: string; applicationUsername: unknown; obfuscator: unknown }> = [];
  const receipt = {
    platform: 'ios-appstore',
    nativeData: { appStoreReceipt: APP_RECEIPT as string | undefined, bundleIdentifier: BUNDLE_ID },
    transactions: [] as FakeTx[],
  };
  const control = {
    orderResult: async (_productId: string): Promise<OrderResult> => undefined,
    restore: async (): Promise<unknown> => undefined,
    /** The receipt iOS has written to the device (adapter.bridge.loadReceipts); undefined = none readable. */
    disk: APP_RECEIPT as string | undefined,
    /** What adapter.refreshReceipt() brings back from Apple; undefined = nothing. */
    refreshed: undefined as string | undefined,
  };

  const store: Record<string, any> = {
    autoFinishTransactions: true,
    applicationUsername: undefined,
    obfuscator: undefined,
    localReceipts: [receipt],
    products: [] as unknown[],
    register: vi.fn(),
    error: vi.fn((cb: (e: unknown) => void) => {
      errorHandlers.push(cb);
    }),
    initialize: vi.fn(),
    ready: vi.fn((cb: () => void) => cb()),
    refresh: vi.fn(),
    restorePurchases: vi.fn(() => control.restore()),
  };
  const when: Record<string, (cb: (x: any) => void) => typeof when> = {
    productUpdated: () => when,
    approved: (cb) => {
      approvedHandlers.push(cb);
      return when;
    },
    verified: () => when,
    unverified: () => when,
    finished: () => when,
    receiptUpdated: () => when,
  };
  store.when = vi.fn(() => when);

  const products = new Map<string, any>();
  for (const id of ALL_IOS) {
    const offer = {
      id: '$',
      productId: id,
      platform: 'ios-appstore',
      pricingPhases: [{ paymentMode: 'PayAsYouGo', price: '$9.99', billingPeriod: 'P1M' }],
      order: vi.fn(async () => {
        orders.push({ productId: id, applicationUsername: store.applicationUsername, obfuscator: store.obfuscator });
        const result = await control.orderResult(id);
        if (result && result.isError) errorHandlers.forEach((cb) => cb(result)); // Store.order -> triggerError
        return result;
      }),
    };
    const product = {
      id,
      platform: 'ios-appstore',
      title: id,
      canPurchase: true,
      owned: false,
      pricing: { price: '$9.99' },
      raw: { introPriceEligible: false },
      offers: [offer],
      getOffer: () => offer,
    };
    products.set(id, product);
    store.products.push(product);
  }
  store.get = vi.fn((id: string) => products.get(id));
  const refreshReceipt = vi.fn(async () => (control.refreshed ? { appStoreReceipt: control.refreshed } : undefined));
  store.getAdapter = vi.fn(() => ({
    bridge: {
      loadReceipts: (done: (r: unknown) => void, fail: () => void) => (control.disk ? done({ appStoreReceipt: control.disk }) : fail()),
    },
    refreshReceipt,
  }));

  const newTx = (productId: string, transactionId = `20000000${++txSeq}`): FakeTx => {
    const tx: FakeTx = {
      transactionId,
      state: 'approved',
      products: [{ id: productId }],
      parentReceipt: receipt,
      finish: vi.fn(async () => {
        tx.state = 'finished';
      }),
    };
    receipt.transactions.push(tx);
    return tx;
  };
  const virtualAppTx = (): FakeTx => newTx(BUNDLE_ID, 'appstore.application');

  // The plugin only reports transactions that are still APPROVED.
  const approve = (tx: FakeTx) => {
    if (tx.state !== 'approved') return;
    approvedHandlers.forEach((cb) => cb(tx));
  };

  return { store, receipt, control, orders, products, newTx, virtualAppTx, approve, refreshReceipt };
}

type IapModule = typeof import('@/iap');
type App = ReturnType<typeof makeFakeStore> & { iap: IapModule; redirects: string[]; win: Record<string, any> };

async function launchApp(): Promise<App> {
  const now = Date.now();
  vi.useRealTimers(); // the previous page (and its timers) is gone; load the module with real timers
  vi.resetModules();
  const fake = makeFakeStore();
  const redirects: string[] = [];
  const listeners = new Map<string, Array<(e: unknown) => void>>();
  const win: Record<string, any> = {
    addEventListener: (type: string, cb: (e: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), cb]),
    removeEventListener: (type: string, cb: (e: unknown) => void) => listeners.set(type, (listeners.get(type) ?? []).filter((x) => x !== cb)),
    dispatchEvent: (e: { type: string }) => {
      (listeners.get(e.type) ?? []).forEach((cb) => cb(e));
      return true;
    },
    location: {
      pathname: '/premium',
      hostname: 'localhost',
      get href() {
        return `capacitor://localhost${this.pathname}`;
      },
      set href(url: string) {
        redirects.push(url);
      },
    },
    cordova: { platformId: 'ios' },
    CdvPurchase: {
      store: fake.store,
      LogLevel: { QUIET: 0, ERROR: 1, WARNING: 2, INFO: 3, DEBUG: 4 },
      Platform: { APPLE_APPSTORE: 'ios-appstore', GOOGLE_PLAY: 'android-playstore' },
      ProductType: { PAID_SUBSCRIPTION: 'paid subscription' },
      log: { setLevel: vi.fn() },
    },
  };
  vi.stubGlobal('window', win);
  await import('@/integrations/supabase/client'); // warm the module iap.ts loads lazily
  const iap = await import('@/iap');
  vi.useFakeTimers(FAKE_TIMERS);
  vi.setSystemTime(now);
  await iap.initIAP();
  return { ...fake, iap, redirects, win };
}

/** buyPlan, then the store reports the paid transaction as approved (the plugin does so ~500ms after order() resolves). */
async function buyAndApprove(app: App, plan: 'silver' | 'gold', period: 'week' | 'month') {
  await app.iap.buyPlan(plan, period);
  const tx = app.newTx(IOS[plan][period]);
  await advance(500);
  app.approve(tx);
  await settle();
  return tx;
}

let app: App;

beforeEach(async () => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  h.user = { id: USER_ID };
  h.subRow = { plan_name: 'premium', status: 'active', expires_at: '2027-01-10T10:00:00.000Z' };
  h.invoke.mockReset();
  h.invoke.mockImplementation(async () => ok());
  h.toast.mockReset();
  h.recordRatingNegative.mockReset();
  vi.useFakeTimers(FAKE_TIMERS);
  vi.setSystemTime(new Date('2026-12-10T10:00:00.000Z'));
  app = await launchApp();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------------------------

describe('initIAP (iOS)', () => {
  it('registers the four App Store subscriptions, keeps auto-finish off and asks for the app receipt', () => {
    expect(app.store.register).toHaveBeenCalledWith(
      ALL_IOS.map((id) => ({ id, platform: 'ios-appstore', type: 'paid subscription' })),
    );
    expect(app.store.autoFinishTransactions).toBe(false);
    expect(app.store.initialize).toHaveBeenCalledWith([{ platform: 'ios-appstore', options: { needAppReceipt: true } }]);
  });
});

describe('1. buying each plan', () => {
  it.each([
    ['silver', 'month', IOS.silver.month],
    ['silver', 'week', IOS.silver.week],
    ['gold', 'month', IOS.gold.month],
    ['gold', 'week', IOS.gold.week],
  ] as const)('%s / %s orders %s, tagged with the member id; validated once, finished once, one redirect', async (plan, period, productId) => {
    await app.iap.buyPlan(plan, period);

    expect(app.orders).toEqual([{ productId, applicationUsername: USER_ID, obfuscator: 'disabled' }]);
    for (const id of ALL_IOS.filter((other) => other !== productId)) {
      expect(app.products.get(id).offers[0].order).not.toHaveBeenCalled();
    }
    expect(pendingFlag()).toBe('1');
    expect(app.win.iapPurchaseInitiated).toBe(true);

    const tx = app.newTx(productId);
    await advance(500);
    app.approve(tx);
    await settle();

    expect(validatorCalls()).toEqual([
      [
        VALIDATOR,
        {
          body: {
            receiptData: APP_RECEIPT,
            productId,
            user_id: USER_ID,
            purchaseToken: tx.transactionId,
            transactionId: tx.transactionId,
            match_transaction: true, // the server must find THIS purchase in the receipt
          },
        },
      ],
    ]);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
    expect(pendingFlag()).toBeNull();

    // A later receipt refresh: the finished transaction is not reported again, nothing else happens.
    app.approve(tx);
    await advance(60_000);
    expect(validatorCalls()).toHaveLength(1);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });

  it('validator accepted but the member row is not readable yet: still goes to the success page, and says which tier was bought', async () => {
    h.subRow = { plan_name: 'free', status: 'active', expires_at: null };
    await app.iap.buyPlan('gold', 'month');
    const tx = app.newTx(IOS.gold.month);
    await advance(500);
    app.approve(tx);
    await settle();

    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
    expect(JSON.parse(localStorage.getItem('driplove_iap_expected_plan') ?? 'null')?.plan).toBe('gold');
  });

  it('never tags a purchase with a previous account when nobody is signed in', async () => {
    app.store.applicationUsername = 'b0b0b0b0-0000-4000-8000-000000000000';
    h.user = null;
    await app.iap.buyPlan('silver', 'month');
    expect(app.orders).toEqual([{ productId: IOS.silver.month, applicationUsername: undefined, obfuscator: 'disabled' }]);
  });
});

describe('2. cancel', () => {
  it('rejects with a recognisable cancellation, clears the pending flag, finishes and redirects nothing', async () => {
    app.control.orderResult = async (productId) => ({ isError: true, code: CANCELLED, message: 'The user cancelled the order.', productId });

    const err = await app.iap.buyPlan('gold', 'month').then(
      () => null,
      (e: unknown) => e as Error & { code?: unknown; cancelled?: unknown },
    );

    expect(err).toBeInstanceOf(Error);
    expect(err?.code).toBe(CANCELLED);
    expect(err?.cancelled).toBe(true);
    expect(err?.message).toMatch(/cancel/i);
    expect(pendingFlag()).toBeNull();
    expect(app.win.iapPurchaseInitiated).toBe(false);

    // The plugin refreshes the receipt after an order: only the virtual app-receipt transaction shows up.
    const virtual = app.virtualAppTx();
    app.approve(virtual);
    await advance(1000);
    expect(validatorCalls()).toHaveLength(0);
    expect(app.redirects).toEqual([]);
  });

  it('says "cancel" even when the plugin message does not', async () => {
    app.control.orderResult = async () => ({ isError: true, code: CANCELLED, message: 'Payment sheet closed' });
    await expect(app.iap.buyPlan('silver', 'week')).rejects.toMatchObject({
      code: CANCELLED,
      cancelled: true,
      message: 'Purchase cancelled: Payment sheet closed',
    });
    expect(pendingFlag()).toBeNull();
  });

  it('a non-cancel failure is not reported as a cancellation', async () => {
    app.control.orderResult = async () => ({ isError: true, code: 6777003, message: 'Purchase failed' });
    await expect(app.iap.buyPlan('gold', 'week')).rejects.toMatchObject({ code: 6777003, cancelled: false, message: 'Purchase failed' });
    expect(pendingFlag()).toBeNull();
  });
});

describe('3. transient validator failure', () => {
  it('503 {transient:true}: never finished, the member is told calmly (not "couldn\'t confirm"); when the server is back the next pass confirms once', async () => {
    h.invoke.mockImplementation(async () => unavailable503());
    const tx = await buyAndApprove(app, 'gold', 'month');
    await advance(1500);
    await advance(5000);

    expect(validatorCalls().length).toBeGreaterThanOrEqual(3); // first try + the 2 brief retries
    expect(tx.finish).not.toHaveBeenCalled();
    expect(app.redirects).toEqual([]);
    expect(pendingFlag()).toBe('1');
    expect(toastTitles()).toContain('Your payment went through');
    expect(toastTitles().filter((title) => title === 'Your payment went through')).toHaveLength(1);
    expect(toastTitles().join('|')).not.toMatch(/Couldn't confirm/);

    // Our server is back: the next scheduled pass confirms it, with no tap on Restore.
    h.invoke.mockImplementation(async () => ok());
    await advance(60_000);

    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
    expect(pendingFlag()).toBeNull();
  });

  it('network error on the first try only: the in-call retry succeeds, finishes once, redirects once', async () => {
    h.invoke.mockImplementationOnce(async () => offline());
    const tx = await buyAndApprove(app, 'silver', 'month');
    expect(tx.finish).not.toHaveBeenCalled();
    await advance(1500);

    expect(validatorCalls()).toHaveLength(2);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });

  it('client timeouts: one request in total, not finished; after a relaunch the redelivered transaction finishes once and redirects once', async () => {
    h.invoke.mockImplementation(() => new Promise(() => {})); // the server never answers
    const tx = await buyAndApprove(app, 'gold', 'week');
    await advance(60_000);
    await advance(1500);
    await advance(60_000);
    await advance(5000);
    await advance(60_000);

    expect(validatorCalls()).toHaveLength(1); // retries wait for the same request
    expect(tx.finish).not.toHaveBeenCalled();
    expect(app.redirects).toEqual([]);
    expect(pendingFlag()).toBe('1');
    expect(toastTitles()).toContain('Your payment went through');

    // The member closes the app and opens it again a few minutes later; StoreKit redelivers the unfinished transaction.
    vi.setSystemTime(Date.now() + 3 * 60_000);
    h.invoke.mockImplementation(async () => ok());
    const relaunched = await launchApp();
    const redelivered = relaunched.newTx(IOS.gold.week, tx.transactionId);
    relaunched.approve(relaunched.virtualAppTx());
    relaunched.approve(redelivered);
    await settle();

    expect(validatorCalls()).toHaveLength(2);
    expect(validatorCalls()[1][1]).toMatchObject({ body: { productId: IOS.gold.week, transactionId: tx.transactionId } });
    expect(redelivered.finish).toHaveBeenCalledTimes(1);
    expect(relaunched.redirects).toEqual([SUCCESS_URL]);
  });
});

describe('4. validator answers that are not a confirmation', () => {
  it('400 "Invalid receipt" (an old server that has not been redeployed): NOT finished, pending kept, no scary message, retried', async () => {
    h.invoke.mockImplementation(async () => invalid400());
    const tx = await buyAndApprove(app, 'silver', 'week');
    await advance(10_000);

    expect(validatorCalls().length).toBeGreaterThanOrEqual(2); // asked again after the first pass
    expect(tx.finish).not.toHaveBeenCalled();
    expect(app.redirects).toEqual([]);
    expect(pendingFlag()).toBe('1');
    expect(toastTitles().join('|')).not.toMatch(/Couldn't confirm/);

    // The server (or the receipt) catches up: the same transaction is confirmed by a later pass.
    h.invoke.mockImplementation(async () => ok());
    await advance(60_000);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
    expect(pendingFlag()).toBeNull();
  });

  it('"pending" answers are treated like "not yet", never like a failure', async () => {
    h.invoke.mockImplementation(async () => ({ data: { valid: false, active: false, pending: true, code: 'TRANSACTION_NOT_IN_RECEIPT' }, error: null }));
    const tx = await buyAndApprove(app, 'gold', 'month');
    await advance(10_000);

    expect(tx.finish).not.toHaveBeenCalled();
    expect(pendingFlag()).toBe('1');
    expect(toastTitles().join('|')).not.toMatch(/Couldn't confirm/);
  });

  it('subscription linked to another account: finished once, no redirect, pending cleared, real reason shown', async () => {
    h.invoke.mockImplementation(async () => linkedElsewhere());
    const tx = await buyAndApprove(app, 'gold', 'month');

    expect(validatorCalls()).toHaveLength(1);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([]);
    expect(pendingFlag()).toBeNull();
    expect(toastTitles()).toContain('Linked to another account');
  });
});

describe('5. approved events that are not our purchase', () => {
  it('the virtual appstore.application transaction and unknown products are never validated, never redirect', async () => {
    await app.iap.buyPlan('gold', 'month'); // a purchase is in progress: flag set, purchase initiated
    expect(pendingFlag()).toBe('1');

    const virtual = app.virtualAppTx();
    const virtualWithOurId = app.newTx(IOS.gold.month, 'appstore.application');
    const otherApp = app.newTx('com.someone.else.coins');
    const noProducts = app.newTx(IOS.gold.month);
    noProducts.products = [];
    for (const t of [virtual, virtualWithOurId, otherApp, noProducts]) app.approve(t);
    await advance(10_000);

    expect(validatorCalls()).toHaveLength(0);
    expect(app.redirects).toEqual([]);
    expect(pendingFlag()).toBe('1'); // the real purchase can still arrive

    const paid = app.newTx(IOS.gold.month);
    app.approve(paid);
    await settle();
    expect(validatorCalls()).toHaveLength(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });

  it('on launch with nothing being bought, our own approved transactions are not validated either', async () => {
    const renewal = app.newTx(IOS.silver.month);
    app.approve(app.virtualAppTx());
    app.approve(renewal);
    await advance(10_000);
    expect(validatorCalls()).toHaveLength(0);
    expect(app.redirects).toEqual([]);
  });
});

describe('6. relaunch within 15 minutes after a cancelled purchase', () => {
  it('does not redirect to /payment-success', async () => {
    app.control.orderResult = async () => ({ isError: true, code: CANCELLED, message: 'The user cancelled the order.' });
    await expect(app.iap.buyPlan('gold', 'month')).rejects.toMatchObject({ cancelled: true });

    vi.setSystemTime(Date.now() + 5 * 60_000);
    const relaunched = await launchApp();
    // On launch StoreKit reports the app receipt and, for an existing member, an unfinished renewal.
    relaunched.approve(relaunched.virtualAppTx());
    relaunched.approve(relaunched.newTx(IOS.silver.month));
    await advance(60_000);

    expect(validatorCalls()).toHaveLength(0);
    expect(relaunched.redirects).toEqual([]);
    expect(app.redirects).toEqual([]);
  });
});

describe('7. restore', () => {
  it('active: one receipt validation, approved events during restore queued (not validated), no redirect', async () => {
    // A purchase whose validation failed transiently: its transaction is unfinished and the pending flag is set.
    h.invoke.mockImplementation(async () => unavailable503());
    const unfinished = await buyAndApprove(app, 'gold', 'month');
    await advance(6500);
    expect(validatorCalls()).toHaveLength(3);
    h.invoke.mockReset();

    const answer = deferred<ReturnType<typeof ok>>();
    h.invoke.mockImplementation(() => answer.promise);
    const old1 = app.newTx(IOS.silver.month);
    const old2 = app.newTx(IOS.silver.month);
    app.control.restore = async () => {
      // StoreKit redelivers the unfinished transaction and restores the older ones.
      app.approve(unfinished);
      app.approve(old1);
      app.approve(old2);
      return undefined;
    };

    const result = app.iap.restorePurchases();
    await settle();
    // Approved events can also land while our server is still answering (the plugin debounces them).
    const late = app.newTx(IOS.gold.month);
    app.approve(late);
    app.approve(unfinished);
    await settle();

    expect(validatorCalls()).toEqual([
      [VALIDATOR, { body: { receiptData: APP_RECEIPT, productId: '', user_id: USER_ID, purchaseToken: undefined, transactionId: undefined } }],
    ]);
    for (const t of [unfinished, old1, old2, late]) expect(t.finish).not.toHaveBeenCalled();

    answer.resolve(ok());
    await expect(result).resolves.toEqual({ restored: true, message: 'Your Premium is back.' });
    await settle();

    expect(validatorCalls()).toHaveLength(1);
    for (const t of [unfinished, old1, old2, late]) expect(t.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([]);
    expect(pendingFlag()).toBeNull();

    // After the restore nothing is pending any more: a late redelivery is not a purchase.
    const afterwards = app.newTx(IOS.gold.month);
    app.approve(afterwards);
    await advance(60_000);
    expect(validatorCalls()).toHaveLength(1);
    expect(app.redirects).toEqual([]);
  });

  it('nothing to restore (no App Store receipt): not-found message, no validation, restored transactions finished', async () => {
    app.receipt.nativeData.appStoreReceipt = undefined;
    app.control.disk = undefined; // and none on the device either
    const old = app.newTx(IOS.silver.week);
    app.control.restore = async () => {
      app.approve(old);
      return undefined;
    };

    await expect(app.iap.restorePurchases()).resolves.toEqual({ restored: false, message: NOT_FOUND });
    expect(validatorCalls()).toHaveLength(0);
    expect(old.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([]);
  });

  it('expired subscription: not-found message, no redirect', async () => {
    h.invoke.mockImplementation(async () => expired());
    await expect(app.iap.restorePurchases()).resolves.toEqual({ restored: false, message: NOT_FOUND });
    expect(validatorCalls()).toHaveLength(1);
    expect(app.redirects).toEqual([]);
  });

  it('linked to another account: the real reason is returned', async () => {
    h.invoke.mockImplementation(async () => linkedElsewhere());
    await expect(app.iap.restorePurchases()).resolves.toEqual({
      restored: false,
      message: linkedElsewhere().data.error,
    });
  });

  it('server unreachable: not reported as "nothing to restore", queued transactions stay unfinished', async () => {
    h.invoke.mockImplementation(async () => unavailable503());
    const old = app.newTx(IOS.gold.week);
    app.control.restore = async () => {
      app.approve(old);
      return undefined;
    };

    const result = app.iap.restorePurchases();
    await advance(1500);
    await advance(5000);
    const answer = await result;

    expect(validatorCalls()).toHaveLength(3);
    expect(answer.restored).toBe(false);
    expect(answer.message).not.toBe(NOT_FOUND);
    expect(answer.message).toMatch(/couldn't reach our server/i);
    expect(old.finish).not.toHaveBeenCalled();
    expect(app.redirects).toEqual([]);
  });
});

describe('8. duplicate approved events while validation is in flight', () => {
  it('one validator call, one finish, one redirect', async () => {
    const answer = deferred<ReturnType<typeof ok>>();
    h.invoke.mockImplementation(() => answer.promise);
    const tx = await buyAndApprove(app, 'silver', 'month');
    app.approve(tx);
    app.approve(tx);
    await settle();
    expect(validatorCalls()).toHaveLength(1);

    answer.resolve(ok());
    await settle();
    app.approve(tx); // already finished: the plugin no longer reports it
    await settle();

    expect(validatorCalls()).toHaveLength(1);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });
});

describe('9. late success after the client timeout', () => {
  it('answer during the second wait: picked up, one request, one finish, one redirect', async () => {
    const answer = deferred<ReturnType<typeof ok>>();
    h.invoke.mockImplementation(() => answer.promise);
    const tx = await buyAndApprove(app, 'gold', 'month');
    await advance(60_000); // client timeout #1
    await advance(1500); // retry waits for the same request
    await advance(28_500);
    answer.resolve(ok());
    await settle();

    expect(validatorCalls()).toHaveLength(1);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
    expect(toastTitles()).not.toContain('Your purchase is safe');
  });

  it('answer during the pause before the retry: picked up, no second request', async () => {
    const answer = deferred<ReturnType<typeof ok>>();
    h.invoke.mockImplementationOnce(() => answer.promise);
    const tx = await buyAndApprove(app, 'silver', 'week');
    await advance(60_000); // client timeout #1; retry in 1.5s
    await advance(500);
    answer.resolve(ok()); // the server answers while the client is pausing
    await settle();
    await advance(1000); // the retry runs

    expect(validatorCalls()).toHaveLength(1);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });

  it('a 503 that lands during the pause counts as that retry; the last retry sends one fresh request', async () => {
    const answer = deferred<ReturnType<typeof unavailable503>>();
    h.invoke.mockImplementationOnce(() => answer.promise);
    const tx = await buyAndApprove(app, 'gold', 'month');
    await advance(60_000);
    await advance(500);
    answer.resolve(unavailable503());
    await settle();
    await advance(1000); // retry 1 reads the 503, then pauses 5s
    expect(validatorCalls()).toHaveLength(1);
    await advance(5000); // retry 2: fresh request, answered ok by default

    expect(validatorCalls()).toHaveLength(2);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });

  it('after the client gave up: a redelivered approved event waits for the running request, no duplicate call', async () => {
    const answer = deferred<ReturnType<typeof ok>>();
    h.invoke.mockImplementation(() => answer.promise);
    const tx = await buyAndApprove(app, 'gold', 'week');
    await advance(60_000 + 1500 + 60_000 + 5000 + 60_000); // all three client waits time out
    expect(toastTitles()).toContain('Your payment went through');
    expect(tx.finish).not.toHaveBeenCalled();

    app.approve(tx); // the plugin re-reports the unfinished transaction while the server is still working
    await advance(10_000);
    answer.resolve(ok());
    await settle();

    expect(validatorCalls()).toHaveLength(1);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });
});

describe('10. the receipt that is sent is fresh, and a purchase is never lost', () => {
  const pending400 = () => invalid400();

  it('a stale receipt cached at launch is not sent: the one on the device is, with the transaction to match', async () => {
    app.control.disk = 'FRESH_RECEIPT_FROM_DEVICE';
    const tx = await buyAndApprove(app, 'gold', 'month');

    expect(validatorCalls()).toHaveLength(1);
    expect(validatorCalls()[0][1]).toMatchObject({
      body: { productId: IOS.gold.month, transactionId: tx.transactionId, receiptData: 'FRESH_RECEIPT_FROM_DEVICE', match_transaction: true },
    });
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });

  it('the app was just opened and the plugin has no receipt yet: the device\'s is read, the purchase still confirms first time', async () => {
    app.receipt.nativeData.appStoreReceipt = undefined;
    app.control.disk = 'RECEIPT_ON_DEVICE';
    const tx = await buyAndApprove(app, 'silver', 'week');

    expect(validatorCalls()).toHaveLength(1);
    expect(validatorCalls()[0][1]).toMatchObject({ body: { receiptData: 'RECEIPT_ON_DEVICE' } });
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });

  it('the receipt on the device does not hold the purchase yet: Apple is asked for a new one, and that one confirms', async () => {
    app.control.disk = 'OLD_RECEIPT';
    app.control.refreshed = 'NEW_RECEIPT_FROM_APPLE';
    h.invoke.mockImplementation(async (_name: string, options?: { body?: { receiptData?: string } }) => (options?.body?.receiptData === 'NEW_RECEIPT_FROM_APPLE' ? ok() : pending400()));
    const tx = await buyAndApprove(app, 'gold', 'week');

    expect(app.refreshReceipt).toHaveBeenCalledTimes(1);
    expect(validatorCalls().map(([, o]) => (o as { body: { receiptData?: string } }).body.receiptData)).toEqual(['OLD_RECEIPT', 'NEW_RECEIPT_FROM_APPLE']);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
    expect(toastTitles().join('|')).not.toMatch(/Couldn't confirm/);
  });

  it('an answer about a DIFFERENT, older transaction (the old server picking the newest in a stale receipt) does not confirm this purchase', async () => {
    h.invoke.mockImplementation(async () => okFor('1999999999'));
    const tx = await buyAndApprove(app, 'gold', 'month');
    await advance(10_000);

    expect(tx.finish).not.toHaveBeenCalled();
    expect(app.redirects).toEqual([]);
    expect(pendingFlag()).toBe('1');

    h.invoke.mockImplementation(async () => okFor(tx.transactionId));
    await advance(60_000);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });

  it('the NEW validator matches the exact purchase itself (it returns `tier`): an answer carrying the newest period of the same subscription still confirms', async () => {
    h.invoke.mockImplementation(async () => ({
      data: { valid: true, active: true, expires_at: '2027-01-10T10:00:00.000Z', transaction_id: '1999999999', tier: 'gold', period: 'month' },
      error: null,
    }));
    const tx = await buyAndApprove(app, 'gold', 'month');
    await advance(1_000);

    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });

  it('a request that throws is "not yet": the transaction stays unfinished and a later pass confirms it', async () => {
    h.invoke.mockImplementation(async () => {
      throw new Error('boom');
    });
    const tx = await buyAndApprove(app, 'silver', 'month');
    await advance(10_000);
    expect(tx.finish).not.toHaveBeenCalled();
    expect(app.redirects).toEqual([]);

    h.invoke.mockImplementation(async () => ok());
    await advance(60_000);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
  });

  it('closed and opened again an hour later: confirmed quietly (no page, no redirect) and only then finished', async () => {
    h.invoke.mockImplementation(async () => pending400());
    const tx = await buyAndApprove(app, 'gold', 'month');
    await advance(10_000);
    expect(tx.finish).not.toHaveBeenCalled();

    vi.setSystemTime(Date.now() + 60 * 60_000);
    h.invoke.mockImplementation(async () => ok());
    const relaunched = await launchApp();
    const redelivered = relaunched.newTx(IOS.gold.month, tx.transactionId);
    relaunched.approve(redelivered);
    await settle();

    expect(redelivered.finish).toHaveBeenCalledTimes(1);
    expect(relaunched.redirects).toEqual([]);
    expect(pendingFlag()).toBeNull();
  });

  it('closed and opened again an hour later, server still says "not yet": left unfinished, nothing said', async () => {
    h.invoke.mockImplementation(async () => pending400());
    const tx = await buyAndApprove(app, 'gold', 'month');
    vi.setSystemTime(Date.now() + 60 * 60_000);
    const relaunched = await launchApp();
    const redelivered = relaunched.newTx(IOS.gold.month, tx.transactionId);
    relaunched.approve(redelivered);
    await advance(10_000);

    expect(redelivered.finish).not.toHaveBeenCalled();
    expect(pendingFlag()).toBe('1');
    expect(toastTitles().join('|')).not.toMatch(/Couldn't confirm/);
  });

  it('another account signed in on this phone: the purchase of the first account is neither confirmed nor finished', async () => {
    h.invoke.mockImplementation(async () => pending400());
    const tx = await buyAndApprove(app, 'gold', 'month');
    await advance(1000);

    vi.setSystemTime(Date.now() + 5 * 60_000);
    h.user = { id: 'another-member-0000' };
    h.invoke.mockClear();
    const relaunched = await launchApp();
    const redelivered = relaunched.newTx(IOS.gold.month, tx.transactionId);
    relaunched.approve(redelivered);
    await advance(10_000);

    expect(validatorCalls()).toHaveLength(0);
    expect(redelivered.finish).not.toHaveBeenCalled();
    expect(relaunched.redirects).toEqual([]);
  });

  it('after the whole waiting window the member can ask again, and the same transaction is confirmed (button / app back in front)', async () => {
    h.invoke.mockImplementation(async () => pending400());
    const tx = await buyAndApprove(app, 'gold', 'week');
    await advance(240_000); // every scheduled pass has run
    expect(tx.finish).not.toHaveBeenCalled();
    expect(toastTitles()).toContain('Your payment went through');
    const callsBefore = validatorCalls().length;

    h.invoke.mockImplementation(async () => ok());
    const { requestPurchaseRecheck } = await import('@/utils/purchaseFlow');
    requestPurchaseRecheck();
    await settle();

    expect(validatorCalls().length).toBeGreaterThan(callsBefore);
    expect(tx.finish).toHaveBeenCalledTimes(1);
    expect(app.redirects).toEqual([SUCCESS_URL]);
    expect(pendingFlag()).toBeNull();
  });
});
