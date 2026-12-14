import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {} }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@/popups/instance', () => ({ requestPopup: vi.fn(), setPopupBusy: vi.fn() }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, a?: string | { defaultValue?: string }) => (typeof a === 'string' ? a : a?.defaultValue ?? key) }),
}));

import NotificationPromises from '../NotificationPromises';
import { pushAskCopy } from '@/services/pushPermission';
import type { TFunction } from 'i18next';
import { NOTIFICATION_PROMISES } from '@/constants/notificationPromises';

describe('the seven promises', () => {
  it('are exactly seven, in the owner\'s order', () => {
    expect(NOTIFICATION_PROMISES.map((p) => p.title)).toEqual([
      'Every notification is real',
      'You hear about people instantly',
      'Quiet nights',
      'A sensible limit',
      'Offers only if you say yes',
      'Light email while you are active',
      'You are in control',
    ]);
  });

  it('keep the plan\'s numbers true: 10 pm to 8 am, 7 a day, 90 minutes apart', () => {
    const text = NOTIFICATION_PROMISES.map((p) => p.body).join(' ');
    expect(text).toContain('10 pm and 8 am');
    expect(text).toContain('No more than 7 picks, reminders and offers a day');
    expect(text).toContain('never two within 90 minutes');
  });

  it('show as a compact list of titles, or with their detail on the page', () => {
    const short = renderToStaticMarkup(<NotificationPromises />);
    expect((short.match(/<li/g) ?? []).length).toBe(7);
    expect(short).toContain('Quiet nights');
    expect(short).not.toContain('silently'); // no detail in the compact form
    const full = renderToStaticMarkup(<NotificationPromises detail />);
    expect(full).toContain('Messages still arrive, silently.');
  });
});

describe('the one-line reason before the phone\'s notification prompt', () => {
  const t = ((_key: string, fallback: string) => fallback) as unknown as TFunction;
  it('says why, in a sentence, and never promises more than it does', () => {
    const copy = pushAskCopy(t, 'like');
    expect(copy.title).toBe('Know the moment someone likes you');
    expect(copy.body).toContain('someone likes you, matches with you or writes to you');
    expect(copy.body).toContain('You can change this any time.');
    expect(pushAskCopy(t, 'match').title).toBe('Hear from your match first');
  });
});
