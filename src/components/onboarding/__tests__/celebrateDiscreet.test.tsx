import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | { defaultValue?: string }) => (typeof a === 'string' ? a : a?.defaultValue ?? key),
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}));
vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: vi.fn(async () => ({ data: null, error: null })), auth: { onAuthStateChange: vi.fn(), getSession: vi.fn(async () => ({ data: { session: null } })) }, from: vi.fn() },
}));
const mem = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null), setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });

import { CelebrateView } from '../StepViews';
import { getSteps, splitFlows, validateStep } from '../steps';

describe('the "You\'re in!" screen offers discreet notifications, and nothing more is asked', () => {
  const html = renderToStaticMarkup(<CelebrateView />);

  it('keeps its three reassurances and adds ONE optional switch, off by default', () => {
    expect(html).toContain('Real, verified people');
    expect(html).toContain('Your details stay private');
    expect((html.match(/role="switch"/g) ?? []).length).toBe(1);
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('Discreet notifications');
    expect(html).toContain('DripLove · You have a new notification');
  });

  it('never blocks the flow: the step has nothing to validate and stays where it was', () => {
    const steps = getSteps('register', false);
    expect(splitFlows(steps).required).not.toContain('celebrate');
    expect(validateStep('celebrate', { mode: 'register', formData: { musicLink: '' } as never, faceVerified: true, photoCount: 2 })).toEqual({});
  });
});
