/**
 * The pull-to-refresh's numbers as pure functions (the hook only moves pixels with them), so they are unit tested.
 * Units: distance px, time ms, velocity px/ms.
 *
 * "Pull" is how far the indicator has travelled down from its hidden resting place; "finger" is how far the finger
 * has travelled. The indicator moves the instant the finger does and follows it closely up to the trigger distance
 * (a touch of weight, never a lag you could see); past it the pull resists like Apple's scroll edge, so over-pulling
 * feels like stretching something rather than dragging it.
 */

import { clamp, rubberBand } from '@/lib/feel/physics';

/** Letting go with the indicator at least this far down refreshes. */
export const PULL_TRIGGER = 72;
/** Where the indicator rests while it is refreshing. */
export const PULL_HOLD = 56;
/** Below the trigger the indicator follows the finger at this fraction (the finger travels a little further). */
export const PULL_FOLLOW = 0.8;
/** The finger travel at which the indicator reaches the trigger distance. */
export const FINGER_TRIGGER = PULL_TRIGGER / PULL_FOLLOW;
/** The most the indicator can be stretched beyond the trigger distance (it approaches this, never reaches it). */
export const PULL_OVER_LIMIT = 48;
/** The rubber band's stiffness (Apple's scroll-edge coefficient). */
export const PULL_RESIST = 0.55;
/** A touch must travel this far before it is decided to be a vertical pull or a sideways swipe. */
export const PULL_INTENT_PX = 8;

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
