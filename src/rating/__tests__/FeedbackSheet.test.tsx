import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>) => (typeof a === 'string' ? a : String((a as { defaultValue?: string } | undefined)?.defaultValue ?? key)),
  }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getUser: vi.fn() }, from: vi.fn() } }));
const store = vi.hoisted(() => ({ canOpen: true }));
vi.mock('../storeLinks', () => ({ canOpenStoreReview: () => store.canOpen }));
vi.mock('../ratingAnalytics', () => ({ trackRating: vi.fn() }));
vi.mock('@/components/ui/sheet', () => {
  const pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return { Sheet: pass, SheetContent: pass, SheetHeader: pass, SheetTitle: pass, SheetDescription: pass };
});

import FeedbackSheet from '../FeedbackSheet';

const render = (props: Partial<React.ComponentProps<typeof FeedbackSheet>> = {}) =>
  renderToStaticMarkup(<FeedbackSheet open onOpenChange={() => {}} {...props} />);

describe('the feedback sheet and the public-review link', () => {
  beforeEach(() => {
    store.canOpen = true;
  });

  it('offers a quiet "Prefer to review it publicly? Open the store" link when asked to - so low raters are never kept from the store', () => {
    const html = render({ onPublicReview: () => {} });
    expect(html).toMatch(/>Prefer to review it publicly\? Open the store</);
    expect(html.indexOf('Send feedback')).toBeLessThan(html.indexOf('Prefer to review it publicly')); // under Send, secondary
  });

  it('shows no such link in the plain Feedback form', () => {
    expect(render()).not.toContain('review it publicly');
  });

  it('shows no link where there is no store page to open (web)', () => {
    store.canOpen = false;
    expect(render({ onPublicReview: () => {} })).not.toContain('review it publicly');
  });
});
