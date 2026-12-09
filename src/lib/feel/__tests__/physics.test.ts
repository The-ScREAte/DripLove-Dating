import { describe, it, expect } from 'vitest';
import {
  springAt,
  springSettleMs,
  SPRING_SNAP,
  SPRING_SETTLE,
  SPRING_POP,
  grabFactor,
  tiltFor,
  TILT_MAX,
  TILT_EXIT_MAX,
  throwPath,
  throwKeyframes,
  THROW_MIN_VX,
  THROW_MIN_MS,
  THROW_MAX_MS,
  THROW_GRAVITY,
  THROW_VY_UP,
  swipeProgress,
  isArmed,
  STAMP_DEAD_PX,
  rubberBand,
  clamp,
} from '../physics';

const base = { vw: 390, vh: 844 };

describe('springAt', () => {
  it('starts at `from` with the velocity it was given', () => {
    const s = springAt(SPRING_SNAP, 80, 0, -0.7, 0);
    expect(s.x).toBeCloseTo(80, 6);
    expect(s.v).toBeCloseTo(-0.7, 6);
  });

  it('continues the hand: position changes at the release velocity (no stall, no kick)', () => {
    for (const spec of [SPRING_SNAP, SPRING_SETTLE, SPRING_POP, { response: 0.4, damping: 1 }, { response: 0.4, damping: 1.7 }]) {
      const v0 = 1.2;
      const dt = 0.5; // ms
      const s = springAt(spec, 10, 200, v0, dt);
      expect((s.x - 10) / dt).toBeCloseTo(v0, 1);
    }
  });

  it('reports a velocity consistent with how the position actually changes', () => {
    for (const spec of [SPRING_SNAP, { response: 0.4, damping: 1 }, { response: 0.4, damping: 1.7 }]) {
      const t = 140;
      const a = springAt(spec, 100, 0, -0.3, t - 0.5);
      const b = springAt(spec, 100, 0, -0.3, t + 0.5);
      const mid = springAt(spec, 100, 0, -0.3, t);
      expect(mid.v).toBeCloseTo(b.x - a.x, 3);
    }
  });

  it('settles on the target', () => {
    for (const spec of [SPRING_SNAP, SPRING_SETTLE, SPRING_POP]) {
      const s = springAt(spec, 300, 20, 2, 3000);
      expect(s.x).toBeCloseTo(20, 2);
      expect(Math.abs(s.v)).toBeLessThan(1e-3);
    }
  });

  it('overshoots a little when under-damped and moving toward the target', () => {
    let min = Infinity;
    for (let t = 0; t <= 800; t += 4) min = Math.min(min, springAt(SPRING_SNAP, 100, 0, -1.5, t).x);
    expect(min).toBeLessThan(-1); // went past rest...
    expect(min).toBeGreaterThan(-60); // ...but not wildly
  });

  it('keeps the snap-back overshoot small from rest (a settle, not a wobble)', () => {
    let min = Infinity;
    for (let t = 0; t <= 1000; t += 4) min = Math.min(min, springAt(SPRING_SNAP, 100, 0, 0, t).x);
    expect(min).toBeLessThan(0);
    expect(min).toBeGreaterThan(-8); // under 8% of the 100px pull
  });

  it('never overshoots when critically or over-damped from rest', () => {
    for (const damping of [1, 1.4, 2.5]) {
      for (let t = 0; t <= 1500; t += 8) {
        expect(springAt({ response: 0.4, damping }, 100, 0, 0, t).x).toBeGreaterThanOrEqual(-1e-6);
      }
    }
  });

  it('settles fast enough to feel instant', () => {
    expect(springSettleMs(SPRING_SNAP, 140, 0, 0)).toBeLessThan(1100);
    expect(springSettleMs(SPRING_SETTLE, 140, 0, 0)).toBeLessThan(900);
  });
});

