import { describe, expect, it } from 'vitest';
import {
  LINKED_ELSEWHERE_ERROR,
  RECENT_PURCHASE_WINDOW_MS,
  activationTxFromReceipt,
  classifyRequest,
  effectiveTransaction,
  findTransaction,
  identityDecision,
  inactivePendingBody,
  isActiveTx,
  isNumericTransactionId,
  isTransientVerifyReceiptStatus,
  isWithinWindow,
  linkedElsewhereBody,
  mapAppleServerApiStatus,
  mayDowngrade,
  newestTransaction,
  pendingBody,
  receiptBundleMismatch,
  rejectionResponse,
  resolveExpiryMs,
  validateSignedTransaction,
  wantsExactTransaction,
  type ReceiptTx,
} from '../iap-purchase-check';

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const PRODUCTS = ['com.driplove.dating.premium.monthlysub2', 'com.driplove.dating.premium.monthlysub3'];

const tx = (over: Partial<ReceiptTx> = {}): ReceiptTx => ({
  product_id: 'com.driplove.dating.premium.monthlysub2',
  transaction_id: '2000000100000001',
  original_transaction_id: '2000000100000001',
  purchase_date_ms: String(NOW - 5 * MIN),
  expires_date_ms: String(NOW + 30 * DAY),
  ...over,
});

describe('classifyRequest: which kind of request is this', () => {
  it('a signed transaction wins over everything', () => {
    expect(classifyRequest({ signedTransaction: 'a.b.c', receiptData: 'r', transactionId: '2000000100000001' })).toBe('signed');
  });
  it('a receipt with a numeric transaction id is a purchase check', () => {
    expect(classifyRequest({ receiptData: 'r', transactionId: '2000000100000001' })).toBe('purchase_check');
    expect(classifyRequest({ receiptData: 'r', transactionId: 2000000100000001 })).toBe('purchase_check');
  });
  it('a receipt alone is a restore', () => {
    expect(classifyRequest({ receiptData: 'r' })).toBe('restore');
  });
  it("the app's own fallback ids (iap_<time>) are not Apple transaction ids, so that request is a restore", () => {
    expect(isNumericTransactionId('iap_1765000000000')).toBe(false);
    expect(classifyRequest({ receiptData: 'r', transactionId: 'iap_1765000000000' })).toBe('restore');
  });
  it('nothing usable is invalid', () => {
    expect(classifyRequest({})).toBe('invalid');
    expect(classifyRequest(null)).toBe('invalid');
    expect(classifyRequest({ receiptData: '' })).toBe('invalid');
    expect(classifyRequest({ transactionId: '2000000100000001' })).toBe('invalid');
  });
  it('an OLD installed app (receipt + transactionId + purchaseToken + user_id, no flags) is a purchase check that wants the newest', () => {
    const old = { receiptData: 'r', productId: 'com.driplove.dating.premium.monthlysub2', transactionId: '2000000100000001', purchaseToken: '2000000100000001', user_id: USER };
    expect(classifyRequest(old)).toBe('purchase_check');
    expect(wantsExactTransaction(old)).toBe(false);
  });
  it('a new app version asks for the exact transaction unless it allows unmatched', () => {
    expect(wantsExactTransaction({ match_transaction: true })).toBe(true);
    expect(wantsExactTransaction({ match_transaction: true, allow_unmatched: true })).toBe(false);
    expect(wantsExactTransaction({})).toBe(false);
  });
});

