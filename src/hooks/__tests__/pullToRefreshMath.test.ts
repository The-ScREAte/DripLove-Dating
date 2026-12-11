import { describe, it, expect } from 'vitest';
import {
  FINGER_TRIGGER,
  PULL_FOLLOW,
  PULL_HOLD,
  PULL_DRAG,
  PULL_FREE_SPEED,
  PULL_INTENT_PX,
  PULL_MAX_HOLD_MS,
  PULL_MIN_HOLD_MS,
  PULL_MIN_MS,
  PULL_OVER_LIMIT,
  PULL_SETTLE_MS,
  PULL_TRIGGER,
  dragGain,
  fingerFor,
  hasSettled,
  holdRemaining,
  isDeliberatePull,
  pullAxis,
  pullFor,
  pullProgress,
  releaseVelocity,
} from '../pullToRefreshMath';

describe('pullFor (finger travel -> indicator position)', () => {
  it('is nothing for no pull, an upward drag or a nonsense value', () => {
    expect(pullFor(0)).toBe(0);
    expect(pullFor(-30)).toBe(0);
    expect(pullFor(Number.NaN)).toBe(0);
  });

  it('moves the instant the finger does, with weight, up to the trigger distance', () => {
    for (const d of [0.5, 1, 10, 33, FINGER_TRIGGER]) expect(pullFor(d)).toBeCloseTo(d * PULL_FOLLOW, 9);
    expect(PULL_FOLLOW).toBeGreaterThan(0.5); // the page has weight but is never a lag you could see
    expect(PULL_FOLLOW).toBeLessThan(1);
    expect(pullFor(FINGER_TRIGGER)).toBeCloseTo(PULL_TRIGGER, 9);
  });

  it('resists past the trigger distance: each extra px of finger moves it less than the one before', () => {
    let prev = pullFor(FINGER_TRIGGER);
    let prevStep = Infinity;
    for (let d = FINGER_TRIGGER + 10; d <= FINGER_TRIGGER + 400; d += 10) {
      const p = pullFor(d);
      const step = p - prev;
      expect(step).toBeGreaterThan(0);
      expect(step).toBeLessThan(10 * PULL_FOLLOW); // slower than before the line
      expect(step).toBeLessThanOrEqual(prevStep + 1e-9);
      prev = p;
      prevStep = step;
    }
  });

  it('never reaches the stretch limit however far the finger goes', () => {
    const max = PULL_TRIGGER + PULL_OVER_LIMIT;
    expect(pullFor(5000)).toBeLessThan(max);
    expect(pullFor(5000)).toBeGreaterThan(max - 2);
  });

  it('is continuous at the trigger distance (no jump where the resistance starts)', () => {
    expect(pullFor(FINGER_TRIGGER + 0.001) - pullFor(FINGER_TRIGGER)).toBeCloseTo(0.00055, 4);
  });
});

describe('fingerFor (the inverse, so a touch can grab the indicator mid-flight)', () => {
  it('round-trips through pullFor on both sides of the trigger distance', () => {
    for (const d of [0, 5, 40, FINGER_TRIGGER, FINGER_TRIGGER + 1, FINGER_TRIGGER + 30, FINGER_TRIGGER + 150, 600]) {
      expect(fingerFor(pullFor(d))).toBeCloseTo(d, 5);
    }
  });

  it('is 0 at rest and never infinite at the stretch limit', () => {
    expect(fingerFor(0)).toBe(0);
    expect(fingerFor(-4)).toBe(0);
    expect(Number.isFinite(fingerFor(PULL_TRIGGER + PULL_OVER_LIMIT))).toBe(true);
    expect(Number.isFinite(fingerFor(10_000))).toBe(true);
  });
});

describe('pullProgress', () => {
  it('goes 0 -> 1 as the indicator reaches its resting place and stays there', () => {
    expect(pullProgress(0)).toBe(0);
    expect(pullProgress(PULL_HOLD / 2)).toBeCloseTo(0.5, 9);
    expect(pullProgress(PULL_HOLD)).toBe(1);
    expect(pullProgress(PULL_HOLD * 3)).toBe(1);
    expect(pullProgress(-10)).toBe(0);
  });
});

describe('releaseVelocity', () => {
  const s = (t: number, p: number) => ({ t, p });

  it('is the pull speed over the last stretch of the drag (px/ms, positive = still going down)', () => {
    const samples = [s(900, 10), s(920, 20), s(940, 30), s(960, 40)];
    expect(releaseVelocity(samples, 965)).toBeCloseTo(0.5, 6);
  });

  it('is negative when the hand was already coming back up', () => {
    const samples = [s(900, 60), s(930, 45), s(960, 30)];
    expect(releaseVelocity(samples, 965)).toBeCloseTo(-0.5, 6);
  });

  it('is zero for a hand that stopped before it lifted', () => {
    const samples = [s(500, 10), s(520, 40), s(540, 60)];
    expect(releaseVelocity(samples, 540 + 200)).toBe(0);
    // paused, but only briefly: still moving as far as the spring is concerned
    expect(releaseVelocity([s(900, 10), s(920, 20), s(940, 30)], 940 + 70)).toBe(0);
  });

  it('ignores samples older than the window', () => {
    // fast early on, slow at the end: only the recent slow part counts
    const samples = [s(0, 0), s(20, 60), s(800, 62), s(840, 66), s(880, 70)];
    expect(releaseVelocity(samples, 885)).toBeCloseTo(0.1, 6);
  });

  it('is zero without at least two recent samples, or when they are too close together to measure', () => {
    expect(releaseVelocity([], 100)).toBe(0);
    expect(releaseVelocity([s(95, 10)], 100)).toBe(0);
    expect(releaseVelocity([s(95, 10), s(99, 50)], 100)).toBe(0);
  });

  it('is clamped so one noisy sample cannot launch the indicator', () => {
    expect(releaseVelocity([s(90, 0), s(100, 500)], 101)).toBe(2.5);
    expect(releaseVelocity([s(90, 500), s(100, 0)], 101)).toBe(-2.5);
  });
});

