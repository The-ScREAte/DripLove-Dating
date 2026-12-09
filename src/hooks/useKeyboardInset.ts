import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';

/**
 * How much of the bottom of the screen the on-screen keyboard covers right now (px, 0 when closed).
 *
 * For a bottom sheet that has to sit ABOVE the keyboard. It does not depend on the app-wide CSS variable (that one is
 * shared with Chat and cannot be trusted by a second writer): it listens by itself.
 *  - iOS app: the Keyboard plugin's will-show / will-hide events (the WebView is not resized there);
 *  - Android app and the web: the visual viewport (it shrinks when the keyboard opens). When the window itself
 *    is resized by the system, innerHeight shrinks with it and the difference stays 0, which is also correct:
 *    a fixed bottom sheet then already sits above the keyboard.
 */
export function useKeyboardInset(active = true): number {
  const [inset, setInset] = useState(0);

  useEffect(() => {
    if (!active) return undefined;
    const set = (h: number) => setInset(h > 50 ? Math.round(h) : 0);
    let cancelled = false;
    const removers: Array<() => void> = [];

    if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios') {
      void (async () => {
        try {
          const show = await Keyboard.addListener('keyboardWillShow', (info) => set(info.keyboardHeight));
          const change = await Keyboard.addListener('keyboardDidShow', (info) => set(info.keyboardHeight));
          const hide = await Keyboard.addListener('keyboardWillHide', () => set(0));
          if (cancelled) {
            void show.remove(); void change.remove(); void hide.remove();
            return;
          }
          removers.push(() => void show.remove(), () => void change.remove(), () => void hide.remove());
        } catch {
          // plugin missing: nothing to listen to
        }
      })();
    } else if (window.visualViewport) {
      const vv = window.visualViewport;
      const onResize = () => set(window.innerHeight - vv.height - vv.offsetTop);
      vv.addEventListener('resize', onResize);
      vv.addEventListener('scroll', onResize);
      onResize();
      removers.push(() => {
        vv.removeEventListener('resize', onResize);
        vv.removeEventListener('scroll', onResize);
      });
    }

    return () => {
      cancelled = true;
      removers.forEach((r) => r());
      setInset(0);
    };
  }, [active]);

  return active ? inset : 0;
}
