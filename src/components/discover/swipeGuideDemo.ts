/**
 * The swipe guide's demonstration, as a pure function of time (no DOM, no React) so every beat of it is unit tested.
 *
 * What it shows, per sweep: a hand lands on the card, presses, and DRAGS it toward one side. The stamp fills as the card
 * nears the commit line and locks bigger on the line (exactly what the real card does). The hand then eases back a
 * little - because on the real card, letting go PAST the line throws the card away, and the demo must never imply
 * otherwise - and lets go short of the line, and the card springs home on the same spring the real card uses
 * (SPRING_SNAP), starting at the speed the hand had. Then the same toward the other side, with a pause between.
 *
 * Everything is expressed against the commit distance (`commit`, px: where releasing a real swipe commits), so the
 * demo is the same gesture on every screen width.
 *
 * Units: px, ms, px/ms.
 */

import { ARM_HYSTERESIS_PX, SPRING_SNAP, clamp, springAt, springSettleMs } from '@/lib/feel/physics';

/** Where on the card the demo hand holds it, -1 (top edge) .. +1 (bottom edge). 0.3 is a thumb-height grab: full lean. */
export const DEMO_GRAB = 0.3;

/** The hand fades/rises in at the grab point, card at rest. */
export const HAND_IN_MS = 240;
/** The fingertip presses down (the touch dot sinks). */
export const PRESS_MS = 150;
/** The finger carries the card from rest to just past the commit line. */
export const DRAG_MS = 1000;
/** Held on the line, stamp locked. */
export const HOLD_MS = 300;
/** The hand eases back below the line, accelerating (so the card is moving inward when it is let go). */
export const PULL_MS = 200;
/** The fingertip leaves the card (during the first part of the spring-back). */
export const LIFT_MS = 170;
/** Stillness between sweeps. */
export const REST_MS = 650;
/** How far past the commit line the finger goes (the stamp locks on the way). */
export const PEAK_OF_LINE = 1.1;
/** Where the finger lets go: well short of the line, so the real card would spring back too. */
export const RELEASE_OF_LINE = 0.62;

export type DemoPhase = 'rest' | 'arrive' | 'press' | 'drag' | 'hold' | 'pull' | 'spring';

export interface DemoFrame {
  /** card translation: + toward the like side (right), - toward the pass side (left) */
  x: number;
  /** past the commit line: the stamp is locked bigger */
  armed: boolean;
  /** 0..1 how visible the hand is */
  hand: number;
  /** 0..1 how hard the fingertip presses */
  press: number;
  phase: DemoPhase;
}

export interface DemoSchedule {
  commit: number;
  /** furthest the card goes */
  peak: number;
  /** where the hand lets go, and how fast it is moving then (px/ms, negative = back toward rest) */
  release: number;
  releaseV: number;
  /** how long the spring-back takes to settle */
  settleMs: number;
  /** sweep-local start of each phase */
  at: { press: number; drag: number; hold: number; pull: number; spring: number; rest: number };
  sweepMs: number;
  /** two sweeps: like side, then pass side */
  loopMs: number;
}

const STILL: DemoFrame = { x: 0, armed: false, hand: 0, press: 0, phase: 'rest' };

const easeOut = (u: number) => 1 - (1 - u) ** 3;
/** Minimum-jerk curve: how a hand really moves (slow, fast, slow), zero speed AND zero acceleration at both ends. */
const minJerk = (u: number) => u * u * u * (10 - 15 * u + 6 * u * u);
const easeIn = (u: number) => u * u * u;

const cache = new Map<number, DemoSchedule>();

