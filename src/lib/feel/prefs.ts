/**
 * Per-device switches for the felt layer. Device-level on purpose (not tied to an account): someone who turns sound
 * off on this phone expects it to stay off after logging out and in again. Stored without a user id in the key, so
 * clearing a member's cache on logout leaves them alone.
 */

const HAPTICS_KEY = 'driplove_haptics';
const SOUND_KEY = 'driplove_sound';

const listeners = new Set<() => void>();

function read(key: string, fallback: boolean): boolean {
  try {
    const v = typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
    return v === null ? fallback : v !== '0';
  } catch {
    return fallback;
  }
}

function write(key: string, on: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* private mode / quota: the switch just will not persist */
  }
  listeners.forEach((l) => {
    try {
      l();
    } catch {
      /* a broken listener must not stop the others */
    }
  });
}

/** Touch feedback (vibration / Taptic Engine). On by default. */
export const hapticsEnabled = (): boolean => read(HAPTICS_KEY, true);
export const setHapticsEnabled = (on: boolean): void => write(HAPTICS_KEY, on);

/** Little sounds for the big moments (match, message sent/received). On by default; the iPhone silent switch still wins. */
export const soundEnabled = (): boolean => read(SOUND_KEY, true);
export const setSoundEnabled = (on: boolean): void => write(SOUND_KEY, on);

/** For settings UI: re-render when either switch changes. Returns an unsubscribe function. */
export function subscribeFeelPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