describe('matching the purchase in the receipt', () => {
  const older = tx({ transaction_id: '1000000000000001', original_transaction_id: '1000000000000001', purchase_date_ms: String(NOW - 90 * DAY), expires_date_ms: String(NOW - 60 * DAY) });
  const fresh = tx();

  it('finds the exact transaction, not the newest or the oldest', () => {
    expect(findTransaction([older, fresh], '1000000000000001')).toBe(older);
    expect(findTransaction([older, fresh], '2000000100000001')).toBe(fresh);
  });
  it('a STALE receipt (loaded before the purchase) does not contain it: nothing matches', () => {
    expect(findTransaction([older], '2000000100000001')).toBeUndefined();
    expect(findTransaction([], '2000000100000001')).toBeUndefined();
    expect(findTransaction([older], '')).toBeUndefined();
  });
  it('newestTransaction is the latest purchase', () => {
    expect(newestTransaction([older, fresh])).toBe(fresh);
  });
  it('a matched OLD period of a subscription that has renewed activates its newest period', () => {
    const p1 = tx({ transaction_id: '3000000000000001', original_transaction_id: '3000000000000001', purchase_date_ms: String(NOW - 40 * DAY), expires_date_ms: String(NOW - 10 * DAY) });
    const p2 = tx({ transaction_id: '3000000000000002', original_transaction_id: '3000000000000001', purchase_date_ms: String(NOW - 10 * DAY), expires_date_ms: String(NOW + 20 * DAY) });
    expect(effectiveTransaction([p1, p2], p1)).toBe(p2);
  });
  it('a different subscription in the same receipt is not mixed in', () => {
    const gold = tx({ product_id: 'com.driplove.dating.premium.monthlysub3', transaction_id: '4000000000000001', original_transaction_id: '4000000000000001', purchase_date_ms: String(NOW - MIN) });
    expect(effectiveTransaction([fresh, gold], fresh)).toBe(fresh);
  });
});

describe('active / refunded / expiry', () => {
  it('active while the expiry is in the future and nothing refunded it', () => {
    expect(isActiveTx(activationTxFromReceipt([tx()], tx(), true), NOW)).toBe(true);
  });
  it('expired is not active', () => {
    const e = tx({ expires_date_ms: String(NOW - 1) });
    expect(isActiveTx(activationTxFromReceipt([e], e, true), NOW)).toBe(false);
  });
  it('a cancellation date on ANY copy of the transaction means refunded', () => {
    const copyWithDate = tx({ cancellation_date_ms: String(NOW - DAY) });
    const t = tx();
    const a = activationTxFromReceipt([t, copyWithDate], t, true);
    expect(a.isRefunded).toBe(true);
    expect(isActiveTx(a, NOW)).toBe(false);
  });
  it('trial / intro flags are carried through', () => {
    const t = tx({ is_trial_period: 'true' });
    expect(activationTxFromReceipt([t], t, true).isTrial).toBe(true);
    const i = tx({ is_in_intro_offer_period: 'true' });
    expect(activationTxFromReceipt([i], i, true).isTrial).toBe(true);
    expect(activationTxFromReceipt([tx()], tx(), true).isTrial).toBe(false);
  });
  it('with no expiry from Apple the product period counts from now', () => {
    const t = activationTxFromReceipt([tx()], tx({ expires_date_ms: undefined }), true);
    expect(resolveExpiryMs(t, NOW)).toBeGreaterThan(NOW + 25 * DAY);
  });
});

describe('identityDecision: whose purchase is this', () => {
  const base = { userId: USER, purchaseMs: NOW - 5 * MIN, nowMs: NOW };
  it('an appAccountToken equal to this member passes, whatever the session or age', () => {
    expect(identityDecision({ ...base, appAccountToken: USER, identityFromToken: false, purchaseMs: NOW - 90 * DAY })).toEqual({ ok: true });
    expect(identityDecision({ ...base, appAccountToken: USER.toUpperCase(), identityFromToken: true })).toEqual({ ok: true });
  });
  it("an appAccountToken for someone else is 'linked elsewhere'", () => {
    expect(identityDecision({ ...base, appAccountToken: OTHER, identityFromToken: true })).toEqual({ ok: false, code: 'linked_elsewhere' });
  });
  it('without a token a proven session and a fresh purchase pass', () => {
    expect(identityDecision({ ...base, appAccountToken: undefined, identityFromToken: true })).toEqual({ ok: true });
    expect(identityDecision({ ...base, appAccountToken: '', identityFromToken: true })).toEqual({ ok: true });
  });
  it('without a token the unauthenticated body user_id fallback is never enough', () => {
    expect(identityDecision({ ...base, appAccountToken: undefined, identityFromToken: false })).toEqual({ ok: false, code: 'unproven_identity' });
  });
  it('without a token an old purchase (more than 30 minutes) is not accepted', () => {
    expect(identityDecision({ ...base, appAccountToken: undefined, identityFromToken: true, purchaseMs: NOW - RECENT_PURCHASE_WINDOW_MS - MIN })).toEqual({ ok: false, code: 'not_recent' });
    expect(identityDecision({ ...base, appAccountToken: undefined, identityFromToken: true, purchaseMs: 0 })).toEqual({ ok: false, code: 'not_recent' });
  });
  it('isWithinWindow tolerates a little clock skew into the future but not a lot', () => {
    expect(isWithinWindow(NOW + 2 * MIN, NOW)).toBe(true);
    expect(isWithinWindow(NOW + 30 * MIN, NOW)).toBe(false);
  });
});

