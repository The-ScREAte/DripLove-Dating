import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ invite: null as unknown, missing: false, redeem: { ok: true } as unknown, redeemError: null as null | { message: string }, calls: [] as string[] }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: vi.fn(async (fn: string, args?: Record<string, unknown>) => {
      server.calls.push(fn + (args ? `:${JSON.stringify(args)}` : ''));
      if (server.missing) return { data: null, error: { message: 'Could not find the function public.' + fn, code: 'PGRST202' } };
      if (fn === 'get_my_invite') return { data: server.invite, error: null };
      if (fn === 'redeem_invite') return { data: server.redeem, error: server.redeemError };
      return { data: null, error: null };
    }),
  },
}));
const mem = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null), setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });

import {
  INVITE_MAX_REWARDS_PER_MONTH,
  INVITE_QUIET_DAYS,
  INVITE_SHARE_TEMPLATE,
  buildInviteMessage,
  canOfferInvite,
  clearPendingInviteCode,
  fetchMyInvite,
  inviteCodeFromUrl,
  isInQuietPeriod,
  markInvitePrompted,
  parseMyInvite,
  readPendingInviteCode,
  redeemPendingInvite,
  resetInviteSession,
  rewardsUsedLabel,
  shareInvite,
  storePendingInviteCode,
  wasInvitePrompted,
} from '../invite';

const DAY = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 20);
const RAW = { code: 'ABC123', link: 'https://www.driplove.love/invite/ABC123', rewards_this_month: 2, rewards_left: 3, shared_count: 7, joined_count: 3 };

describe('the share message', () => {
  it('is the owner\'s words with the link in it', () => {
    expect(buildInviteMessage('https://www.driplove.love/invite/ABC123')).toBe("I'm on DripLove, sliding into deeper love. Join with my link and enjoy it too, we both get a Boost: https://www.driplove.love/invite/ABC123");
    expect(INVITE_SHARE_TEMPLATE).toContain('{{link}}');
  });
  it('fills a translated template the same way', () => {
    expect(buildInviteMessage('L', 'Join: {{link}}!')).toBe('Join: L!');
  });
});

describe('what get_my_invite says', () => {
  it('parses the code, link and counts', () => {
    expect(parseMyInvite(RAW)).toEqual({ code: 'ABC123', link: RAW.link, rewardsThisMonth: 2, rewardsLeft: 3, sharedCount: 7, joinedCount: 3, verifiedCount: 0, friend: null });
    expect(parseMyInvite([RAW])?.code).toBe('ABC123'); // a one-row table result
  });
  it('is nothing without a usable code and link', () => {
    expect(parseMyInvite(null)).toBeNull();
    expect(parseMyInvite({ code: '', link: RAW.link })).toBeNull();
    expect(parseMyInvite({ code: 'A', link: 'javascript:alert(1)' })).toBeNull();
  });
  it('never shows more than five a month, and works out what is left when the server does not say', () => {
    expect(parseMyInvite({ ...RAW, rewards_this_month: 9, rewards_left: 0 })?.rewardsThisMonth).toBe(INVITE_MAX_REWARDS_PER_MONTH);
    expect(parseMyInvite({ code: 'ABCD', link: RAW.link, rewards_this_month: 4 })?.rewardsLeft).toBe(1);
    expect(INVITE_MAX_REWARDS_PER_MONTH).toBe(5);
  });
  it('says how many of the month\'s rewards are used', () => {
    expect(rewardsUsedLabel(parseMyInvite(RAW)!)).toBe('2 of 5');
  });
});

describe('never in the first 7 days', () => {
  it('hides the invite for a member who joined less than 7 days ago', () => {
    expect(INVITE_QUIET_DAYS).toBe(7);
    expect(isInQuietPeriod(new Date(NOW - 6 * DAY).toISOString(), NOW)).toBe(true);
    expect(isInQuietPeriod(new Date(NOW - 7 * DAY).toISOString(), NOW)).toBe(false);
    expect(isInQuietPeriod(new Date(NOW - 30 * DAY).toISOString(), NOW)).toBe(false);
  });
  it('treats a join date it cannot read as new: never offered on a guess', () => {
    expect(isInQuietPeriod(null, NOW)).toBe(true);
    expect(isInQuietPeriod(undefined, NOW)).toBe(true);
    expect(isInQuietPeriod('not a date', NOW)).toBe(true);
  });
  it('is offered only to an established member with rewards left this month', () => {
    const invite = parseMyInvite(RAW)!;
    const old = new Date(NOW - 20 * DAY).toISOString();
    expect(canOfferInvite({ createdAt: old, invite, now: NOW })).toBe(true);
    expect(canOfferInvite({ createdAt: new Date(NOW - 2 * DAY).toISOString(), invite, now: NOW })).toBe(false);
    expect(canOfferInvite({ createdAt: old, invite: { ...invite, rewardsLeft: 0, rewardsThisMonth: 5 }, now: NOW })).toBe(false);
    expect(canOfferInvite({ createdAt: old, invite: null, now: NOW })).toBe(false); // the server cannot say: no entry
  });
});

