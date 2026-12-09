/**
 * Little synthesized sounds for the big moments. Generated with Web Audio (no audio files to ship, download or decode),
 * kept quiet, and reserved for moments that deserve them - a match, a message sent or received. Swipes stay silent:
 * frequent events are carried by touch and motion alone.
 *
 * iPhone: Web Audio is "ambient" by default, so the ring/silent switch mutes these. That is deliberate - nobody on
 * silent should be startled by a dating app. Android follows media volume.
 *
 * Browsers only let audio start after a tap, so `installAudioUnlock()` (called once at app start) primes the context
 * on the first touch; after that sounds can play from anywhere (e.g. a match that arrives from the network).
 */

import { soundEnabled } from './prefs';

export type SfxKind = 'match' | 'send' | 'receive' | 'pop' | 'success';

type AnyWindow = Window & typeof globalThis & { webkitAudioContext?: typeof AudioContext };

let ctx: AudioContext | null = null;
let out: GainNode | null = null;
let unlockInstalled = false;
// Set by installAudioUnlock: puts the first-tap listeners back (used when the audio engine is taken away again).
let reattachUnlock: (() => void) | null = null;

function ctor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as AnyWindow;
  return w.AudioContext || w.webkitAudioContext || null;
}

function ensureContext(): AudioContext | null {
  if (ctx) return ctx;
  const C = ctor();
  if (!C) return null;
  try {
    ctx = new C({ latencyHint: 'interactive' });
    const master = ctx.createGain();
    master.gain.value = 0.9;
    // A soft limiter so stacked notes can never clip the speaker.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 6;
    comp.attack.value = 0.003;
    comp.release.value = 0.16;
    master.connect(comp);
    comp.connect(ctx.destination);
    out = master;
    // The app went to the background, a call came in, or the browser suspended the page: the audio is taken away. The first tap
    // after that has to be able to give it back, so the unlock listeners (which remove themselves once running) return.
    ctx.addEventListener?.('statechange', () => {
      if (ctx && ctx.state !== 'running') reattachUnlock?.();
    });
  } catch {
    ctx = null;
    out = null;
  }
  return ctx;
}

/** Resume a built context and play a silent sample: the unlock iOS needs, and a cheap no-op everywhere else. */
function prime(c: AudioContext): void {
  try {
    if (c.state === 'suspended') void c.resume().catch(() => undefined);
    // A one-sample silent buffer finishes the unlock on iOS.
    const buf = c.createBuffer(1, 1, 22050);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(c.destination);
    src.start(0);
  } catch {
    /* sound is optional */
  }
}

/** Build (if needed) and prime the audio context. Call from inside a user gesture when you want sound to work. */
export function unlockAudio(): void {
  try {
    const c = ensureContext();
    if (c) prime(c);
  } catch {
    /* sound is optional */
  }
}

/**
 * Build the audio engine while the phone is idle. Creating an AudioContext is a synchronous main-thread block (about
 * 200 ms measured in Chrome), so it must not happen on the first tap or at the moment a match appears. It waits for the
 * page to finish loading, then a moment (the splash is still covering the screen), then runs in an idle slot. The context starts suspended (browsers
 * require a tap to start audio); the first tap then only has to resume it, which is cheap. Skipped when sound is off.
 */
/** After the page has loaded: early enough that the first tap finds the engine ready (the splash is still up). */
const WARM_DELAY_MS = 700;

export function warmAudio(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const build = () => {
    try {
      if (soundEnabled()) ensureContext();
    } catch {
      /* sound is optional */
    }
  };
  const schedule = () => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
    if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(build, { timeout: 8000 });
    else setTimeout(build, 4000);
  };
  const later = () => setTimeout(schedule, WARM_DELAY_MS);
  if (document.readyState === 'complete') later();
  else window.addEventListener('load', later, { once: true });
}

/** "Just after the tap": long enough for the tap's own response to paint first. */
const AFTER_TAP_MS = 120;
let buildScheduled = false;
/** A tap that arrives before the engine exists: build it just AFTER the tap, never inside it. */
function buildAfterTap(): void {
  if (buildScheduled) return;
  buildScheduled = true;
  setTimeout(() => {
    buildScheduled = false;
    try {
      if (soundEnabled()) ensureContext();
    } catch {
      /* sound is optional */
    }
  }, AFTER_TAP_MS);
}

/**
 * Call once at startup: the first touch/key press unlocks audio, then the listeners remove themselves. The unlock only
 * resumes an engine that already exists (see warmAudio); if the tap beats it, the engine is built right after the tap,
 * not inside it, so the first press is never delayed. (Chrome allows a context created after a tap to run at once; on
 * iOS, where building is instant, the next tap's unlock resumes it.)
 */
export function installAudioUnlock(): void {
  if (unlockInstalled || typeof document === 'undefined') return;
  unlockInstalled = true;
  const events = ['pointerdown', 'touchend', 'keydown'] as const;
  let attached = false;
  const handler = () => {
    if (ctx) prime(ctx);
    else buildAfterTap();
    if (ctx && ctx.state === 'running') detach();
  };
  const attach = () => {
    if (attached) return;
    attached = true;
    events.forEach((e) => document.addEventListener(e, handler, { capture: true, passive: true }));
  };
  const detach = () => {
    if (!attached) return;
    attached = false;
    events.forEach((e) => document.removeEventListener(e, handler, true));
  };
  reattachUnlock = attach;
  attach();
  // Coming back to the app: iOS leaves the engine "interrupted" after the background. Try to resume it at once (some
  // browsers allow it), and make sure the next tap can (the others need a tap).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !ctx || ctx.state === 'running') return;
    try {
      void ctx.resume().catch(() => undefined);
    } catch {
      /* sound is optional */
    }
    attach();
  });
}

