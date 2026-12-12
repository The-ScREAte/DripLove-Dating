/**
 * The store refused a purchase because the account already has that subscription ("already owned" on Google Play,
 * "already subscribed" on the App Store, ITEM_ALREADY_OWNED as a code). That is not a failure to apologise for: the plan is
 * theirs, so the app restores it instead of saying "Couldn't finish your purchase".
 */
export function isAlreadyOwnedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return typeof err === 'string' && matches(err);
  const { message, code } = err as { message?: unknown; code?: unknown };
  return (typeof message === 'string' && matches(message)) || (typeof code === 'string' && matches(code));
}

const matches = (text: string): boolean => {
  const s = text.toLowerCase();
  return s.includes('already owned') || s.includes('already subscribed') || s.includes('item_already_owned');
};

/**
 * "Already owned" reaches the page twice (the store plugin sends an order error to its error listener AND rejects order()), so
 * the page asks this first: it says yes once, then no for `windowMs`, and never while a restore is already running.
 */
export function createAlreadyOwnedGuard(windowMs = 10_000, now: () => number = Date.now): (restoreRunning: boolean) => boolean {
  let last: number | null = null;
  return (restoreRunning) => {
    if (restoreRunning) return false;
    const t = now();
    if (last !== null && t - last < windowMs) return false;
    last = t;
    return true;
  };
}
