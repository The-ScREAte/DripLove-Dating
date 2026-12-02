import { useEffect, type RefObject } from 'react';

// The header logo's little wave: left-right about four times, then still again.
//
// When: 7s after the app starts (or after coming back to it after 30s+ away), sometimes (half of sessions) once
// more at 30s, then every 20 minutes.
// Cost: nothing between waves - no looping CSS animation, no polling. One shared timer chain for the whole app,
// and each wave is a single compositor-only (transform) Web Animation on the logo. Never while the app is in the
// background (a missed wave plays once when it comes back), never with "reduce motion" on.

export const FIRST_WAVE_MS = 7_000;
export const SOMETIMES_WAVE_MS = 30_000;
export const SOMETIMES_CHANCE = 0.5;
export const REPEAT_WAVE_MS = 20 * 60_000;
export const WAVE_DURATION_MS = 3_400;
/** Back in the app after at least this long counts as a fresh open (wave again FIRST_WAVE_MS later). */
export const RESUME_AFTER_MS = 30_000;

// Four swings each way, settling down.
const SWINGS = [-9, 9, -9, 8, -7, 6, -4, 3];
export const WAVE_KEYFRAMES: Keyframe[] = [
  { transform: 'rotate(0deg)' },
  ...SWINGS.map((deg) => ({ transform: `rotate(${deg}deg)`, easing: 'ease-in-out' })),
  { transform: 'rotate(0deg)' },
];

type Listener = () => void;
const listeners = new Set<Listener>();
let scheduled = false;
let missedWhileHidden = false;

const now = () => (typeof performance !== 'undefined' ? performance.now() : 0);
const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

function fire() {
  if (isHidden()) {
    missedWhileHidden = true;
    return;
  }
  listeners.forEach((l) => {
    try {
      l();
    } catch {
      /* a wave must never break anything */
    }
  });
}

/** Wave times as offsets from app start (exported for tests). */
export function waveSchedule(random: () => number = Math.random): number[] {
  const times = [FIRST_WAVE_MS];
  if (random() < SOMETIMES_CHANCE) times.push(SOMETIMES_WAVE_MS);
  return times;
}

function startSchedule() {
  if (scheduled || typeof window === 'undefined') return;
  scheduled = true;
  const elapsed = now();
  for (const at of waveSchedule()) {
    window.setTimeout(fire, Math.max(500, at - elapsed));
  }
  // Every 20 minutes after the first wave.
  window.setTimeout(() => {
    fire();
    window.setInterval(fire, REPEAT_WAVE_MS);
  }, Math.max(500, FIRST_WAVE_MS + REPEAT_WAVE_MS - elapsed));
  // Coming back to the app counts as opening it: phones keep the app alive in the background, so without this the
  // logo would only wave once per cold start. Back after 30s or more -> wave 7s later (once, however the return is
  // reported: visibilitychange, or Capacitor's own document 'resume' event).
  let hiddenAt: number | null = null;
  let resumeTimer: number | null = null;
  const onHidden = () => { if (hiddenAt === null) hiddenAt = Date.now(); };
  const onVisible = () => {
    const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    if (resumeTimer !== null) return;
    if (missedWhileHidden || away >= RESUME_AFTER_MS) {
      missedWhileHidden = false;
      resumeTimer = window.setTimeout(() => { resumeTimer = null; fire(); }, away >= RESUME_AFTER_MS ? FIRST_WAVE_MS : 1_200);
    }
  };
  document.addEventListener('visibilitychange', () => (isHidden() ? onHidden() : onVisible()));
  document.addEventListener('pause', onHidden);
  document.addEventListener('resume', onVisible);
}

function reducedMotion(): boolean {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  } catch {
    return false;
  }
}

/** Attach to the header logo <img>: it waves on the shared schedule. */
export function useLogoWave(ref: RefObject<HTMLElement>): void {
  useEffect(() => {
    startSchedule();
    let running: Animation | null = null;
    const wave = () => {
      const el = ref.current;
      if (!el || typeof el.animate !== 'function' || reducedMotion()) return;
      if (running && running.playState === 'running') return;
      running = el.animate(WAVE_KEYFRAMES, { duration: WAVE_DURATION_MS, easing: 'linear' });
    };
    listeners.add(wave);
    return () => {
      listeners.delete(wave);
      running?.cancel();
    };
  }, [ref]);
}
