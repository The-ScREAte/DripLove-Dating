import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// No DOM in this test environment: render with React's server renderer, with i18n answering its own defaults
// (including the _one / _other plural defaults the streak card uses).
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    // i18next's two call shapes: t(key, 'Default text', vars) and t(key, { count, defaultValue_one, ... })
    t: (_key: string, a?: string | Record<string, unknown>, b?: Record<string, unknown>) => {
      const o: Record<string, unknown> = typeof a === 'string' ? { ...(b ?? {}), defaultValue: a } : a ?? {};
      const plural = typeof o.count === 'number' ? (o.count === 1 ? o.defaultValue_one : o.defaultValue_other) : undefined;
      const text = String(plural ?? o.defaultValue ?? _key);
      return text.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o[k] ?? ''));
    },
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}));

import StreakFlash from '../StreakFlash';

const render = (props: Partial<React.ComponentProps<typeof StreakFlash>> & { currentStreak: number }) =>
  renderToStaticMarkup(<StreakFlash onClose={() => undefined} {...props} />);

describe('the streak card: a reward earned today', () => {
  it('day 3 / 7: "You earned a free Boost" with a "Use it now" button', () => {
    const out = render({ currentStreak: 3, reward: { milestone: 3, boosts: 1 }, rewardEligible: true });
    expect(out).toContain('data-testid="streak-reward"');
    expect(out).toContain('You earned a free Boost');
    expect(out).toContain('Use it now');
    expect(out).toContain('15 minutes');
  });

  it('day 30: three Boosts', () => {
    const out = render({ currentStreak: 30, reward: { milestone: 30, boosts: 3 }, rewardEligible: true });
    expect(out).toContain('You earned 3 free Boosts');
  });

  it('the reward replaces the "days to the next reward" line (never both)', () => {
    const out = render({ currentStreak: 3, reward: { milestone: 3, boosts: 1 }, rewardEligible: true });
    expect(out).not.toContain('data-testid="streak-reward-next"');
  });
});

describe('the streak card: an ordinary day', () => {
  it('an eligible member sees how far the next free Boost is', () => {
    expect(render({ currentStreak: 2, rewardEligible: true })).toContain('1 more day to a free Boost');
    expect(render({ currentStreak: 5, rewardEligible: true })).toContain('2 more days to a free Boost');
    expect(render({ currentStreak: 4, rewardEligible: true })).toContain('3 more days to a free Boost');
  });

  it('on the way to day 30 it says what day 30 is worth', () => {
    expect(render({ currentStreak: 29, rewardEligible: true })).toContain('1 more day to 3 free Boosts');
    expect(render({ currentStreak: 12, rewardEligible: true })).toContain('18 more days to 3 free Boosts');
  });

  it('after day 30 the card simply celebrates: no promise', () => {
    const out = render({ currentStreak: 31, rewardEligible: true });
    expect(out).not.toContain('data-testid="streak-reward');
    expect(out).not.toContain('free Boost');
  });

  it('a Silver / Gold member (or an old database) sees the normal card with no reward talk at all', () => {
    for (const out of [render({ currentStreak: 2, rewardEligible: false }), render({ currentStreak: 2 })]) {
      expect(out).not.toContain('data-testid="streak-reward');
      expect(out).not.toContain('free Boost');
    }
  });

  it('the original card is intact: day count, level, hint', () => {
    const out = render({ currentStreak: 2, rewardEligible: false });
    expect(out).toContain('role="dialog"');
    expect(out).toContain('streak.priorityHint'); // the unchanged hint line (no default text in the real component)
    expect(out).toContain('streak.dayCount');
  });
});
