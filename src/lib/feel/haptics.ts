/**
 * Touch feedback. One tiny vocabulary, one meaning per kind, fired at the moment the thing it describes happens
 * (Apple HIG / Android haptics guidance: haptic, motion and sound must agree, and frequent events stay subtle).
 *
 *   select    a value ticked over (tab change, a step crossed)          lightest
 *   arm       the card crossed the line: letting go now will commit      crisp click
 *   light     a small action landed (pass, message sent)
 *   medium    a decision landed (like), pull-to-refresh fired, undo
 *   heavy     rare, weighty
 *   success   it worked (match, saved, purchase)
 *   warning   a limit or a "not quite"
 *   error     it failed
 *   heartbeat lub-dub, the DripLove signature (match)
 *
 * Delivery, best first:
 *   1. The app's own native plugin "DripHaptics" (iOS Taptic Engine generators, Android performHapticFeedback).
 *      Present only in app builds that include it; older builds fall through.
 *   2. navigator.vibrate (Android WebView / Chrome). iOS WKWebView ignores it, so iOS without the plugin is silent.
 *
 * Nothing here ever throws or waits: a haptic is a nicety, never a reason for something to fail.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import { hapticsEnabled } from './prefs';

export type HapticKind = 'select' | 'arm' | 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error' | 'heartbeat';

interface DripHapticsPlugin {
  play(options: { kind: Exclude<HapticKind, 'heartbeat'> }): Promise<void>;
}

const DripHaptics = registerPlugin<DripHapticsPlugin>('DripHaptics', {
  // On the web there is nothing to call; the vibrate fallback below handles Android browsers.
  web: { play: async () => undefined } as unknown as DripHapticsPlugin,
});

/** navigator.vibrate patterns (ms). Short pulses under ~15 ms are not felt on many phone motors, so none go below. */
export const VIBRATE_PATTERNS: Record<HapticKind, number | number[]> = {
  select: 10,
  arm: 14,
  light: 16,
  medium: 26,
  heavy: 42,
  success: [18, 46, 30],
  warning: [32, 56, 32],
  error: [40, 60, 40, 60, 40],
  heartbeat: [22, 95, 38],
};

/** Kinds that are pure texture: skipped when the person asked the OS to reduce motion. */
const TEXTURE_ONLY = new Set<HapticKind>(['select', 'arm']);

/** The same kind fired again this soon is dropped (a jittery finger at the commit line must not buzz). */
const MIN_GAP_MS = 40;
const lastFired = new Map<HapticKind, number>();

let nativeAvailable: boolean | null = null;
function hasNativePlugin(): boolean {
  if (nativeAvailable === null) {
    try {
      nativeAvailable = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('DripHaptics');
    } catch {
      nativeAvailable = false;
    }
  }
  return nativeAvailable;
}

function reducedMotion(): boolean {
  try {
    if (typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduced') return true;
    return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function vibrate(kind: HapticKind): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') navigator.vibrate(VIBRATE_PATTERNS[kind]);
  } catch {
    /* blocked until the first tap, or unsupported */
  }
}

function playNative(kind: Exclude<HapticKind, 'heartbeat'>): void {
  DripHaptics.play({ kind }).catch(() => {
    // The plugin vanished (a web preview of a native build) - stop trying it and use the fallback from now on.
    nativeAvailable = false;
    vibrate(kind);
  });
}

/** Fire a haptic. Safe to call from anywhere, at any rate. */
export function haptic(kind: HapticKind): void {
  try {
    if (!hapticsEnabled()) return;
    if (TEXTURE_ONLY.has(kind) && reducedMotion()) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const last = lastFired.get(kind);
    if (last !== undefined && now - last < MIN_GAP_MS) return;
    lastFired.set(kind, now);

    if (kind === 'heartbeat') {
      // lub ... dub: a weighty beat, then a softer one
      if (hasNativePlugin()) {
        playNative('heavy');
        setTimeout(() => playNative('medium'), 115);
      } else {
        vibrate('heartbeat');
      }
      return;
    }
    if (hasNativePlugin()) playNative(kind);
    else vibrate(kind);
  } catch {
    /* never let feedback break the thing it decorates */
  }
}

/** Test hook: forget rate-limit and plugin-detection state. */
export function __resetHapticsForTests(): void {
  lastFired.clear();
  nativeAvailable = null;
}
