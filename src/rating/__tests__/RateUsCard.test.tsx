import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// No DOM in this test environment: the card is rendered with React's server renderer, with i18n answering its own defaults.
// (A key with no default - the full card's t('rating.title') - answers the key itself.)
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>) => (typeof a === 'string' ? a : String((a as { defaultValue?: string } | undefined)?.defaultValue ?? key)),
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const state = vi.hoisted(() => ({ rated: false, ready: true, canRate: true }));
vi.mock('../useHasRated', () => ({ useHasRated: () => ({ rated: state.rated, ready: state.ready, markRated: vi.fn() }) }));
vi.mock('../storeLinks', () => ({ canOpenStoreReview: () => state.canRate }));
vi.mock('../rateActions', () => ({ rateOnStore: vi.fn(async () => true) }));
vi.mock('../ratingAnalytics', () => ({ trackRating: vi.fn() }));
vi.mock('../FeedbackSheet', () => ({ default: () => null }));

import RateUsCard from '../RateUsCard';

const compact = () => renderToStaticMarkup(<RateUsCard compact />);
const full = () => renderToStaticMarkup(<RateUsCard />);

describe('the compact rating card (Profile > Account)', () => {
  beforeEach(() => {
    state.rated = false;
    state.ready = true;
    state.canRate = true;
  });

  it('is one compact line: five small static stars, the short title, ONE short line, and two small buttons (Rate, Feedback)', () => {
    const html = compact();
    expect((html.match(/lucide-star/g) ?? []).length).toBe(5);
    expect(html).toContain('Enjoying DripLove?');
    expect(html).toContain('Help people find love.');
    expect(html).toMatch(/>Rate</);
    expect(html).toMatch(/>Feedback</);
    expect((html.match(/<button/g) ?? []).length).toBe(2);
  });

  it('has no longer paragraph anywhere (no <p>, none of the old sentences)', () => {
    const html = compact();
    expect(html).not.toMatch(/<p[\s>]/);
    expect(html).not.toContain('A quick rating helps');
    expect(html).not.toContain('real love');
    expect(html).not.toContain('Tell us what to improve');
  });

  it('is static and quiet: the Account card style, no glow, no pop/twinkle animation, no pink border, no big stars', () => {
    const html = compact();
    expect(html).toContain('rounded-lg border border-white/10 bg-white/[0.03]');
    expect(html).not.toContain('dl-rate-glow');
    expect(html).not.toContain('dl-rate-star');
    expect(html).not.toContain('border-pink');
    expect(html).not.toContain('h-6 w-6'); // the full card's big stars
    expect(html).toContain('h-3.5 w-3.5'); // small ones
  });

  it('wraps rather than squeezes on a narrow screen (the buttons drop under the title, right-aligned)', () => {
    const html = compact();
    expect(html).toContain('flex-wrap');
    expect(html).toContain('ml-auto');
  });

  it('shows Rate only where the store can be opened; Feedback is always there', () => {
    state.canRate = false;
    const html = compact();
    expect(html).not.toMatch(/>Rate</);
    expect(html).toMatch(/>Feedback</);
    expect((html.match(/<button/g) ?? []).length).toBe(1);
  });

  it('once rated: one thin thank-you row with a quiet Send feedback - no stars, no question', () => {
    state.rated = true;
    const html = compact();
    expect(html).toContain('Thanks for rating DripLove');
    expect(html).toMatch(/>Send feedback</);
    expect(html).not.toContain('lucide-star');
    expect(html).not.toContain('Enjoying DripLove?');
    expect(html).not.toMatch(/<p[\s>]/);
    expect((html.match(/<button/g) ?? []).length).toBe(1);
  });

  it('shows nothing until it is known whether the member has rated (never flashes at someone who did)', () => {
    state.ready = false;
    expect(compact()).toBe('');
  });

  it('every button keeps a 44px tap area (32px tall plus an invisible hit area)', () => {
    const buttons = compact().match(/<button[^>]*>/g) ?? [];
    expect(buttons.length).toBe(2);
    for (const b of buttons) {
      expect(b).toContain('h-8');
      expect(b).toContain('min-h-0');
      expect(b).toContain('after:-inset-1.5');
    }
  });
});

describe('the full card (unchanged, for anywhere that uses it without `compact`)', () => {
  beforeEach(() => {
    state.rated = false;
    state.ready = true;
    state.canRate = true;
  });

  it('keeps its look: glow, animated stars, stacked buttons', () => {
    const html = full();
    expect(html).toContain('dl-rate-glow');
    expect((html.match(/dl-rate-star/g) ?? []).length).toBe(5);
    expect(html).toContain('border-pink-500/25');
  });

  it('the rated full card thanks with the new short fallback copy', () => {
    state.rated = true;
    const html = full();
    expect(html).toContain('You help people find love.');
    expect(html).not.toContain('real love');
  });
});
