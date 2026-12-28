import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ value: true }));
vi.mock('../nativeReview', () => ({ isNativeApp: () => native.value }));

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => (store.has(k) ? (store.get(k) as string) : null),
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

import { getCheckinDecision, isCheckinEligibleNow, markCheckinOutcome, markCheckinShown } from '../checkinGate';
import { CHECKIN_STORAGE_KEY } from '../checkin';
import { DAY } from '../ratingEngine';
import { STORAGE_KEY } from '../ratingStore';

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const putRating = (patch: Record<string, unknown>) =>
  store.set(STORAGE_KEY, JSON.stringify({ v: 3, firstSeenAt: NOW - 90 * DAY, sessions: 9, moments: [], negatives: [], requests: [], storeOpenedAt: null, hasRated: false, ...patch }));
const saved = () => JSON.parse(store.get(CHECKIN_STORAGE_KEY) ?? 'null');

describe('the check-in gate (storage glue)', () => {
  beforeEach(() => {
    store.clear();
    native.value = true;
  });

  it('is eligible in the native app for someone never asked', () => {
    expect(getCheckinDecision(NOW).eligible).toBe(true);
    expect(isCheckinEligibleNow()).toBe(true);
  });

  it('never on the web', () => {
    native.value = false;
    expect(getCheckinDecision(NOW)).toEqual({ eligible: false, reason: 'web' });
  });

  it('stays quiet for 14 days after the happy-moment engine asked the system for a review', () => {
    putRating({ requests: [NOW - 5 * DAY] });
    expect(getCheckinDecision(NOW).reason).toBe('native_recent');
    putRating({ requests: [NOW - 20 * DAY] });
    expect(getCheckinDecision(NOW).eligible).toBe(true);
  });

  it('learns that the member has rated, remembers when, and is quiet for 120 days - not forever', () => {
    putRating({ hasRated: true });
    expect(getCheckinDecision(NOW).reason).toBe('rated_quiet');
    expect(saved().ratedAt).toBe(NOW); // first seen now, stored once
    expect(getCheckinDecision(NOW + 100 * DAY).reason).toBe('rated_quiet');
    expect(saved().ratedAt).toBe(NOW); // not moved by later looks
    expect(getCheckinDecision(NOW + 121 * DAY).eligible).toBe(true);
  });

  it('uses the store-page time when it is known', () => {
    putRating({ hasRated: true, storeOpenedAt: NOW - 200 * DAY });
    expect(getCheckinDecision(NOW).eligible).toBe(true); // opened the store 200 days ago: the 120 quiet days are over
    expect(saved().ratedAt).toBe(NOW - 200 * DAY);
  });

  it('records a showing (as a dismissal) and then the choice; Yes starts the two reminders', () => {
    markCheckinShown(NOW);
    expect(saved()).toMatchObject({ v: 3, shows: [NOW], lastOutcome: 'dismissed' });
    expect(getCheckinDecision(NOW + 0.5 * DAY).eligible).toBe(false);
    markCheckinOutcome('store');
    expect(saved()).toMatchObject({ lastOutcome: 'store', ratedAt: NOW, remindersAfterYes: 0 });
    expect(getCheckinDecision(NOW + 1 * DAY).reason).toBe('rated_reminder_not_due');
    expect(getCheckinDecision(NOW + 3.1 * DAY).eligible).toBe(true); // first reminder
  });

  it('asks a member who keeps ignoring it less and less, through the real storage path', () => {
    // three asks in a week (1 day apart, each dismissed), then it rests
    for (const day of [0, 2, 4]) {
      expect(getCheckinDecision(NOW + day * DAY).eligible).toBe(true);
      markCheckinShown(NOW + day * DAY);
    }
    expect(getCheckinDecision(NOW + 6 * DAY).reason).toBe('cooling_off');
    expect(getCheckinDecision(NOW + 40 * DAY).eligible).toBe(true);
  });
});
