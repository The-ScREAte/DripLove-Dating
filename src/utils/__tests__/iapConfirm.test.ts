import { describe, expect, it, vi } from 'vitest';
import {
  CONFIRM_RETRY_DELAYS_MS,
  CONFIRM_WINDOW_MS,
  FRESH_RECEIPT_WAIT_MS,
  PENDING_TTL_MS,
  RELAUNCH_WINDOW_MS,
  classifyAnswer,
  confirmWithFreshReceipt,
  finalizeSettle,
  fingerprint,
  isAlreadyLinkedError,
  isInteractive,
  isOtherMembersPurchase,
  pickMode,
  settleWithRetries,
  type ConfirmDeps,
  type ConfirmResult,
  type FinalizeHooks,
  type ServerAnswer,
} from '../iapConfirm';

const confirmed: ServerAnswer = { valid: true, active: true };
const pending: ServerAnswer = { valid: false, active: false };
const transient: ServerAnswer = { valid: false, active: false, transient: true };
const linked: ServerAnswer = { valid: false, active: false, error: 'This subscription is already linked to a different account.' };

describe('classifyAnswer', () => {
  it('confirms only an answer that is valid and active', () => {
    expect(classifyAnswer(confirmed)).toBe('confirmed');
    expect(classifyAnswer({ valid: true, active: false })).toBe('pending'); // an expired older subscription is not our purchase
    expect(classifyAnswer({ valid: false, active: true })).toBe('pending');
  });

  it('an answer about a DIFFERENT transaction (an old server picking the newest one in a stale receipt) confirms nothing', () => {
    expect(classifyAnswer({ ...confirmed, transactionId: '111' }, '222')).toBe('pending');
    expect(classifyAnswer({ ...confirmed, transactionId: '222' }, '222')).toBe('confirmed');
    expect(classifyAnswer({ ...confirmed }, '222')).toBe('confirmed'); // no transaction named: nothing to contradict
    expect(classifyAnswer({ ...confirmed, transactionId: '111' })).toBe('confirmed'); // a restore names none
  });

  it('"already linked" is terminal, however the message arrives', () => {
    expect(classifyAnswer(linked)).toBe('already_linked');
    expect(classifyAnswer({ valid: false, active: false, error: { error: 'Already linked to another account' } })).toBe('already_linked');
    expect(classifyAnswer({ valid: false, active: false, error: new Error('subscription already linked') })).toBe('already_linked');
    expect(isAlreadyLinkedError(undefined)).toBe(false);
  });

  it('every other answer - transient, pending, an old server\'s 400, an unknown shape - is "not yet", never a failure', () => {
    expect(classifyAnswer(transient)).toBe('transient');
    expect(classifyAnswer(pending)).toBe('pending');
    expect(classifyAnswer({ valid: false, active: false, error: 'Invalid receipt' })).toBe('pending');
    expect(classifyAnswer({ valid: false, active: false, error: { code: 'TRANSACTION_NOT_IN_RECEIPT' } })).toBe('pending');
  });
});

describe('fingerprint', () => {
  it('tells receipts apart, is stable, and copes with nothing', () => {
    const a = 'A'.repeat(500) + 'one';
    const b = 'A'.repeat(500) + 'two';
    expect(fingerprint(a)).toBe(fingerprint(a));
    expect(fingerprint(a)).not.toBe(fingerprint(b));
    expect(fingerprint(undefined)).toBe('0');
    expect(fingerprint('')).toBe('0');
  });
});

function deps(over: Partial<ConfirmDeps> & { answers?: ServerAnswer[] }): ConfirmDeps & { asked: Array<{ receiptData?: string; signedTransaction?: string }>; slept: number[] } {
  const asked: Array<{ receiptData?: string; signedTransaction?: string }> = [];
  const slept: number[] = [];
  const answers = [...(over.answers ?? [])];
  return {
    transactionId: '2000001',
    productId: 'com.example.gold',
    loadDisk: async () => undefined,
    refresh: async () => undefined,
    ask: async (request) => {
      asked.push(request);
      return answers.shift() ?? pending;
    },
    sleep: async (ms) => { slept.push(ms); },
    ...over,
    asked,
    slept,
  };
}