describe('a refresh has to be meant (never while scrolling)', () => {
  it('needs a real drag: the finger travels well over 100 px before letting go refreshes', () => {
    expect(FINGER_TRIGGER + PULL_INTENT_PX).toBeGreaterThan(110);
  });

  it('pullAxis waits until the touch has travelled, then calls only a clear downward drag a pull', () => {
    expect(pullAxis(0, 0)).toBe('pending');
    expect(pullAxis(3, PULL_INTENT_PX - 1)).toBe('pending');
    expect(pullAxis(0, PULL_INTENT_PX)).toBe('pull');
    expect(pullAxis(4, 40)).toBe('pull');
  });

  it('pullAxis never lets scrolling up, a sideways swipe or a diagonal wobble pull the page', () => {
    expect(pullAxis(0, -40)).toBe('none'); // dragging up = scrolling down the list
    expect(pullAxis(40, 4)).toBe('none'); // sideways swipe
    expect(pullAxis(-40, 4)).toBe('none');
    expect(pullAxis(30, 30)).toBe('none'); // diagonal
    expect(pullAxis(20, 20 * 1.4)).toBe('none'); // still not vertical enough
    expect(pullAxis(20, 20 * 1.6)).toBe('pull');
  });

  it('a flick is not a pull: it reaches the trigger line faster than the minimum pull time, a deliberate drag does not', () => {
    expect(isDeliberatePull(40)).toBe(false); // a flick crosses the line in a few frames
    expect(isDeliberatePull(100)).toBe(false);
    expect(isDeliberatePull(PULL_MIN_MS - 1)).toBe(false);
    expect(isDeliberatePull(PULL_MIN_MS)).toBe(true);
    expect(isDeliberatePull(900)).toBe(true);
  });

  it('a list that only just stopped scrolling is still being scrolled, not pulled', () => {
    expect(hasSettled(1000, 1000)).toBe(false);
    expect(hasSettled(1000 + PULL_SETTLE_MS - 1, 1000)).toBe(false);
    expect(hasSettled(1000 + PULL_SETTLE_MS, 1000)).toBe(true);
    expect(hasSettled(5000, 0)).toBe(true);
    expect(hasSettled(0, Number.NEGATIVE_INFINITY)).toBe(true); // never scrolled, even on a page that has only just loaded
  });
});

describe('dragGain (a whipped page barely moves)', () => {
  it('follows a pulling pace one to one', () => {
    for (const v of [0, 0.1, 0.5, PULL_FREE_SPEED, -2, Number.NaN]) expect(dragGain(v)).toBe(1);
  });

  it('follows less and less the faster the finger goes, never reaching zero or going up again', () => {
    let prev = 1;
    for (const v of [1.2, 1.6, 2, 2.5, 3.5, 6, 20]) {
      const g = dragGain(v);
      expect(g).toBeLessThan(prev);
      expect(g).toBeGreaterThan(0);
      prev = g;
    }
    expect(dragGain(2.3)).toBeCloseTo(1 / (1 + (2.3 - PULL_FREE_SPEED) * PULL_DRAG), 9);
  });

  it('a flick (2+ px/ms) is held to about a quarter of what the finger travelled, a quick pull is barely touched', () => {
    expect(dragGain(2.1)).toBeLessThan(0.3);
    expect(dragGain(3.4)).toBeLessThan(0.18);
    expect(dragGain(0.8)).toBe(1);
    expect(dragGain(1.1)).toBeGreaterThan(0.6);
  });
});

describe('the hop lasts at least three seconds', () => {
  it('holdRemaining counts down from the minimum hold and never goes negative', () => {
    expect(PULL_MIN_HOLD_MS).toBeGreaterThanOrEqual(3000);
    expect(holdRemaining(1000, 1000)).toBe(PULL_MIN_HOLD_MS);
    expect(holdRemaining(1000, 1000 + 1200)).toBe(PULL_MIN_HOLD_MS - 1200);
    expect(holdRemaining(1000, 1000 + PULL_MIN_HOLD_MS)).toBe(0);
    expect(holdRemaining(1000, 1000 + 99_999)).toBe(0);
  });

  it('is capped, so a dead connection can never trap the page behind the indicator', () => {
    expect(PULL_MAX_HOLD_MS).toBeGreaterThan(PULL_MIN_HOLD_MS);
    expect(PULL_MAX_HOLD_MS).toBeLessThanOrEqual(20_000);
  });
});
