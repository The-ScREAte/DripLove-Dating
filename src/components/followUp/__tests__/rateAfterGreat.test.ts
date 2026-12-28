import { describe, expect, it, vi } from 'vitest';

vi.mock('@/rating/ratingMoments', () => ({ recordRatingMoment: vi.fn() }));
vi.mock('@/rating/ratingGate', () => ({ getRatingDecision: () => ({ ask: false, reason: 'x' }) }));
vi.mock('@/rating/checkinGate', () => ({ isCheckinEligibleNow: () => false }));

import { rateAfterGreatDate, type RateDeps } from '../rateAfterGreat';

const deps = (system: boolean, checkin: boolean) => {
  const record = vi.fn();
  return { record, d: { record, systemPromptAllowed: () => system, checkinAllowed: () => checkin } as RateDeps };
};

describe('rating after a great date', () => {
  it('always records the happy moment', () => {
    const { record, d } = deps(false, false);
    rateAfterGreatDate(true, d);
    expect(record).toHaveBeenCalledWith('date_went_great');
  });
  it('prefers the system review sheet (no question of ours in front of it)', () => {
    expect(rateAfterGreatDate(true, deps(true, true).d)).toBe('store_prompt');
  });
  it('falls back to the care stars when the system sheet is used up', () => {
    expect(rateAfterGreatDate(true, deps(false, true).d)).toBe('care_checkin');
  });
  it('never shows our stars after the member closed the card, and nothing when both are capped', () => {
    expect(rateAfterGreatDate(false, deps(false, true).d)).toBe('none');
    expect(rateAfterGreatDate(true, deps(false, false).d)).toBe('none');
  });
});
