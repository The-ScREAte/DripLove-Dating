import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMilestoneSettings = vi.fn();
vi.mock('@/services/followUps', () => ({
  fetchMilestoneSettings: () => fetchMilestoneSettings(),
  saveMilestoneSettings: vi.fn(() => Promise.resolve({ detection_enabled: true, notice_seen: true, live: true })),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_k: string, d?: string) => d ?? _k }) }));

import MilestoneNotice from '../MilestoneNotice';
import { loadNoticeSeen, resetMilestoneNoticeCache } from '../milestoneNoticeCache';

describe('chat milestone notice', () => {
  beforeEach(() => {
    resetMilestoneNoticeCache();
    fetchMilestoneSettings.mockReset();
  });

  it('asks the server once per member per session', async () => {
    fetchMilestoneSettings.mockResolvedValue({ detection_enabled: true, notice_seen: false, live: true });
    const [a, b] = await Promise.all([loadNoticeSeen('u1'), loadNoticeSeen('u1')]);
    expect(a).toBe(false);
    expect(b).toBe(false);
    await loadNoticeSeen('u1');
    expect(fetchMilestoneSettings).toHaveBeenCalledTimes(1);
  });

  it('shows nothing to members the feature is not live for (real members while it is in test mode)', async () => {
    fetchMilestoneSettings.mockResolvedValue({ detection_enabled: true, notice_seen: false, live: false });
    expect(await loadNoticeSeen('u4')).toBe(true); // "seen" = nothing to show
  });

  it('stays quiet when the server cannot be reached', async () => {
    fetchMilestoneSettings.mockRejectedValue(new Error('offline'));
    expect(await loadNoticeSeen('u2')).toBe(true);
  });

  it('renders nothing before it knows (no flash)', () => {
    expect(renderToStaticMarkup(<MilestoneNotice userId="u3" />)).toBe('');
  });
});