describe('tilt follows the grab point', () => {
  it('leans with the travel when there is no grab point (keyboard / programmatic)', () => {
    expect(grabFactor(undefined)).toBe(1);
    expect(grabFactor(null)).toBe(1);
    expect(tiltFor(100)).toBeCloseTo(6, 6);
    expect(tiltFor(-100)).toBeCloseTo(-6, 6);
  });

  it('pulled by the top it leans into the travel; pulled by the bottom edge it swings the other way', () => {
    expect(tiltFor(120, -0.8)).toBeGreaterThan(0);
    expect(tiltFor(120, 0.95)).toBeLessThan(0);
    expect(tiltFor(-120, -0.8)).toBeLessThan(0);
    expect(tiltFor(-120, 0.95)).toBeGreaterThan(0);
  });

  it('keeps the full lean from the top through the middle, fades below, reverses only near the bottom edge', () => {
    expect(grabFactor(-1)).toBe(1);
    expect(grabFactor(0)).toBe(1);
    expect(grabFactor(0.3)).toBe(1);
    // where a thumb normally lands (about 55-75% down the card) the card still leans noticeably
    expect(grabFactor(0.5)).toBeGreaterThan(0.5);
    expect(grabFactor(0.65)).toBeGreaterThan(0.2);
    expect(grabFactor(0.9)).toBeLessThan(0);
    expect(grabFactor(1)).toBeCloseTo(-0.5, 6);
    // monotonic: lower on the card never leans MORE
    let prev = Infinity;
    for (let g = -1; g <= 1.0001; g += 0.05) {
      const f = grabFactor(g);
      expect(f).toBeLessThanOrEqual(prev + 1e-9);
      prev = f;
    }
  });

  it('is capped, with a higher cap once thrown', () => {
    expect(tiltFor(5000)).toBe(TILT_MAX);
    expect(tiltFor(-5000)).toBe(-TILT_MAX);
    expect(tiltFor(5000, null, TILT_EXIT_MAX)).toBe(TILT_EXIT_MAX);
  });
});

describe('throwPath: the card keeps the speed of the hand', () => {
  const right = (over: object = {}) => throwPath({ dir: 1, x0: 120, y0: 18, vx: 1.8, vy: 0.1, grab: null, ...base, ...over });

  it('starts exactly where the finger left it', () => {
    const p = right().at(0);
    expect(p.x).toBeCloseTo(120, 6);
    expect(p.y).toBeCloseTo(18, 6);
    expect(p.rot).toBeCloseTo(tiltFor(120, null, TILT_EXIT_MAX), 6);
  });

  it('leaves at the release speed - no stall, no kick (velocity continuity)', () => {
    const p = right({ vx: 1.8 });
    const dt = 1;
    expect((p.at(dt).x - p.at(0).x) / dt).toBeCloseTo(1.8, 1);
  });

  it('a slow release speeds up to the minimum instead of kicking in from rest', () => {
    const p = throwPath({ dir: 1, x0: 130, y0: 0, vx: 0.15, vy: 0, grab: null, ...base });
    const first = (p.at(1).x - p.at(0).x) / 1;
    expect(first).toBeCloseTo(0.15, 1);
    const late = (p.at(260).x - p.at(200).x) / 60;
    expect(late).toBeCloseTo(THROW_MIN_VX, 1);
  });

  it('a hard flick leaves sooner than a gentle drag', () => {
    const flick = throwPath({ dir: 1, x0: 90, y0: 0, vx: 2.6, vy: 0, grab: null, ...base });
    const gentle = throwPath({ dir: 1, x0: 130, y0: 0, vx: 0.2, vy: 0, grab: null, ...base });
    expect(flick.duration).toBeLessThan(gentle.duration);
  });

  it('always finishes within sane bounds', () => {
    for (const vx of [0, 0.3, 0.95, 1.8, 3, 9]) {
      for (const dir of [1, -1] as const) {
        const d = throwPath({ dir, x0: dir * 120, y0: 0, vx: dir * vx, vy: 0, grab: 0, ...base }).duration;
        expect(d).toBeGreaterThanOrEqual(THROW_MIN_MS);
        expect(d).toBeLessThanOrEqual(THROW_MAX_MS);
      }
    }
  });

  it('is off screen by the end (sideways, or dropped below)', () => {
    for (const vx of [0.2, 1, 2.5]) {
      const p = throwPath({ dir: 1, x0: 125, y0: 10, vx, vy: 0, grab: 0.2, ...base });
      const end = p.at(p.duration);
      const centre = { x: base.vw / 2 + end.x, y: base.vh / 2 + end.y };
      expect(centre.x > base.vw || centre.y > base.vh).toBe(true);
    }
  });

  it('mirrors for a left throw', () => {
    const r = throwPath({ dir: 1, x0: 125, y0: 5, vx: 1.4, vy: 0.2, grab: null, ...base });
    const l = throwPath({ dir: -1, x0: -125, y0: 5, vx: -1.4, vy: 0.2, grab: null, ...base });
    expect(l.duration).toBe(r.duration);
    const a = r.at(200);
    const b = l.at(200);
    expect(b.x).toBeCloseTo(-a.x, 6);
    expect(b.y).toBeCloseTo(a.y, 6);
    expect(b.rot).toBeCloseTo(-a.rot, 6);
  });

  it('ignores speed against the throw (a flick the wrong way does not slow it)', () => {
    const p = throwPath({ dir: 1, x0: 130, y0: 0, vx: -2, vy: 0, grab: null, ...base });
    expect(p.at(5).x).toBeGreaterThanOrEqual(p.at(0).x);
  });

  it('falls under gravity, and an upward flick is limited then pulled back down', () => {
    const p = throwPath({ dir: 1, x0: 120, y0: 0, vx: 1.2, vy: -9, grab: null, ...base });
    const y100 = p.at(100).y;
    expect(y100).toBeCloseTo(THROW_VY_UP * 100 + 0.5 * THROW_GRAVITY * 100 * 100, 4);
    expect(p.at(p.duration).y).toBeGreaterThan(y100);
  });

  it('the grab point decides which way it spins while thrown', () => {
    const top = throwPath({ dir: 1, x0: 120, y0: 0, vx: 1.5, vy: 0, grab: -0.8, ...base });
    const bottom = throwPath({ dir: 1, x0: 120, y0: 0, vx: 1.5, vy: 0, grab: 0.95, ...base });
    expect(top.at(top.duration).rot).toBeGreaterThan(0);
    expect(bottom.at(bottom.duration).rot).toBeLessThan(0);
  });

  it('recedes slightly as it falls away', () => {
    const p = right();
    expect(p.at(0).scale).toBe(1);
    expect(p.at(p.duration).scale).toBeCloseTo(0.96, 6);
  });
});

