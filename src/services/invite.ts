import { supabase } from '@/integrations/supabase/client';

/**
 * Invite a friend, get a Boost: a personal link; when the friend completes a profile and verifies their phone, both get a
 * free Boost (the server decides and counts - this file only shows it, shares it and carries the code).
 *
 * Rules the app keeps (the server enforces its own):
 *  - at most 5 rewards a month per member (the card shows how many are used);
 *  - never offered to a member in their first 7 days;
 *  - an invite prompt after a match or a Boost result is shown at most once per event.
 */

export const INVITE_MAX_REWARDS_PER_MONTH = 5;
export const INVITE_QUIET_DAYS = 7;
const DAY_MS = 24 * 60 * 60_000;

/** The words that go with the link. {{link}} is filled in; the wording is the one the plan specifies. */
export const INVITE_SHARE_TEMPLATE = "I'm on DripLove, sliding into deeper love. Join with my link and enjoy it too, we both get a Boost: {{link}}";

/** The line with the code, for a friend who installs from the store (the link cannot carry the code through an install). */
export const INVITE_CODE_LINE = 'Code: {{code}}';

/**
 * The message: the template with the link, plus the code on its own line (added when the template does not place it
 * itself - older translations only have {{link}}). The code is what makes an App Store / Google Play install count.
 */
export const buildInviteMessage = (link: string, template: string = INVITE_SHARE_TEMPLATE, code?: string | null, codeLine: string = INVITE_CODE_LINE): string => {
  const withLink = template.replace(/\{\{\s*link\s*\}\}/g, link);
  if (!code) return withLink.replace(/\{\{\s*code\s*\}\}/g, '').trim();
  if (/\{\{\s*code\s*\}\}/.test(withLink)) return withLink.replace(/\{\{\s*code\s*\}\}/g, code);
  return `${withLink}\n${codeLine.replace(/\{\{\s*code\s*\}\}/g, code)}`;
};

// ---- what the server says about this member's invite ------------------------------------------------------------------

/** This member as the FRIEND who was invited (get_my_invite.friend). */
export interface InviteFriendSide {
  /** A new account (first 14 days) that has not used a code yet. */
  canEnterCode: boolean;
  codeDaysLeft: number;
  /** null = no invite used; 'redeemed' = waiting for the steps below; 'rewarded' etc. once settled. */
  status: string | null;
  inviterName: string | null;
  /** What is left before both get the Boost: 'complete_profile' | 'verify_face'. */
  missing: string[];
}

export interface MyInvite {
  code: string;
  link: string;
  /** Rewards earned so far this calendar month. */
  rewardsThisMonth: number;
  /** Rewards still available this month (0 once the monthly limit is reached). */
  rewardsLeft: number;
  sharedCount: number;
  joinedCount: number;
  verifiedCount: number;
  friend: InviteFriendSide | null;
}

const parseFriend = (raw: unknown): InviteFriendSide | null => {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  return {
    canEnterCode: f.can_enter_code === true,
    codeDaysLeft: count(f.code_days_left),
    status: typeof f.status === 'string' ? f.status : null,
    inviterName: typeof f.inviter_name === 'string' && f.inviter_name.trim() ? f.inviter_name : null,
    missing: Array.isArray(f.missing) ? f.missing.filter((m): m is string => m === 'complete_profile' || m === 'verify_face') : [],
  };
};

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** get_my_invite() -> a MyInvite, or null when it says nothing usable (no code or no link). */
export function parseMyInvite(raw: unknown): MyInvite | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  const code = typeof o.code === 'string' ? o.code.trim() : '';
  const link = typeof o.link === 'string' ? o.link.trim() : '';
  if (!code || !/^https?:\/\//i.test(link)) return null;
  const rewardsThisMonth = Math.min(count(o.rewards_this_month), INVITE_MAX_REWARDS_PER_MONTH);
  const rewardsLeft = typeof o.rewards_left === 'number' ? Math.min(count(o.rewards_left), INVITE_MAX_REWARDS_PER_MONTH) : INVITE_MAX_REWARDS_PER_MONTH - rewardsThisMonth;
  return {
    code,
    link,
    rewardsThisMonth,
    rewardsLeft,
    sharedCount: count(o.shared_count),
    joinedCount: count(o.joined_count),
    verifiedCount: count(o.verified_count),
    friend: parseFriend(o.friend),
  };
}

