import { describe, expect, it } from 'vitest';
import { ARM_HYSTERESIS_PX } from '@/lib/feel/physics';
import {
  CATCH_MARGIN_PX,
  DEMO_GRAB,
  DISMISS_AFTER_THROW_MS,
  DISMISS_MIN_MS,
  DRAG_MS,
  HAND_IN_MS,
  HOLD_MS,
  LIFT_MS,
  PEAK_OF_LINE,
  PRESS_MS,
  PULL_MS,
  RELEASE_OF_LINE,
  REST_MS,
  catchPose,
  demoFrameAt,
  demoSchedule,
  dismissAfterMs,
  type DemoFrame,
} from '../swipeGuideDemo';
import { decideSwipe, minSwipeDistance } from '../useCardSwipe';

const COMMITS = [100, 117, 140]; // 320px / 390px / wide screens (see minSwipeDistance)

/** Every frame of one full loop, 2 ms apart. */
function loop(commit: number, stepMs = 2): Array<{ t: number; f: DemoFrame }> {
  const s = demoSchedule(commit);
  const out: Array<{ t: number; f: DemoFrame }> = [];
  for (let t = 0; t < s.loopMs; t += stepMs) out.push({ t, f: demoFrameAt(t, commit) });
  return out;
}

describe('demo schedule', () => {
  it('uses the same commit line as a real swipe (the demo is that gesture on every screen)', () => {
    expect(demoSchedule(minSwipeDistance(390, 'touch')).commit).toBeCloseTo(117);
    expect(demoSchedule(minSwipeDistance(320, 'touch')).commit).toBe(100);
  });

  it('is gentle: a loop of two sweeps between 4 and 9 seconds', () => {
    for (const c of COMMITS) {
      const s = demoSchedule(c);
      expect(s.loopMs).toBeGreaterThan(4000);
      expect(s.loopMs).toBeLessThan(9000);
      expect(s.loopMs).toBe(s.sweepMs * 2);
    }
  });

  it('phases follow each other in order and add up', () => {
    const s = demoSchedule(117);
    expect(s.at.press).toBe(HAND_IN_MS);
    expect(s.at.drag).toBe(HAND_IN_MS + PRESS_MS);
    expect(s.at.hold).toBe(HAND_IN_MS + PRESS_MS + DRAG_MS);
    expect(s.at.pull).toBe(s.at.hold + HOLD_MS);
    expect(s.at.spring).toBe(s.at.pull + PULL_MS);
    expect(s.at.rest).toBe(s.at.spring + s.settleMs);
    expect(s.sweepMs).toBe(s.at.rest + REST_MS);
  });

  it('is safe for nonsense input', () => {
    expect(demoSchedule(NaN).commit).toBe(100);
    expect(demoSchedule(-5).commit).toBe(40);
    expect(demoSchedule(1e9).commit).toBe(400);
    expect(demoFrameAt(NaN, 117).x).toBe(0);
  });
});