export function demoSchedule(commitPx: number): DemoSchedule {
  const commit = clamp(Math.round((Number.isFinite(commitPx) ? commitPx : 100) * 100) / 100, 40, 400);
  const hit = cache.get(commit);
  if (hit) return hit;
  const peak = commit * PEAK_OF_LINE;
  const release = commit * RELEASE_OF_LINE;
  // cubic ease-in over PULL_MS: speed at the end = 3 * distance / duration
  const releaseV = (3 * (release - peak)) / PULL_MS;
  const settleMs = Math.ceil(springSettleMs(SPRING_SNAP, release, 0, releaseV));
  const press = HAND_IN_MS;
  const drag = press + PRESS_MS;
  const hold = drag + DRAG_MS;
  const pull = hold + HOLD_MS;
  const spring = pull + PULL_MS;
  const rest = spring + settleMs;
  const sweepMs = rest + REST_MS;
  const s: DemoSchedule = { commit, peak, release, releaseV, settleMs, at: { press, drag, hold, pull, spring, rest }, sweepMs, loopMs: sweepMs * 2 };
  if (cache.size > 12) cache.clear();
  cache.set(commit, s);
  return s;
}

/**
 * The demo at `tMs` after the loop started (loops forever). Negative / NaN time = before it starts: a still frame.
 * `commitPx` is the real commit distance (minSwipeDistance), so the line the stamp locks on is the line a finger must cross.
 */
export function demoFrameAt(tMs: number, commitPx: number): DemoFrame {
  if (!(tMs >= 0)) return STILL;
  const s = demoSchedule(commitPx);
  const t = tMs % s.loopMs;
  const second = t >= s.sweepMs;
  const side = second ? -1 : 1;
  const local = second ? t - s.sweepMs : t;
  const { at, commit } = s;

  let mag = 0;
  let armed = false;
  let hand = 1;
  let press = 1;
  let phase: DemoPhase;

  if (local < at.press) {
    phase = 'arrive';
    hand = easeOut(local / HAND_IN_MS);
    press = 0;
  } else if (local < at.drag) {
    phase = 'press';
    press = easeOut((local - at.press) / PRESS_MS);
  } else if (local < at.hold) {
    phase = 'drag';
    mag = s.peak * minJerk((local - at.drag) / DRAG_MS);
    armed = mag >= commit;
  } else if (local < at.pull) {
    phase = 'hold';
    mag = s.peak;
    armed = true;
  } else if (local < at.spring) {
    phase = 'pull';
    mag = s.peak + (s.release - s.peak) * easeIn((local - at.pull) / PULL_MS);
    armed = mag >= commit - ARM_HYSTERESIS_PX;
  } else if (local < at.rest) {
    phase = 'spring';
    const sp = local - at.spring;
    mag = springAt(SPRING_SNAP, s.release, 0, s.releaseV, sp).x;
    const lift = easeOut(clamp(sp / LIFT_MS, 0, 1));
    hand = 1 - lift;
    press = 1 - lift;
  } else {
    phase = 'rest';
    hand = 0;
    press = 0;
  }

  // +0 so a still card is never -0
  return { x: mag === 0 ? 0 : side * mag, armed, hand, press, phase };
}

// ---------------------------------------------------------------------------
// Hand-over to a finger, and closing after a throw
// ---------------------------------------------------------------------------

/** A card caught while the demo has it near / past the line is eased back to this far short of the line first. */
export const CATCH_MARGIN_PX = 10;

/**
 * Where the card is when a finger catches it: the demo's own pose, except that it never starts ON or past the commit
 * line - the engine would arm it (a haptic nobody caused) and a plain tap would throw the card away.
 */
export function catchPose(x: number, commit: number): number {
  const limit = Math.max(0, commit - CATCH_MARGIN_PX);
  return clamp(x, -limit, limit);
}

/** After a throw the guide stays up at least this long (the confirmation needs ~0.4 s to be read)... */
export const DISMISS_MIN_MS = 700;
/** ...and always until the thrown card has left, plus this much, so the engine has removed its copy first. */
export const DISMISS_AFTER_THROW_MS = 90;

/** How long after the throw starts the guide closes, given how long the throw itself takes (0 = no throw, e.g. reduced motion). */
export function dismissAfterMs(throwMs: number): number {
  return Math.max(DISMISS_MIN_MS, (Number.isFinite(throwMs) ? Math.max(0, throwMs) : 0) + DISMISS_AFTER_THROW_MS);
}