describe('fetching it', () => {
  beforeEach(() => {
    resetInviteSession();
    mem.clear();
    server.invite = RAW;
    server.missing = false;
    server.calls = [];
  });
  it('asks once and remembers for a few minutes', async () => {
    expect((await fetchMyInvite())?.code).toBe('ABC123');
    await fetchMyInvite();
    expect(server.calls.filter((c) => c === 'get_my_invite')).toHaveLength(1);
    await fetchMyInvite(true);
    expect(server.calls.filter((c) => c === 'get_my_invite')).toHaveLength(2);
  });
  it('is null (no invite entry anywhere) when the server has no such function yet', async () => {
    server.missing = true;
    expect(await fetchMyInvite()).toBeNull();
  });
});

describe('sharing', () => {
  it('uses the phone\'s share sheet', async () => {
    const share = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { share });
    expect(await shareInvite('hello')).toBe('shared');
    expect(share).toHaveBeenCalledWith({ text: 'hello' });
  });
  it('a closed share sheet is not an error', async () => {
    vi.stubGlobal('navigator', { share: vi.fn(async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); }) });
    expect(await shareInvite('hello')).toBe('cancelled');
  });
  it('copies the message where there is no share sheet', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await shareInvite('hello')).toBe('copied');
    expect(writeText).toHaveBeenCalledWith('hello');
  });
  it('says so when it can do neither', async () => {
    vi.stubGlobal('navigator', {});
    expect(await shareInvite('hello')).toBe('failed');
  });
});

describe('the link coming back to the app', () => {
  it.each([
    ['https://www.driplove.love/invite/ABC123', 'ABC123'],
    ['https://driplove.love/invite/ABC123', 'ABC123'],
    ['https://www.driplove.love/i/ABC123', 'ABC123'],
    ['https://www.driplove.love/invite/ABC123?utm=x', 'ABC123'],
    ['https://www.driplove.love/?invite=ABC123', 'ABC123'],
    ['driplove://invite/ABC123', 'ABC123'],
    ['driplove://invite?invite=ABC123', 'ABC123'],
  ])('%s -> %s', (url, code) => {
    expect(inviteCodeFromUrl(url)).toBe(code);
  });
  it.each([
    'https://www.driplove.love/',
    'https://www.driplove.love/invite/',
    'https://example.com/invite/ABC123',
    'driplove://reset-password?token=abc',
    'driplove://payment/callback?status=success',
    'https://www.driplove.love/invite/<script>',
    'not a url',
    '',
  ])('%s -> nothing', (url) => {
    expect(inviteCodeFromUrl(url)).toBeNull();
  });
});

describe('carrying the code until the account exists, then redeeming it', () => {
  beforeEach(() => {
    resetInviteSession();
    mem.clear();
    server.calls = [];
    server.redeem = { ok: true };
    server.redeemError = null;
    server.missing = false;
  });
  it('keeps the code on the phone, for a month at most', () => {
    storePendingInviteCode('ABC123', NOW);
    expect(readPendingInviteCode(NOW + DAY)).toBe('ABC123');
    expect(readPendingInviteCode(NOW + 31 * DAY)).toBeNull();
    clearPendingInviteCode();
    expect(readPendingInviteCode(NOW)).toBeNull();
  });
  it('ignores a code that is not a code', () => {
    storePendingInviteCode('../../etc');
    expect(readPendingInviteCode()).toBeNull();
  });
  it('hands it to redeem_invite once, and forgets it when the server has answered', async () => {
    storePendingInviteCode('ABC123');
    expect(await redeemPendingInvite()).toBe('redeemed');
    expect(server.calls).toEqual(['redeem_invite:{"p_code":"ABC123"}']);
    expect(readPendingInviteCode()).toBeNull();
    expect(await redeemPendingInvite()).toBe('none');
  });
  it('forgets it too when the server says no (a self-invite, a phone that has redeemed already) - the server decides', async () => {
    server.redeem = { ok: false, reason: 'self_invite' };
    storePendingInviteCode('ABC123');
    expect(await redeemPendingInvite()).toBe('rejected');
    expect(readPendingInviteCode()).toBeNull();
  });
  it('keeps it when the server cannot be reached, and tries at most once per launch', async () => {
    server.missing = true;
    storePendingInviteCode('ABC123');
    expect(await redeemPendingInvite()).toBe('retry');
    expect(readPendingInviteCode()).toBe('ABC123');
    expect(await redeemPendingInvite()).toBe('retry');
    expect(server.calls).toHaveLength(1);
  });
  it('does nothing at all when no invite link was opened', async () => {
    expect(await redeemPendingInvite()).toBe('none');
    expect(server.calls).toHaveLength(0);
  });
});

describe('once per event', () => {
  beforeEach(() => mem.clear());
  it('remembers which events already showed the card', () => {
    expect(wasInvitePrompted('match:u2')).toBe(false);
    markInvitePrompted('match:u2');
    expect(wasInvitePrompted('match:u2')).toBe(true);
    expect(wasInvitePrompted('match:u3')).toBe(false);
    expect(wasInvitePrompted('boost:u2')).toBe(false);
  });
  it('keeps only the latest events', () => {
    for (let i = 0; i < 60; i += 1) markInvitePrompted(`match:${i}`);
    expect(wasInvitePrompted('match:59')).toBe(true);
    expect(wasInvitePrompted('match:0')).toBe(false);
  });
});
