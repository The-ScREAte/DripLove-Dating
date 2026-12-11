/**
 * Radix's toast only swipes away in ONE direction (to the right). A phone user flicks a notification off whichever way
 * their thumb goes, and the in-app banner already accepts left, right and up, so the toast must too. These are the rules
 * for the directions Radix does not handle (left and up); the rightward swipe stays Radix's own.
 */

export type ExtraSwipe = 'left' | 'up';

/** The touch must travel this far (px) before it is decided what it is. */
export const EXTRA_SWIPE_START_PX = 10;
/** Pulled this far (px) toward the edge, letting go puts the toast away. */
export const EXTRA_SWIPE_LEFT_PX = 80;
export const EXTRA_SWIPE_UP_PX = 36;
/** A quick flick (px/ms) needs only half the distance. */
export const EXTRA_SWIPE_FLICK = 0.5;

/** What a drag is: 'pending' until it has travelled, then a left or up swipe, or 'none' (right and down are not ours). */
export function extraSwipeAxis(dx: number, dy: number): 'pending' | ExtraSwipe | 'none' {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < EXTRA_SWIPE_START_PX && ay < EXTRA_SWIPE_START_PX) return 'pending';
  if (dx < 0 && ax > ay) return 'left';
  if (dy < 0 && ay > ax) return 'up';
  return 'none';
}

/** Does letting go here put the toast away? `speed` is px/ms toward the edge it is going to. */
export function extraSwipeDismisses(dir: ExtraSwipe, dx: number, dy: number, speed: number): boolean {
  const distance = dir === 'left' ? -dx : -dy;
  const need = dir === 'left' ? EXTRA_SWIPE_LEFT_PX : EXTRA_SWIPE_UP_PX;
  return distance >= need || (distance >= need / 2 && speed >= EXTRA_SWIPE_FLICK);
}
