import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// No DOM in this test environment: the card is rendered with React's server renderer, with i18n answering its own defaults.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>) => (typeof a === 'string' ? a : String((a as { defaultValue?: string } | undefined)?.defaultValue ?? key)),
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const server = vi.hoisted(() => ({ prefs: {} as Record<string, unknown>, missing: false }));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: vi.fn(async (fn: string) => {
      if (server.missing) return { data: null, error: { message: 'Could not find the function ' + fn } };
      return { data: { ...server.prefs }, error: null };
    }),
    from: vi.fn(),
    auth: { onAuthStateChange: vi.fn() },
  },
}));

import NotificationSettings from '../NotificationSettings';
import { loadNotificationPrefs, resetNotificationPrefs } from '@/services/notificationPrefs';

const ALL_ON = { messages: true, matches: true, likes: true, suggestions: true, boost: true, streak: true, games: true, news: true, min_enabled: 2 };
const render = () => renderToStaticMarkup(<NotificationSettings userId="u1" />);
/** Counts the switches that carry a given attribute. */
const count = (html: string, attr: string) => (html.match(new RegExp(`<button[^>]*role="switch"[^>]*\\s${attr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g')) ?? []).length;

describe('the notifications card', () => {
  beforeEach(() => {
    resetNotificationPrefs();
    server.prefs = { ...ALL_ON };
    server.missing = false;
  });

  it('shows nothing at all until the server has answered (no skeleton, no jump)', () => {
    expect(render()).toBe('');
  });

  it('shows the eight switches, all on, none locked, no explanation', async () => {
    await loadNotificationPrefs();
    const html = render();
    for (const title of ['Messages', 'Matches', 'Likes &amp; profile views', 'Suggestions', 'Boost', 'Streak reminders', 'Games', 'News &amp; offers']) {
      expect(html).toContain(title);
    }
    expect((html.match(/role="switch"/g) ?? []).length).toBe(8);
    expect((html.match(/aria-checked="true"/g) ?? []).length).toBe(8);
    expect(count(html, 'disabled=""')).toBe(0);
    expect(html).not.toContain('At least two notifications stay on');
    expect(html).toContain('Account notices'); // the quiet line about what is always sent
  });

  it('shows what the member switched off', async () => {
    server.prefs = { ...ALL_ON, boost: false, news: false };
    await loadNotificationPrefs();
    const html = render();
    expect((html.match(/aria-checked="false"/g) ?? []).length).toBe(2);
    expect((html.match(/aria-checked="true"/g) ?? []).length).toBe(6);
    expect(count(html, 'disabled=""')).toBe(0); // six are on: nothing is locked
  });

  it('with exactly two on, those two are locked and the card says why (linked from each locked switch)', async () => {
    server.prefs = { messages: true, matches: true, likes: false, suggestions: false, boost: false, streak: false, games: false, news: false, min_enabled: 2 };
    await loadNotificationPrefs();
    const html = render();
    expect(count(html, 'disabled=""')).toBe(2);
    expect(count(html, 'aria-disabled="true"')).toBe(2);
    expect(html).toContain('At least two notifications stay on so you never miss a match or a message.');
    // each locked switch points at the explanation by id, and the explanation has that id
    const note = /<p id="([^"]+)"[^>]*role="note"/.exec(html);
    expect(note).not.toBeNull();
    const describedBy = [...html.matchAll(/aria-describedby="([^"]+)"/g)].map((m) => m[1]);
    expect(describedBy.filter((d) => d.includes(note![1]))).toHaveLength(2);
    // the six that are off can be turned back on
    expect((html.match(/aria-checked="false"/g) ?? []).length).toBe(6);
  });

  it('three on: still nothing locked', async () => {
    server.prefs = { ...ALL_ON, likes: false, suggestions: false, boost: false, streak: false, games: false };
    await loadNotificationPrefs();
    const html = render();
    expect(count(html, 'disabled=""')).toBe(0);
    expect(html).not.toContain('At least two notifications stay on');
  });

  it('where the server cannot answer yet, the one choice members already had keeps working (Smart suggestions)', async () => {
    server.missing = true;
    await loadNotificationPrefs();
    const html = render();
    expect(html).toContain('Smart suggestions');
    expect((html.match(/role="switch"/g) ?? []).length).toBe(1);
    expect(html).not.toContain('Messages');
  });

  it('every switch is a 44px-tall tappable row', async () => {
    await loadNotificationPrefs();
    const html = render();
    expect((html.match(/min-h-\[44px\]/g) ?? []).length).toBe(8);
  });
});
