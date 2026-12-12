import { describe, expect, it } from 'vitest';
import { countsAsConfirmed, shouldClosePremiumPage } from '../premiumPageClose';
import { createAlreadyOwnedGuard, isAlreadyOwnedError } from '../purchaseErrors';

describe('the Premium page closing itself', () => {
  it('a confirmation event with no purchase started on this page does not count', () => {
    expect(countsAsConfirmed(false, false)).toBe(false);
  });
  it('a confirmation after a purchase started here counts, and stays counted', () => {
    expect(countsAsConfirmed(true, false)).toBe(true);
    expect(countsAsConfirmed(false, true)).toBe(true);
  });
  it('closes only for a confirmed purchase started here, with nothing left to buy and nothing busy', () => {
    const base = { startedHere: true, confirmed: true, noSwitches: true, busy: false };
    expect(shouldClosePremiumPage(base)).toBe(true);
    expect(shouldClosePremiumPage({ ...base, startedHere: false })).toBe(false);
    expect(shouldClosePremiumPage({ ...base, confirmed: false })).toBe(false);
    expect(shouldClosePremiumPage({ ...base, noSwitches: false })).toBe(false);
    expect(shouldClosePremiumPage({ ...base, busy: true })).toBe(false);
  });
  it('a paid member who merely opened the page (nothing started, nothing confirmed) is never closed', () => {
    expect(shouldClosePremiumPage({ startedHere: false, confirmed: false, noSwitches: true, busy: false })).toBe(false);
  });
});

describe('isAlreadyOwnedError', () => {
  it('recognises the store wordings and the code', () => {
    expect(isAlreadyOwnedError(new Error('Item already owned'))).toBe(true);
    expect(isAlreadyOwnedError({ message: 'Item is Already Owned' })).toBe(true);
    expect(isAlreadyOwnedError({ message: 'You are already subscribed to this product' })).toBe(true);
    expect(isAlreadyOwnedError({ code: 'ITEM_ALREADY_OWNED' })).toBe(true);
    expect(isAlreadyOwnedError('already owned')).toBe(true);
  });
  it('ignores everything else, including a cancellation', () => {
    expect(isAlreadyOwnedError(new Error('Network request failed'))).toBe(false);
    expect(isAlreadyOwnedError({ message: 'User cancelled' })).toBe(false);
    expect(isAlreadyOwnedError(undefined)).toBe(false);
    expect(isAlreadyOwnedError(null)).toBe(false);
  });
});

describe('createAlreadyOwnedGuard', () => {
  it('"already owned" arriving twice in the same moment restores once', () => {
    let t = 1_000;
    const allow = createAlreadyOwnedGuard(10_000, () => t);
    expect(allow(false)).toBe(true); // the error listener
    expect(allow(false)).toBe(false); // the rejected order, a moment later
    t += 9_999;
    expect(allow(false)).toBe(false);
  });
  it('can run again once the window has passed', () => {
    let t = 1_000;
    const allow = createAlreadyOwnedGuard(10_000, () => t);
    expect(allow(false)).toBe(true);
    t += 10_000;
    expect(allow(false)).toBe(true);
  });
  it('never while a restore is already running (and that does not use up the window)', () => {
    const allow = createAlreadyOwnedGuard(10_000, () => 5);
    expect(allow(true)).toBe(false);
    expect(allow(false)).toBe(true);
  });
});
