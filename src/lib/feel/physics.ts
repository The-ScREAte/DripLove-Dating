/**
 * The "feel" layer's motion math. Pure functions only (no DOM, no React) so every number here is unit tested.
 *
 * Units everywhere: distance px, time ms, velocity px/ms, angles degrees.
 *
 * Why this exists: a card that eases to a fixed place in a fixed time replays the same path whatever the hand did,
 * so it reads as an animation. A card that keeps the speed of the hand, tilts by where it was grabbed, and settles
 * with a little overshoot reads as an object. Tinder's author describes exactly this (raw finger tracking, tilt by
 * grab point, release velocity decides exit AND sets its duration), and Apple's "Designing Fluid Interfaces" says the
 * same: springs inherit the gesture's velocity, ease curves cannot.
 */

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------------------
// Springs
// ---------------------------------------------------------------------------

/** `response` = seconds for one undamped cycle (Apple's definition); `damping` = damping ratio (1 = no overshoot). */
export interface SpringSpec {
  response: number;
  damping: number;
}

/** A card returning to rest after a drag that did not commit. ~4% overshoot at rest velocity, more when thrown back. */
export const SPRING_SNAP: SpringSpec = { response: 0.36, damping: 0.72 };
/** Gentle settle that carries gesture momentum (Apple 0.8 damping for momentum, Material 3 default spatial spring). */
export const SPRING_SETTLE: SpringSpec = { response: 0.32, damping: 0.8 };
/** Celebratory pop (match heart, stamp lock): visibly bouncy. */
export const SPRING_POP: SpringSpec = { response: 0.42, damping: 0.55 };

export interface SpringState {
  /** position (same unit as `from`/`to`) */
  x: number;
  /** velocity in units per ms */
  v: number;
}

/**
 * Closed-form damped spring: where a mass released at `from` with `velocity` (units/ms) is, `tMs` after release,
 * on its way to `to`. Exact at any t, so it can be sampled in any order (deterministic, interruptible, testable).
 */
export function springAt(spec: SpringSpec, from: number, to: number, velocity: number, tMs: number): SpringState {
  const t = Math.max(0, tMs) / 1000;
  const w0 = (2 * Math.PI) / Math.max(0.05, spec.response);
  const z = Math.max(0.05, spec.damping);
  const d0 = from - to;
  const v0 = velocity * 1000; // units/s
  let rel: number;
  let vel: number;
  if (Math.abs(z - 1) < 1e-6) {
    // critically damped
    const c2 = v0 + w0 * d0;
    const e = Math.exp(-w0 * t);
    rel = (d0 + c2 * t) * e;
    vel = (c2 - w0 * (d0 + c2 * t)) * e;
  } else if (z < 1) {
    // underdamped: rings, then settles
    const wd = w0 * Math.sqrt(1 - z * z);
    const e = Math.exp(-z * w0 * t);
    const A = d0;
    const B = (v0 + z * w0 * d0) / wd;
    const cos = Math.cos(wd * t);
    const sin = Math.sin(wd * t);
    rel = e * (A * cos + B * sin);
    vel = e * (-z * w0 * (A * cos + B * sin) + (-A * wd * sin + B * wd * cos));
  } else {
    // overdamped: creeps in, never overshoots
    const s = Math.sqrt(z * z - 1);
    const r1 = w0 * (-z + s);
    const r2 = w0 * (-z - s);
    const c2 = (v0 - r1 * d0) / (r2 - r1);
    const c1 = d0 - c2;
    const e1 = Math.exp(r1 * t);
    const e2 = Math.exp(r2 * t);
    rel = c1 * e1 + c2 * e2;
    vel = c1 * r1 * e1 + c2 * r2 * e2;
  }
  return { x: to + rel, v: vel / 1000 };
}

/** First time (ms) after which the spring stays within `posEps` of `to` and slower than `velEps` (units/ms). */
export function springSettleMs(spec: SpringSpec, from: number, to: number, velocity: number, posEps = 0.4, velEps = 0.012, maxMs = 1600): number {
  const step = 8;
  let lastBusy = 0;
  for (let t = 0; t <= maxMs; t += step) {
    const s = springAt(spec, from, to, velocity, t);
    if (Math.abs(s.x - to) > posEps || Math.abs(s.v) > velEps) lastBusy = t;
  }
  return Math.min(maxMs, lastBusy + step);
}

