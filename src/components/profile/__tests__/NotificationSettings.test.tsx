import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// No DOM in this test environment: the card is rendered with React's server renderer, with i18n answering its own
// defaults (and filling {{placeholders}}).
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>, b?: Record<string, unknown>) => {
      const vars: Record<string, unknown> = typeof a === 'string' ? b ?? {} : a ?? {};
      const text = typeof a === 'string' ? a : String((a as { defaultValue?: string } | undefined)?.defaultValue ?? key);
      return text.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(vars[k] ?? ''));
    },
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
    from: vi.fn(() => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq']) q[m] = () => q;
      q.maybeSingle = async () => ({ data: null });
      return q;
    }),
    auth: { onAuthStateChange: vi.fn(), getSession: vi.fn(async () => ({ data: { session: { user: { id: 'u1' } } } })) },
  },
}));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null), setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });

import NotificationSettings from '../NotificationSettings';
import { setSoundEnabled, setHapticsEnabled } from '@/lib/feel';
import { bindNotificationPrefsUser, loadNotificationPrefs, resetNotificationPrefs } from '@/services/notificationPrefs';

const ALL_ON = { messages: true, matches: true, likes: true, suggestions: true, boost: true, streak: true, games: true, news: true, min_enabled: 2 };
const renderClosed = () => renderToStaticMarkup(<NotificationSettings userId="u1" />);
const render = () => renderToStaticMarkup(<NotificationSettings userId="u1" defaultOpen />);
/** Counts the switches that carry a given attribute. */
const count = (html: string, attr: string) => (html.match(new RegExp(`<button[^>]*role="switch"[^>]*\\s${attr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g')) ?? []).length;
const seedPhone = (prefs: Record<string, boolean>, dirty: string[] = []) => mem.set('dl_notification_prefs_v1:u1', JSON.stringify({ v: 1, prefs, dirty }));
const only = (...on: string[]) => Object.fromEntries(Object.keys(ALL_ON).filter((k) => k !== 'min_enabled').map((k) => [k, on.includes(k)]));

describe('the Notifications card', () => {
  beforeEach(() => {
    resetNotificationPrefs();
    mem.clear();
    setSoundEnabled(true);
    setHapticsEnabled(true);
    server.prefs = { ...ALL_ON };
    server.missing = false;
  });

  describe('closed until opened (a flush header row inside Account)', () => {
    it('is closed by default: one header row - bell, title, how many are on, chevron - and no rows, no switches', () => {
      const html = renderClosed();
      expect(html).toContain('id="section-notifications"');
      expect(html).toContain('aria-expanded="false"');
      expect(html).toContain('Notifications');
      expect(html).toContain('8 of 8 on');
      expect(html).toContain('lucide-bell');
      expect(html).toContain('lucide-chevron-down');
      expect((html.match(/role="switch"/g) ?? []).length).toBe(0);
      for (const hidden of ['Messages', 'Matches', 'What you get', 'On this device', 'Always on', 'Important notices', 'Sounds', 'Touch feedback', 'Choose what DripLove tells you about']) expect(html).not.toContain(hidden);
    });

    it('is not a card: no Card/CollapsibleSection surface inside Account, just the row over a hairline', () => {
      const html = renderClosed();
      expect(html).not.toContain('bg-white/[0.03]'); // the CollapsibleSection card surface
      expect(html).not.toContain('rounded-lg border'); // no card border
      expect(html).toContain('border-b border-white/10'); // the hairline that separates it from the rest of Account
    });

    it('the closed header already shows the member\'s state, straight from this phone, with nothing opened', () => {
      seedPhone({ ...only('messages', 'matches', 'likes', 'suggestions', 'boost', 'streak'), games: false, news: false });
      const html = renderClosed();
      expect(html).toContain('6 of 8 on');
      expect(html).toContain('6 of 8 notifications on'); // spoken by screen readers
      expect((html.match(/role="switch"/g) ?? []).length).toBe(0);
    });

    it('the chip never wraps and nothing in the header truncates', () => {
      const html = renderClosed();
      expect(html).toMatch(/whitespace-nowrap[^"]*"[^>]*aria-label="8 of 8 notifications on"/);
      expect(html).not.toContain('truncate');
    });

    it('opened (aria-expanded), it shows everything in one place', () => {
      const html = render();
      expect(html).toContain('aria-expanded="true"');
      expect(html).toContain('rotate-180'); // the chevron turned over
      expect((html.match(/role="switch"/g) ?? []).length).toBe(10);
    });
  });

  it('opened, it is ONE card, complete on the very first frame - before the server has been asked anything', () => {
    const html = render();
    for (const title of ['Messages', 'Matches', 'Likes &amp; profile views', 'Smart suggestions', 'Boost', 'Streak reminders', 'Games', 'News &amp; offers', 'Sounds', 'Touch feedback']) {
      expect(html).toContain(title);
    }
    expect((html.match(/role="switch"/g) ?? []).length).toBe(10); // 8 notification types + Sounds + Touch feedback
    expect((html.match(/id="section-notifications"/g) ?? []).length).toBe(1); // one section, not two
    expect((html.match(/lucide-chevron/g) ?? []).length).toBe(1); // no second collapsible inside it
    expect(html).not.toContain('rounded-lg border'); // no card inside the card inside the card
    expect(html).not.toContain('Sound &amp; touch'); // the old separate heading is gone
  });

  it('has the header (Notifications, how many are on) and, once open, the one-line subtitle', () => {
    const html = render();
    expect(html).toContain('Notifications');
    expect(html).toContain('Choose what DripLove tells you about');
    expect(html).toContain('8 of 8 on');
  });

  it('every switch is the compact one (36x20, thumb 16), in the pink-on / white-20-off colours, notification and device rows alike', () => {
    const html = render();
    const switches = html.match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
    expect(switches).toHaveLength(10);
    for (const sw of switches) {
      expect(sw).toContain('h-5 w-9');
      expect(sw).toContain('[&amp;&gt;span]:h-4');
      expect(sw).toContain('data-[state=checked]:bg-pink-500');
      expect(sw).toContain('data-[state=unchecked]:bg-white/20');
      expect(sw).not.toMatch(/\bh-6\b/);
      expect(sw).not.toMatch(/\bw-11\b/);
    }
  });

  it('groups the rows under quiet sub-headings: What you get / On this device / Always on', () => {
    const html = render();
    expect(html).toContain('What you get');
    expect(html).toContain('On this device');
    expect(html).toContain('Always on');
    expect(html.indexOf('Touch feedback')).toBeLessThan(html.indexOf('Important notices'));
    expect(html.indexOf('What you get')).toBeLessThan(html.indexOf('Messages'));
    expect(html.indexOf('Smart suggestions')).toBeLessThan(html.indexOf('On this device'));
    expect(html.indexOf('On this device')).toBeLessThan(html.indexOf('Sounds'));
    expect(html.indexOf('Sounds')).toBeLessThan(html.indexOf('Touch feedback'));
  });

  it('has "Important notices" as a read-only row in its own "Always on" group: an Always on pill, no switch, the exact hint', () => {
    const html = render();
    expect(html).toContain('Important notices');
    expect(html).toContain('Welcome, photo reviews and billing problems.');
    expect((html.match(/>Always on</g) ?? []).length).toBe(2); // the sub-heading and the pill
    expect((html.match(/role="switch"/g) ?? []).length).toBe(10); // still 8 + 2: the notices have no switch
    expect(html).not.toContain('Account notices'); // the old footnote is replaced by this row
  });

  it('the always-on notices do not count: the chip and the at-least-two rule are about the eight', () => {
    expect(render()).toContain('8 of 8 on');
  });

  it('keeps Messages and Matches first in "What you get"', () => {
    const html = render();
    const order = ['Messages', 'Matches', 'Likes &amp; profile views', 'Smart suggestions', 'Boost', 'Streak reminders', 'Games', 'News &amp; offers'].map((t) => html.indexOf(`>${t}<`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('the subtitle is inside the opened body', () => {
    expect(render()).toContain('Choose what DripLove tells you about');
  });

  it('labels the suggestions switch exactly "Smart suggestions", and only once (there is no second switch for it)', () => {
    const html = render();
    expect((html.match(/Smart suggestions/g) ?? []).length).toBe(1);
  });

  it('every switch is a 44px-tall tappable row (and so are the header and the notices row)', () => {
    const html = render();
    expect((html.match(/<label[^>]*min-h-\[44px\]/g) ?? []).length).toBe(10);
    expect((html.match(/<button[^>]*min-h-\[44px\]/g) ?? []).length).toBe(1); // the header row
    expect((html.match(/min-h-\[44px\]/g) ?? []).length).toBe(12); // + the read-only Important notices row
  });

  it('with everything on there is no "Turn everything on" and no lock note', () => {
    const html = render();
    expect(html).not.toContain('Turn everything on');
    expect(html).not.toContain('At least two notifications stay on');
    expect(count(html, 'disabled=""')).toBe(0);
  });

  it('draws what the phone remembers on the first frame, and offers "Turn everything on" while something is off', () => {
    seedPhone({ ...only('messages', 'matches', 'likes', 'suggestions', 'boost', 'streak'), games: false, news: false });
    const html = render();
    expect(html).toContain('6 of 8 on');
    expect(html).toContain('Turn everything on');
    expect((html.match(/aria-checked="false"/g) ?? []).length).toBe(2);
  });

  it('also offers "Turn everything on" when only a device switch (sounds / touch) is off', () => {
    setSoundEnabled(false);
    const html = render();
    expect(html).toContain('8 of 8 on');
    expect(html).toContain('Turn everything on');
  });

  it('with the server answering: shows its choices', async () => {
    server.prefs = { ...ALL_ON, boost: false, news: false };
    bindNotificationPrefsUser('u1');
    await loadNotificationPrefs();
    const html = render();
    expect(html).toContain('6 of 8 on');
    expect(count(html, 'disabled=""')).toBe(0);
  });

  it('with the server NOT set up: the full list is still there and works (no fallback row, nothing hidden)', async () => {
    server.missing = true;
    bindNotificationPrefsUser('u1');
    await loadNotificationPrefs();
    const html = render();
    expect((html.match(/role="switch"/g) ?? []).length).toBe(10);
    for (const title of ['Messages', 'Matches', 'Likes &amp; profile views', 'Smart suggestions', 'Boost', 'Streak reminders', 'Games', 'News &amp; offers']) expect(html).toContain(title);
    expect((html.match(/Smart suggestions/g) ?? []).length).toBe(1);
  });

  it('with exactly two on, those two are locked and the card says why (linked from each locked switch); the device rows stay free', async () => {
    seedPhone(only('messages', 'matches'));
    server.missing = true;
    bindNotificationPrefsUser('u1');
    await loadNotificationPrefs();
    const html = render();
    expect(html).toContain('2 of 8 on');
    expect(count(html, 'disabled=""')).toBe(2);
    expect(count(html, 'aria-disabled="true"')).toBe(2);
    expect(html).toContain('At least two notifications stay on so you never miss a match or a message.');
    const note = /<p id="([^"]+)" role="note"/.exec(html);
    expect(note).not.toBeNull();
    const describedBy = [...html.matchAll(/aria-describedby="([^"]+)"/g)].map((m) => m[1]);
    expect(describedBy.filter((d) => d.includes(note![1]))).toHaveLength(2);
    expect((html.match(/aria-checked="false"/g) ?? []).length).toBe(6);
  });

  it('three on: nothing locked yet', async () => {
    seedPhone(only('messages', 'matches', 'likes'));
    server.missing = true;
    bindNotificationPrefsUser('u1');
    await loadNotificationPrefs();
    const html = render();
    expect(count(html, 'disabled=""')).toBe(0);
    expect(html).not.toContain('At least two notifications stay on');
  });

  it('says what is never switchable (the Important notices row)', () => {
    expect(render()).toContain('Important notices');
  });
});
