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
const D = DAY;
/** A record with the given ask times (days ago), the last answer, and the "said Yes" bookkeeping. */
const st = (daysAgo: number[], over: Partial<CheckinState> = {}): CheckinState => ({
  ...emptyCheckin(),
  shows: daysAgo.map((d) => NOW - d * D).sort((a, b) => a - b),
  lastOutcome: daysAgo.length ? 'dismissed' : null,
  ...over,
});
const yes = (yesDaysAgo: number, reminders = 0, extraShows: number[] = []): CheckinState =>
  st([yesDaysAgo, ...extraShows], { lastOutcome: 'store', ratedAt: NOW - yesDaysAgo * D, remindersAfterYes: reminders });
const at = (state: CheckinState, ctxOver: Partial<EligibilityContext> = {}) => checkinEligibility(state, NOW, { ...ctx, trigger: 'match', ...ctxOver });

describe('who may be asked at all', () => {
  it('a person who was never asked is eligible in the native app', () => {
    expect(checkinEligibility(emptyCheckin(), NOW, ctx).eligible).toBe(true);
  });
  it('never on the web', () => {
    expect(checkinEligibility(emptyCheckin(), NOW, { ...ctx, native: false }).reason).toBe('web');
  });
  it('the kill switch stops it everywhere (and the shipped value is ON)', () => {
    expect(checkinEligibility(emptyCheckin(), NOW, { ...ctx, enabled: false }).reason).toBe('disabled');
    expect(CHECKIN_ENABLED).toBe(true);
  });
});

describe('never said Yes: 3 asks a week, a day apart, resting after every 3rd', () => {
  it('needs 24 hours between two asks, 48 after Not now', () => {
    expect(at(st([0.5], { lastOutcome: 'feedback' })).reason).toBe('too_soon');
    expect(at(st([1.1], { lastOutcome: 'feedback' })).eligible).toBe(true);
    expect(at(st([1.5], { lastOutcome: 'dismissed' })).reason).toBe('too_soon');
    expect(at(st([2.1], { lastOutcome: 'dismissed' })).eligible).toBe(true);
  });

  it('at most 3 asks in any rolling 7 days', () => {
    expect(CADENCE.burstSize).toBe(3);
    // 4 asks, three of them in the last 7 days (a 4th ask is not due yet)
    expect(at(st([12, 5, 3, 2.1])).reason).toBe('weekly_cap');
    expect(at(st([12, 9, 5, 2.5])).eligible).toBe(true);
  });

  it('after the 3rd ask without a Yes it rests 30 days, after the 6th 90 days', () => {
    expect(CADENCE.cooloffMs).toEqual([30 * D, 90 * D]);
    expect(at(st([20, 19, 18])).reason).toBe('cooling_off');
    expect(at(st([40, 39, 38])).eligible).toBe(true);
    // second burst: six asks, the last 60 days ago -> still resting (90), 100 days ago -> free
    expect(at(st([200, 199, 198, 60, 59, 58])).reason).toBe('cooling_off');
    expect(at(st([300, 299, 298, 100, 99, 98])).eligible).toBe(true);
  });

  it('so a member who keeps ignoring it is asked less and less', () => {
    // simulate: ask whenever allowed, always ignored, one chance a day for 365 days
    let state = emptyCheckin();
    const asks: number[] = [];
    for (let day = 0; day < 365; day += 1) {
      const t = NOW + day * D;
      if (checkinEligibility(state, t, { ...ctx, trigger: 'match' }).eligible) {
        state = recordCheckinShown(state, t);
        asks.push(day);
      }
    }
    expect(asks.slice(0, 3)).toEqual([0, 2, 4]); // the first week: three asks (2 days apart: each one was dismissed)
    expect(asks.length).toBeLessThanOrEqual(CADENCE.maxShowsPerYear);
    expect(asks.length).toBeGreaterThanOrEqual(9);
    const gapsAfterThird = asks[3] - asks[2];
    expect(gapsAfterThird).toBeGreaterThanOrEqual(30);
    expect(asks[6] - asks[5]).toBeGreaterThanOrEqual(90);
  });

  it('never more than 12 asks in any rolling 365 days', () => {
    expect(CADENCE.maxShowsPerYear).toBe(12);
    const twelve = Array.from({ length: 12 }, (_, i) => 360 - i * 30);
    expect(at(st(twelve)).reason).toBe('yearly_cap');
  });

  it('after a No it comes back at a happy moment, never mid-swipe', () => {
    const afterNo = st([2], { lastOutcome: 'feedback' });
    expect(checkinEligibility(afterNo, NOW, { ...ctx, trigger: 'swipes' }).reason).toBe('waiting_for_happy_moment');
    expect(checkinEligibility(afterNo, NOW, ctx).reason).toBe('waiting_for_happy_moment');
    for (const trigger of ['match', 'moment', 'great_date'] as const) {
      expect(checkinEligibility(afterNo, NOW, { ...ctx, trigger }).eligible).toBe(true);
    }
  });
});

