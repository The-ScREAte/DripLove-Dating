import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// No DOM in this test environment: the real AccountActions is rendered with React's server renderer; only its hooks and
// platform pieces are stood in for. (A key with no default answers the key itself.)
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>) => (typeof a === 'string' ? a : key === 'common.logout' ? 'Logout' : key === 'settings.cancelSubscription' ? 'Cancel Subscription' : String((a as { defaultValue?: string } | undefined)?.defaultValue ?? key)),
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>();
  return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: () => false, getPlatform: () => 'web' } };
});
vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn() } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useGoldMember', () => ({ useMemberTier: () => ({ gold: false, silver: true }) }));

const sub = vi.hoisted(() => ({ isPremium: false, subscriptionStatus: null as null | Record<string, unknown> }));
vi.mock('@/hooks/useEnhancedSubscription', () => ({
  useEnhancedSubscription: () => ({ isPremium: sub.isPremium, subscriptionStatus: sub.subscriptionStatus, loading: false, refetch: vi.fn() }),
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { auth: { onAuthStateChange: vi.fn(), getUser: vi.fn(), signOut: vi.fn(), getSession: vi.fn() }, from: vi.fn(), rpc: vi.fn(), functions: { invoke: vi.fn() }, storage: { from: vi.fn() } },
}));
const rating = vi.hoisted(() => ({ rated: false }));
vi.mock('@/rating/useHasRated', () => ({ useHasRated: () => ({ rated: rating.rated, ready: true, markRated: vi.fn() }) }));
vi.mock('@/rating/storeLinks', () => ({ canOpenStoreReview: () => true }));
vi.mock('@/rating/rateActions', () => ({ rateOnStore: vi.fn(async () => true) }));
vi.mock('@/rating/ratingAnalytics', () => ({ trackRating: vi.fn() }));
vi.mock('@/rating/FeedbackSheet', () => ({ default: () => null }));
vi.mock('@/components/LiveChat', () => ({ default: () => null }));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null), setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });

import AccountActions from '../AccountActions';

const render = () =>
  renderToStaticMarkup(
    <AccountActions currentUser={{ id: 'u1' }} onLogout={() => undefined} hideLogoutTermsPrivacy preferredLanguage="en" onLanguageChange={() => undefined} />
  );
const at = (html: string, marker: string) => html.indexOf(marker);

describe('Account, top to bottom', () => {
  beforeEach(() => {
    sub.isPremium = false;
    sub.subscriptionStatus = null;
    rating.rated = false;
    mem.clear();
  });

  it('free member: Rating, Notifications, Language, Manage account, Log out - in that order', () => {
    const html = render();
    const order = ['Enjoying DripLove?', 'Notifications', 'Language', 'Manage account', 'Logout'].map((m) => at(html, m));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('rated member: the thin thank-you row takes the same first place', () => {
    rating.rated = true;
    const html = render();
    expect(at(html, 'Thanks for rating DripLove')).toBeGreaterThan(0);
    expect(at(html, 'Thanks for rating DripLove')).toBeLessThan(at(html, 'Notifications'));
    expect(at(html, 'Notifications')).toBeLessThan(at(html, 'Language'));
  });

  it('premium with a renewal date: the notice sits between Language and Manage account', () => {
    sub.isPremium = true;
    sub.subscriptionStatus = { plan_name: 'premium', is_active: true, status: 'active', expires_at: '2027-01-15T12:00:00Z', payment_method: 'apple' };
    const html = render();
    const order = ['Enjoying DripLove?', 'Notifications', 'Language', 'Silver renews on', 'Manage account', 'Logout'].map((m) => at(html, m));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('premium that will not renew: the same wording in the same quiet card, then the store instructions, then Manage account', () => {
    sub.isPremium = true;
    sub.subscriptionStatus = { plan_name: 'premium', is_active: true, status: 'cancelled', expires_at: '2027-01-15T12:00:00Z', payment_method: 'apple' };
    const html = render();
    expect(html).toContain("Silver won&#x27;t renew");
    expect(html).toContain('You keep Silver until');
    expect(html).toContain('January 15, 2027');
    expect(html).toContain('You won&#x27;t be charged again.');
    expect(html).toContain('To reactivate your subscription, please go to:');
    expect(html).toContain('Keep Premium');
    const order = ['Language', "Silver won&#x27;t renew", 'To reactivate your subscription', 'Manage account', 'Logout'].map((m) => at(html, m));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('the Android store notice gets the same quiet card (no green box), wording unchanged', () => {
    sub.isPremium = true;
    sub.subscriptionStatus = { plan_name: 'premium', is_active: true, status: 'cancelled', expires_at: '2027-01-15T12:00:00Z', payment_method: 'google' };
    const html = render();
    expect(html).toContain('Play Store → Menu → Subscriptions → DripLove → Resubscribe');
    expect(html).not.toMatch(/bg-(green|blue)-50|border-(green|blue)-200|text-(green|blue)-(700|900)/);
  });

  it('one visual language: every item is the same hairline card, an even 10px between them, no pink borders, no glow', () => {
    sub.isPremium = true;
    sub.subscriptionStatus = { plan_name: 'premium', is_active: true, status: 'active', expires_at: '2027-01-15T12:00:00Z', payment_method: 'apple' };
    const html = render();
    expect(html).toContain('space-y-2.5');
    expect(html).not.toContain('space-y-4');
    expect((html.match(/rounded-lg border border-white\/10 bg-white\/\[0\.03\]/g) ?? []).length).toBeGreaterThanOrEqual(6); // rating, notifications, language, notice, manage, log out
    expect(html).not.toContain('border-pink');
    expect(html).not.toMatch(/dl-rate-glow|dl-rate-star|bg-amber-400\/10|border-amber/);
  });

  it('Language is a flush row: the globe and the word on the left, the selector on the right, no redundant heading', () => {
    const html = render();
    expect(html).toMatch(/justify-between[^"]*"[^>]*><span[^>]*><svg[^>]*lucide-globe/);
    expect((html.match(/>Language</g) ?? []).length).toBe(1);
    expect(html).toContain('role="combobox"');
  });

  it('Manage account stays a quiet collapsed row (its contents - cancel, delete - are not rendered until opened)', () => {
    const html = render();
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('Delete account');
    expect(html).not.toContain('Cancel Subscription');
  });

  it('Log out is a plain full-width button at the very bottom', () => {
    const html = render();
    // (the icon may not span past its own </svg>, or the match could start at an earlier button - e.g. a rating star)
    const logout = /<button[^>]*>(?:<svg[^>]*>(?:(?!<\/svg>).)*<\/svg>)?Logout<\/button>/.exec(html);
    expect(logout).not.toBeNull();
    expect(logout![0]).toContain('w-full');
    expect(html.indexOf(logout![0])).toBeGreaterThan(at(html, 'Manage account'));
  });

  it('there is no help or support chat in Account', () => {
    const html = render();
    expect(html).not.toMatch(/Need help|Live ?chat|Help &amp; support|support chat/i);
  });
});