describe('demo frames', () => {
  it('is still before it starts (negative time)', () => {
    const f = demoFrameAt(-500, 117);
    expect(f).toMatchObject({ x: 0, armed: false, hand: 0, press: 0, phase: 'rest' });
  });

  it('starts every sweep at rest with no hand, and ends every sweep at rest with no hand', () => {
    for (const c of COMMITS) {
      const s = demoSchedule(c);
      for (const t0 of [0, s.sweepMs]) {
        expect(demoFrameAt(t0, c)).toMatchObject({ x: 0, hand: 0, press: 0, armed: false });
        const end = demoFrameAt(t0 + s.sweepMs - 1, c);
        expect(end).toMatchObject({ x: 0, hand: 0, press: 0, armed: false, phase: 'rest' });
      }
    }
  });

  it('repeats exactly every loop', () => {
    for (const c of COMMITS) {
      const s = demoSchedule(c);
      for (const t of [0, 123, 987, 1500, 2500, 3999, 5001, s.sweepMs + 777]) {
        expect(demoFrameAt(t + s.loopMs, c)).toEqual(demoFrameAt(t, c));
        expect(demoFrameAt(t + 3 * s.loopMs, c)).toEqual(demoFrameAt(t, c));
      }
    }
  });

  it('shows the like side first (card goes right), then the pass side as an exact mirror', () => {
    for (const c of COMMITS) {
      const s = demoSchedule(c);
      const first = loop(c).filter(({ t }) => t < s.sweepMs);
      expect(Math.max(...first.map(({ f }) => f.x))).toBeGreaterThan(c);
      expect(Math.min(...first.map(({ f }) => f.x))).toBeGreaterThan(-0.1 * s.peak); // only the small spring overshoot
      for (let t = 0; t < s.sweepMs; t += 7) {
        const a = demoFrameAt(t, c);
        const b = demoFrameAt(t + s.sweepMs, c);
        expect(b.x).toBeCloseTo(-a.x, 9);
        expect(b.armed).toBe(a.armed);
        expect(b.hand).toBe(a.hand);
        expect(b.press).toBe(a.press);
        expect(b.phase).toBe(a.phase);
      }
    }
  });

  it('drags to just past the line, never further (it is a demonstration, not a throw)', () => {
    for (const c of COMMITS) {
      const s = demoSchedule(c);
      const peak = Math.max(...loop(c).map(({ f }) => Math.abs(f.x)));
      expect(peak).toBeCloseTo(c * PEAK_OF_LINE, 1);
      expect(peak).toBeGreaterThan(c);
      expect(peak).toBeLessThan(c * 1.2);
      expect(s.peak).toBeCloseTo(c * PEAK_OF_LINE, 6);
    }
  });

  it('the stamp locks exactly where a real finger would arm it, stays locked through the hold, and unlocks on the way back', () => {
    for (const c of COMMITS) {
      const s = demoSchedule(c);
      const sweep = loop(c, 1).filter(({ t }) => t < s.sweepMs);
      const armedAt = sweep.filter(({ f }) => f.armed).map(({ t }) => t);
      // one contiguous locked stretch
      expect(armedAt.length).toBeGreaterThan(0);
      expect(armedAt[armedAt.length - 1] - armedAt[0] + 1).toBe(armedAt.length);
      // it locks when the card reaches the line (not before)...
      const first = sweep.find(({ f }) => f.armed)!;
      expect(Math.abs(first.f.x)).toBeGreaterThanOrEqual(c - 1e-6);
      expect(Math.abs(sweep[first.t - 1].f.x)).toBeLessThan(c);
      // ...holds through the whole hold...
      for (const { t, f } of sweep) if (t >= s.at.hold && t < s.at.pull) expect(f.armed).toBe(true);
      // ...and lets go with the same hysteresis as the real card
      const last = sweep[armedAt[armedAt.length - 1]];
      expect(Math.abs(last.f.x)).toBeGreaterThanOrEqual(c - ARM_HYSTERESIS_PX - 1e-6);
      expect(Math.abs(sweep[last.t + 1].f.x)).toBeLessThan(c - ARM_HYSTERESIS_PX);
    }
  });

  it('only ever lets go SHORT of the line, so the real card would spring back too (the demo never teaches a lie)', () => {
    for (const c of COMMITS) {
      const s = demoSchedule(c);
      const atRelease = demoFrameAt(s.at.spring, c);
      expect(Math.abs(atRelease.x)).toBeCloseTo(c * RELEASE_OF_LINE, 6);
      expect(Math.abs(atRelease.x)).toBeLessThan(c - ARM_HYSTERESIS_PX);
      expect(atRelease.armed).toBe(false);
      // nothing after the release ever comes back past the unlock point
      for (let t = s.at.spring; t < s.sweepMs; t += 3) expect(demoFrameAt(t, c).armed).toBe(false);
    }
  });

  it('keeps the hand\'s speed through the release: no stall, no kick (continuity of position and velocity)', () => {
    for (const c of COMMITS) {
      const s = demoSchedule(c);
      const r = s.at.spring;
      const before = (demoFrameAt(r, c).x - demoFrameAt(r - 1, c).x) / 1;
      const after = (demoFrameAt(r + 1, c).x - demoFrameAt(r, c).x) / 1;
      expect(before).toBeLessThan(0); // moving back toward rest as it is let go
      expect(Math.abs(after - before)).toBeLessThan(0.03);
      expect(Math.abs(after - s.releaseV)).toBeLessThan(0.03);
    }
  });

  it('never jumps: no frame moves the card further than a hand could in one millisecond', () => {
    for (const c of COMMITS) {
      const fs = loop(c, 1).map(({ f }) => f.x);
      let worst = 0;
      for (let i = 1; i < fs.length; i++) worst = Math.max(worst, Math.abs(fs[i] - fs[i - 1]));
      expect(worst).toBeLessThan(1.2); // px per ms (the fastest moment is the release, ~0.8-0.95)
    }
  });

  it('springs home with a small overshoot (a spring, not an ease) and settles exactly at rest before the next sweep', () => {
    for (const c of COMMITS) {
      const s = demoSchedule(c);
      let over = 0;
      for (let t = s.at.spring; t < s.at.rest; t++) over = Math.min(over, demoFrameAt(t, c).x);
      expect(over).toBeLessThan(-1); // visibly crosses rest...
      expect(over).toBeGreaterThan(-0.12 * s.release); // ...but only a little
      for (let t = s.at.rest; t < s.sweepMs; t += 5) expect(demoFrameAt(t, c).x).toBe(0);
      expect(Math.abs(demoFrameAt(s.at.rest - 1, c).x)).toBeLessThan(0.6); // no pop when it stops
    }
  });

  it('the hand is only there while the gesture is: in, pressing, dragging, then lifting off as the card is let go', () => {
    for (const c of COMMITS) {
      const s = demoSchedule(c);
      const mid = (a: number, b: number) => demoFrameAt((a + b) / 2, c);
      expect(mid(0, s.at.press).hand).toBeGreaterThan(0);
      expect(mid(0, s.at.press).hand).toBeLessThan(1);
      expect(mid(0, s.at.press).press).toBe(0);
      expect(mid(s.at.press, s.at.drag).press).toBeGreaterThan(0);
      for (const [a, b] of [[s.at.drag, s.at.hold], [s.at.hold, s.at.pull], [s.at.pull, s.at.spring - 1]]) {
        expect(mid(a, b).hand).toBe(1);
        expect(mid(a, b).press).toBe(1);
      }
      expect(demoFrameAt(s.at.spring + LIFT_MS, c)).toMatchObject({ hand: 0, press: 0 });
      expect(demoFrameAt(s.at.spring + LIFT_MS / 2, c).hand).toBeGreaterThan(0);
      for (const { f } of loop(c, 5)) {
        expect(f.hand).toBeGreaterThanOrEqual(0);
        expect(f.hand).toBeLessThanOrEqual(1);
        expect(f.press).toBeGreaterThanOrEqual(0);
        expect(f.press).toBeLessThanOrEqual(1);
      }
    }
  });

  it('the card does not move until the finger is down (hand arrives, presses, THEN drags)', () => {
    const c = 117;
    const s = demoSchedule(c);
    for (let t = 0; t <= s.at.drag; t += 5) expect(demoFrameAt(t, c).x).toBe(0);
    expect(Math.abs(demoFrameAt(s.at.drag + 100, c).x)).toBeGreaterThan(0);
  });

  it('scales with the screen: a longer commit distance is a proportionally longer drag', () => {
    const a = Math.max(...loop(100).map(({ f }) => f.x));
    const b = Math.max(...loop(140).map(({ f }) => f.x));
    expect(b / a).toBeCloseTo(1.4, 2);
  });

  it('grabs the card at thumb height, where the real card leans fully with the travel', () => {
    expect(DEMO_GRAB).toBeGreaterThan(0);
    expect(DEMO_GRAB).toBeLessThanOrEqual(0.3); // grabFactor is 1 up to 0.3
  });
});

