import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, d?: string | Record<string, unknown>, o?: Record<string, unknown>) => {
      const text = typeof d === 'string' ? d : String((d as Record<string, unknown>)?.defaultValue ?? _k);
      const vars = (typeof d === 'object' ? d : o) ?? {};
      return text.replace(/\{\{(\w+)\}\}/g, (_m, v) => String(vars[v] ?? ''));
    },
  }),
}));
vi.mock('@/rating/storeLinks', () => ({
  FALLBACK_APP_STORE_URL: 'https://apps.apple.com/app/id6751401155',
  FALLBACK_PLAY_STORE_URL: 'https://play.google.com/store/apps/details?id=com.driplove.dating',
  getStoreListingUrls: async () => ({ ios: 'https://apps.apple.com/app/id6751401155', android: 'https://play.google.com/store/apps/details?id=com.driplove.dating' }),
}));

import InviteLink from '../InviteLink';
import InviteCodeField from '../InviteCodeField';

const landing = (ua: string) => {
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: ua, maxTouchPoints: 5 }, configurable: true });
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={['/invite/UPYZA4HZ']}>
      <Routes>
        <Route path="/invite/:code" element={<InviteLink />} />
      </Routes>
    </MemoryRouter>
  );
};

describe('the invite landing: one simple button', () => {
  for (const [name, ua] of [
    ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'],
    ['Android', 'Mozilla/5.0 (Linux; Android 14; Pixel 8)'],
  ] as const) {
    it(`${name}: code, "Get the app", and no "On iPhone / On Android" link`, () => {
      const html = landing(ua);
      expect(html).toContain('UPYZA4HZ');
      expect(html).toContain('Get the app');
      expect((html.match(/<a /g) ?? []).length).toBe(1); // exactly one button, no other links
      expect(html).not.toContain('Already installed');
      expect(html).not.toMatch(/On iPhone|On Android|App Store<|Google Play</);
      expect(html).toContain('Enter it when you sign up.');
      expect(html).not.toContain('Profile');
    });
  }
  it('iPhone: the one button opens the app\'s own short link, which sends the phone to its store', () => {
    expect(landing('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toContain('href="https://driplove.love/r/o5f15uwE');
  });
  it('Android: the one button opens the app if it is installed, and the store link if it is not', () => {
    const html = landing('Mozilla/5.0 (Linux; Android 14; Pixel 8)');
    expect(html).toContain('href="intent://invite/UPYZA4HZ#Intent;scheme=driplove;package=com.driplove.dating;');
    expect(html).toContain('S.browser_fallback_url=https%3A%2F%2Fdriplove.love%2Fr%2Fo5f15uwE');
  });
});

describe('the optional invite field on the sign-up pages', () => {
  it('is one labelled optional row with a placeholder and no warning when empty', () => {
    const html = renderToStaticMarkup(<InviteCodeField value="" onChange={() => {}} />);
    expect(html).toContain('Invite code');
    expect(html).toContain('placeholder="e.g. UPYZA4HZ"');
    expect(html).not.toContain('role="alert"');
  });
  it('shows a check for a good code and a short warning for a bad one', () => {
    expect(renderToStaticMarkup(<InviteCodeField value="UPYZA4HZ" onChange={() => {}} />)).toContain('Code added');
    expect(renderToStaticMarkup(<InviteCodeField value="AB" onChange={() => {}} />)).toContain('Codes have 6 to 12 letters or numbers.');
  });
});
