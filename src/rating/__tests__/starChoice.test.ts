import { describe, expect, it, vi } from 'vitest';
import { STAR_THANKS_MS, STORE_MIN_STARS, clampStars, openPublicReview, routeForStars, runStarChoice, type StarChoiceDeps } from '../starChoice';

const deps = (over: Partial<StarChoiceDeps> = {}) => {
  const calls: string[] = [];
  const d: StarChoiceDeps = {
    where: 'checkin',
    track: vi.fn((name: string, props?: Record<string, unknown>) => { calls.push(`track:${name}:${JSON.stringify(props)}`); }),
    markOutcome: vi.fn((o: string) => { calls.push(`outcome:${o}`); }),
    openStore: vi.fn(async () => { calls.push('store'); return true; }),
    wait: vi.fn(async (ms: number) => { calls.push(`wait:${ms}`); }),
    showThanks: vi.fn(() => { calls.push('thanks'); }),
    showFeedback: vi.fn((n: number) => { calls.push(`feedback:${n}`); }),
    storeFailed: vi.fn(() => { calls.push('failed'); }),
    ...over,
  };
  return { d, calls };
};

describe('which stars go where', () => {
  it('above 3 stars goes to the store, 3 or fewer to private feedback', () => {
    expect(STORE_MIN_STARS).toBe(4);
    expect([1, 2, 3].map(routeForStars)).toEqual(['feedback', 'feedback', 'feedback']);
    expect([4, 5].map(routeForStars)).toEqual(['store', 'store']);
  });

  it('keeps a star count between 1 and 5', () => {
    expect([0, -3, 1.4, 4.6, 9, Number.NaN].map((n) => (Number.isNaN(n) ? 'nan' : clampStars(n)))).toEqual([1, 1, 1, 5, 5, 'nan']);
  });
});

describe('4 and 5 stars: a brief thank-you, then the store', () => {
  it.each([4, 5])('%i stars: records the rating, shows thanks, waits, opens the store, remembers it as "store"', async (stars) => {
    const { d, calls } = deps();
    expect(await runStarChoice(stars, d)).toBe('store');
    expect(calls).toEqual([`track:stars_selected:{"stars":${stars},"where":"checkin"}`, 'thanks', `wait:${STAR_THANKS_MS}`, 'store', 'outcome:store']);
    expect(d.showFeedback).not.toHaveBeenCalled();
  });

  it('the thank-you is brief (well under a second) and the store opens after it, not before', async () => {
    expect(STAR_THANKS_MS).toBeLessThanOrEqual(700);
    const { d, calls } = deps();
    await runStarChoice(5, d);
    expect(calls.indexOf(`wait:${STAR_THANKS_MS}`)).toBeLessThan(calls.indexOf('store'));
  });

  it('the Account card shows no thank-you wait (it flips to its own thank-you row)', async () => {
    const { d, calls } = deps({ where: 'account', thanksMs: 0 });
    await runStarChoice(5, d);
    expect(calls).toEqual(['track:stars_selected:{"stars":5,"where":"account"}', 'store', 'outcome:store']);
    expect(d.showThanks).not.toHaveBeenCalled();
  });

  it('if the store page cannot be opened: tells the person, does not mark it as rated, and reports it', async () => {
    const { d, calls } = deps({ openStore: vi.fn(async () => false) });
    expect(await runStarChoice(5, d)).toBe('store_failed');
    expect(calls).toContain('failed');
    expect(calls).not.toContain('outcome:store');
  });
});

describe('1 to 3 stars: the private form, never the store by itself', () => {
  it.each([1, 2, 3])('%i stars: records the rating, remembers "feedback", opens the form tagged with the stars', async (stars) => {
    const { d, calls } = deps();
    expect(await runStarChoice(stars, d)).toBe('feedback');
    expect(calls).toEqual([`track:stars_selected:{"stars":${stars},"where":"checkin"}`, 'outcome:feedback', `feedback:${stars}`]);
    expect(d.openStore).not.toHaveBeenCalled();
    expect(d.showThanks).not.toHaveBeenCalled();
  });

  it('what is tracked is only the star count and where - nothing personal', async () => {
    const { d } = deps();
    await runStarChoice(2, d);
    const [name, props] = (d.track as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(name).toBe('stars_selected');
    expect(Object.keys(props as object).sort()).toEqual(['stars', 'where']);
  });
});

describe('the "review it publicly" link in the feedback form', () => {
  it('opens the store, tracks it and remembers "store" (so a low rater who goes public is quiet for 180 days)', async () => {
    const { d, calls } = deps();
    expect(await openPublicReview(d)).toBe(true);
    expect(calls).toEqual(['track:public_review_opened:{"where":"checkin"}', 'store', 'outcome:store']);
  });

  it('tells the person calmly when the store cannot be opened', async () => {
    const { d, calls } = deps({ openStore: vi.fn(async () => false) });
    expect(await openPublicReview(d)).toBe(false);
    expect(calls).toContain('failed');
    expect(calls).not.toContain('outcome:store');
  });
});