describe('throwKeyframes', () => {
  it('spans offset 0..1 with a frame-sized step', () => {
    const p = throwPath({ dir: 1, x0: 120, y0: 0, vx: 1.5, vy: 0, grab: null, ...base });
    const k = throwKeyframes(p, 16);
    expect(k[0].offset).toBe(0);
    expect(k[k.length - 1].offset).toBe(1);
    expect(k.length).toBeGreaterThanOrEqual(Math.floor(p.duration / 16));
    expect(k.length).toBeLessThanOrEqual(Math.ceil(p.duration / 16) + 2);
    for (let i = 1; i < k.length; i++) expect(k[i].offset).toBeGreaterThan(k[i - 1].offset);
  });

  it('uses one transform function list throughout so the browser can interpolate it', () => {
    const k = throwKeyframes(throwPath({ dir: -1, x0: -120, y0: 4, vx: -1.2, vy: 0, grab: null, ...base }));
    for (const f of k) expect(f.transform).toMatch(/^translate3d\(-?[\d.]+px, -?[\d.]+px, 0\) rotate\(-?[\d.]+deg\) scale\([\d.]+\)$/);
    expect(k[0].transform).toContain('translate3d(-120px, 4px, 0)');
  });
});

describe('stamp progress and the commit point', () => {
  it('shows nothing inside the dead zone, everything at the commit distance', () => {
    expect(swipeProgress(0, 117)).toBe(0);
    expect(swipeProgress(STAMP_DEAD_PX, 117)).toBe(0);
    expect(swipeProgress(117, 117)).toBe(1);
    expect(swipeProgress(400, 117)).toBe(1);
  });

  it('grows steadily in between, either direction', () => {
    const a = swipeProgress(40, 117);
    const b = swipeProgress(80, 117);
    expect(b).toBeGreaterThan(a);
    expect(a).toBeGreaterThan(0);
    expect(swipeProgress(-80, 117)).toBe(b);
  });

  it('arms at the commit line and holds a little below it (no flicker)', () => {
    expect(isArmed(false, 116, 117)).toBe(false); // not yet
    expect(isArmed(false, 117, 117)).toBe(true); // crossed
    expect(isArmed(true, 110, 117)).toBe(true); // slipped back a little: still armed
    expect(isArmed(true, 103, 117)).toBe(true); // right at the hysteresis edge
    expect(isArmed(true, 102, 117)).toBe(false); // clearly backed off: un-armed
    expect(isArmed(false, 110, 117)).toBe(false); // and it needs the full distance to arm again
  });
});

describe('rubberBand', () => {
  it('is zero at zero, symmetric, increasing and never reaches the limit', () => {
    expect(rubberBand(0, 100)).toBe(0);
    expect(rubberBand(-50, 100)).toBeCloseTo(-rubberBand(50, 100), 9);
    let prev = 0;
    for (const x of [10, 50, 100, 300, 2000, 1e6]) {
      const y = rubberBand(x, 100);
      expect(y).toBeGreaterThan(prev);
      expect(y).toBeLessThan(100);
      prev = y;
    }
  });

  it('follows the finger closely at first, then resists', () => {
    expect(rubberBand(1, 100)).toBeCloseTo(0.55, 1);
    expect(rubberBand(300, 100) / 300).toBeLessThan(0.3);
  });
});

describe('clamp', () => {
  it('bounds a value', () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-5, 0, 3)).toBe(0);
    expect(clamp(2, 0, 3)).toBe(2);
  });
});
