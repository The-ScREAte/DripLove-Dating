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
vi.mock('../checkinGate', () => ({ markCheckinShown: vi.fn(), markCheckinOutcome: vi.fn() }));
vi.mock('../rateActions', () => ({ rateOnStore: vi.fn(async () => true) }));
vi.mock('../ratingAnalytics', () => ({ trackRating: vi.fn() }));

import EnjoyingCheckin from '../EnjoyingCheckin';

describe('the star check-in popup', () => {
  const html = renderToStaticMarkup(<EnjoyingCheckin onDone={() => {}} />);

  it('asks "How would you rate DripLove?" with five stars and a quiet Not now', () => {
    expect(html).toContain('How would you rate DripLove?');
    expect(html).toContain('Tap a star.');
    expect((html.match(/role="radio"/g) ?? []).length).toBe(5);
    expect(html).toContain('h-12 w-12'); // the large size
    expect(html).toMatch(/>Not now</);
  });

  it('is no longer the yes / no question, and offers no reward', () => {
    expect(html).not.toContain('Yes, I love it');
    expect(html).not.toContain('Not really');
    expect(html).not.toMatch(/reward|free|win|gift|discount/i);
  });

  it('starts with nothing chosen and every star enabled', () => {
    expect((html.match(/aria-checked="true"/g) ?? []).length).toBe(0);
    expect(html).not.toMatch(/\sdisabled(=|\s|>)/); // the attribute (the Tailwind disabled: classes are fine)
  });
});