describe('confirmWithFreshReceipt (iOS receipt sequence)', () => {
  it('a STALE cached receipt is not trusted: the receipt read from the device is sent first', async () => {
    const d = deps({ cachedReceipt: 'STALE', loadDisk: async () => 'FRESH_FROM_DISK', answers: [confirmed] });
    const result = await confirmWithFreshReceipt(d);
    expect(result).toMatchObject({ outcome: 'confirmed', steps: ['disk'] });
    expect(d.asked).toEqual([{ receiptData: 'FRESH_FROM_DISK' }]);
  });

  it('no receipt cached at all (the app was just opened): the device\'s is read, so the purchase still confirms', async () => {
    const d = deps({ cachedReceipt: undefined, loadDisk: async () => 'DISK', answers: [confirmed] });
    expect((await confirmWithFreshReceipt(d)).outcome).toBe('confirmed');
  });

  it('falls back to the cached receipt only when the device gives none', async () => {
    const d = deps({ cachedReceipt: 'CACHED', loadDisk: async () => undefined, answers: [confirmed] });
    await confirmWithFreshReceipt(d);
    expect(d.asked).toEqual([{ receiptData: 'CACHED' }]);
  });

  it('disk receipt does not contain the purchase yet -> refreshed from Apple -> confirmed', async () => {
    const d = deps({ loadDisk: async () => 'OLD', refresh: async () => 'REFRESHED', answers: [pending, confirmed] });
    const result = await confirmWithFreshReceipt(d);
    expect(result).toMatchObject({ outcome: 'confirmed', steps: ['disk', 'refresh'] });
    expect(d.asked.map((r) => r.receiptData)).toEqual(['OLD', 'REFRESHED']);
  });

  it('then waits a moment and reads the device again (iOS can write the new receipt a little late)', async () => {
    let reads = 0;
    const d = deps({
      loadDisk: async () => (++reads === 1 ? 'OLD' : 'NEWLY_WRITTEN'),
      refresh: async () => 'OLD', // Apple's refresh brings nothing new: the same receipt is not asked twice
      answers: [pending, confirmed],
    });
    const result = await confirmWithFreshReceipt(d);
    expect(result).toMatchObject({ outcome: 'confirmed', steps: ['disk', 'disk_later'] });
    expect(d.slept).toEqual([FRESH_RECEIPT_WAIT_MS]);
    expect(d.asked.map((r) => r.receiptData)).toEqual(['OLD', 'NEWLY_WRITTEN']);
  });

  it('never asks about the same receipt twice in one pass', async () => {
    const d = deps({ loadDisk: async () => 'SAME', refresh: async () => 'SAME' });
    expect((await confirmWithFreshReceipt(d)).outcome).toBe('unconfirmed');
    expect(d.asked).toHaveLength(1);
  });

  it('still "not yet" after every step: unconfirmed (the caller keeps the transaction and comes back)', async () => {
    const d = deps({ loadDisk: async () => 'A', refresh: async () => 'B' });
    const result = await confirmWithFreshReceipt(d);
    expect(result).toMatchObject({ outcome: 'unconfirmed', transient: false });
    expect(d.asked).toHaveLength(2); // 'A' twice would be pointless: disk_later reads 'A' again
  });

  it('a transient answer stops the pass at once (no hammering a struggling server) and is reported as transient', async () => {
    const d = deps({ loadDisk: async () => 'A', refresh: async () => 'B', answers: [transient, confirmed] });
    const result = await confirmWithFreshReceipt(d);
    expect(result).toMatchObject({ outcome: 'unconfirmed', transient: true });
    expect(d.asked).toHaveLength(1);
  });

  it('a request that throws is a transient "not yet", not an exception', async () => {
    const d = deps({ loadDisk: async () => 'A', ask: async () => { throw new Error('boom'); } });
    expect(await confirmWithFreshReceipt(d)).toMatchObject({ outcome: 'unconfirmed', transient: true });
  });

  it('a receipt reader that throws or hangs up does not break the pass', async () => {
    const d = deps({ loadDisk: async () => { throw new Error('bridge'); }, refresh: async () => { throw new Error('apple'); }, cachedReceipt: 'CACHED', answers: [confirmed] });
    expect((await confirmWithFreshReceipt(d)).outcome).toBe('confirmed');
  });

  it('"already linked" ends the pass at once', async () => {
    const d = deps({ loadDisk: async () => 'A', refresh: async () => 'B', answers: [linked] });
    expect(await confirmWithFreshReceipt(d)).toMatchObject({ outcome: 'already_linked' });
    expect(d.asked).toHaveLength(1);
  });

  it('StoreKit 2: the signed transaction is sent and no receipt is read at all', async () => {
    const loadDisk = vi.fn(async () => 'RECEIPT');
    const d = deps({ jws: 'eyJ.signed.jws', loadDisk, answers: [confirmed] });
    expect(await confirmWithFreshReceipt(d)).toMatchObject({ outcome: 'confirmed', steps: ['jws'] });
    expect(d.asked).toEqual([{ signedTransaction: 'eyJ.signed.jws' }]);
    expect(loadDisk).not.toHaveBeenCalled();
  });

  it('an answer about another transaction does not confirm ours; the next, fresher receipt is tried', async () => {
    const d = deps({
      loadDisk: async () => 'OLD',
      refresh: async () => 'NEW',
      answers: [{ valid: true, active: true, transactionId: 'older-1999999' }, { valid: true, active: true, transactionId: '2000001' }],
    });
    const result = await confirmWithFreshReceipt(d);
    expect(result).toMatchObject({ outcome: 'confirmed', steps: ['disk', 'refresh'] });
  });
});

