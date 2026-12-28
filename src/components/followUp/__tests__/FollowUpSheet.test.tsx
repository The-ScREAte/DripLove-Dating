import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>, b?: Record<string, unknown>) => {
      const vars: Record<string, unknown> = typeof a === 'string' ? b ?? {} : a ?? {};
      const text = typeof a === 'string' ? a : String((a as { defaultValue?: string } | undefined)?.defaultValue ?? key);
      return text.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(vars[k] ?? ''));
    },
  }),
}));
vi.mock('@/hooks/useKeyboardInset', () => ({ useKeyboardInset: () => 0 }));
// Radix sheets render through a portal (nothing on the server): pass the content straight through.
vi.mock('@/components/ui/sheet', () => ({
  Sheet: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SheetContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SheetTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  SheetDescription: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock('@/components/ReportDialog', () => ({ default: () => null }));
vi.mock('@/components/BlockDialog', () => ({ default: () => null }));
vi.mock('@/rating/EnjoyingCheckin', () => ({ default: () => null }));
vi.mock('../rateAfterGreat', () => ({ rateAfterGreatDate: () => 'none' }));

import FollowUpSheet from '../FollowUpSheet';
import { AnonymousStoryForm } from '../AnonymousStoryForm';
import type { FollowUpCard } from '@/services/followUps';

const card = (step: FollowUpCard['step']): FollowUpCard => ({
  id: 'f1', match_id: 'm1', partner_id: 'p1', milestone: 'date', step, partner_name: 'Jamilah', partner_photo: null, reminders_used: 0, max_reminders: 2, remind_after_days: 3,
});
const html = (step: FollowUpCard['step']) => renderToStaticMarkup(<FollowUpSheet card={card(step)} currentUserId="u1" onClose={() => {}} />);

/** The two answers sit in one two-column row, the quiet one first (left), the main one second (right). */
const pairOrder = (markup: string, left: string, right: string) => {
  expect(markup).toContain('grid-cols-2');
  expect(markup.indexOf(`>${left}<`)).toBeGreaterThan(-1);
  expect(markup.indexOf(`>${right}<`)).toBeGreaterThan(markup.indexOf(`>${left}<`));
};

describe('the follow-up card is a few single taps', () => {
  it('"Did you go on a date with Jamilah?" answers side by side: Not yet on the left, Yes on the right', () => {
    const m = html('did_it');
    expect(m).toContain('Did you go on a date with Jamilah?');
    pairOrder(m, 'Not yet', 'Yes');
  });

  it('"Still planning?" is No / Yes, remind me side by side', () => {
    pairOrder(html('plan'), 'No', 'Yes, remind me');
  });

  it('"How did it go?" is one tap: Great / Okay / Not good, no note box and no Continue button', () => {
    const m = html('rating');
    for (const w of ['Great', 'Okay', 'Not good']) expect(m).toContain(w);
    expect(m).not.toContain('<textarea');
    expect(m).not.toContain('Continue');
  });

  it('after Great the story is ONE sheet: no separate yes/no question first', () => {
    const m = html('story');
    expect(m).toContain('Inspire someone with your story?');
    expect(m).toContain('Share anonymously');
    expect(m).toContain('No thanks');
    expect(m).not.toContain('grid-cols-2'); // no No / Yes pair on this sheet
    expect(m).not.toContain('>Yes<');
  });
});

describe('the story sheet is one box, optional photos, anonymous, sent once', () => {
  const props = { tr: (_k: string, f: string) => f, onChange: () => {}, onShare: () => {}, onSkip: () => {}, busy: null as string | null };
  const m = renderToStaticMarkup(<AnonymousStoryForm {...props} value="We met on DripLove" />);

  it('has a single text box, an optional photo tile and the two buttons', () => {
    expect((m.match(/<textarea/g) ?? []).length).toBe(1);
    expect(m).toContain('Add photos');
    expect(m).toContain('type="file"');
    expect(m).toContain('Photos are optional. Only add photos of yourself.');
    expect(m).toContain('Share anonymously');
    expect(m).toContain('No thanks');
    expect(m).toContain('Shared anonymously after our team reviews it.');
  });

  it('asks for nothing else: no name choice, no consent box, no feeling field', () => {
    expect(m).not.toMatch(/role="checkbox"|type="checkbox"/);
    expect(m).not.toMatch(/Show my name|First name|I agree|How did you feel/i);
  });

  it('the share button needs some text or a finished photo, and waits for uploads', () => {
    // the real attribute (disabled="") - the Tailwind classes also contain the word "disabled:"
    const disabled = (markup: string) => /<button[^>]*\sdisabled=""[^>]*>(<[^>]*>)*[^<]*(Share anonymously|Uploading)/.test(markup);
    expect(disabled(renderToStaticMarkup(<AnonymousStoryForm {...props} value="  " />))).toBe(true);
    expect(disabled(renderToStaticMarkup(<AnonymousStoryForm {...props} value="Hi" />))).toBe(false);
    const done = [{ key: 'a', preview: 'blob:a', kind: 'image' as const, uploading: false }];
    expect(disabled(renderToStaticMarkup(<AnonymousStoryForm {...props} value="" tiles={done} />))).toBe(false); // a photo alone is enough
    const busy = [{ key: 'a', preview: 'blob:a', kind: 'image' as const, uploading: true }];
    expect(disabled(renderToStaticMarkup(<AnonymousStoryForm {...props} value="Hi" tiles={busy} />))).toBe(true);
  });

  it('shows added photos with a remove button, and hides the add tile at the limit', () => {
    const three = ['a', 'b', 'c'].map((k) => ({ key: k, preview: `blob:${k}`, kind: 'image' as const, uploading: false }));
    const full = renderToStaticMarkup(<AnonymousStoryForm {...props} value="x" tiles={three} />);
    expect((full.match(/aria-label="Remove"/g) ?? []).length).toBe(3);
    expect(full).not.toContain('Add photos');
  });
});
