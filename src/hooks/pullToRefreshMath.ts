/**
 * The pull-to-refresh's numbers as pure functions (the hook only moves pixels with them), so they are unit tested.
 * Units: distance px, time ms, velocity px/ms.
 *
 * "Pull" is how far the indicator has travelled down from its hidden resting place; "finger" is how far the finger
 * has travelled. The indicator moves the instant the finger does and follows it with a little weight; past the trigger
 * distance the pull resists like Apple's scroll edge, so over-pulling feels like stretching something rather than
 * dragging it.
 *
 * A refresh has to be MEANT. Scrolling a long list back to the top is a fast flick, so a refresh needs a pull that is
 * vertical, starts from a list that has come to rest at the very top, travels a real distance, and takes a moment to
 * get to the trigger line (see isDeliberatePull) - a flick can never reach it.
 */

import { clamp, rubberBand } from '@/lib/feel/physics';

/** Letting go with the indicator at least this far down refreshes. */
export const PULL_TRIGGER = 72;
/** Where the indicator rests while it is refreshing. */
export const PULL_HOLD = 56;
/** Below the trigger the indicator follows the finger at this fraction: the page has weight, it is not glued to the finger. */
export const PULL_FOLLOW = 0.65;
/** The finger travel at which the indicator reaches the trigger distance. */
export const FINGER_TRIGGER = PULL_TRIGGER / PULL_FOLLOW;
/** The most the indicator can be stretched beyond the trigger distance (it approaches this, never reaches it). */
export const PULL_OVER_LIMIT = 48;
/** The rubber band's stiffness (Apple's scroll-edge coefficient). */
export const PULL_RESIST = 0.55;
/** A touch must travel this far before it is decided to be a vertical pull or something else. The pull starts from 0 there. */
export const PULL_INTENT_PX = 12;
/** The drag must be this much more vertical than sideways to count as a pull (a thumb's diagonal wobble is not one). */
export const PULL_AXIS_RATIO = 1.5;
/**
 * A pull must take at least this long (ms) to get from where it began to the trigger line. A scroll flick crosses the
 * line in a few frames (~30-60 ms); even a quick deliberate pull takes several times that.
 */
export const PULL_MIN_MS = 180;
/** A list that scrolled less than this long ago (ms) is still coasting or just landed: touching it is not a pull. */
export const PULL_SETTLE_MS = 160;
/** A finger moving slower than this (px/ms) drags the page 1:1 (a deliberate pull is ~0.2-0.8 px/ms; a flick is 2+). */
export const PULL_FREE_SPEED = 0.9;
/** How quickly the page stops following a finger that is moving faster than PULL_FREE_SPEED (a whipped page barely moves). */
export const PULL_DRAG = 2.2;
/**
 * Once a refresh starts, the hopping logo stays at least this long (ms), however fast the data arrives. 3 seconds of
 * hopping, plus a margin for the render between letting go and the first hop, so it is never shorter than 3 s on screen.
 */
export const PULL_MIN_HOLD_MS = 3300;
/** ...and is let go of after this long even if the data has not arrived (a dead connection must not trap the page). */
export const PULL_MAX_HOLD_MS = 15000;

/** Finger travel -> where the indicator is. Follows closely to the trigger distance, then resists. */
export function pullFor(finger: number): number {
  if (!(finger > 0)) return 0;
  if (finger <= FINGER_TRIGGER) return finger * PULL_FOLLOW;
  return PULL_TRIGGER + rubberBand(finger - FINGER_TRIGGER, PULL_OVER_LIMIT, PULL_RESIST);
}

/** The inverse of pullFor: the finger travel that puts the indicator at `pull`. Lets a new touch grab it mid-flight. */
export function fingerFor(pull: number): number {
  if (!(pull > 0)) return 0;
  if (pull <= PULL_TRIGGER) return pull / PULL_FOLLOW;
  const over = Math.min(pull - PULL_TRIGGER, PULL_OVER_LIMIT * 0.999);
  return FINGER_TRIGGER + (PULL_OVER_LIMIT * over) / (PULL_RESIST * (PULL_OVER_LIMIT - over));
}

/** 0 when hidden .. 1 once the indicator has reached its resting place (drives its opacity and scale). */
export function pullProgress(pull: number): number {
  return clamp(pull / PULL_HOLD, 0, 1);
}

export interface PullSample {
  /** ms (same clock as the release time) */
  t: number;
  /** pull at that moment, px */
  p: number;
}

/** Only the last stretch of the drag says how fast the hand was going when it let go. */
const VELOCITY_WINDOW_MS = 100;
/** A hand that paused this long before lifting was not moving when it let go. */
const VELOCITY_STALE_MS = 60;
/** px/ms; ~2.5 px/ms is a hard flick. */
const VELOCITY_MAX = 2.5;

/**
 * How fast the indicator was moving when the finger lifted (px/ms, positive = still being pulled down), from the
 * recent samples. The spring carries this on, so a hard pull-and-release swings past before it settles, and a hand
 * that stopped before lifting starts the spring from rest.
 */
export function releaseVelocity(samples: readonly PullSample[], releaseT: number): number {
  let first: PullSample | undefined;
  let last: PullSample | undefined;
  for (const s of samples) {
    if (releaseT - s.t > VELOCITY_WINDOW_MS) continue;
    if (!first) first = s;
    last = s;
  }
  if (!first || !last) return 0;
  if (releaseT - last.t > VELOCITY_STALE_MS) return 0;
  const dt = last.t - first.t;
  if (dt < 8) return 0;
  return clamp((last.p - first.p) / dt, -VELOCITY_MAX, VELOCITY_MAX);
}

/** What a touch that has moved (dx, dy) from where it landed is doing. */
export type PullAxis = 'pending' | 'pull' | 'none';

/**
 * 'pending' until the touch has travelled far enough to tell; then 'pull' only for a clearly vertical, downward drag.
 * Upward, sideways and diagonal drags are 'none': they are scrolling or swiping, and must never move the indicator.
 */
export function pullAxis(dx: number, dy: number): PullAxis {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < PULL_INTENT_PX && ay < PULL_INTENT_PX) return 'pending';
  if (dy > 0 && ay >= ax * PULL_AXIS_RATIO) return 'pull';
  return 'none';
}

/** True when a pull took long enough to reach the trigger line (`elapsedMs` since it began) to be a decision, not a flick. */
export function isDeliberatePull(elapsedMs: number): boolean {
  return elapsedMs >= PULL_MIN_MS;
}

/** True when the list has been still long enough that a touch on it is a pull candidate (not a catch of a coasting list). */
export function hasSettled(now: number, lastScrollAt: number): boolean {
  return now - lastScrollAt >= PULL_SETTLE_MS;
}

/** How much longer (ms) the refresh indicator must stay up to satisfy the minimum hold; 0 when it has been long enough. */
export function holdRemaining(startedAt: number, now: number): number {
  return Math.max(0, PULL_MIN_HOLD_MS - (now - startedAt));
}

/**
 * How much of a downward finger movement the page follows, given how fast the finger is moving (px/ms): all of it at a
 * pulling pace, less and less as it speeds into a flick. A flick that happens to land on the top edge therefore only
 * nudges the page instead of slamming the indicator open.
 */
export function dragGain(speed: number): number {
  if (!(speed > PULL_FREE_SPEED)) return 1;
  return 1 / (1 + (speed - PULL_FREE_SPEED) * PULL_DRAG);
}
