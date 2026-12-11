import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// No DOM in this test environment: the card is rendered with React's server renderer, with i18n answering its own defaults.
// (A key with no default - the full card's t('rating.title') - answers the key itself.)
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>, b?: Record<string, unknown>) => {
      const vars: Record<string, unknown> = typeof a === 'string' ? b ?? {} : a ?? {};
      const text = typeof a === 'string' ? a : String((a as { defaultValue?: string } | undefined)?.defaultValue ?? key);
      return text.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(vars[k] ?? ''));
    },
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
vi.mock('@/lib/feel', () => ({ haptic: vi.fn() }));

import RateUsCard from '../RateUsCard';

const compact = () => renderToStaticMarkup(<RateUsCard compact />);
const full = () => renderToStaticMarkup(<RateUsCard />);

describe('the compact rating card (Profile > Account): five tappable stars', () => {
  beforeEach(() => {
    state.rated = false;
    state.ready = true;
    state.canRate = true;
  });

  it('shows the short title, ONE short line, a quiet Feedback link and a row of five 44px star radios', () => {
    const html = compact();
    expect(html).toContain('Enjoying DripLove?');
    expect(html).toContain('Help people find love.');
    expect(html).toContain('role="radiogroup"');
    expect((html.match(/role="radio"/g) ?? []).length).toBe(5);
    expect((html.match(/h-11 w-11/g) ?? []).length).toBe(5); // 44px tap targets
    expect(html).toMatch(/>Feedback</);
    // 5 stars + the Feedback link; the old Rate button is gone (the stars are the rating)
    expect((html.match(/<button/g) ?? []).length).toBe(6);
    expect(html).not.toMatch(/>Rate</);
  });

  it('every star is labelled for screen readers ("1 star" ... "5 stars"); none is chosen yet and one is the tab stop', () => {
    const html = compact();
    for (const label of ['1 star', '2 stars', '3 stars', '4 stars', '5 stars']) expect(html).toContain(`aria-label="${label}"`);
    expect((html.match(/aria-checked="false"/g) ?? []).length).toBe(5);
    expect((html.match(/tabindex="0"/g) ?? []).length).toBe(1);
    expect((html.match(/tabindex="-1"/g) ?? []).length).toBe(4);
  });

  it('has no longer paragraph anywhere (no <p>, none of the old sentences)', () => {
    const html = compact();
    expect(html).not.toMatch(/<p[\s>]/);
    expect(html).not.toContain('A quick rating helps');
    expect(html).not.toContain('real love');
    expect(html).not.toContain('Tell us what to improve');
  });

  it('is quiet: the Account card style, no glow, no pop/twinkle animation, no pink border, no big static stars', () => {
    const html = compact();
    expect(html).toContain('rounded-lg border border-white/10 bg-white/[0.03]');
    expect(html).not.toContain('dl-rate-glow');
    expect(html).not.toContain('dl-rate-star');
    expect(html).not.toContain('border-pink');
    expect(html).not.toContain('h-6 w-6'); // the full card's big stars
  });

  it('the stars sit under the text, so five 44px targets (220px) fit a 320px phone', () => {
    const html = compact();
    expect(html.indexOf('Enjoying DripLove?')).toBeLessThan(html.indexOf('role="radiogroup"'));
    expect(html).toContain('justify-between'); // title row: text left, Feedback link right
  });

  it('the stars are there on the web too (they route to the private form where there is no store page)', () => {
    state.canRate = false;
    const html = compact();
    expect((html.match(/role="radio"/g) ?? []).length).toBe(5);
    expect(html).toMatch(/>Feedback</);
  });

  it('once rated: one thin thank-you row with a quiet Send feedback - no stars, no question', () => {
    state.rated = true;
    const html = compact();
    expect(html).toContain('Thanks for rating DripLove');
    expect(html).toMatch(/>Send feedback</);
    expect(html).not.toContain('role="radio"');
    expect(html).not.toContain('Enjoying DripLove?');
    expect(html).not.toMatch(/<p[\s>]/);
    expect((html.match(/<button/g) ?? []).length).toBe(1);
  });

  it('shows nothing until it is known whether the member has rated (never flashes at someone who did)', () => {
    state.ready = false;
    expect(compact()).toBe('');
  });

  it('the Feedback link keeps a 44px tap area (32px tall plus an invisible hit area)', () => {
    const all: string[] = compact().match(/<button[^>]*>/g) ?? [];
    const feedback = all.filter((b) => !b.includes('role="radio"'));
    expect(feedback.length).toBe(1);
    expect(feedback[0]).toContain('h-8');
    expect(feedback[0]).toContain('min-h-0');
    expect(feedback[0]).toContain('after:-inset-1.5');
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
