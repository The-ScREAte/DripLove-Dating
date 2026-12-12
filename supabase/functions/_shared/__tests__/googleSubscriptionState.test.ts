import { describe, expect, it } from 'vitest';
import { entitlementFromGoogleState, isPendingGooglePurchase, normalizeGoogleState } from '../google-subscription-state';

const NOW = 1_800_000_000_000;

describe('normalizeGoogleState', () => {
  it('reads Google\'s names, with or without the prefix', () => {
    expect(normalizeGoogleState('SUBSCRIPTION_STATE_IN_GRACE_PERIOD')).toBe('IN_GRACE_PERIOD');
    expect(normalizeGoogleState('SUBSCRIPTION_STATE_ON_HOLD')).toBe('ON_HOLD');
    expect(normalizeGoogleState('ACTIVE')).toBe('ACTIVE');
  });
  it('anything else is UNKNOWN', () => {
    expect(normalizeGoogleState(undefined)).toBe('UNKNOWN');
    expect(normalizeGoogleState(3)).toBe('UNKNOWN');
    expect(normalizeGoogleState('SUBSCRIPTION_STATE_UNSPECIFIED')).toBe('UNKNOWN');
  });
});

describe('isPendingGooglePurchase', () => {
  it('PENDING is pending; so is the older paymentState 0 when there is no v2 state', () => {
    expect(isPendingGooglePurchase('PENDING')).toBe(true);
    expect(isPendingGooglePurchase('UNKNOWN', 0)).toBe(true);
  });
  it('nothing else is', () => {
    expect(isPendingGooglePurchase('ACTIVE', 1)).toBe(false);
    expect(isPendingGooglePurchase('ACTIVE', 0)).toBe(false);
    expect(isPendingGooglePurchase('UNKNOWN', 2)).toBe(false);
    expect(isPendingGooglePurchase('UNKNOWN')).toBe(false);
  });
});

describe('entitlementFromGoogleState', () => {
  it('ACTIVE and IN_GRACE_PERIOD are Premium', () => {
    expect(entitlementFromGoogleState('ACTIVE', NOW + 1, NOW)).toEqual({ status: 'active', entitled: true });
    expect(entitlementFromGoogleState('IN_GRACE_PERIOD', NOW + 1, NOW)).toEqual({ status: 'payment_pending', entitled: true });
  });
  it('CANCELED is Premium until the expiry time, then expired', () => {
    expect(entitlementFromGoogleState('CANCELED', NOW + 1000, NOW)).toEqual({ status: 'cancelled', entitled: true });
    expect(entitlementFromGoogleState('CANCELED', NOW - 1000, NOW)).toEqual({ status: 'expired', entitled: false });
  });
  it('ON_HOLD, PAUSED and EXPIRED are not Premium', () => {
    expect(entitlementFromGoogleState('ON_HOLD', NOW + 1, NOW)).toEqual({ status: 'payment_failed', entitled: false });
    expect(entitlementFromGoogleState('PAUSED', NOW + 1, NOW)).toEqual({ status: 'expired', entitled: false });
    expect(entitlementFromGoogleState('EXPIRED', NOW + 1, NOW)).toEqual({ status: 'expired', entitled: false });
  });
  it('PENDING and unknown states change nothing', () => {
    expect(entitlementFromGoogleState('PENDING', NOW + 1, NOW)).toBeNull();
    expect(entitlementFromGoogleState('PENDING_PURCHASE_CANCELED', NOW + 1, NOW)).toBeNull();
    expect(entitlementFromGoogleState('UNKNOWN', NOW + 1, NOW)).toBeNull();
  });
});