describe('catching the demo card with a finger', () => {
  it('keeps the demo pose while it is clearly short of the line', () => {
    expect(catchPose(0, 117)).toBe(0);
    expect(catchPose(64, 117)).toBe(64);
    expect(catchPose(-80, 117)).toBe(-80);
  });

  it('never starts a caught card on or past the line (either side)', () => {
    for (const c of COMMITS) {
      expect(catchPose(c * 1.1, c)).toBe(c - CATCH_MARGIN_PX);
      expect(catchPose(-c * 1.1, c)).toBe(-(c - CATCH_MARGIN_PX));
      expect(catchPose(c, c)).toBeLessThan(c);
    }
  });

  it('so a plain tap on the caught card is never read as a swipe (the real engine decides it is not)', () => {
    for (const c of COMMITS) {
      const width = c === 100 ? 320 : c === 117 ? 390 : 1280;
      for (const x of [c * 1.1, -c * 1.1, c, 0.5 * c]) {
        expect(decideSwipe({ deltaX: catchPose(x, c), vx: 0, viewportWidth: width, source: 'touch' })).toBeNull();
      }
    }
  });

  it('every pose the demo itself can reach is handled (the demo peaks past the line, the catch does not)', () => {
    for (const c of COMMITS) {
      for (const { f } of loop(c, 25)) expect(Math.abs(catchPose(f.x, c))).toBeLessThan(c);
    }
  });
});

describe('closing after a throw', () => {
  it('waits for the confirmation even when the throw is quick, and for the throw even when it is slow', () => {
    expect(dismissAfterMs(0)).toBe(DISMISS_MIN_MS);
    expect(dismissAfterMs(240)).toBe(DISMISS_MIN_MS);
    expect(dismissAfterMs(780)).toBe(780 + DISMISS_AFTER_THROW_MS);
  });

  it('is never before the thrown card has left, and is monotonic', () => {
    let prev = 0;
    for (let t = 0; t <= 1200; t += 20) {
      const d = dismissAfterMs(t);
      expect(d).toBeGreaterThanOrEqual(t + DISMISS_AFTER_THROW_MS);
      expect(d).toBeGreaterThanOrEqual(prev);
      prev = d;
    }
  });

  it('is safe for nonsense', () => {
    expect(dismissAfterMs(NaN)).toBe(DISMISS_MIN_MS);
    expect(dismissAfterMs(-5)).toBe(DISMISS_MIN_MS);
  });
});