describe('validateSignedTransaction', () => {
  const payload = (over: Record<string, unknown> = {}) => ({
    transactionId: '2000000100000001',
    originalTransactionId: '2000000100000001',
    productId: 'com.driplove.dating.premium.monthlysub2',
    bundleId: 'com.driplove.dating',
    purchaseDate: NOW - 5 * MIN,
    expiresDate: NOW + 30 * DAY,
    appAccountToken: USER,
    ...over,
  });
  const check = (p: ReturnType<typeof payload>, over: Record<string, unknown> = {}) =>
    validateSignedTransaction({ payload: p, expectedBundleId: 'com.driplove.dating', userId: USER, identityFromToken: true, nowMs: NOW, productIds: PRODUCTS, ...over });

  it('accepts our app, our product and this member', () => {
    const r = check(payload());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.tx).toMatchObject({ productId: 'com.driplove.dating.premium.monthlysub2', transactionId: '2000000100000001', isTrial: false, isRefunded: false, autoRenew: true });
      expect(isActiveTx(r.tx, NOW)).toBe(true);
    }
  });
  it("rejects another app's bundle (Apple signs every developer's transactions)", () => {
    expect(check(payload({ bundleId: 'com.someone.else' }))).toEqual({ ok: false, code: 'wrong_bundle' });
  });
  it('rejects a product that is not one of ours', () => {
    expect(check(payload({ productId: 'com.driplove.coins' }))).toEqual({ ok: false, code: 'unknown_product' });
  });
  it('rejects a purchase tied to a different member', () => {
    expect(check(payload({ appAccountToken: OTHER }))).toEqual({ ok: false, code: 'linked_elsewhere' });
  });
  it('without an account token, needs a proven session and a recent purchase', () => {
    expect(check(payload({ appAccountToken: undefined }))).toMatchObject({ ok: true });
    expect(check(payload({ appAccountToken: undefined }), { identityFromToken: false })).toEqual({ ok: false, code: 'unproven_identity' });
    expect(check(payload({ appAccountToken: undefined, purchaseDate: NOW - DAY }))).toEqual({ ok: false, code: 'not_recent' });
  });
  it('a revocation date makes it inactive; offerType 1 is a trial/intro offer', () => {
    const r = check(payload({ revocationDate: NOW - MIN, offerType: 1 }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.tx.isRefunded).toBe(true);
      expect(r.tx.isTrial).toBe(true);
      expect(isActiveTx(r.tx, NOW)).toBe(false);
    }
  });
  it('an expired signed transaction is inactive', () => {
    const r = check(payload({ expiresDate: NOW - 1 }));
    expect(r.ok && isActiveTx(r.tx, NOW)).toBe(false);
  });
  it('malformed payloads are rejected', () => {
    expect(check({} as ReturnType<typeof payload>)).toEqual({ ok: false, code: 'malformed' });
  });
  it('with no configured bundle id nothing is accepted', () => {
    expect(check(payload(), { expectedBundleId: '' })).toEqual({ ok: false, code: 'wrong_bundle' });
  });
});

