import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, a?: string | Record<string, unknown>) => (typeof a === 'string' ? a : String((a as { defaultValue?: string } | undefined)?.defaultValue ?? k)), i18n: { language: 'en', resolvedLanguage: 'en' } }),
}));
const mode = vi.hoisted(() => ({ value: 'legacy' as 'legacy' | 'v2' }));
vi.mock('@/services/deckV2', () => ({ getDeckModeNow: () => mode.value }));
const hook = vi.hoisted(() => ({ calls: [] as Array<[unknown, boolean | undefined]>, data: null as unknown }));
vi.mock('@/services/profileStrength', () => ({
  useProfileStrength: (userId: unknown, enabled?: boolean) => {
    hook.calls.push([userId, enabled]);
    return enabled ? hook.data : null;
  },
}));

import ProfileStrength from '../ProfileStrength';

const data = { score: 70, effortMultiplier: 1.2, parts: [], nextStep: { key: 'k', title: 'Add a bio', hint: 'h' }, tips: [] };

beforeEach(() => {
  hook.calls = [];
  hook.data = data;
});

describe('Profile strength is behind the new-deck switch', () => {
  it('legacy members: nothing is shown and the hook is told not to ask the server', () => {
    mode.value = 'legacy';
    const out = renderToStaticMarkup(<ProfileStrength userId="u1" active />);
    expect(out).toBe('');
    expect(hook.calls).toEqual([['u1', false]]);
  });

  it('v2 members on the Profile tab: the meter shows', () => {
    mode.value = 'v2';
    const out = renderToStaticMarkup(<ProfileStrength userId="u1" active />);
    expect(out).toContain('Profile strength');
    expect(out).toContain('70');
    expect(hook.calls).toEqual([['u1', true]]);
  });

  it('v2 but the server has no data (switch off there): nothing; tab not showing: not asked', () => {
    mode.value = 'v2';
    hook.data = null;
    expect(renderToStaticMarkup(<ProfileStrength userId="u1" active />)).toBe('');
    hook.calls = [];
    renderToStaticMarkup(<ProfileStrength userId="u1" active={false} />);
    expect(hook.calls).toEqual([['u1', false]]);
  });
});
