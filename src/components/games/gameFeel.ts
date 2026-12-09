import { haptic, playSfx } from '@/lib/feel';

/** Touch and sound for the mini-games. Behaviour never depends on these being felt or heard. */

/** An option was chosen. */
export const tapSelect = (): void => haptic('select');

/** A small control was tapped (spin, save, a filter). */
export const tapLight = (): void => haptic('light');

/** An answer was revealed as right or wrong. */
export const revealAnswer = (correct: boolean): void => haptic(correct ? 'success' : 'warning');

/** The big result screen appeared: a good one gets the chime and the success tap, a poor one a gentle "not quite". */
export const revealResult = (good: boolean): void => {
  if (good) {
    haptic('success');
    playSfx('success');
  } else {
    haptic('warning');
  }
};