describe('responses', () => {
  it('pending is "not confirmed YET": valid:false, active:false, pending:true, with an optional code', () => {
    expect(pendingBody()).toEqual({ valid: false, active: false, pending: true });
    expect(pendingBody('TRANSACTION_NOT_IN_RECEIPT')).toEqual({ valid: false, active: false, pending: true, code: 'TRANSACTION_NOT_IN_RECEIPT' });
  });
  it('an inactive purchase check answers valid:true, active:false, pending:true', () => {
    expect(inactivePendingBody('2026-01-01T00:00:00.000Z', 'Subscription expired')).toEqual({ valid: true, active: false, pending: true, expires_at: '2026-01-01T00:00:00.000Z', message: 'Subscription expired' });
  });
  it("the 'linked elsewhere' error keeps the words the app matches on", () => {
    expect(LINKED_ELSEWHERE_ERROR.toLowerCase()).toContain('already linked');
    expect(linkedElsewhereBody()).toMatchObject({ valid: false, active: false, error: LINKED_ELSEWHERE_ERROR });
  });
  it('maps each rejection to a clear HTTP answer', () => {
    expect(rejectionResponse({ ok: false, code: 'linked_elsewhere' })).toEqual({ status: 200, body: linkedElsewhereBody() });
    expect(rejectionResponse({ ok: false, code: 'wrong_bundle' }).status).toBe(400);
    expect(rejectionResponse({ ok: false, code: 'unknown_product' }).status).toBe(400);
    expect(rejectionResponse({ ok: false, code: 'unproven_identity' }).status).toBe(200);
    expect(rejectionResponse({ ok: false, code: 'not_recent' }).body).toMatchObject({ pending: true });
  });
});

describe('Apple server answers', () => {
  it('maps the App Store Server API statuses', () => {
    expect(mapAppleServerApiStatus(200)).toBe('ok');
    expect(mapAppleServerApiStatus(404)).toBe('not_found');
    expect(mapAppleServerApiStatus(400)).toBe('not_found');
    expect(mapAppleServerApiStatus(429)).toBe('transient');
    expect(mapAppleServerApiStatus(500)).toBe('transient');
    expect(mapAppleServerApiStatus(503)).toBe('transient');
    expect(mapAppleServerApiStatus(401)).toBe('unauthorized');
    expect(mapAppleServerApiStatus(403)).toBe('unauthorized');
    expect(mapAppleServerApiStatus(418)).toBe('other');
  });
  it('verifyReceipt "try again" statuses are transient, definitive ones are not', () => {
    for (const s of [21002, 21005, 21009, 21100, 21199]) expect(isTransientVerifyReceiptStatus(s)).toBe(true);
    for (const s of [21006, 21010, 21004, 21003, 0]) expect(isTransientVerifyReceiptStatus(s)).toBe(false);
  });
});

describe('who may downgrade a member', () => {
  it('only a Restore from a proven session', () => {
    expect(mayDowngrade('restore', true)).toBe(true);
    expect(mayDowngrade('restore', false)).toBe(false);
  });
  it('a purchase check NEVER downgrades, with or without a session (a stale receipt must not undo a payment)', () => {
    expect(mayDowngrade('purchase_check', true)).toBe(false);
    expect(mayDowngrade('purchase_check', false)).toBe(false);
  });
  it('a signed transaction never downgrades either', () => {
    expect(mayDowngrade('signed', true)).toBe(false);
    expect(mayDowngrade('invalid', true)).toBe(false);
  });
});

describe('bundle check on receipts', () => {
  it('rejects another app only when the bundle id is configured', () => {
    expect(receiptBundleMismatch('com.other.app', 'com.driplove.dating')).toBe(true);
    expect(receiptBundleMismatch('com.driplove.dating', 'com.driplove.dating')).toBe(false);
    expect(receiptBundleMismatch(undefined, 'com.driplove.dating')).toBe(true);
    expect(receiptBundleMismatch('com.other.app', '')).toBe(false);
  });
});
