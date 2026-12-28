import { describe, expect, it } from 'vitest';
import { isMissingFunction, missingLabel, parseOverview, percent, statusLabel } from '../invitesModel';

describe('invite status words', () => {
  it('names every status the server uses', () => {
    expect(statusLabel('redeemed')).toBe('Waiting');
    expect(statusLabel('rewarded')).toBe('Rewarded');
    expect(statusLabel('rewarded_invitee_only')).toBe('Friend rewarded (inviter at monthly limit)');
    expect(statusLabel('blocked')).toBe('Blocked: same phone');
    expect(statusLabel('revoked')).toBe('Taken back');
    expect(statusLabel('weird')).toBe('Unknown');
  });
  it('says what a waiting friend still needs', () => {
    expect(missingLabel(['complete_profile', 'verify_face'])).toBe('Needs: complete profile, face verification');
    expect(missingLabel(['verify_face'])).toBe('Needs: face verification');
    expect(missingLabel([])).toBe('');
    expect(missingLabel(null)).toBe('');
  });
});

describe('percentages', () => {
  it('formats a 0-1 share and shows "-" when there is no data', () => {
    expect(percent(0.4)).toBe('40%');
    expect(percent('0.333')).toBe('33%');
    expect(percent(null)).toBe('-');
    expect(percent(Number.NaN)).toBe('-');
    expect(percent(3)).toBe('100%');
  });
});

describe('reading admin_invite_overview', () => {
  it('keeps good rows, fills missing numbers with 0, drops junk', () => {
    const o = parseOverview({
      mode: 'test', links_shared: 3, installs: 2, verified_friends: 1, rewards_given: 2, waiting: 1, blocked: 0, revoked: 0,
      friend_30d_retention: null, codes_created: 9,
      recent: [
        { id: 'i1', inviter: 'Ashley', inviter_email: 'demo@x', friend: 'Joycelyn', friend_email: 'joy@x', status: 'redeemed', missing: ['verify_face'], redeemed_at: '2026-12-27T10:00:00Z', rewarded_at: null },
        { nope: true },
        null,
      ],
      top_inviters: [{ name: 'Ashley', email: 'demo@x', joined: 2, rewarded: 1 }],
    });
    expect(o).not.toBeNull();
    expect(o!.mode).toBe('test');
    expect(o!.installs).toBe(2);
    expect(o!.recent).toHaveLength(1);
    expect(o!.recent[0]).toMatchObject({ inviter: 'Ashley', friend: 'Joycelyn', status: 'redeemed', missing: ['verify_face'] });
    expect(o!.top[0]).toEqual({ name: 'Ashley', email: 'demo@x', joined: 2, rewarded: 1 });
    expect(parseOverview({}).linksShared).toBe(0);
    expect(parseOverview({ mode: 'x' })!.mode).toBe('plan');
    expect(parseOverview(null)).toBeNull();
    expect(parseOverview([1])).toBeNull();
  });
  it('recognises a function that is not installed yet', () => {
    expect(isMissingFunction({ code: 'PGRST202', message: 'Could not find the function public.admin_invite_overview' })).toBe(true);
    expect(isMissingFunction({ message: 'function public.admin_invite_overview(integer) does not exist', code: '42883' })).toBe(true);
    expect(isMissingFunction({ message: 'Unauthorized: Admin access required', code: '42501' })).toBe(false);
    expect(isMissingFunction(null)).toBe(false);
  });
});