// ---------------------------------------------------------------------------
// Tilt: where you grabbed the card decides which way it leans
// ---------------------------------------------------------------------------

export const TILT_PER_PX = 0.06; // degrees per px of horizontal travel (unchanged from the original card)
export const TILT_MAX = 26; // while dragging
export const TILT_EXIT_MAX = 40; // while thrown

/** Below this point on the card (0 = centre, 1 = bottom edge) the lean starts to fade. */
const LEAN_FULL_UNTIL = 0.3;
/** At the very bottom edge the card swings against the travel this much. */
const LEAN_AT_BOTTOM = -0.5;

/**
 * `grab` = where the finger landed on the card, -1 (top edge) .. +1 (bottom edge), 0 = centre.
 * Pull a card by its top or middle and it leans into the direction of travel (full strength, as before); the lower
 * you pull it the less it leans, and held by its very bottom edge it swings the other way - which is what a real card
 * does, and what makes it read as an object. The lean stays lively across the area a thumb normally lands on.
 * Without a grab point (keyboard, programmatic) it leans with the travel.
 */
export function grabFactor(grab?: number | null): number {
  if (grab === null || grab === undefined || !Number.isFinite(grab)) return 1;
  const g = clamp(grab, -1, 1);
  if (g <= LEAN_FULL_UNTIL) return 1;
  return clamp(1 + ((g - LEAN_FULL_UNTIL) / (1 - LEAN_FULL_UNTIL)) * (LEAN_AT_BOTTOM - 1), LEAN_AT_BOTTOM, 1);
}

export function tiltFor(dx: number, grab?: number | null, max = TILT_MAX): number {
  return clamp(dx * TILT_PER_PX * grabFactor(grab), -max, max);
}

// ---------------------------------------------------------------------------
// The throw: a committed card keeps the speed of the hand, then gravity takes it
// ---------------------------------------------------------------------------

/** The slowest a committed card leaves, so a slow deliberate drag still completes (px/ms). */
export const THROW_MIN_VX = 0.95;
export const THROW_MAX_VX = 3.0;
/** A card released slower than the minimum speeds up to it over this long, instead of kicking in from rest. */
export const THROW_RAMP_MS = 110;
/** The fall: px/ms^2. ~0.55 of a phone's height in 480 ms. */
export const THROW_GRAVITY = 0.0058;
export const THROW_VY_UP = -1.3;
export const THROW_VY_DOWN = 1.1;
export const THROW_MIN_MS = 240;
export const THROW_MAX_MS = 780;

export interface ThrowBox {
  /** centre of the card at rest, viewport px */
  cx: number;
  cy: number;
  w: number;
  h: number;
}

export interface ThrowInput {
  /** +1 right, -1 left */
  dir: 1 | -1;
  /** card translation at the moment of release */
  x0: number;
  y0: number;
  /** finger velocity at release, px/ms */
  vx: number;
  vy: number;
  grab?: number | null;
  vw: number;
  vh: number;
  box?: ThrowBox;
}

export interface ThrowPose {
  x: number;
  y: number;
  rot: number;
  scale: number;
}

export interface ThrowPath {
  /** ms until the card is fully off screen (clamped), derived from the throw itself */
  duration: number;
  at(tMs: number): ThrowPose;
}

/**
 * The path of a thrown card. Starts exactly where the finger left it, at exactly the finger's speed (no stall, no
 * kick), keeps its horizontal speed (never below THROW_MIN_VX), falls under gravity and leans with the law it was
 * dragged by. How long it takes to leave the screen is a RESULT of the throw: a hard flick is gone in a quarter of a
 * second, a gentle drag drips off the bottom.
 */