// ---------------------------------------------------------------------------
// voices
// ---------------------------------------------------------------------------

interface ToneOpts {
  type?: OscillatorType;
  f0: number;
  f1?: number;
  t: number;
  dur: number;
  gain: number;
  attack?: number;
}

function tone(c: AudioContext, dest: AudioNode, o: ToneOpts): void {
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = o.type ?? 'sine';
  osc.frequency.setValueAtTime(o.f0, o.t);
  if (o.f1 && o.f1 !== o.f0) osc.frequency.exponentialRampToValueAtTime(o.f1, o.t + o.dur);
  g.gain.setValueAtTime(0.0001, o.t);
  g.gain.exponentialRampToValueAtTime(o.gain, o.t + (o.attack ?? 0.008));
  g.gain.exponentialRampToValueAtTime(0.0001, o.t + o.dur);
  osc.connect(g);
  g.connect(dest);
  osc.start(o.t);
  osc.stop(o.t + o.dur + 0.03);
}

function whoosh(c: AudioContext, dest: AudioNode, o: { t: number; dur: number; gain: number; f0: number; f1: number; q?: number }): void {
  const len = Math.max(1, Math.floor(c.sampleRate * o.dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buf;
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.value = o.q ?? 1;
  bp.frequency.setValueAtTime(o.f0, o.t);
  bp.frequency.exponentialRampToValueAtTime(o.f1, o.t + o.dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, o.t);
  g.gain.exponentialRampToValueAtTime(o.gain, o.t + o.dur * 0.35);
  g.gain.exponentialRampToValueAtTime(0.0001, o.t + o.dur);
  src.connect(bp);
  bp.connect(g);
  g.connect(dest);
  src.start(o.t);
  src.stop(o.t + o.dur + 0.03);
}

const NOTE = { C5: 523.25, E5: 659.25, G5: 783.99, B5: 987.77, C6: 1046.5 } as const;

const VOICES: Record<SfxKind, (c: AudioContext, dest: AudioNode, t: number) => void> = {
  // lub-dub heartbeat, then a rising chord: the moment two people liked each other
  match: (c, d, t) => {
    tone(c, d, { f0: 92, f1: 48, t, dur: 0.15, gain: 0.5, attack: 0.004 });
    tone(c, d, { f0: 82, f1: 46, t: t + 0.17, dur: 0.17, gain: 0.38, attack: 0.004 });
    [NOTE.C5, NOTE.E5, NOTE.G5, NOTE.C6].forEach((f, i) => {
      const at = t + 0.36 + i * 0.105;
      tone(c, d, { f0: f, t: at, dur: 0.55, gain: 0.2 });
      tone(c, d, { type: 'triangle', f0: f * 2, t: at, dur: 0.35, gain: 0.04 });
    });
  },
  // a soft whoosh with a tiny upward blip: it left your hand
  send: (c, d, t) => {
    whoosh(c, d, { t, dur: 0.16, gain: 0.07, f0: 700, f1: 2600, q: 0.9 });
    tone(c, d, { f0: 620, f1: 940, t, dur: 0.09, gain: 0.07 });
  },
  // two quick soft pops: something arrived
  receive: (c, d, t) => {
    tone(c, d, { f0: 660, f1: 700, t, dur: 0.07, gain: 0.09 });
    tone(c, d, { f0: 880, f1: 900, t: t + 0.075, dur: 0.09, gain: 0.08 });
  },
  pop: (c, d, t) => {
    tone(c, d, { f0: 420, f1: 760, t, dur: 0.1, gain: 0.1 });
  },
  success: (c, d, t) => {
    tone(c, d, { f0: NOTE.E5, t, dur: 0.22, gain: 0.12 });
    tone(c, d, { f0: NOTE.B5, t: t + 0.09, dur: 0.3, gain: 0.12 });
  },
};

/** Play one of the app's sounds. Does nothing (and never throws) if sound is off, unavailable or not yet unlocked. */
export function playSfx(kind: SfxKind): void {
  try {
    if (!soundEnabled()) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const c = ensureContext();
    if (!c || !out) return;
    if (c.state !== 'running') void c.resume().catch(() => undefined); // suspended, or iOS "interrupted" after the background
    if (c.state !== 'running') return; // no tap yet: stay silent rather than play late
    VOICES[kind](c, out, c.currentTime + 0.005);
  } catch {
    /* sound is optional */
  }
}

/**
 * A sound the person just asked for with a tap - switching Sounds on gives a little "pop" so they hear what they switched
 * on. If sound was off at launch the engine was never built, so this builds it, starts it and plays once it is really
 * running. It never builds the engine INSIDE the tap (a ~200 ms block that would freeze the switch mid-slide): a moment
 * later, which every browser still counts as part of the tap.
 */
export function playSfxFromTap(kind: SfxKind): void {
  try {
    if (!soundEnabled()) return;
    const start = () => {
      try {
        if (!soundEnabled()) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        const c = ensureContext();
        if (!c || !out) return;
        const go = () => {
          if (c.state === 'running' && out && soundEnabled()) VOICES[kind](c, out, c.currentTime + 0.005);
        };
        if (c.state === 'running') {
          go();
          return;
        }
        prime(c); // resume + the silent sample iOS wants
        void c.resume().then(go, () => undefined);
      } catch {
        /* sound is optional */
      }
    };
    if (ctx) start();
    else setTimeout(start, AFTER_TAP_MS);
  } catch {
    /* sound is optional */
  }
}

/** Test hook. */
export function __resetSfxForTests(): void {
  ctx = null;
  out = null;
  unlockInstalled = false;
  reattachUnlock = null;
  buildScheduled = false;
}
