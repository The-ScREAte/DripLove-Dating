import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import { buildInviteMessage, normalizeInviteCode, parseMyInvite, readPendingInviteCode, recordInviteShare, redeemPendingInvite, resetInviteSession, storePendingInviteCode } from '@/services/invite';

const t = (_k: string, fallback: string, vars?: Record<string, unknown>) => fallback.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(vars?.[k] ?? ''));

describe('the share message carries the code', () => {
  it('adds the code on its own line when the template has no {{code}}', () => {
    expect(buildInviteMessage('https://www.driplove.love/invite/UPYZA4HZ', 'Join: {{link}}', 'UPYZA4HZ')).toBe('Join: https://www.driplove.love/invite/UPYZA4HZ\nCode: UPYZA4HZ');
  });
  it('places it where the template asks, and drops the placeholder without a code', () => {
    expect(buildInviteMessage('L', 'Join {{link}} code {{code}}', 'ABC123')).toBe('Join L code ABC123');
    expect(buildInviteMessage('L', 'Join {{link}} {{code}}')).toBe('Join L');
  });
});

describe('the friend side from the server', () => {
  it('reads what is left before the Boost', () => {
    const inv = parseMyInvite({ code: 'UPYZA4HZ', link: 'https://www.driplove.love/invite/UPYZA4HZ', verified_count: 1,
      friend: { can_enter_code: false, code_days_left: 13, status: 'redeemed', inviter_name: 'Ashley', missing: ['verify_face', 'junk'] } });
    expect(inv?.friend).toEqual({ canEnterCode: false, codeDaysLeft: 13, status: 'redeemed', inviterName: 'Ashley', missing: ['verify_face'] });
    expect(inv?.verifiedCount).toBe(1);
  });
  it('is null when the server does not send it (older server)', () => {
    expect(parseMyInvite({ code: 'UPYZA4HZ', link: 'https://x.y/invite/UPYZA4HZ' })?.friend).toBeNull();
  });
});

describe('the invite code typed on the sign-up pages', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    rpc.mockReset();
    resetInviteSession();
    store.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
  });
  it('cleans what people type', () => {
    expect(normalizeInviteCode(' upyz-a4hz ')).toBe('UPYZA4HZ');
  });
  it('a brand-new account whose profile does not exist yet keeps the code (retried later), a finished answer clears it', async () => {
    vi.useFakeTimers();
    storePendingInviteCode('UPYZA4HZ');
    rpc.mockResolvedValueOnce({ data: { ok: false, reason: 'no_profile' }, error: null });
    await expect(redeemPendingInvite()).resolves.toBe('retry');
    expect(readPendingInviteCode()).toBe('UPYZA4HZ');
    rpc.mockResolvedValueOnce({ data: { ok: true, reason: 'redeemed' }, error: null });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(readPendingInviteCode()).toBeNull();
    vi.useRealTimers();
  });
});

describe('shares are counted', () => {
  it('tells the server, and never throws', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: null });
    await recordInviteShare();
    expect(rpc).toHaveBeenCalledWith('record_invite_share', undefined);
    rpc.mockRejectedValueOnce(new Error('offline'));
    await expect(recordInviteShare()).resolves.toBeUndefined();
  });
});
