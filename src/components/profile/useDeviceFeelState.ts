import { useSyncExternalStore } from 'react';
import { hapticsEnabled, setHapticsEnabled, soundEnabled, setSoundEnabled, subscribeFeelPrefs } from '@/lib/feel';

/** The two per-device switches (sounds, touch feedback), live. The Notifications section's "Turn everything on" looks at these too. */
export const useDeviceFeelState = (): { sound: boolean; touch: boolean; turnAllOn: () => void } => {
  const sound = useSyncExternalStore(subscribeFeelPrefs, soundEnabled, soundEnabled);
  const touch = useSyncExternalStore(subscribeFeelPrefs, hapticsEnabled, hapticsEnabled);
  return {
    sound,
    touch,
    turnAllOn: () => {
      if (!sound) setSoundEnabled(true);
      if (!touch) setHapticsEnabled(true);
    },
  };
};
