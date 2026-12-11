import { describe, expect, it } from 'vitest';
import {
  CADENCE,
  CHECKIN_AFTER_SWIPES,
  CHECKIN_ENABLED,
  CHECKIN_LEGACY_KEY,
  CHECKIN_STORAGE_KEY,
  advanceCheckinSwipe,
  checkinEligibility,
  emptyCheckin,
  isCheckinSwipe,
  lastShownAt,
  loadCheckin,
  recordCheckinOutcome,
  recordCheckinShown,
  saveCheckin,
  syncCheckinRated,
  type CheckinState,
  type EligibilityContext,
  type KV,
} from '../checkin';
import { CROSS_GUARD_MS, DAY } from '../ratingEngine';

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const ctx: EligibilityContext = { native: true, lastNativeRequestAt: null, enabled: true };
const mem = (): KV & { data: Record<string, string> } => {
  const data: Record<string, string> = {};
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; }, removeItem: (k) => { delete data[k]; } };
};
const shown = (daysAgo: number[], lastOutcome: CheckinState['lastOutcome'] = 'dismissed', ratedAt: number | null = null): CheckinState => ({
  v: 2,
  shows: daysAgo.map((d) => NOW - d * DAY).sort((a, b) => a - b),
  lastOutcome,
  ratedAt,
});

describe('who may be asked at all', () => {
  it('a person who was never asked is eligible in the native app', () => {
    expect(checkinEligibility(emptyCheckin(), NOW, ctx)).toEqual({ eligible: true, reason: 'eligible' });
  });

  it('never on the web', () => {
    expect(checkinEligibility(emptyCheckin(), NOW, { ...ctx, native: false }).reason).toBe('web');
  });

  it('the kill switch stops it everywhere (and the shipped value is ON)', () => {
    expect(CHECKIN_ENABLED).toBe(true);
    expect(checkinEligibility(emptyCheckin(), NOW, { ...ctx, enabled: false })).toEqual({ eligible: false, reason: 'disabled' });
  });
});

describe('how often: 30 days apart, 3 a year, quiet by what the person did', () => {
  it('needs at least 30 days between two showings', () => {
    expect(checkinEligibility(shown([29]), NOW, ctx).reason).toBe('too_soon');
    expect(checkinEligibility(shown([30]), NOW, ctx).eligible).toBe(true);
  });

  it('after a dismissal it is quiet for 30 days (the minimum gap) and then comes back', () => {
    expect(checkinEligibility(shown([10], 'dismissed'), NOW, ctx).eligible).toBe(false);
    expect(checkinEligibility(shown([31], 'dismissed'), NOW, ctx).eligible).toBe(true);
  });

  it('after 1-3 stars (private feedback) it is quiet for 90 days', () => {
    expect(CADENCE.quietMs.feedback).toBe(90 * DAY);
    expect(checkinEligibility(shown([89], 'feedback'), NOW, ctx).reason).toBe('quiet_after_feedback');
    expect(checkinEligibility(shown([91], 'feedback'), NOW, ctx).eligible).toBe(true);
  });

  it('after 4-5 stars (sent to the store) it is quiet for 180 days, then asks again', () => {
    expect(CADENCE.quietMs.store).toBe(180 * DAY);
    expect(checkinEligibility(shown([179], 'store'), NOW, ctx).reason).toBe('quiet_after_store');
    expect(checkinEligibility(shown([181], 'store'), NOW, ctx).eligible).toBe(true);
  });

  it('at most 3 showings in any rolling 365 days', () => {
    const three = shown([300, 200, 100], 'dismissed');
    expect(checkinEligibility(three, NOW, ctx).reason).toBe('yearly_cap');
    // the oldest falls out of the window: allowed again
    expect(checkinEligibility(shown([366, 200, 100], 'dismissed'), NOW, ctx).eligible).toBe(true);
    // two showings in the window are fine
    expect(checkinEligibility(shown([200, 100], 'dismissed'), NOW, ctx).eligible).toBe(true);
  });

  it('showings older than 400 days are forgotten when the record is loaded', () => {
    const kv = mem();
    saveCheckin({ v: 2, shows: [NOW - 500 * DAY, NOW - 100 * DAY], lastOutcome: 'feedback', ratedAt: null }, kv);
    expect(loadCheckin(kv, NOW).shows).toEqual([NOW - 100 * DAY]);
  });
});

describe('a member who has rated is quiet for 180 days - not forever', () => {
  it('the account / device flag starts a 180-day quiet period from when we learned it', () => {
    let state = syncCheckinRated(emptyCheckin(), { rated: true, storeOpenedAt: null }, NOW);
    expect(state.ratedAt).toBe(NOW);
    expect(checkinEligibility(state, NOW + 179 * DAY, ctx).reason).toBe('rated_recently');
    expect(checkinEligibility(state, NOW + 181 * DAY, ctx).eligible).toBe(true);
    // seeing the flag again later does not move the date (so it can expire)
    state = syncCheckinRated(state, { rated: true, storeOpenedAt: null }, NOW + 100 * DAY);
    expect(state.ratedAt).toBe(NOW);
  });

  it('uses the moment the store page was opened through us when we know it', () => {
    const opened = NOW - 40 * DAY;
    const state = syncCheckinRated(emptyCheckin(), { rated: true, storeOpenedAt: opened }, NOW);
    expect(state.ratedAt).toBe(opened);
    expect(checkinEligibility(state, NOW, ctx).reason).toBe('rated_recently');
    expect(checkinEligibility(state, opened + 181 * DAY, ctx).eligible).toBe(true);
  });

  it('does nothing for someone who has not rated, and returns the same object when nothing changed', () => {
    const empty = emptyCheckin();
    expect(syncCheckinRated(empty, { rated: false, storeOpenedAt: null }, NOW)).toBe(empty);
    const rated = syncCheckinRated(empty, { rated: true, storeOpenedAt: null }, NOW);
    expect(syncCheckinRated(rated, { rated: true, storeOpenedAt: null }, NOW + DAY)).toBe(rated);
  });
});

