/**
 * The "feel" layer: motion physics, touch feedback and little sounds, shared by every surface that moves
 * (Discover, Circle, Liked Me, Chat, the swipe guide, pop-ups) so the whole app obeys the hand the same way.
 */

export * from './physics';
export { haptic, type HapticKind } from './haptics';
export { playSfx, playSfxFromTap, unlockAudio, installAudioUnlock, warmAudio, type SfxKind } from './sfx';
export { hapticsEnabled, setHapticsEnabled, soundEnabled, setSoundEnabled, subscribeFeelPrefs } from './prefs';

import { installAudioUnlock, warmAudio } from './sfx';

/** Call once at app start. */
export function initFeel(): void {
  installAudioUnlock();
  warmAudio();
}
