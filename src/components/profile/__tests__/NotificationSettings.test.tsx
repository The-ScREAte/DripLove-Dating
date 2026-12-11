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

  describe('closed until opened, like the other Profile sections', () => {
    it('is closed by default: only the header shows (bell, title, how many are on) - no rows, no switches', () => {
      const html = renderClosed();
      expect(html).toContain('id="section-notifications"');
      expect(html).toContain('Notifications');
      expect(html).toContain('8 of 8 on');
      expect(html).toContain('lucide-bell');
      expect((html.match(/role="switch"/g) ?? []).length).toBe(0);
      for (const hidden of ['Messages', 'Matches', 'What you get', 'On this device', 'Sounds', 'Touch feedback', 'Account notices']) expect(html).not.toContain(hidden);
    });

    it('the closed header already shows the member\'s state, straight from this phone, with nothing opened', () => {
      seedPhone({ ...only('messages', 'matches', 'likes', 'suggestions', 'boost', 'streak'), games: false, news: false });
      const html = renderClosed();
      expect(html).toContain('6 of 8 on');
      expect(html).toContain('6 of 8 notifications on'); // spoken by screen readers
      expect((html.match(/role="switch"/g) ?? []).length).toBe(0);
    });

    it('has a chevron to open it, and is not part of the page until then (no rows, nothing to load)', () => {
      const html = renderClosed();
      expect(html).toContain('lucide-chevron-down');
      expect(html).not.toContain('role="note"');
    });

    it('follows the page\'s accordion when the page controls it: open only while the page says so', () => {
      const open = renderToStaticMarkup(<NotificationSettings userId="u1" isOpen onToggle={() => undefined} />);
      const closed = renderToStaticMarkup(<NotificationSettings userId="u1" isOpen={false} defaultOpen onToggle={() => undefined} />);
      expect((open.match(/role="switch"/g) ?? []).length).toBe(10);
      expect((closed.match(/role="switch"/g) ?? []).length).toBe(0); // the page's state wins over defaultOpen
    });

    it('opened, it shows everything in one place', () => {
      const html = render();
      expect(html).toContain('lucide-chevron-up');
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
    expect(html).not.toContain('rounded-lg border border-pink-500/20 bg-black'); // and no card inside the card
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

  it('groups the rows under quiet sub-headings: What you get / On this device', () => {
    const html = render();
    expect(html).toContain('What you get');
    expect(html).toContain('On this device');
    expect(html.indexOf('What you get')).toBeLessThan(html.indexOf('Messages'));
    expect(html.indexOf('Smart suggestions')).toBeLessThan(html.indexOf('On this device'));
    expect(html.indexOf('On this device')).toBeLessThan(html.indexOf('Sounds'));
    expect(html.indexOf('Sounds')).toBeLessThan(html.indexOf('Touch feedback'));
  });

  it('labels the suggestions switch exactly "Smart suggestions", and only once (there is no second switch for it)', () => {
    const html = render();
    expect((html.match(/Smart suggestions/g) ?? []).length).toBe(1);
  });

  it('every switch is a 44px-tall tappable row', () => {
    expect((render().match(/min-h-\[44px\]/g) ?? []).length).toBe(10);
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

  it('says what is never switchable (account notices)', () => {
    expect(render()).toContain('Account notices');
  });
});