/** Is the member still in their first 7 days? An unknown join date counts as new: an invite is never shown on a guess. */
export function isInQuietPeriod(createdAt: string | number | Date | null | undefined, now: number = Date.now()): boolean {
  if (createdAt === null || createdAt === undefined || createdAt === '') return true;
  const joined = new Date(createdAt).getTime();
  if (!Number.isFinite(joined)) return true;
  return now - joined < INVITE_QUIET_DAYS * DAY_MS;
}

/** Should the invite be offered at all (Account entry, post-match / post-Boost card)? */
export function canOfferInvite(input: { createdAt: string | number | Date | null | undefined; invite: MyInvite | null; now?: number }): boolean {
  if (!input.invite) return false;
  if (isInQuietPeriod(input.createdAt, input.now)) return false;
  return input.invite.rewardsLeft > 0;
}

/** The line under "Invite a friend, get a Boost": how many of the month's rewards are used. */
export const rewardsUsedLabel = (invite: MyInvite): string => `${Math.min(invite.rewardsThisMonth, INVITE_MAX_REWARDS_PER_MONTH)} of ${INVITE_MAX_REWARDS_PER_MONTH}`;

// ---- reading it (one cheap call, remembered for a few minutes) ----------------------------------------------------------

type RpcResult = { data: unknown; error: { message?: string; code?: string } | null };
type LooseClient = { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<RpcResult> };
const rpc = (fn: string, args?: Record<string, unknown>) => (supabase as unknown as LooseClient).rpc(fn, args);

const CACHE_MS = 5 * 60_000;
let cached: { at: number; invite: MyInvite | null } | null = null;
let inFlight: Promise<MyInvite | null> | null = null;

/**
 * This member's invite, or null when the server cannot say (not set up yet, offline): the invite entry simply does not show.
 * Never throws. Pass force to skip the few-minute memory (after a share, to refresh the count).
 */
export function fetchMyInvite(force = false): Promise<MyInvite | null> {
  if (!force && cached && Date.now() - cached.at < CACHE_MS) return Promise.resolve(cached.invite);
  if (inFlight) return inFlight;
  const run = (async () => {
    try {
      const { data, error } = await rpc('get_my_invite');
      const invite = error ? null : parseMyInvite(data);
      cached = { at: Date.now(), invite };
      return invite;
    } catch {
      return null;
    }
  })();
  inFlight = run;
  void run.finally(() => {
    if (inFlight === run) inFlight = null;
  });
  return run;
}

/** A share happened: tell the server (counted once a minute at most). Best effort, never throws. */
export async function recordInviteShare(): Promise<void> {
  try {
    await rpc('record_invite_share');
  } catch {
    // the share itself went through; only the count is missed
  }
}

/** Normalises what a person types: spaces/dashes removed, upper case ("upyz-a4hz" -> "UPYZA4HZ"). */
export const normalizeInviteCode = (raw: string): string => raw.replace(/[\s-]+/g, '').toUpperCase();

/** Forget the remembered invite (sign-out, another member). */
export const resetInviteCache = (): void => {
  cached = null;
  inFlight = null;
};

// ---- sharing it ----------------------------------------------------------------------------------------------------------

export type ShareResult = 'shared' | 'copied' | 'cancelled' | 'failed';

/**
 * Opens the phone's share sheet with the message (the Web Share API, which the app's WebViews provide); where there is none,
 * the message is copied so it can be pasted anywhere. Never throws.
 */
export async function shareInvite(message: string): Promise<ShareResult> {
  try {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    if (nav && typeof nav.share === 'function') {
      try {
        await nav.share({ text: message });
        return 'shared';
      } catch (e) {
        if ((e as { name?: string } | null)?.name === 'AbortError') return 'cancelled';
        // any other failure: fall through to copying
      }
    }
    if (nav?.clipboard?.writeText) {
      await nav.clipboard.writeText(message);
      return 'copied';
    }
  } catch {
    // fall through
  }
  return 'failed';
}

// ---- the link coming back to the app -------------------------------------------------------------------------------------

const CODE_RE = /^[A-Za-z0-9_-]{4,40}$/;

/**
 * The invite code in a link the app was opened with, or null. Understood: https://www.driplove.love/invite/CODE (also /i/CODE),
 * driplove://invite/CODE, and ?invite=CODE on any of them.
 */