describe('the 14-day guard against the system review sheet', () => {
  it('stays quiet for 14 days after the happy-moment engine asked the system for a review', () => {
    expect(CROSS_GUARD_MS).toBe(14 * DAY);
    expect(checkinEligibility(emptyCheckin(), NOW, { ...ctx, lastNativeRequestAt: NOW - 13 * DAY }).reason).toBe('native_recent');
    expect(checkinEligibility(emptyCheckin(), NOW, { ...ctx, lastNativeRequestAt: NOW - 15 * DAY }).eligible).toBe(true);
  });
});

describe('recording what happened', () => {
  it('a showing counts as a dismissal until the person chooses; the choice replaces it', () => {
    let state = recordCheckinShown(emptyCheckin(), NOW);
    expect(state.shows).toEqual([NOW]);
    expect(state.lastOutcome).toBe('dismissed');
    expect(lastShownAt(state)).toBe(NOW);
    state = recordCheckinOutcome(state, 'store');
    expect(state.lastOutcome).toBe('store');
    expect(state.shows).toEqual([NOW]);
  });

  it('a record with a showing 5 days ago is quiet; a just-shown popup does not re-ask', () => {
    expect(checkinEligibility(recordCheckinShown(emptyCheckin(), NOW), NOW + 5 * DAY, ctx).eligible).toBe(false);
  });
});

describe('persistence and the move from the old v1 record', () => {
  it('round-trips v2 and survives garbage', () => {
    const kv = mem();
    const state: CheckinState = { v: 2, shows: [NOW - 40 * DAY], lastOutcome: 'feedback', ratedAt: NOW - 10 * DAY };
    saveCheckin(state, kv);
    expect(loadCheckin(kv, NOW)).toEqual(state);
    kv.data[CHECKIN_STORAGE_KEY] = '{oops';
    expect(loadCheckin(kv, NOW)).toEqual(emptyCheckin());
    kv.data[CHECKIN_STORAGE_KEY] = JSON.stringify({ shows: ['x', 5, NaN, null], lastOutcome: 'nonsense', ratedAt: 'soon' });
    expect(loadCheckin(kv, NOW)).toEqual({ v: 2, shows: [], lastOutcome: null, ratedAt: null });
  });

  it('v1 { done: true } (it was shown once, outcome unknown) becomes a dismissal as of now: eligible again after 30 days', () => {
    const kv = mem();
    kv.data[CHECKIN_LEGACY_KEY] = JSON.stringify({ swipes: 9, done: true });
    const migrated = loadCheckin(kv, NOW);
    expect(migrated).toEqual({ v: 2, shows: [NOW], lastOutcome: 'dismissed', ratedAt: null });
    expect(checkinEligibility(migrated, NOW + 5 * DAY, ctx).eligible).toBe(false);
    expect(checkinEligibility(migrated, NOW + 31 * DAY, ctx).eligible).toBe(true);
    // written as v2 and the old key removed, so it happens once
    expect(JSON.parse(kv.data[CHECKIN_STORAGE_KEY]).shows).toEqual([NOW]);
    expect(kv.data[CHECKIN_LEGACY_KEY]).toBeUndefined();
  });

  it('v1 { done: false } (never shown) migrates to an empty record', () => {
    const kv = mem();
    kv.data[CHECKIN_LEGACY_KEY] = JSON.stringify({ swipes: 3, done: false });
    expect(loadCheckin(kv, NOW)).toEqual(emptyCheckin());
    expect(kv.data[CHECKIN_LEGACY_KEY]).toBeUndefined();
  });

  it('an existing v2 record is never overwritten by a leftover v1 key', () => {
    const kv = mem();
    kv.data[CHECKIN_STORAGE_KEY] = JSON.stringify({ v: 2, shows: [NOW - 50 * DAY], lastOutcome: 'store', ratedAt: null });
    kv.data[CHECKIN_LEGACY_KEY] = JSON.stringify({ done: true });
    expect(loadCheckin(kv, NOW).lastOutcome).toBe('store');
  });

  it('works without storage at all', () => {
    expect(loadCheckin(null, NOW)).toEqual(emptyCheckin());
    expect(() => saveCheckin(emptyCheckin(), null)).not.toThrow();
  });
});

describe('which swipes ask (counted per session)', () => {
  it('asks on the 5th swipe, then every 3rd (if it could not be shown), and gives up after about 26', () => {
    expect(CHECKIN_AFTER_SWIPES).toBe(5);
    const asks = Array.from({ length: 60 }, (_, i) => i + 1).filter(isCheckinSwipe);
    expect(asks).toEqual([5, 8, 11, 14, 17, 20, 23, 26]);
  });

  it('only checks eligibility on the swipes that could ask, and asks only when eligible', () => {
    let evaluated = 0;
    let swipes = 0;
    const requests: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const r = advanceCheckinSwipe(swipes, () => { evaluated += 1; return true; });
      swipes = r.swipes;
      if (r.request) requests.push(swipes);
    }
    expect(requests).toEqual([5, 8, 11]);
    expect(evaluated).toBe(3);
    expect(advanceCheckinSwipe(4, () => false).request).toBe(false);
  });
});