describe('said Yes: two reminders (3 and 10 days later), then quiet for 120 days', () => {
  it('Yes starts the reminders: the first is due 3 days later, the second 10 days after the Yes', () => {
    expect(CADENCE.rated.reminderAfterMs).toEqual([3 * D, 10 * D]);
    expect(at(yes(1)).reason).toBe('rated_reminder_not_due');
    expect(at(yes(3.1)).eligible).toBe(true);
    expect(at(yes(6, 1, [4])).reason).toBe('rated_reminder_not_due'); // the 1st reminder was shown 4 days ago; the 2nd waits until day 10
    expect(at(yes(10.1, 1, [5])).eligible).toBe(true);
  });

  it('after both reminders it is quiet for 120 days, then a new cycle starts', () => {
    expect(CADENCE.rated.quietMs).toBe(120 * D);
    const spent = yes(40, 2, [30, 20]); // last reminder 20 days ago
    expect(at(spent).reason).toBe('rated_quiet');
    const later = st([300, 290, 280], { lastOutcome: 'dismissed', ratedAt: NOW - 300 * D, remindersAfterYes: 2 });
    expect(at(later).eligible).toBe(true);
  });

  it('a Yes on a reminder ends the reminders at once', () => {
    let state = recordCheckinOutcome(recordCheckinShown(yes(4), NOW), 'store');
    expect(state.remindersAfterYes).toBe(2);
    expect(checkinEligibility(state, NOW + 30 * D, ctx).reason).toBe('rated_quiet');
    state = recordCheckinShown(state, NOW + 200 * D); // a new cycle
    expect(state.ratedAt).toBeNull();
    expect(state.cycleFloor).toBe(NOW + 200 * D);
  });

  it('a new cycle starts fresh: its asks count from zero', () => {
    const t0 = NOW;
    let state = recordCheckinOutcome(recordCheckinShown(emptyCheckin(), t0), 'store');
    expect(state.ratedAt).toBe(t0);
    state = recordCheckinShown(state, t0 + 4 * D);
    state = recordCheckinShown(state, t0 + 11 * D);
    expect(state.remindersAfterYes).toBe(2);
    const later = t0 + 11 * D + 121 * D;
    expect(checkinEligibility(state, later, ctx).eligible).toBe(true);
    state = recordCheckinShown(state, later);
    expect(state.ratedAt).toBeNull();
    expect(checkinEligibility(state, later + 2.1 * D, ctx).eligible).toBe(true); // 1 ask in this cycle: not resting
  });
});

describe('a member the device or account says has rated', () => {
  it('the undated flag is treated as a Yes with both reminders used: quiet 120 days from when we learned it', () => {
    let state = syncCheckinRated(emptyCheckin(), { rated: true, storeOpenedAt: null }, NOW);
    expect(state.ratedAt).toBe(NOW);
    expect(state.remindersAfterYes).toBe(2);
    expect(checkinEligibility(state, NOW + 119 * D, ctx).reason).toBe('rated_quiet');
    expect(checkinEligibility(state, NOW + 121 * D, ctx).eligible).toBe(true);
    // seeing the flag again later does not move the date (so it can expire)
    state = syncCheckinRated(state, { rated: true, storeOpenedAt: null }, NOW + 100 * D);
    expect(state.ratedAt).toBe(NOW);
  });

  it('uses the moment the store page was opened through us when we know it', () => {
    const opened = NOW - 40 * D;
    const state = syncCheckinRated(emptyCheckin(), { rated: true, storeOpenedAt: opened }, NOW);
    expect(state.ratedAt).toBe(opened);
    expect(checkinEligibility(state, NOW, ctx).reason).toBe('rated_quiet');
    expect(checkinEligibility(state, opened + 121 * D, ctx).eligible).toBe(true);
  });

  it('is not learned again after a new cycle begins (an old flag never silences a new cycle)', () => {
    let state = syncCheckinRated(emptyCheckin(), { rated: true, storeOpenedAt: NOW - 200 * D }, NOW);
    state = recordCheckinShown(state, NOW); // quiet is over: a new cycle begins
    expect(state.ratedAt).toBeNull();
    const again = syncCheckinRated(state, { rated: true, storeOpenedAt: NOW - 200 * D }, NOW + D);
    expect(again).toBe(state);
    const flagOnly = syncCheckinRated({ ...state, flagLearned: true }, { rated: true, storeOpenedAt: null }, NOW + D);
    expect(flagOnly.ratedAt).toBeNull();
  });

  it('does nothing for someone who has not rated, and returns the same object when nothing changed', () => {
    const empty = emptyCheckin();
    expect(syncCheckinRated(empty, { rated: false, storeOpenedAt: null }, NOW)).toBe(empty);
    const rated = syncCheckinRated(empty, { rated: true, storeOpenedAt: null }, NOW);
    expect(syncCheckinRated(rated, { rated: true, storeOpenedAt: null }, NOW + D)).toBe(rated);
  });
});

