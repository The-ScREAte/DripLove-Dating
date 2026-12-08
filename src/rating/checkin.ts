/**
 * "Are you enjoying DripLove?" check-in - pure decision logic + a tiny persisted counter.
 *
 * Shown once, a few swipes into DripCheck (the person has seen real profiles by then, but has not been using the app
 * long enough to be annoyed). Yes -> the store's write-review page opens immediately. Not really -> a private
 * "Share with us why" form, then it closes and nothing else is shown. It is separate from the native review prompt
 * (RatingHost), which keeps asking after genuinely happy moments and is NOT filtered by this answer.
 */

export const CHECKIN_AFTER_SWIPES = 5;
/** If it could not be shown at the 5th swipe (busy, offline...), try again every few swipes, then give up. */
const RETRY_EVERY = 3;
const GIVE_UP_AFTER = 26;

export const CHECKIN_STORAGE_KEY = 'driplove_checkin_v1';

export interface CheckinState {
  swipes: number;
  /** It was shown (or the person has rated): never ask again on this device. */
  done: boolean;
}

export const emptyCheckin = (): CheckinState => ({ swipes: 0, done: false });

export interface KV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const defaultKV = (): KV | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export const loadCheckin = (kv: KV | null = defaultKV()): CheckinState => {
  if (!kv) return emptyCheckin();
  try {
    const raw = kv.getItem(CHECKIN_STORAGE_KEY);
    if (!raw) return emptyCheckin();
    const p = JSON.parse(raw) as Partial<CheckinState>;
    return {
      swipes: typeof p.swipes === 'number' && p.swipes >= 0 ? Math.floor(p.swipes) : 0,
      done: p.done === true,
    };
  } catch {
    return emptyCheckin();
  }
};

export const saveCheckin = (state: CheckinState, kv: KV | null = defaultKV()): void => {
  if (!kv) return;
  try {
    kv.setItem(CHECKIN_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage blocked: the popup's own lifetime cap still keeps it to one showing
  }
};

export interface AdvanceContext {
  /** Capacitor iOS/Android app. The web build has no store page to send "Yes" to, so it never asks. */
  native: boolean;
  /** Already rated (this device or the account). */
  rated: boolean;
}

/** One more swipe happened. Returns the new state and whether the check-in should be requested now. */
export const advanceCheckin = (state: CheckinState, ctx: AdvanceContext): { state: CheckinState; request: boolean } => {
  const next: CheckinState = { ...state, swipes: state.swipes + 1 };
  if (ctx.rated) next.done = true;
  const request =
    ctx.native &&
    !next.done &&
    next.swipes >= CHECKIN_AFTER_SWIPES &&
    next.swipes <= GIVE_UP_AFTER &&
    (next.swipes - CHECKIN_AFTER_SWIPES) % RETRY_EVERY === 0;
  return { state: next, request };
};

export const markCheckinDone = (kv: KV | null = defaultKV()): void => {
  saveCheckin({ ...loadCheckin(kv), done: true }, kv);
};
