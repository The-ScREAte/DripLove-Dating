import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// No DOM in this test environment: render with React's server renderer, with i18n answering its own defaults.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, o: { defaultValue?: string } & Record<string, unknown> = {}) =>
      String(o.defaultValue ?? '').replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o[k] ?? '')),
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: vi.fn(), from: vi.fn(), channel: vi.fn() } }));

import type { PotentialMatch } from '@/types';
import { buildHeroCard, buildInfoCards } from '../../profile-card/infoCards';
import { InfoCardSlide } from '../InfoCardSlide';

const NOW = Date.parse('2026-11-26T12:00:00Z');
const member = (over: Partial<PotentialMatch> = {}): PotentialMatch =>
  ({
    id: 'p1', first_name: 'Ama', last_name: 'Mensah', bio: '', city: 'Accra', country: 'Ghana', country_code: 'GH',
    occupation: '', education_level: '', date_of_birth: '1995-03-10', interests: [], images: [], gender: 'female',
    last_login_at: '2026-11-26T11:55:00Z', ...over,
  }) as PotentialMatch;
const ctx = { hasPhotos: true, now: NOW };
const html = (card: Parameters<typeof InfoCardSlide>[0]['card']) => renderToStaticMarkup(<InfoCardSlide card={card} />);

describe('the Verified wording says what is true: a face check', () => {
  it('hero card: a face-checked member shows "Face verified"', () => {
    const out = html(buildHeroCard(member({ is_verified: true }), ctx));
    expect(out).toContain('Face verified');
    expect(out).not.toContain('Verified profile');
  });

  it('hero card: a member who did not pass the face check shows no verified chip', () => {
    const out = html(buildHeroCard(member({ is_verified: false }), ctx));
    expect(out).not.toContain('Face verified');
    expect(out).not.toContain('Verified');
  });

  it('"Good to know" card: headline and row say they passed a face check', () => {
    const trust = buildInfoCards(member({ is_verified: true }), ctx).find((c) => c.kind === 'trust')!;
    const out = html(trust);
    expect(out).toContain('Ama passed a face check');
    expect(out).toContain('Identity');
    expect(out).toContain('Face verified');
    expect(out).not.toContain('real, verified person');
  });

  it('"Good to know" card: without the face check it only talks about recent activity', () => {
    const trust = buildInfoCards(member({ is_verified: false }), ctx).find((c) => c.kind === 'trust');
    const out = trust ? html(trust) : '';
    expect(out).not.toContain('face check');
    expect(out).not.toContain('Face verified');
    expect(out).not.toContain('Identity');
  });
});