describe('the 14-day guard against the system review sheet', () => {
  it('stays quiet for 14 days after the happy-moment engine asked the system for a review', () => {
    expect(CROSS_GUARD_MS).toBe(14 * D);
    expect(checkinEligibility(emptyCheckin(), NOW, { ...ctx, lastNativeRequestAt: NOW - 13 * D }).reason).toBe('native_recent');
    expect(checkinEligibility(emptyCheckin(), NOW, { ...ctx, lastNativeRequestAt: NOW - 15 * D }).eligible).toBe(true);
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
    expect(state.ratedAt).toBe(NOW); // a Yes starts the reminders
    expect(state.remindersAfterYes).toBe(0);
    expect(state.shows).toEqual([NOW]);
  });

  it('a just-shown popup does not re-ask the next minute', () => {
    expect(checkinEligibility(recordCheckinShown(emptyCheckin(), NOW), NOW + 60_000, ctx).eligible).toBe(false);
  });
});

describe('persistence and the move from the older records', () => {
  it('round-trips v3 and survives garbage', () => {
    const kv = mem();
    const state: CheckinState = { v: 3, shows: [NOW - 40 * D], lastOutcome: 'feedback', ratedAt: NOW - 10 * D, remindersAfterYes: 1, cycleFloor: 5, flagLearned: true };
    saveCheckin(state, kv);
    expect(loadCheckin(kv, NOW)).toEqual(state);
    kv.data[CHECKIN_STORAGE_KEY] = '{oops';
    expect(loadCheckin(kv, NOW)).toEqual(emptyCheckin());
    kv.data[CHECKIN_STORAGE_KEY] = JSON.stringify({ shows: ['x', 5, NaN, null], lastOutcome: 'nonsense', ratedAt: 'soon' });
    expect(loadCheckin(kv, NOW)).toEqual(emptyCheckin());
    kv.data[CHECKIN_STORAGE_KEY] = JSON.stringify({ v: 3, shows: [], remindersAfterYes: 99, cycleFloor: -4 });
    expect(loadCheckin(kv, NOW).remindersAfterYes).toBe(2);
    expect(loadCheckin(kv, NOW).cycleFloor).toBe(0);
  });

  it('a stored v2 record becomes v3: a known rated date = both reminders used; a last Yes starts the reminders', () => {
    const kv = mem();
    kv.data[CHECKIN_STORAGE_KEY] = JSON.stringify({ v: 2, shows: [NOW - 40 * D], lastOutcome: 'feedback', ratedAt: NOW - 10 * D });
    expect(loadCheckin(kv, NOW)).toEqual({ v: 3, shows: [NOW - 40 * D], lastOutcome: 'feedback', ratedAt: NOW - 10 * D, remindersAfterYes: 2, cycleFloor: 0, flagLearned: true });
    kv.data[CHECKIN_STORAGE_KEY] = JSON.stringify({ v: 2, shows: [NOW - 5 * D], lastOutcome: 'store', ratedAt: null });
    expect(loadCheckin(kv, NOW)).toMatchObject({ v: 3, ratedAt: NOW - 5 * D, remindersAfterYes: 0 });
    kv.data[CHECKIN_STORAGE_KEY] = JSON.stringify({ v: 2, shows: [NOW - 5 * D], lastOutcome: 'dismissed', ratedAt: null });
    expect(loadCheckin(kv, NOW)).toMatchObject({ v: 3, ratedAt: null, remindersAfterYes: 0 });
  });

  it('showings older than 400 days are forgotten when the record is loaded', () => {
    const kv = mem();
    saveCheckin(st([500, 100], { lastOutcome: 'feedback' }), kv);
    expect(loadCheckin(kv, NOW).shows).toEqual([NOW - 100 * D]);
  });

  it('v1 { done: true } (it was shown once, outcome unknown) becomes a dismissal as of now', () => {
    const kv = mem();
    kv.data[CHECKIN_LEGACY_KEY] = JSON.stringify({ swipes: 9, done: true });
    const migrated = loadCheckin(kv, NOW);
    expect(migrated).toMatchObject({ v: 3, shows: [NOW], lastOutcome: 'dismissed', ratedAt: null });
    expect(checkinEligibility(migrated, NOW + 0.5 * D, ctx).eligible).toBe(false);
    expect(checkinEligibility(migrated, NOW + 2.1 * D, ctx).eligible).toBe(true);
    expect(JSON.parse(kv.data[CHECKIN_STORAGE_KEY]).shows).toEqual([NOW]);
    expect(kv.data[CHECKIN_LEGACY_KEY]).toBeUndefined();
  });

  it('v1 { done: false } (never shown) migrates to an empty record', () => {
    const kv = mem();
    kv.data[CHECKIN_LEGACY_KEY] = JSON.stringify({ swipes: 3, done: false });
    expect(loadCheckin(kv, NOW)).toEqual(emptyCheckin());
    expect(kv.data[CHECKIN_LEGACY_KEY]).toBeUndefined();
  });

  it('an existing record is never overwritten by a leftover v1 key', () => {
    const kv = mem();
    kv.data[CHECKIN_STORAGE_KEY] = JSON.stringify({ v: 2, shows: [NOW - 50 * D], lastOutcome: 'store', ratedAt: null });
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
