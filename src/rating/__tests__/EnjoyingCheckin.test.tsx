import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>, b?: Record<string, unknown>) => {
      const vars: Record<string, unknown> = typeof a === 'string' ? b ?? {} : a ?? {};
      const text = typeof a === 'string' ? a : String((a as { defaultValue?: string } | undefined)?.defaultValue ?? key);
      return text.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(vars[k] ?? ''));
    },
  }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/feel', () => ({ haptic: vi.fn() }));
// Radix dialogs render through a portal (nothing on the server): pass the content straight through.
vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <div data-dialog>{children}</div>,
  DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  DialogDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock('../FeedbackSheet', () => ({ default: () => null }));
const perk = vi.hoisted(() => ({ on: true }));
vi.mock('../checkin', async (orig) => ({ ...(await orig<typeof import('../checkin')>()), get RATING_PERK_LINE_ENABLED() { return perk.on; } }));
vi.mock('../checkinGate', () => ({ markCheckinShown: vi.fn(), markCheckinOutcome: vi.fn() }));
vi.mock('../rateActions', () => ({ rateOnStore: vi.fn(async () => true) }));
vi.mock('../ratingAnalytics', () => ({ trackRating: vi.fn() }));
vi.mock('../ratingMoments', () => ({ recordRatingNegative: vi.fn() }));
vi.mock('../storeLinks', () => ({ storeName: () => 'the App Store' }));

import EnjoyingCheckin from '../EnjoyingCheckin';

describe('the check-in popup', () => {
  const html = renderToStaticMarkup(<EnjoyingCheckin onDone={() => {}} />);

  it('asks one short question, "Enjoying DripLove?", with only No / Yes (no Not now button)', () => {
    expect(html).toContain('Enjoying DripLove?');
    expect(html).toMatch(/>Yes</);
    expect(html).toMatch(/>No</);
    expect(html).not.toMatch(/Not now/);
    expect(html).not.toContain('Would you rate us'); // no second question: Yes opens the store
  });

  it('shows the one-line subtitle under the question (the perk line while the switch is on)', () => {
    expect(perk.on).toBe(true);
    expect(html).toContain('Rate us to get prioritized.');
    expect(html).not.toContain('Your rating helps more people find love.');
  });

  it('falls back to the neutral line when the switch is off', () => {
    perk.on = false;
    try {
      const off = renderToStaticMarkup(<EnjoyingCheckin onDone={() => {}} />);
      expect(off).toContain('Your rating helps more people find love.');
      expect(off).not.toContain('prioritized');
    } finally {
      perk.on = true;
    }
  });

  it('shows no stars and adds no other incentive wording', () => {
    expect(html).not.toContain('role="radio"');
    expect(html).not.toMatch(/reward|free|boost|gift|discount|win /i);
  });
});

describe('the care variant (after a date went great)', () => {
  const html = renderToStaticMarkup(<EnjoyingCheckin variant="care" onDone={() => {}} />);
  it('asks whether DripLove is looking after them, with the same two answers', () => {
    expect(html).toContain('Is DripLove looking after you?');
    expect(html).toContain('So glad your date went well.');
    expect(html).toMatch(/>Yes</);
    expect(html).toMatch(/>No</);
    expect(html).not.toContain('Enjoying DripLove?');
    expect(html).not.toContain('prioritized');
    expect(html).not.toContain('Your rating helps');
  });
});