export function throwPath(i: ThrowInput): ThrowPath {
  const vx0 = clamp(i.dir * i.vx, 0, THROW_MAX_VX);
  const vT = Math.max(vx0, THROW_MIN_VX);
  const vy0 = clamp(i.vy, THROW_VY_UP, THROW_VY_DOWN);
  const R = THROW_RAMP_MS;
  const gx = (t: number) => (t <= R ? vx0 * t + ((vT - vx0) * t * t) / (2 * R) : vx0 * R + ((vT - vx0) * R) / 2 + vT * (t - R));
  const box: ThrowBox = i.box ?? { cx: i.vw / 2, cy: i.vh / 2, w: i.vw, h: i.vh * 0.9 };

  const at = (t: number): ThrowPose => {
    const tt = Math.max(0, t);
    const x = i.x0 + i.dir * gx(tt);
    const y = i.y0 + vy0 * tt + 0.5 * THROW_GRAVITY * tt * tt;
    return { x, y, rot: tiltFor(x, i.grab, TILT_EXIT_MAX), scale: 1 };
  };

  const offscreen = (t: number): boolean => {
    const p = at(t);
    const r = (Math.abs(p.rot) * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    const hx = 0.5 * (box.w * c + box.h * s);
    const hy = 0.5 * (box.w * s + box.h * c);
    const cx = box.cx + p.x;
    const cy = box.cy + p.y;
    return cx - hx >= i.vw || cx + hx <= 0 || cy - hy >= i.vh || cy + hy <= 0;
  };

  let gone = THROW_MAX_MS;
  for (let t = 0; t <= THROW_MAX_MS; t += 8) {
    if (offscreen(t)) {
      gone = t;
      break;
    }
  }
  const duration = clamp(gone + 24, THROW_MIN_MS, THROW_MAX_MS);

  return {
    duration,
    at: (t: number) => {
      const p = at(t);
      // a hair smaller as it falls away, so it recedes instead of just sliding
      return { ...p, scale: 1 - 0.04 * clamp(t / duration, 0, 1) };
    },
  };
}

export interface ThrowKeyframe {
  transform: string;
  offset: number;
}

/** Dense keyframes (one per ~frame) so the browser can run the throw on the compositor with `linear` easing. */
export function throwKeyframes(path: ThrowPath, stepMs = 16): ThrowKeyframe[] {
  const n = Math.max(2, Math.ceil(path.duration / stepMs));
  const out: ThrowKeyframe[] = [];
  for (let k = 0; k <= n; k++) {
    const t = Math.min(path.duration, (k * path.duration) / n);
    const p = path.at(t);
    out.push({
      transform: `translate3d(${round(p.x)}px, ${round(p.y)}px, 0) rotate(${round(p.rot)}deg) scale(${round(p.scale, 4)})`,
      offset: k / n,
    });
  }
  return out;
}

const round = (v: number, digits = 2): number => {
  const m = 10 ** digits;
  return Math.round(v * m) / m;
};

// ---------------------------------------------------------------------------
// Stamps and the commit point
// ---------------------------------------------------------------------------

/** No stamp until the finger has clearly moved: a tap that wiggles must not flash a decision. */
export const STAMP_DEAD_PX = 14;
/** The stamp must fall back below the commit distance by this much before it un-arms (no flicker at the line). */
export const ARM_HYSTERESIS_PX = 14;

/** 0 at the dead zone .. 1 at the distance where releasing commits. Stamps are driven by THIS, not by raw px. */
export function swipeProgress(dist: number, commitDist: number): number {
  const d = Math.abs(dist);
  const end = Math.max(commitDist, STAMP_DEAD_PX + 24);
  return clamp((d - STAMP_DEAD_PX) / (end - STAMP_DEAD_PX), 0, 1);
}

/** True once the finger is far enough that letting go would commit; sticky for ARM_HYSTERESIS_PX. */
export function isArmed(prev: boolean, dist: number, commitDist: number): boolean {
  const d = Math.abs(dist);
  return prev ? d >= commitDist - ARM_HYSTERESIS_PX : d >= commitDist;
}

// ---------------------------------------------------------------------------
// Rubber band: pulling past a limit gets harder, never a wall (Apple's scroll-edge curve)
// ---------------------------------------------------------------------------

/** Maps an unbounded pull `offset` to a resisted one that approaches (never reaches) `limit`. */
export function rubberBand(offset: number, limit: number, coefficient = 0.55): number {
  if (offset === 0 || limit <= 0) return 0;
  const sign = offset < 0 ? -1 : 1;
  const x = Math.abs(offset);
  return sign * (1 - 1 / ((x * coefficient) / limit + 1)) * limit;
}