describe('settleWithRetries', () => {
  const unconfirmed: ConfirmResult = { outcome: 'unconfirmed', transient: false, steps: [] };
  const ok: ConfirmResult = { outcome: 'confirmed', transient: false, steps: [] };
  const noSleep = async () => {};

  it('the schedule is about three minutes in all, and starts quickly', () => {
    expect(CONFIRM_RETRY_DELAYS_MS[0]).toBeLessThanOrEqual(5_000);
    expect(CONFIRM_WINDOW_MS).toBeGreaterThanOrEqual(150_000);
    expect(CONFIRM_WINDOW_MS).toBeLessThanOrEqual(200_000);
  });

  it('keeps asking while "not yet" and stops at the first confirmation', async () => {
    const run = vi.fn<() => Promise<ConfirmResult>>().mockResolvedValueOnce(unconfirmed).mockResolvedValueOnce(unconfirmed).mockResolvedValueOnce(ok);
    const slept: number[] = [];
    const out = await settleWithRetries(run, { retry: true, sleep: async (ms) => { slept.push(ms); } });
    expect(out).toMatchObject({ passes: 3, windowExpired: false });
    expect(out.result.outcome).toBe('confirmed');
    expect(slept).toEqual(CONFIRM_RETRY_DELAYS_MS.slice(0, 2));
  });

  it('without retry (a silent run) it asks once', async () => {
    const run = vi.fn(async () => unconfirmed);
    const out = await settleWithRetries(run, { retry: false, sleep: noSleep });
    expect(run).toHaveBeenCalledTimes(1);
    expect(out.windowExpired).toBe(false);
  });

  it('gives up after the whole window and says so', async () => {
    const run = vi.fn(async () => unconfirmed);
    const out = await settleWithRetries(run, { retry: true, sleep: noSleep });
    expect(run).toHaveBeenCalledTimes(CONFIRM_RETRY_DELAYS_MS.length + 1);
    expect(out).toMatchObject({ windowExpired: true });
    expect(out.result.outcome).toBe('unconfirmed');
  });

  it('an exception in a pass is "not yet" - never a failure - and the next pass still runs', async () => {
    const run = vi.fn<() => Promise<ConfirmResult>>().mockRejectedValueOnce(new Error('bug')).mockResolvedValueOnce(ok);
    const out = await settleWithRetries(run, { retry: true, sleep: noSleep });
    expect(out.result.outcome).toBe('confirmed');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('"already linked" is final: no more passes', async () => {
    const run = vi.fn(async (): Promise<ConfirmResult> => ({ outcome: 'already_linked', transient: false, steps: [] }));
    await settleWithRetries(run, { retry: true, sleep: noSleep });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('stops asking once it is settled elsewhere (a restore), even in the middle of a wait', async () => {
    let cancelled = false;
    const run = vi.fn(async () => unconfirmed);
    const out = await settleWithRetries(run, { retry: true, sleep: async () => { cancelled = true; }, cancelled: () => cancelled });
    expect(run).toHaveBeenCalledTimes(1);
    expect(out.result.outcome).toBe('unconfirmed');
  });

  it('tells the caller after each "not yet" pass (so a member with no progress page hears about it at once)', async () => {
    const seen: number[] = [];
    const run = vi.fn<() => Promise<ConfirmResult>>().mockResolvedValueOnce(unconfirmed).mockResolvedValueOnce(unconfirmed).mockResolvedValueOnce(ok);
    await settleWithRetries(run, { retry: true, sleep: noSleep, onUnconfirmed: (pass) => seen.push(pass) });
    expect(seen).toEqual([1, 2]);
  });
});

describe('pickMode', () => {
  const base = { initiated: false, markerAgeMs: null as number | null, onSuccessPage: false, recentlyCompleted: false };

  it('the member just paid -> purchase (progress page)', () => {
    expect(pickMode({ ...base, initiated: true, markerAgeMs: 100 })).toBe('purchase');
  });

  it('back within 15 minutes -> relaunch; later, up to 3 days -> silent; beyond -> nothing of ours', () => {
    expect(pickMode({ ...base, markerAgeMs: 60_000 })).toBe('relaunch');
    expect(pickMode({ ...base, markerAgeMs: RELAUNCH_WINDOW_MS - 1 })).toBe('relaunch');
    expect(pickMode({ ...base, markerAgeMs: RELAUNCH_WINDOW_MS })).toBe('silent');
    expect(pickMode({ ...base, markerAgeMs: 2 * 24 * 3600_000 })).toBe('silent');
    expect(pickMode({ ...base, markerAgeMs: PENDING_TTL_MS })).toBeNull();
  });

  it('no marker and not initiated (a renewal, an already settled purchase) -> null: finish as before', () => {
    expect(pickMode(base)).toBeNull();
    expect(pickMode({ ...base, markerAgeMs: -5 })).toBeNull();
  });

  it('on the success page, or right after a completed purchase -> silent: no second page, but still confirmed before it is finished', () => {
    expect(pickMode({ ...base, markerAgeMs: 1000, onSuccessPage: true })).toBe('silent');
    expect(pickMode({ ...base, initiated: true, recentlyCompleted: true })).toBe('silent');
  });

  it('only silent runs have no member on screen', () => {
    expect(isInteractive('silent')).toBe(false);
    for (const mode of ['purchase', 'relaunch', 'recheck'] as const) expect(isInteractive(mode)).toBe(true);
  });
});

describe('isOtherMembersPurchase', () => {
  it('a purchase another account started is not this member\'s to confirm', () => {
    expect(isOtherMembersPurchase('user-a', 'user-b')).toBe(true);
    expect(isOtherMembersPurchase('user-a', 'user-a')).toBe(false);
    expect(isOtherMembersPurchase(null, 'user-b')).toBe(false); // unknown purchaser: do not block
  });
});

describe('finalizeSettle', () => {
  const hooks = () => {
    const calls: string[] = [];
    const h: FinalizeHooks = {
      finish: () => calls.push('finish'),
      clearPending: () => calls.push('clearPending'),
      markCompleted: () => calls.push('markCompleted'),
      rememberPlan: () => calls.push('rememberPlan'),
      showUnlocked: () => calls.push('showUnlocked'),
      silentActivate: () => calls.push('silentActivate'),
      toast: (kind) => calls.push(`toast:${kind}`),
      endProgress: () => calls.push('endProgress'),
      notifySettled: () => calls.push('notifySettled'),
    };
    return { calls, h };
  };
  const res = (outcome: ConfirmResult['outcome']): ConfirmResult => ({ outcome, transient: false, steps: [] });
  const ctx = { progressOpen: true, windowExpired: false };

  it('confirmed: finished, plan remembered, "what\'s unlocked" shown', () => {
    const { calls, h } = hooks();
    finalizeSettle(res('confirmed'), 'purchase', ctx, h);
    expect(calls).toEqual(['clearPending', 'markCompleted', 'finish', 'rememberPlan', 'showUnlocked', 'notifySettled']);
  });

  it('confirmed with nobody waiting: the app is brought to the plan quietly, no page', () => {
    const { calls, h } = hooks();
    finalizeSettle(res('confirmed'), 'silent', ctx, h);
    expect(calls).toContain('silentActivate');
    expect(calls).not.toContain('showUnlocked');
    expect(calls).toContain('finish');
  });

  it('already linked: says so, finishes (it can never succeed), takes the progress page down', () => {
    const { calls, h } = hooks();
    finalizeSettle(res('already_linked'), 'purchase', ctx, h);
    expect(calls).toEqual(['toast:linked', 'clearPending', 'finish', 'endProgress', 'notifySettled']);
  });

  it('already linked in a silent run: finished without a word', () => {
    const { calls, h } = hooks();
    finalizeSettle(res('already_linked'), 'silent', ctx, h);
    expect(calls).toEqual(['clearPending', 'finish', 'endProgress', 'notifySettled']);
  });

  it('NOT YET: never finished, pending kept, progress page left open, no message while the page can say it', () => {
    const { calls, h } = hooks();
    finalizeSettle(res('unconfirmed'), 'purchase', ctx, h);
    expect(calls).toEqual(['notifySettled']);
  });

  it('not yet, and no progress page to say so: one calm message (still never finished)', () => {
    const { calls, h } = hooks();
    finalizeSettle(res('unconfirmed'), 'purchase', { progressOpen: false, windowExpired: false }, h);
    expect(calls).toEqual(['toast:calm', 'notifySettled']);
    expect(calls).not.toContain('finish');
  });

  it('not yet after the whole waiting window: the calm message, even with the page open (still never finished)', () => {
    const { calls, h } = hooks();
    finalizeSettle(res('unconfirmed'), 'relaunch', { progressOpen: true, windowExpired: true }, h);
    expect(calls).toEqual(['toast:calm', 'notifySettled']);
  });

  it('not yet in a silent run: nothing at all is said', () => {
    const { calls, h } = hooks();
    finalizeSettle(res('unconfirmed'), 'silent', { progressOpen: false, windowExpired: true }, h);
    expect(calls).toEqual(['notifySettled']);
  });
});
