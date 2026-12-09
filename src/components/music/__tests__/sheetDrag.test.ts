import { describe, expect, it } from 'vitest';
import {
  DISMISS_FRACTION,
  DISMISS_VELOCITY,
  MIN_FLICK_DISTANCE,
  PULL_UP_LIMIT,
  dragOffset,
  releaseVelocity,
  scrimOpacityFor,
  shouldDismiss,
} from '../sheetDrag';

describe('shouldDismiss (swipe the player down)', () => {
  const height = 400;

  it('a short, slow pull springs back', () => {
    expect(shouldDismiss(40, 0.05, height)).toBe(false);
    expect(shouldDismiss(height * DISMISS_FRACTION - 1, 0.1, height)).toBe(false);
  });

  it('a pull past a third of the sheet dismisses it, even when let go slowly', () => {
    expect(shouldDismiss(height * DISMISS_FRACTION + 1, 0, height)).toBe(true);
    expect(shouldDismiss(height, 0, height)).toBe(true);
  });

  it('a quick downward flick dismisses it from a short drag', () => {
    expect(shouldDismiss(MIN_FLICK_DISTANCE + 1, DISMISS_VELOCITY + 0.1, height)).toBe(true);
  });

  it('a twitch is not a flick: tiny movement never dismisses, however fast', () => {
    expect(shouldDismiss(MIN_FLICK_DISTANCE - 1, 3, height)).toBe(false);
    expect(shouldDismiss(0, 3, height)).toBe(false);
  });

  it('an upward pull never dismisses', () => {
    expect(shouldDismiss(-80, -2, height)).toBe(false);
    expect(shouldDismiss(-300, 5, height)).toBe(false);
  });
});

describe('dragOffset', () => {
  it('follows the finger 1:1 downwards', () => {
    expect(dragOffset(0)).toBe(0);
    expect(dragOffset(57)).toBe(57);
  });

  it('pulling UP meets rubber-band resistance and never passes the limit', () => {
    const up = dragOffset(-50);
    expect(up).toBeLessThan(0);
    expect(Math.abs(up)).toBeLessThan(50);
    expect(Math.abs(dragOffset(-5000))).toBeLessThan(PULL_UP_LIMIT);
    // monotonic: pulling further moves further, with diminishing returns
    expect(Math.abs(dragOffset(-100))).toBeGreaterThan(Math.abs(dragOffset(-50)));
  });
});

describe('scrimOpacityFor', () => {
  it('is full at rest and thins out as the sheet leaves, never fully clear', () => {
    expect(scrimOpacityFor(0, 400)).toBe(1);
    expect(scrimOpacityFor(200, 400)).toBeCloseTo(0.55, 5);
    expect(scrimOpacityFor(400, 400)).toBeCloseTo(0.1, 5);
    expect(scrimOpacityFor(900, 400)).toBeCloseTo(0.1, 5);
  });

  it('pulling up leaves the scrim alone and a zero-height sheet does not divide by zero', () => {
    expect(scrimOpacityFor(-30, 400)).toBe(1);
    expect(Number.isFinite(scrimOpacityFor(10, 0))).toBe(true);
  });
});

describe('releaseVelocity', () => {
  it('is the finger speed over the last ~100ms (px/ms, positive = down)', () => {
    const samples = [
      { t: 0, y: 100 },
      { t: 50, y: 110 }, // too old: outside the 100ms window below
      { t: 150, y: 140 },
      { t: 200, y: 190 },
    ];
    // window from t=100: (150 -> 200) = 50px in 50ms
    expect(releaseVelocity(samples, 200)).toBeCloseTo(1.0, 5);
  });

  it('a finger that stopped before letting go has no speed', () => {
    const samples = [
      { t: 0, y: 100 },
      { t: 40, y: 220 },
      { t: 400, y: 220 },
    ];
    expect(releaseVelocity(samples, 700)).toBe(0);
  });

  it('too little data is no speed (a plain tap)', () => {
    expect(releaseVelocity([], 10)).toBe(0);
    expect(releaseVelocity([{ t: 5, y: 5 }], 10)).toBe(0);
    expect(releaseVelocity([{ t: 5, y: 5 }, { t: 7, y: 90 }], 10)).toBe(0); // 2ms apart: noise
  });
});
