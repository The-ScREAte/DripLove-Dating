import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
import { failureRate, formatShare, pushAlert, share } from '../adminHealth';
import { friendlyAdminError, serverMessageOr } from '../adminErrors';
import { accountStatusConfirmText } from '../adminAccountStatus';

describe('failureRate', () => {
  it('is idle when nothing was sent', () => {
    expect(failureRate(0, 0)).toEqual({ total: 0, rate: null, level: 'idle' });
  });
  it('flags 20%+ failures as a warning and 50%+ as bad', () => {
    expect(failureRate(81, 19).level).toBe('ok');
    expect(failureRate(80, 20).level).toBe('warn');
    expect(failureRate(50, 50).level).toBe('bad');
    expect(failureRate(0, 9120).level).toBe('bad');
  });
  it('does not alarm on a tiny sample', () => {
    expect(failureRate(1, 3).level).toBe('ok');
  });
  it('treats missing numbers as zero', () => {
    expect(failureRate(undefined, null).level).toBe('idle');
  });
});

describe('pushAlert', () => {
  it('stays quiet when the last hour is fine even after a bad day (key already fixed)', () => {
    expect(pushAlert({ push_1h: { sent: 763, failed: 3 }, push_24h: { sent: 6527, failed: 9120, held_back: 31, people_reached: 1556 } })).toBeNull();
  });
  it('raises a red alert when most pushes fail in the last hour (expired Firebase key)', () => {
    const a = pushAlert({ push_1h: { sent: 4, failed: 860 }, push_24h: { sent: 10, failed: 20000, held_back: 0, people_reached: 4 } });
    expect(a?.level).toBe('bad');
    expect(a?.text).toContain('100%');
    expect(a?.text).toContain('860 of 864');
  });
  it('raises an amber alert from 20%', () => {
    expect(pushAlert({ push_1h: { sent: 70, failed: 30 }, push_24h: { sent: 0, failed: 0, held_back: 0, people_reached: 0 } })?.level).toBe('warn');
  });
});

describe('formatShare / share', () => {
  it('formats', () => {
    expect(formatShare(null)).toBe('-');
    expect(formatShare(0)).toBe('0%');
    expect(formatShare(0.004)).toBe('0.4%');
    expect(formatShare(12399 / 12412)).toBe('100%');
    expect(formatShare(0.583)).toBe('58%');
  });
  it('share guards zero', () => {
    expect(share(1, 0)).toBeNull();
    expect(share(5, 10)).toBe(0.5);
  });
});

describe('friendlyAdminError', () => {
  it('never shows raw database text', () => {
    expect(friendlyAdminError({ code: '42501', message: 'new row violates row-level security policy for table "redirects"' }, 'Could not save.'))
      .toBe('The server refused this action for your account (admin access required).');
    expect(friendlyAdminError({ code: '42703', message: 'column email_suppression_list.failure_count does not exist' }, 'Could not load.'))
      .toBe('Could not load.');
    expect(friendlyAdminError(new Error('Edge Function returned a non-2xx status code'), 'Could not delete this face.'))
      .toBe('Could not delete this face.');
  });
  it('explains connection and session problems', () => {
    expect(friendlyAdminError(new TypeError('Failed to fetch'), 'x')).toMatch(/No connection/);
    expect(friendlyAdminError({ message: 'JWT expired', code: 'PGRST301' }, 'x')).toMatch(/session has expired/);
    expect(friendlyAdminError({ code: 'PGRST202', message: 'Could not find the function public.admin_match_suggestions' }, 'Could not build suggestions.'))
      .toBe('Could not build suggestions. A database update this screen needs is not installed yet.');
  });
});

describe('serverMessageOr', () => {
  it('keeps sentences written for people and replaces raw SQL', () => {
    expect(serverMessageOr('Match already exists between Ama and Kofi', 'f')).toBe('Match already exists between Ama and Kofi');
    expect(serverMessageOr('Database error: duplicate key value violates unique constraint "matches_user1_id_user2_id_key"', 'Could not create this match.'))
      .toBe('Could not create this match.');
    expect(serverMessageOr('', 'f')).toBe('f');
  });
});

describe('accountStatusConfirmText', () => {
  it('spells out what Hold does, including the push', () => {
    const t = accountStatusConfirmText('Ama Mensah', 'on_hold', 'active');
    expect(t).toContain('Put Ama Mensah on hold?');
    expect(t).toContain('signed out');
    expect(t).toContain('push notification: "Account On Hold"');
  });
  it('says Unblock for a blocked person and Activate for a held one', () => {
    expect(accountStatusConfirmText('Kofi', 'active', 'blocked')).toMatch(/^Unblock Kofi\?/);
    expect(accountStatusConfirmText('Kofi', 'active', 'on_hold')).toMatch(/^Activate Kofi\?/);
  });
  it('copes with a missing name', () => {
    expect(accountStatusConfirmText('  ', 'blocked')).toMatch(/^Block this person\?/);
  });
});
