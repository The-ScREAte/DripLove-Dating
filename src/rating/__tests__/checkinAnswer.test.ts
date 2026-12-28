import { describe, expect, it, vi } from 'vitest';
import { answerEnjoying, rateNow } from '../checkinAnswer';
import { DAY, emptyState, evaluateRating, pruneState } from '../ratingEngine';

const deps = () => ({ track: vi.fn(), markOutcome: vi.fn(), recordNegative: vi.fn() });

describe('"Are you enjoying DripLove?"', () => {
  it('Yes goes straight to rating and changes nothing else yet', () => {
    const d = deps();
    expect(answerEnjoying('yes', d)).toBe('rate');
    expect(d.track).toHaveBeenCalledWith('checkin_yes', { variant: 'default' });
    expect(d.markOutcome).not.toHaveBeenCalled();
    expect(d.recordNegative).not.toHaveBeenCalled();
  });

  it('No goes to the short fix form, never to the store, and quiets the review prompt', () => {
    const d = deps();
    expect(answerEnjoying('no', d, 'care')).toBe('why');
    expect(d.track).toHaveBeenCalledWith('checkin_no', { variant: 'care' });
    expect(d.markOutcome).toHaveBeenCalledWith('feedback');
    expect(d.recordNegative).toHaveBeenCalledWith('not_enjoying');
  });
});

describe('Rate DripLove (after Yes)', () => {
  it('opens the store and records it', async () => {
    const markOutcome = vi.fn();
    const storeFailed = vi.fn();
    await expect(rateNow({ openStore: async () => true, markOutcome, storeFailed })).resolves.toBe('store');
    expect(markOutcome).toHaveBeenCalledWith('store');
    expect(storeFailed).not.toHaveBeenCalled();
  });

  it('tells the person calmly when the store cannot open, and records nothing', async () => {
    const markOutcome = vi.fn();
    const storeFailed = vi.fn();
    await expect(rateNow({ openStore: async () => false, markOutcome, storeFailed })).resolves.toBe('store_failed');
    expect(storeFailed).toHaveBeenCalled();
    expect(markOutcome).not.toHaveBeenCalled();
  });
});

describe('after a No, the system review prompt stays away', () => {
  const NOW = Date.UTC(2026, 11, 27, 12);
  const happy = (negAgoDays: number) =>
    pruneState(
      {
        ...emptyState(NOW - 90 * DAY),
        sessions: 20,
        moments: [{ type: 'date_went_great', at: NOW - 1000 }],
        negatives: [{ type: 'not_enjoying', at: NOW - negAgoDays * DAY }],
      },
      NOW
    );
  const ctx = { native: true, busy: false };

  it('for 30 days, even at the happiest moment', () => {
    expect(evaluateRating(happy(1), NOW, ctx, 'date_went_great').reason).toBe('negative_not_enjoying');
    expect(evaluateRating(happy(25), NOW, ctx, 'date_went_great').ask).toBe(false);
  });

  it('and may ask again after that', () => {
    expect(evaluateRating(happy(31), NOW, ctx, 'date_went_great').ask).toBe(true);
  });
});
