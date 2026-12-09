import { describe, it, expect } from 'vitest';
import {
  FINGER_TRIGGER,
  PULL_FOLLOW,
  PULL_HOLD,
  PULL_OVER_LIMIT,
  PULL_TRIGGER,
  fingerFor,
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

  it('moves the instant the finger does and follows it closely up to the trigger distance', () => {
    for (const d of [0.5, 1, 10, 33, FINGER_TRIGGER]) expect(pullFor(d)).toBeCloseTo(d * PULL_FOLLOW, 9);
    expect(PULL_FOLLOW).toBeGreaterThan(0.7); // a touch of weight, never a lag you could see
    expect(PULL_FOLLOW).toBeLessThanOrEqual(1);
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
