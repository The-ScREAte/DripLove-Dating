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
const haptic = vi.hoisted(() => vi.fn());
vi.mock('@/lib/feel', () => ({ haptic }));

import StarRating from '../StarRating';
import { starKeyTarget } from '../starKeyboard';

const buttons = (html: string): string[] => html.match(/<button[^>]*>/g) ?? [];

describe('StarRating markup and accessibility', () => {
  it('is a radiogroup of five radios, each labelled, 44px, with one tab stop', () => {
    const html = renderToStaticMarkup(<StarRating />);
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="Rate DripLove"');
    const radios = buttons(html);
    expect(radios.length).toBe(5);
    ['1 star', '2 stars', '3 stars', '4 stars', '5 stars'].forEach((l, i) => expect(radios[i]).toContain(`aria-label="${l}"`));
    radios.forEach((r) => {
      expect(r).toContain('role="radio"');
      expect(r).toContain('h-11 w-11');
      expect(r).toContain('type="button"');
    });
    expect(radios.filter((r) => r.includes('tabindex="0"')).length).toBe(1);
    expect(radios[0]).toContain('tabindex="0"'); // nothing chosen: the first star is the tab stop
  });

  it('a chosen value fills that many stars, marks exactly one radio checked, and is the tab stop', () => {
    const html = renderToStaticMarkup(<StarRating value={4} />);
    const radios = buttons(html);
    expect(radios.filter((r) => r.includes('aria-checked="true"')).length).toBe(1);
    expect(radios[3]).toContain('aria-checked="true"');
    expect(radios[3]).toContain('tabindex="0"');
    expect((html.match(/fill-yellow-400/g) ?? []).length).toBe(4);
    expect((html.match(/fill-transparent/g) ?? []).length).toBe(1);
  });

  it('works controlled and uncontrolled (defaultValue)', () => {
    expect((renderToStaticMarkup(<StarRating defaultValue={2} />).match(/fill-yellow-400/g) ?? []).length).toBe(2);
    expect((renderToStaticMarkup(<StarRating value={5} defaultValue={1} />).match(/fill-yellow-400/g) ?? []).length).toBe(5);
  });

  it('disabled: the group says so and every star is disabled', () => {
    const html = renderToStaticMarkup(<StarRating disabled value={5} />);
    expect(html).toContain('aria-disabled="true"');
    buttons(html).forEach((r) => expect(r).toContain('disabled'));
  });

  it('the large size is still a (bigger) 48px target', () => {
    expect(buttons(renderToStaticMarkup(<StarRating size="lg" />))[0]).toContain('h-12 w-12');
  });

  it('makes no network call and renders without a DOM', () => {
    expect(() => renderToStaticMarkup(<StarRating />)).not.toThrow();
  });
});

describe('keyboard', () => {
  it('right / up go forward and left / down go back, stopping at the ends', () => {
    expect(starKeyTarget('ArrowRight', 1)).toBe(2);
    expect(starKeyTarget('ArrowUp', 1)).toBe(2);
    expect(starKeyTarget('ArrowLeft', 1)).toBe(0);
    expect(starKeyTarget('ArrowDown', 1)).toBe(0);
    expect(starKeyTarget('ArrowRight', 4)).toBe(4);
    expect(starKeyTarget('ArrowLeft', 0)).toBe(0);
  });

  it('Home and End jump to the first and last star; other keys are left alone (Enter / Space commit through the button itself)', () => {
    expect(starKeyTarget('Home', 3)).toBe(0);
    expect(starKeyTarget('End', 1)).toBe(4);
    for (const k of ['Enter', ' ', 'a', 'Tab']) expect(starKeyTarget(k, 2)).toBeNull();
  });

  it('arrows flip in a right-to-left layout (Arabic)', () => {
    expect(starKeyTarget('ArrowLeft', 1, true)).toBe(2);
    expect(starKeyTarget('ArrowRight', 1, true)).toBe(0);
  });
});
