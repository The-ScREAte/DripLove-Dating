import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>, b?: Record<string, unknown>) => {
      const o: Record<string, unknown> = typeof a === 'string' ? { ...(b ?? {}), defaultValue: a } : a ?? {};
      return String(o.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o[k] ?? ''));
    },
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}));
const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import { ProfileStrengthCard } from '../ProfileStrength';
import { loadProfileStrength, mapProfileStrength, resetProfileStrength } from '@/services/profileStrength';

const raw = {
  score: 62.4,
  effort_multiplier: 1.12,
  parts: { activity: { points: 20, max: 35 }, quality: { points: 15, max: 25 }, responsiveness: { points: 20, max: 25 }, conduct: { points: 15, max: 15 } },
  next_step: { key: 'prompts', title: 'Add a prompt', hint: 'Two prompts give people something to talk about.' },
  tips: [],
};

beforeEach(() => {
  rpc.mockReset();
  resetProfileStrength();
});

describe('mapProfileStrength', () => {
  it('maps the contract', () => {
    expect(mapProfileStrength(raw)).toEqual({
      score: 62,
      effortMultiplier: 1.12,
      parts: [
        { key: 'activity', points: 20, max: 35 },
        { key: 'quality', points: 15, max: 25 },
        { key: 'responsiveness', points: 20, max: 25 },
        { key: 'conduct', points: 15, max: 15 },
      ],
      nextStep: { key: 'prompts', title: 'Add a prompt', hint: 'Two prompts give people something to talk about.' },
      tips: [],
    });
  });
  it('clamps the score, tolerates a missing next step, drops nonsense', () => {
    expect(mapProfileStrength({ score: 140 })?.score).toBe(100);
    expect(mapProfileStrength({ score: -5, next_step: null })).toMatchObject({ score: 0, nextStep: null, tips: [], parts: [] });
    expect(mapProfileStrength({ score: 50, tips: [{ title: '' }, { key: 'a', title: 'Add photos', hint: 'h' }] })?.tips).toEqual([{ key: 'a', title: 'Add photos', hint: 'h' }]);
    expect(mapProfileStrength(null)).toBeNull();
    expect(mapProfileStrength({})).toBeNull();
  });
});

describe('loadProfileStrength', () => {
  it('reads get_profile_strength once and caches it', async () => {
    rpc.mockResolvedValue({ data: raw, error: null });
    expect((await loadProfileStrength('u1'))?.score).toBe(62);
    await loadProfileStrength('u1');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('get_profile_strength');
  });
  it('a missing RPC means no meter, and it is not asked again', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.get_profile_strength' } });
    expect(await loadProfileStrength('u1')).toBeNull();
    expect(await loadProfileStrength('u1', true)).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it('is kept per member: another member never gets the first one\'s answer, and no member means no call', async () => {
    rpc.mockResolvedValue({ data: raw, error: null });
    await loadProfileStrength('u1');
    await loadProfileStrength('u2');
    expect(rpc).toHaveBeenCalledTimes(2);
    await loadProfileStrength('u2');
    expect(rpc).toHaveBeenCalledTimes(2);
    await loadProfileStrength('u1'); // u1's cache was replaced by u2's
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(await loadProfileStrength(null)).toBeNull();
    expect(await loadProfileStrength(undefined)).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(3);
  });
  it('another failure gives nothing but may be tried again', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: '500', message: 'boom' } });
    expect(await loadProfileStrength('u1')).toBeNull();
    rpc.mockResolvedValueOnce({ data: raw, error: null });
    expect((await loadProfileStrength('u1'))?.score).toBe(62);
  });
});

describe('ProfileStrengthCard', () => {
  const render = (data: ReturnType<typeof mapProfileStrength>, open: boolean) =>
    renderToStaticMarkup(<ProfileStrengthCard data={data!} open={open} onToggle={() => undefined} />);

  it('collapsed: only the header with the score', () => {
    const out = render(mapProfileStrength(raw), false);
    expect(out).toContain('Profile strength');
    expect(out).toContain('62');
    expect(out).not.toContain('data-testid="profile-strength"');
    expect(out).not.toContain('Add a prompt');
  });

  it('open: meter, the single next step with its hint, the "why" line, no tips', () => {
    const out = render(mapProfileStrength(raw), true);
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="62"');
    expect(out).toContain('width:62%');
    expect(out).toContain('Next step');
    expect(out).toContain('Add a prompt');
    expect(out).toContain('Two prompts give people something to talk about.');
    expect(out).toContain('Why this matters: active, complete, responsive profiles are shown more.');
    expect(out).not.toContain('data-testid="strength-tips"');
    expect(out).not.toContain('Photos, bio and prompts help');
  });

  it('tips only when the server sent them, calmly worded, at most three', () => {
    const tips = [1, 2, 3, 4].map((n) => ({ key: `t${n}`, title: `Tip ${n}`, hint: `Hint ${n}` }));
    const out = render(mapProfileStrength({ ...raw, tips }), true);
    expect(out).toContain('data-testid="strength-tips"');
    expect(out).toContain('Photos, bio and prompts help');
    expect(out).toContain('Tip 3');
    expect(out).not.toContain('Tip 4');
  });

  it('a complete profile has no next step', () => {
    const out = render(mapProfileStrength({ ...raw, score: 100, next_step: null }), true);
    expect(out).toContain('aria-valuenow="100"');
    expect(out).not.toContain('Next step');
  });
});
