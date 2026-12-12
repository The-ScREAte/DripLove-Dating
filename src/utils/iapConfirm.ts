/**
 * Confirming an App Store purchase with our server - the pure part (no plugin, no network, no storage), so every rule is
 * unit-tested. src/iap.ts supplies the real receipt readers, the server call and the UI hooks.
 *
 * The rules this exists to guarantee:
 *  1. The receipt sent after a purchase must CONTAIN that purchase. The copy the plugin cached at launch does not, so a fresh
 *     one is read from the device (then refreshed from Apple) and the server is told which transaction to find.
 *  2. A purchase is only finished (so Apple stops redelivering it) once our server CONFIRMED it, or said it is tied to another
 *     account. Pending, a slow Apple, a network error, an old server's "invalid receipt" or an exception are all just "not yet":
 *     the transaction stays unfinished and is asked about again (now, a few seconds later, on the next launch, or on request).
 *  3. "Not yet" is never shown to the member as a failure: the progress page keeps saying "Updating your access...".
 */

/** What our validator answered, reduced to what the decision needs. */
export interface ServerAnswer {
  valid: boolean;
  active: boolean;
  /** A message, an Error, or the parsed body of an answer that said no. */
  error?: unknown;
  /** The server could not be reached or Apple was busy (HTTP 5xx / network): try again. */
  transient?: boolean;
  /** The transaction the server confirmed (so an answer about a different, older transaction is never mistaken for ours). */
  transactionId?: string;
}

export type AnswerClass = 'confirmed' | 'already_linked' | 'transient' | 'pending';

/** A human message out of whichever shape an error came back in. */
export function errorMessageOf(error: unknown): string | null {
  if (!error) return null;
  if (typeof error === 'string') return error;
  const e = error as { error?: unknown; message?: unknown };
  if (typeof e.error === 'string') return e.error;
  if (typeof e.message === 'string') return e.message;
  return null;
}

/** The subscription belongs to a different DripLove account: retrying can never succeed. */
export const isAlreadyLinkedError = (error: unknown): boolean => errorMessageOf(error)?.toLowerCase().includes('already linked') === true;

/**
 * Sorts one server answer. Only a confirmation of OUR transaction is "confirmed". Everything unknown - including the 400 an
 * old, not yet redeployed server gives when the receipt lacks the purchase - is "pending", never a failure.
 */
export function classifyAnswer(answer: ServerAnswer, sentTransactionId?: string): AnswerClass {
  if (answer.valid && answer.active) {
    // An old server picks the newest transaction in the receipt: if that is not the one we are asking about, ours is not in
    // that receipt yet, and this answer says nothing about it.
    if (sentTransactionId && answer.transactionId && answer.transactionId !== sentTransactionId) return 'pending';
    return 'confirmed';
  }
  if (isAlreadyLinkedError(answer.error)) return 'already_linked';
  if (answer.transient) return 'transient';
  return 'pending';
}

/** A short, stable stand-in for a long receipt / JWS: enough to tell two receipts apart in a request key. */
export function fingerprint(value: string | null | undefined): string {
  if (!value) return '0';
  let hash = 5381;
  const sample = `${value.length}:${value.slice(0, 48)}:${value.slice(-48)}`;
  for (let i = 0; i < sample.length; i += 1) hash = ((hash * 33) ^ sample.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}

// ---------------------------------------------------------------------------------------------------------------------
// One confirmation pass: fresh receipt, ask the server

export interface ConfirmRequest {
  receiptData?: string;
  /** StoreKit 2: the signed transaction (JWS). Needs no receipt at all. */
  signedTransaction?: string;
}

export interface ConfirmDeps {
  /** The store's transaction id: the server must find THIS one. */
  transactionId?: string;
  productId: string;
  /** StoreKit 2 signed transaction, when the plugin has one. */
  jws?: string;
  /** The receipt the plugin cached (a last resort: it may predate the purchase, or be missing). */
  cachedReceipt?: string;
  /** The receipt iOS wrote to the device after the purchase (no network). */
  loadDisk(): Promise<string | undefined>;
  /** A receipt refreshed from Apple (network; can prompt). */
  refresh(): Promise<string | undefined>;
  ask(request: ConfirmRequest): Promise<ServerAnswer>;
  sleep(ms: number): Promise<void>;
}

export interface ConfirmResult {
  outcome: 'confirmed' | 'already_linked' | 'unconfirmed';
  /** The last answer was a network / Apple-busy one. */
  transient: boolean;
  /** Which steps ran (for logs and tests). */
  steps: string[];
}

/** After the refresh, iOS sometimes needs a moment to write the new receipt: look at the disk again after this. */
export const FRESH_RECEIPT_WAIT_MS = 2500;

const quietly = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
  try {
    return await fn();
  } catch {
    return undefined;
  }
};

