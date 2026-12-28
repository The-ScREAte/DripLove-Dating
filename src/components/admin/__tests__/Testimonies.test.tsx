import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  formatRate,
  parseStats,
  parseStories,
  sideLabel,
  validateConfig,
  CONFIG_FIELDS,
} from '../testimoniesModel';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: () => new Promise(() => {}), storage: { from: () => ({}) } },
}));

import Testimonies from '../Testimonies';

const part = (over: Record<string, unknown> = {}) => ({
  id: 'p1', user_id: 'u1', note: 'We met for jollof', feeling: 'Happy', media: [{ path: 'u1/a.jpg', type: 'image' }],
  display_name: 'first_name', shown_as: 'Ama', first_name: 'Ama', submitted_at: '2026-12-27T10:00:00Z', updated_at: '2026-12-27T10:00:00Z',
  ...over,
});

describe('side label', () => {
  it('one submission is "One side", two are "Both sides"', () => {
    expect(sideLabel({ sides: 1, parts: [] })).toBe('One side');
    expect(sideLabel({ sides: 2, parts: [] })).toBe('Both sides');
    expect(sideLabel({ sides: 0, parts: [part(), part({ id: 'p2' })] as never })).toBe('Both sides');
  });
});

describe('parsing server data', () => {
  it('keeps good stories, drops junk, fixes unknown values', () => {
    const out = parseStories([
      { id: 's1', match_id: 'm1', status: 'published', sides: 2, parts: [part(), part({ id: 'p2', display_name: 'weird', media: [{ path: 'u2/v.mp4', type: 'video' }, { nope: 1 }] })] },
      { id: 's2', status: 'bogus', parts: 'x' },
      null,
      { noId: true },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0].parts[1].display_name).toBe('first_name');
    expect(out[0].parts[1].media).toEqual([{ path: 'u2/v.mp4', type: 'video' }]);
    expect(out[1].status).toBe('pending_review');
    expect(out[1].parts).toEqual([]);
    expect(parseStories(null)).toEqual([]);
  });

  it('carries the block/report warning only when the server says so', () => {
    const [st] = parseStories([{ id: 's1', match_id: 'm1', status: 'published', sides: 1, parts: [part({ safety_flag: true }), part({ id: 'p2', safety_flag: 'yes' })] }]);
    expect(st.parts[0].safety_flag).toBe(true);
    expect(st.parts[1].safety_flag).toBe(false);
  });

  it('stats default to zeros and a missing response rate shows a dash', () => {
    const s = parseStats({ milestones: { phone: 3, date: '2' }, response_rate: null, stories: { published: 1 } });
    expect(s.milestones).toEqual({ phone: 3, date: 2 });
    expect(s.follow_ups_sent).toBe(0);
    expect(formatRate(s.response_rate)).toBe('—');
    expect(formatRate(66.666)).toBe('66.7%');
    expect(parseStats(undefined).stories_received).toBe(0);
  });
});

describe('timing settings validation (same limits as the server)', () => {
  const good = Object.fromEntries(CONFIG_FIELDS.map((f) => [f.key, String(f.min)]));
  it('accepts values inside the limits', () => {
    expect(validateConfig(good)).toBeNull();
  });
  it('rejects empty, fractional and out-of-range values', () => {
    expect(validateConfig({ ...good, delay_hours: '' })).toMatch(/required/);
    expect(validateConfig({ ...good, delay_hours: '1.5' })).toMatch(/whole number/);
    expect(validateConfig({ ...good, date_followup_hour_utc: '24' })).toMatch(/0 to 23/);
    expect(validateConfig({ ...good, max_reminders: '-1' })).toMatch(/0 to 5/);
  });
});

describe('Testimonies tab', () => {
  it('first paint shows the heading and a loading state, with no review or publish controls', () => {
    const html = renderToStaticMarkup(<Testimonies />);
    expect(html).toContain('Testimonies');
    for (const word of ['Approve', 'Reject', 'Publish', 'Pending review']) expect(html).not.toContain(word);
    expect(html).toContain('Loading testimonies');
    expect(html).toContain('admins never see chat messages');
  });
});
