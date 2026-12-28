import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>, b?: Record<string, unknown>) => {
      const vars: Record<string, unknown> = typeof a === 'string' ? b ?? {} : a ?? {};
      const text = typeof a === 'string' ? a : String((a as { defaultValue?: string } | undefined)?.defaultValue ?? key);
      return text.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(vars[k] ?? ''));
    },
  }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const state = vi.hoisted(() => ({ invite: null as unknown, requested: [] as Array<{ id: string; payload: unknown }> }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: vi.fn(async () => ({ data: state.invite, error: null })) },
}));
vi.mock('@/popups/instance', () => ({
  requestPopup: vi.fn((id: string, payload: unknown) => {
    state.requested.push({ id, payload });
    return true;
  }),
}));
const mem = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null), setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });

import InviteFriendCard, { InviteFriendRow } from '../InviteFriendCard';
import type { TFunction } from 'i18next';
import { invitePromptCopy, maybeRequestInvitePrompt } from '@/services/invitePrompt';
import { markInvitePrompted, parseMyInvite, resetInviteSession } from '@/services/invite';

const RAW = { code: 'ABC123', link: 'https://www.driplove.love/invite/ABC123', rewards_this_month: 2, rewards_left: 3 };
const DAY = 24 * 60 * 60_000;
const old = () => new Date(Date.now() - 30 * DAY).toISOString();
const fresh = () => new Date(Date.now() - 2 * DAY).toISOString();

describe('the Account entry', () => {
  it('reads "Invite a friend, get a Boost" and shows how many of the month\'s five are used', () => {
    const html = renderToStaticMarkup(<InviteFriendRow invite={parseMyInvite(RAW)!} />);
    expect(html).toContain('Invite a friend, get a Boost');
    expect(html).toContain('2 of 5 used this month');
    expect(html).toContain('Share');
    expect(html).toContain('lucide-gift');
    expect(html).toContain('rounded-lg border border-white/10 bg-white/[0.03]'); // the one Account card style
    expect(html).not.toContain('disabled=""');
  });

  it('with the month\'s five used it says so and stops offering to share', () => {
    const html = renderToStaticMarkup(<InviteFriendRow invite={parseMyInvite({ ...RAW, rewards_this_month: 5, rewards_left: 0 })!} />);
    expect(html).toContain('You earned all 5 free Boosts this month.');
    expect(html).not.toContain('>Share<');
    expect(html).toContain('disabled=""');
  });

  it('shows nothing in the member\'s first 7 days (and nothing before the server has answered)', () => {
    expect(renderToStaticMarkup(<InviteFriendCard createdAt={fresh()} />)).toBe('');
    expect(renderToStaticMarkup(<InviteFriendCard createdAt={old()} />)).toBe(''); // the invite is fetched after the first frame
    expect(renderToStaticMarkup(<InviteFriendCard />)).toBe('');
  });
});

describe('the quiet card after a match or a Boost', () => {
  it('speaks to the moment, in one line', () => {
    const t = ((_key: string, fallback: string) => fallback) as unknown as TFunction;
    expect(invitePromptCopy(t, 'match')).toEqual({ title: 'Know someone single?', body: 'Invite them. You both get a free Boost.' });
    expect(invitePromptCopy(t, 'boost')).toEqual({ title: 'Loved your Boost?', body: 'Invite a friend and you both get another free.' });
  });

  describe('when it is asked for', () => {
    beforeEach(() => {
      mem.clear();
      resetInviteSession();
      state.requested = [];
      state.invite = RAW;
    });

    it('after a match for an established member with rewards left', async () => {
      expect(await maybeRequestInvitePrompt('match', 'u2', old())).toBe(true);
      expect(state.requested).toEqual([{ id: 'invite-friend', payload: { moment: 'match', eventKey: 'match:u2', link: RAW.link, code: 'ABC123' } }]);
    });

    it('never in the first 7 days', async () => {
      expect(await maybeRequestInvitePrompt('match', 'u2', fresh())).toBe(false);
      expect(await maybeRequestInvitePrompt('boost', 'b1', undefined)).toBe(false);
      expect(state.requested).toHaveLength(0);
    });

    it('once per event', async () => {
      markInvitePrompted('match:u2');
      expect(await maybeRequestInvitePrompt('match', 'u2', old())).toBe(false);
      expect(await maybeRequestInvitePrompt('match', 'u3', old())).toBe(true); // a different match is a different event
    });

    it('not when the month\'s rewards are used, or when the server cannot say', async () => {
      state.invite = { ...RAW, rewards_this_month: 5, rewards_left: 0 };
      expect(await maybeRequestInvitePrompt('match', 'u2', old())).toBe(false);
      resetInviteSession();
      state.invite = null;
      expect(await maybeRequestInvitePrompt('match', 'u2', old())).toBe(false);
      expect(state.requested).toHaveLength(0);
    });
  });
});