/**
 * One pass: (StoreKit 2: send the signed transaction) or (receipt from disk -> receipt refreshed from Apple -> disk again
 * after a short wait), asking the server about each DIFFERENT receipt until it confirms. Stops at once on a confirmation, an
 * "already linked", or a network trouble (the retry schedule decides when to come back).
 */
export async function confirmWithFreshReceipt(deps: ConfirmDeps): Promise<ConfirmResult> {
  const steps: string[] = [];
  let transient = false;

  const ask = async (step: string, request: ConfirmRequest): Promise<AnswerClass> => {
    steps.push(step);
    try {
      return classifyAnswer(await deps.ask(request), deps.transactionId);
    } catch {
      return 'transient'; // the request itself failed: nothing is known about the purchase
    }
  };
  const done = (cls: AnswerClass): ConfirmResult | null => {
    if (cls === 'confirmed') return { outcome: 'confirmed', transient: false, steps };
    if (cls === 'already_linked') return { outcome: 'already_linked', transient: false, steps };
    return null;
  };

  if (deps.jws) {
    const cls = await ask('jws', { signedTransaction: deps.jws });
    return done(cls) ?? { outcome: 'unconfirmed', transient: cls === 'transient', steps };
  }

  const tried = new Set<string>();
  const sources: Array<[string, () => Promise<string | undefined>]> = [
    ['disk', async () => (await quietly(deps.loadDisk)) ?? deps.cachedReceipt],
    ['refresh', async () => quietly(deps.refresh)],
    ['disk_later', async () => { await deps.sleep(FRESH_RECEIPT_WAIT_MS); return quietly(deps.loadDisk); }],
  ];
  for (const [step, read] of sources) {
    const receipt = await read();
    if (!receipt) continue;
    const print = fingerprint(receipt);
    if (tried.has(print)) continue; // the same receipt cannot give a different answer
    tried.add(print);
    const cls = await ask(step, { receiptData: receipt });
    const result = done(cls);
    if (result) return result;
    if (cls === 'transient') {
      transient = true;
      break; // the server or Apple is struggling: come back later instead of hammering it
    }
  }
  return { outcome: 'unconfirmed', transient, steps };
}

// ---------------------------------------------------------------------------------------------------------------------
// Coming back until it settles

/** Waits between passes while the progress page is open: about 3 minutes in all (the page offers "check again" after 45 s). */
export const CONFIRM_RETRY_DELAYS_MS = [5_000, 10_000, 20_000, 30_000, 45_000, 60_000];
export const CONFIRM_WINDOW_MS = CONFIRM_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);

/**
 * Runs a pass; while it is "not yet" and `retry` is on, waits and runs it again. An exception in a pass is "not yet" too
 * (a bug or a bad network says nothing about the purchase).
 */
export async function settleWithRetries(
  run: () => Promise<ConfirmResult>,
  opts: {
    retry: boolean;
    sleep: (ms: number) => Promise<void>;
    delays?: number[];
    cancelled?: () => boolean;
    /** Called after every pass that is still "not yet" (1 = the first pass). */
    onUnconfirmed?: (pass: number) => void;
  },
): Promise<{ result: ConfirmResult; passes: number; windowExpired: boolean }> {
  const delays = opts.delays ?? CONFIRM_RETRY_DELAYS_MS;
  const once = async (): Promise<ConfirmResult> => {
    try {
      return await run();
    } catch {
      return { outcome: 'unconfirmed', transient: true, steps: ['error'] };
    }
  };
  let passes = 1;
  let result = await once();
  if (result.outcome === 'unconfirmed') opts.onUnconfirmed?.(passes);
  while (result.outcome === 'unconfirmed' && opts.retry && passes <= delays.length && !opts.cancelled?.()) {
    await opts.sleep(delays[passes - 1]);
    if (opts.cancelled?.()) break; // settled elsewhere (e.g. a restore) while waiting: no more questions
    result = await once();
    passes += 1;
    if (result.outcome === 'unconfirmed') opts.onUnconfirmed?.(passes);
  }
  return { result, passes, windowExpired: result.outcome === 'unconfirmed' && opts.retry && passes > delays.length };
}