export function inviteCodeFromUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const isApp = url.protocol === 'driplove:';
    if (!isApp && url.hostname.replace(/^www\./, '') !== 'driplove.love') return null;
    // driplove://invite/CODE parses with host "invite"; https links carry it in the path
    const segments = [isApp ? url.hostname : '', ...url.pathname.split('/')].filter(Boolean);
    const at = segments.findIndex((s) => s === 'invite' || s === 'i');
    const fromPath = at >= 0 ? segments[at + 1] : undefined;
    const code = fromPath ?? url.searchParams.get('invite') ?? undefined;
    return code && CODE_RE.test(code) ? code : null;
  } catch {
    return null;
  }
}

const PENDING_KEY = 'dl_pending_invite_v1';
const PENDING_TTL_MS = 30 * DAY_MS;

const storage = (): Storage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
};

/** The app was opened from an invite link: keep the code until the new member's account exists. */
export function storePendingInviteCode(code: string, now: number = Date.now()): void {
  if (!CODE_RE.test(code)) return;
  try {
    storage()?.setItem(PENDING_KEY, JSON.stringify({ code, at: now }));
  } catch {
    // blocked storage: the invite is simply not carried
  }
}

export function readPendingInviteCode(now: number = Date.now()): string | null {
  try {
    const parsed = JSON.parse(storage()?.getItem(PENDING_KEY) ?? 'null') as { code?: unknown; at?: unknown } | null;
    if (!parsed || typeof parsed.code !== 'string' || typeof parsed.at !== 'number') return null;
    if (now - parsed.at > PENDING_TTL_MS || !CODE_RE.test(parsed.code)) return null;
    return parsed.code;
  } catch {
    return null;
  }
}

export function clearPendingInviteCode(): void {
  try {
    storage()?.removeItem(PENDING_KEY);
  } catch {
    // nothing to clear
  }
}

let redeemTried = false;
let redeemRetried = false; // the one extra attempt when the new account's profile did not exist yet

/**
 * Once the new member is signed in and set up: hand the stored code to the server (redeem_invite). The server decides whether
 * it counts (no self-invites, one phone or device once) and when the Boosts are given. The code is dropped once the server has
 * answered either way; if the server cannot be reached it is kept for the next session. At most one attempt per launch.
 */
export async function redeemPendingInvite(): Promise<'none' | 'redeemed' | 'rejected' | 'retry'> {
  const code = readPendingInviteCode();
  if (!code) return 'none';
  if (redeemTried) return 'retry';
  redeemTried = true;
  try {
    const { data, error } = await rpc('redeem_invite', { p_code: code });
    if (error) return 'retry';
    const result = (Array.isArray(data) ? data[0] : data) as { ok?: unknown; reason?: unknown } | null;
    // The profile of a brand-new account may not exist yet (or the call failed): keep the code and try once more shortly.
    if (result?.reason === 'no_profile' || result?.reason === 'error' || result?.reason === 'not_signed_in') {
      if (!redeemRetried) {
        redeemRetried = true;
        redeemTried = false;
        setTimeout(() => void redeemPendingInvite(), 15_000);
      }
      return 'retry'; // the code stays stored: the next launch tries again
    }
    clearPendingInviteCode();
    return result?.ok === true ? 'redeemed' : 'rejected';
  } catch {
    return 'retry';
  }
}

/** For tests. */
export const resetInviteSession = (): void => {
  redeemTried = false;
  redeemRetried = false;
  resetInviteCache();
};

// ---- "once per event" memory for the post-match / post-Boost card ---------------------------------------------------------

const PROMPTED_KEY = 'dl_invite_prompted_v1';
const PROMPTED_KEEP = 40;

/** Has the invite card already been offered for this event (a match, a Boost)? */
export function wasInvitePrompted(eventKey: string): boolean {
  try {
    const list = JSON.parse(storage()?.getItem(PROMPTED_KEY) ?? '[]') as unknown;
    return Array.isArray(list) && list.includes(eventKey);
  } catch {
    return false;
  }
}

export function markInvitePrompted(eventKey: string): void {
  try {
    const list = JSON.parse(storage()?.getItem(PROMPTED_KEY) ?? '[]') as unknown;
    const next = [...(Array.isArray(list) ? (list as string[]) : []).filter((k) => k !== eventKey), eventKey].slice(-PROMPTED_KEEP);
    storage()?.setItem(PROMPTED_KEY, JSON.stringify(next));
  } catch {
    // the cooldown of the popup itself still limits how often it appears
  }
}
