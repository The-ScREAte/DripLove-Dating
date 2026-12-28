/** Pure helpers for the admin Invites card (src/components/admin/InvitesCard.tsx). Data: admin_invite_overview(). */

export type InviteMode = 'off' | 'test' | 'live';

export const INVITE_MODES: { value: InviteMode; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'Nobody sees the invite and new codes are refused.' },
  { value: 'test', label: 'Test accounts', hint: 'Only test accounts can invite and be rewarded. Real members do not see it.' },
  { value: 'live', label: 'Everyone', hint: 'Every member can invite friends; both get a free Boost when the friend qualifies.' },
];

export type InviteStatus = 'redeemed' | 'rewarded' | 'rewarded_invitee_only' | 'blocked' | 'revoked';

export const INVITE_STATUS_LABEL: Record<InviteStatus, string> = {
  redeemed: 'Waiting',
  rewarded: 'Rewarded',
  rewarded_invitee_only: 'Friend rewarded (inviter at monthly limit)',
  blocked: 'Blocked: same phone',
  revoked: 'Taken back',
};

export const INVITE_STATUS_CLASS: Record<InviteStatus, string> = {
  redeemed: 'bg-amber-100 text-amber-800',
  rewarded: 'bg-emerald-100 text-emerald-800',
  rewarded_invitee_only: 'bg-sky-100 text-sky-800',
  blocked: 'bg-red-100 text-red-700',
  revoked: 'bg-gray-200 text-gray-700',
};

const isStatus = (v: unknown): v is InviteStatus =>
  v === 'redeemed' || v === 'rewarded' || v === 'rewarded_invitee_only' || v === 'blocked' || v === 'revoked';

export const statusLabel = (s: unknown): string => (isStatus(s) ? INVITE_STATUS_LABEL[s] : 'Unknown');
export const statusClass = (s: unknown): string => (isStatus(s) ? INVITE_STATUS_CLASS[s] : 'bg-gray-100 text-gray-600');

const STEP_LABEL: Record<string, string> = { complete_profile: 'complete profile', verify_face: 'face verification' };

/** "Needs: complete profile, face verification" for a waiting invite; '' when nothing is missing. */
export function missingLabel(missing: unknown): string {
  const steps = Array.isArray(missing) ? missing.filter((m): m is string => typeof m === 'string') : [];
  if (steps.length === 0) return '';
  return `Needs: ${steps.map((s) => STEP_LABEL[s] ?? s.replace(/_/g, ' ')).join(', ')}`;
}

/** 0.4 -> "40%", null/NaN -> "-". */
export function percent(v: unknown): string {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n)) return '-';
  return `${Math.round(Math.max(0, Math.min(1, n)) * 100)}%`;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
};
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

export interface InviteRow {
  id: string;
  inviter: string;
  inviterEmail: string | null;
  friend: string;
  friendEmail: string | null;
  status: InviteStatus | null;
  missing: string[];
  redeemedAt: string | null;
  rewardedAt: string | null;
}

export interface TopInviter {
  name: string;
  email: string | null;
  joined: number;
  rewarded: number;
}

export interface InviteOverview {
  mode: InviteMode | 'plan';
  linksShared: number;
  installs: number;
  verified: number;
  rewards: number;
  waiting: number;
  blocked: number;
  revoked: number;
  retention: unknown;
  codesCreated: number;
  recent: InviteRow[];
  top: TopInviter[];
}

/** admin_invite_overview() -> a safe shape (missing numbers are 0, bad rows dropped). */
export function parseOverview(raw: unknown): InviteOverview | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const mode = o.mode === 'off' || o.mode === 'test' || o.mode === 'live' ? o.mode : 'plan';
  const recent = Array.isArray(o.recent)
    ? (o.recent as unknown[])
        .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && typeof (r as Record<string, unknown>).id === 'string')
        .map((r) => ({
          id: r.id as string,
          inviter: str(r.inviter) ?? 'Member',
          inviterEmail: str(r.inviter_email),
          friend: str(r.friend) ?? 'Member',
          friendEmail: str(r.friend_email),
          status: isStatus(r.status) ? r.status : null,
          missing: Array.isArray(r.missing) ? (r.missing as unknown[]).filter((m): m is string => typeof m === 'string') : [],
          redeemedAt: str(r.redeemed_at),
          rewardedAt: str(r.rewarded_at),
        }))
    : [];
  const top = Array.isArray(o.top_inviters)
    ? (o.top_inviters as unknown[])
        .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
        .map((t) => ({ name: str(t.name) ?? 'Member', email: str(t.email), joined: num(t.joined), rewarded: num(t.rewarded) }))
    : [];
  return {
    mode,
    linksShared: num(o.links_shared),
    installs: num(o.installs),
    verified: num(o.verified_friends),
    rewards: num(o.rewards_given),
    waiting: num(o.waiting),
    blocked: num(o.blocked),
    revoked: num(o.revoked),
    retention: o.friend_30d_retention ?? null,
    codesCreated: num(o.codes_created),
    recent,
    top,
  };
}

/** Did the call fail only because the server function is not installed yet (migration not applied)? */
export const isMissingFunction = (error: { message?: string; code?: string } | null | undefined): boolean =>
  !!error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function|does not exist/i.test(error.message ?? ''));
