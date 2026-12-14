import { beforeEach, describe, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ native: true, status: 'prompt' as 'prompt' | 'granted' | 'denied', asked: 0, registered: 0, answer: 'granted' as 'granted' | 'denied' }));
const popups = vi.hoisted(() => ({ requested: [] as Array<{ id: string; payload: unknown; options: unknown }>, busy: [] as Array<[string, boolean]> }));

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => phone.native, getPlatform: () => 'android' } }));
vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    checkPermissions: vi.fn(async () => ({ receive: phone.status })),
    requestPermissions: vi.fn(async () => {
      phone.asked += 1;
      phone.status = phone.answer;
      return { receive: phone.answer };
    }),
    register: vi.fn(async () => {
      phone.registered += 1;
    }),
  },
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: vi.fn(() => Promise.resolve({ data: null, error: null })) } }));
vi.mock('@/popups/instance', () => ({
  requestPopup: vi.fn((id: string, payload: unknown, options: unknown) => {
    popups.requested.push({ id, payload, options });
    return true;
  }),
  setPopupBusy: vi.fn((reason: string, busy: boolean) => popups.busy.push([reason, busy])),
}));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null), setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });

import {
  PUSH_ASK_RETRY_MS,
  askPhoneForPushPermission,
  forgetPushDecline,
  launchAction,
  noteFirstSignal,
  readPushAskMemory,
  rememberPushDecline,
  resetPushPermissionSession,
  shouldOfferPushPrompt,
} from '../pushPermission';

const DAY = 24 * 60 * 60_000;

describe('shouldOfferPushPrompt (the timing rule)', () => {
  it('asks only on a phone, and only while the phone has not been asked yet', () => {
    expect(shouldOfferPushPrompt({ native: true, status: 'prompt' })).toBe(true);
    expect(shouldOfferPushPrompt({ native: false, status: 'prompt' })).toBe(false); // the web has its own, user-started way
    expect(shouldOfferPushPrompt({ native: true, status: 'granted' })).toBe(false);
    expect(shouldOfferPushPrompt({ native: true, status: 'denied' })).toBe(false); // the phone never shows its prompt twice
    expect(shouldOfferPushPrompt({ native: true, status: null })).toBe(false); // could not be read: never on a guess
  });

  it('after a "not now" it waits a few days', () => {
    const now = 1_000_000_000_000;
    expect(shouldOfferPushPrompt({ native: true, status: 'prompt', memory: { declinedAt: now - DAY }, now })).toBe(false);
    expect(shouldOfferPushPrompt({ native: true, status: 'prompt', memory: { declinedAt: now - PUSH_ASK_RETRY_MS - 1 }, now })).toBe(true);
    expect(PUSH_ASK_RETRY_MS).toBe(3 * DAY);
  });
});

describe('launch', () => {
  it('only registers a phone that already allowed notifications - it never prompts', () => {
    expect(launchAction('granted')).toBe('register');
    expect(launchAction('prompt')).toBe('wait');
    expect(launchAction('denied')).toBe('wait');
    expect(launchAction(null)).toBe('wait');
  });
});

describe('asking after the first like or match', () => {
  beforeEach(() => {
    mem.clear();
    phone.native = true;
    phone.status = 'prompt';
    phone.asked = 0;
    phone.registered = 0;
    phone.answer = 'granted';
    popups.requested = [];
    popups.busy = [];
    resetPushPermissionSession();
  });

  it('a like on a phone that has not been asked requests the one-line reason through the popup coordinator - and does not show the phone prompt itself', async () => {
    expect(await noteFirstSignal('like')).toBe(true);
    expect(popups.requested).toHaveLength(1);
    expect(popups.requested[0]).toMatchObject({ id: 'push-permission', payload: { moment: 'like' } });
    expect(phone.asked).toBe(0); // the phone's own prompt waits for the member to say yes to the reason
  });

  it('a match too, a little later so the match screen has its moment', async () => {
    await noteFirstSignal('match');
    expect(popups.requested[0]).toMatchObject({ id: 'push-permission', payload: { moment: 'match' }, options: { delayMs: 4000 } });
  });

  it('asks at most once per session, however many likes follow', async () => {
    await noteFirstSignal('like');
    await noteFirstSignal('like');
    await noteFirstSignal('match');
    expect(popups.requested).toHaveLength(1);
  });

  it('does nothing once the phone has answered, either way', async () => {
    phone.status = 'granted';
    expect(await noteFirstSignal('like')).toBe(false);
    resetPushPermissionSession();
    phone.status = 'denied';
    expect(await noteFirstSignal('like')).toBe(false);
    expect(popups.requested).toHaveLength(0);
  });

  it('does nothing on the web, and nothing within days of a "not now"', async () => {
    phone.native = false;
    expect(await noteFirstSignal('like')).toBe(false);
    phone.native = true;
    rememberPushDecline();
    expect(await noteFirstSignal('like')).toBe(false);
    expect(popups.requested).toHaveLength(0);
    forgetPushDecline();
    expect(await noteFirstSignal('like')).toBe(true);
  });

  it('"Turn on notifications" shows the phone prompt (keeping every in-app popup away while it is up) and registers the device when allowed', async () => {
    expect(await askPhoneForPushPermission()).toBe('granted');
    expect(phone.asked).toBe(1);
    expect(phone.registered).toBe(1);
    expect(popups.busy).toEqual([['os-permission', true], ['os-permission', false]]);
  });

  it('a "Don\'t allow" is remembered and nothing is registered', async () => {
    phone.answer = 'denied';
    expect(await askPhoneForPushPermission()).toBe('denied');
    expect(phone.registered).toBe(0);
    expect(readPushAskMemory().declinedAt).toBeTypeOf('number');
  });
});
