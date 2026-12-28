import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, d?: string | Record<string, unknown>, o?: Record<string, unknown>) => {
      const text = typeof d === 'string' ? d : String((d as Record<string, unknown>)?.defaultValue ?? _k);
      const vars = (typeof d === 'object' ? d : o) ?? {};
      return text.replace(/\{\{(\w+)\}\}/g, (_m, v) => String(vars[v] ?? ''));
    },
  }),
}));

import FollowUpSettings from '../FollowUpSettings';


describe('Account row', () => {
  it('draws nothing until the server says follow-ups are on for this member (real members while it is in test mode)', () => {
    expect(renderToStaticMarkup(<FollowUpSettings />)).toBe('');
  });
});
