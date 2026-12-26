import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

import StatsCard from '../StatsCard';
import type { AdminStats } from '@/types';

// Numbers as get_admin_stats returned them on 2026-12-26.
const stats = {
  total_users: 5157,
  total_users_ever: 5814,
  active_users_30_days: 156,
  active_users_today: 6,
  active_now: 0,
  new_users_this_week: 20,
  total_matches: 205,
  total_messages: 1376,
  users_on_hold: 0,
  blocked_users: 0,
  premium_users: 0,
  all_time_premium_users: 150,
  archived_users: 5002,
} as unknown as AdminStats;

describe('admin dashboard tiles', () => {
  const html = renderToStaticMarkup(<StatsCard stats={stats} />);

  it('labels every tile, including the active-today one', () => {
    expect(html).toContain('Signups Ever');
    expect(html).toContain('Current (30d)');
    expect(html).toContain('Active Today');
    expect(html).toContain('Archived');
    expect(html).not.toContain('All Time Users');
  });

  it('shows the numbers formatted', () => {
    expect(html).toContain('5,814');
    expect(html).toContain('5,002');
    expect(html).toMatch(/text-teal-600">156</); // Current (30d)
    expect(html).toMatch(/text-purple-600">6</); // Active Today
  });

  it('explains why signups ever is higher than the Users tab', () => {
    expect(html).toContain('including ones deleted since');
  });
});
