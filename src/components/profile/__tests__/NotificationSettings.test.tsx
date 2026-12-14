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

    it('uses the ONE Account card style - hairline border, faint lift - with no pink border and no glow', () => {
      const html = renderClosed();
      expect(html).toContain('rounded-lg border border-white/10 bg-white/[0.03]');
      expect(html).not.toContain('border-pink-500'); // no pink borders
      expect(html).not.toMatch(/glow|shadow-dl|animate-/); // no glow, no animation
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
      expect((html.match(/role="switch"/g) ?? []).length).toBe(12);
    });
  });

  it('opened, it is ONE card, complete on the very first frame - before the server has been asked anything', () => {
    const html = render();
    for (const title of ['Messages', 'Matches', 'Likes &amp; profile views', 'Smart suggestions', 'Boost', 'Streak reminders', 'Games', 'Tips &amp; updates', 'Sounds', 'Touch feedback']) {
      expect(html).toContain(title);
    }
    expect((html.match(/role="switch"/g) ?? []).length).toBe(12); // 8 notification types + Offers and news + Discreet mode + Sounds + Touch feedback
    expect((html.match(/id="section-notifications"/g) ?? []).length).toBe(1); // one section, not two
    expect((html.match(/lucide-chevron/g) ?? []).length).toBe(1); // no second collapsible inside it
    expect((html.match(/rounded-lg border border-white\/10/g) ?? []).length).toBe(1); // one card surface: the rows inside it are flush
    expect(html).not.toContain('border-pink-500'); // and no pink borders anywhere inside
    expect(html).not.toContain('Sound &amp; touch'); // the old separate heading is gone
  });

  it('has the header (Notifications, how many are on) and, once open, the one-line subtitle', () => {
    const html = render();
    expect(html).toContain('Notifications');
    expect(html).toContain('Choose what DripLove tells you about');
    expect(html).toContain('8 of 8 on');
  });

  it('every switch is the compact one - track 16x28, thumb 12 and WHITE - in the pink-on / white-20-off colours, notification and device rows alike', () => {
    const html = render();
    const switches = html.match(/<button[^>]*role="switch"[^>]*>/g) ?? [];
    expect(switches).toHaveLength(12);
    for (const sw of switches) {
      expect(sw).toContain('h-4 w-7'); // track 16 x 28
      expect(sw).toContain('[&amp;&gt;span]:h-3'); // thumb 12
      expect(sw).toContain('[&amp;&gt;span]:w-3');
      expect(sw).toContain('[&amp;&gt;span]:bg-[#fff]'); // a real white thumb (not the theme background, and not `bg-white`, which index.css tints pink)
      expect(sw).toContain('data-[state=checked]:[&amp;&gt;span]:translate-x-3'); // travel 12
      expect(sw).toContain('data-[state=checked]:bg-pink-500');
      expect(sw).toContain('data-[state=unchecked]:bg-[rgba(255,255,255,0.2)]'); // white/20, written so index.css does not tint it pink
      expect(sw).not.toMatch(/\bh-6\b/);
      expect(sw).not.toMatch(/\bw-11\b/);
      expect(sw).not.toMatch(/\bh-5 w-9\b/); // the earlier, larger spec
      expect(sw).not.toMatch(/\bbg-white\b|bg-white\/20/); // never the utilities index.css remaps to pink
    }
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
    expect((html.match(/aria-checked="false"/g) ?? []).length).toBe(4); // the two switched off + Offers and news + Discreet mode (off until chosen)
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
    expect((html.match(/role="switch"/g) ?? []).length).toBe(12);
    for (const title of ['Messages', 'Matches', 'Likes &amp; profile views', 'Smart suggestions', 'Boost', 'Streak reminders', 'Games', 'Tips &amp; updates']) expect(html).toContain(title);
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
    expect((html.match(/aria-checked="false"/g) ?? []).length).toBe(8); // six of the eight + Offers and news + Discreet mode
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

  describe('Offers and news (an explicit opt-in, Apple 4.5.4) and Discreet mode', () => {
    const CONSENT = 'Get Premium offers and DripLove news as notifications. You can switch this off any time.';

    it('shows the Offers and news switch OFF by default, with the consent text beside it', () => {
      const html = render();
      expect(html).toContain('Offers and news');
      expect(html).toContain(CONSENT);
      // the row's own switch is unchecked: find the switch labelled by the Offers and news title
      const titleId = /id="([^"]+)" class="block text-sm font-semibold leading-tight">Offers and news</.exec(html)?.[1];
      expect(titleId).toBeTruthy();
      const sw = (html.match(/<button[^>]*role="switch"[^>]*>/g) ?? ([] as string[])).find((b) => b.includes(`aria-labelledby="${titleId}"`));
      expect(sw).toContain('aria-checked="false"');
    });

    it('is on only when the member (or the server) says so', async () => {
      server.prefs = { ...ALL_ON, offers: true };
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(render()).toContain('aria-checked="true"');
      const html = render();
      expect((html.match(/aria-checked="false"/g) ?? []).length).toBe(1); // only Discreet mode is off
    });

    it('is not one of the eight: the header still counts "8 of 8", and Offers never counts towards the minimum of two', async () => {
      seedPhone({ ...only('messages', 'matches'), offers: true, discreet: true });
      server.missing = true;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      const html = render();
      expect(html).toContain('2 of 8 on');
      expect(count(html, 'disabled=""')).toBe(2); // only the two notification switches are locked; Offers and Discreet stay free
    });

    it('offers a Discreet mode switch, off until chosen, with what it does', () => {
      const html = render();
      expect(html).toContain('Discreet mode');
      expect(html).toContain('DripLove · You have a new notification');
      expect(html).toContain('lucide-eye-off');
    });

    it('keeps "Turn everything on" to the eight: it never switches Offers and news on', () => {
      seedPhone({ ...only('messages', 'matches', 'likes', 'suggestions', 'boost', 'streak', 'games'), news: false });
      expect(render()).toContain('Turn everything on');
    });

    it('shows the seven promises (and a way to read them in full once the page is linked)', () => {
      const html = render();
      expect(html).toContain('Our promises');
      for (const title of ['Every notification is real', 'You hear about people instantly', 'Quiet nights', 'A sensible limit', 'Offers only if you say yes', 'Light email while you are active', 'You are in control']) {
        expect(html).toContain(title);
      }
      expect(html).not.toContain('Read more'); // no link without a page to open
      expect(renderToStaticMarkup(<NotificationSettings userId="u1" defaultOpen onShowPromises={() => undefined} />)).toContain('Read more');
    });

    it('keeps the Always on row', () => {
      const html = render();
      expect(html).toContain('Always on');
      expect(html).toContain('Welcome, photo reviews, payments and safety alerts.');
    });
  });
});