// ---------------------------------------------------------------------------------------------------------------------
// Which kind of run is this?

/**
 *  purchase  the member just paid (the progress page is open),
 *  relaunch  the app came back within 15 minutes of the purchase: calm messages are fine,
 *  silent    an older unfinished purchase, or one that arrives on the success page: no UI at all,
 *  recheck   the member asked to check again.
 */
export type SettleMode = 'purchase' | 'relaunch' | 'silent' | 'recheck';

/** A purchase the store re-reports stays worth confirming for 3 days (Apple keeps redelivering it that long as unfinished). */
export const PENDING_TTL_MS = 3 * 24 * 60 * 60 * 1000;
export const RELAUNCH_WINDOW_MS = 15 * 60 * 1000;

/** Modes with a member waiting on screen: they may see the progress page and a calm message. */
export const isInteractive = (mode: SettleMode): boolean => mode !== 'silent';

/**
 * Decides how an approved transaction is handled. null = nothing of ours is pending (a renewal, an old purchase already
 * settled): finish it as before. `markerAgeMs` is the age of the "purchase started" marker, null when there is none.
 */
export function pickMode(input: {
  initiated: boolean;
  markerAgeMs: number | null;
  onSuccessPage: boolean;
  recentlyCompleted: boolean;
}): SettleMode | null {
  const markerValid = input.markerAgeMs !== null && input.markerAgeMs >= 0 && input.markerAgeMs < PENDING_TTL_MS;
  if (!input.initiated && !markerValid) return null;
  if (input.onSuccessPage || input.recentlyCompleted) return 'silent';
  if (input.initiated) return 'purchase';
  return (input.markerAgeMs as number) < RELAUNCH_WINDOW_MS ? 'relaunch' : 'silent';
}

/** A purchase another account on this phone started is not this member's to confirm. */
export const isOtherMembersPurchase = (purchaser: string | null | undefined, current: string): boolean => !!purchaser && purchaser !== current;

// ---------------------------------------------------------------------------------------------------------------------
// What to do with the outcome

export interface FinalizeHooks {
  /** Tells the store the purchase is done (it stops redelivering it). */
  finish(): void;
  clearPending(): void;
  markCompleted(): void;
  rememberPlan(): void;
  showUnlocked(): void;
  /** No page: bring the running app to the plan quietly. */
  silentActivate(): void;
  toast(kind: 'linked' | 'calm'): void;
  endProgress(): void;
  notifySettled(): void;
}

/**
 * The one place that decides what a result means for the store transaction and the screen:
 *  - confirmed        -> finish, remember the plan, show "what's unlocked" (or quietly update the app when nobody is waiting);
 *  - already linked   -> say so, finish (it can never succeed), take the progress page down;
 *  - not yet          -> NEVER finish. The progress page stays open. A calm message only when there is no page to say it, or
 *                        the whole waiting window has passed.
 */
export function finalizeSettle(
  result: ConfirmResult,
  mode: SettleMode,
  ctx: { progressOpen: boolean; windowExpired: boolean },
  hooks: FinalizeHooks,
): void {
  const interactive = isInteractive(mode);
  if (result.outcome === 'confirmed') {
    hooks.clearPending();
    hooks.markCompleted();
    hooks.finish();
    hooks.rememberPlan();
    if (interactive) hooks.showUnlocked();
    else hooks.silentActivate();
  } else if (result.outcome === 'already_linked') {
    if (interactive) hooks.toast('linked');
    hooks.clearPending();
    hooks.finish();
    hooks.endProgress();
  } else if (interactive && (!ctx.progressOpen || ctx.windowExpired)) {
    hooks.toast('calm');
  }
  hooks.notifySettled();
}
