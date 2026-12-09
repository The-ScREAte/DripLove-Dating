import { useCallback, useEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { clamp, rubberBand, springAt, SPRING_SNAP, type SpringSpec, type SpringState } from '@/lib/feel/physics';

/**
 * Swipe-down-to-dismiss for the music sheet.
 *
 * The maths is pure (unit tested); the hook only moves the sheet by writing its transform straight to the DOM, one
 * requestAnimationFrame at a time, so a drag never re-renders React. Letting go short of the line springs back with
 * a little overshoot (SPRING_SNAP, the same spring the swipe deck uses); letting go past it (or with a flick) carries
 * the finger's own speed out of the bottom of the screen.
 */

/** Dragging further than this share of the sheet's height dismisses it. */
export const DISMISS_FRACTION = 0.32;
/** A downward flick faster than this (px/ms) dismisses it even from a short drag... */
export const DISMISS_VELOCITY = 0.55;
/** ...as long as it has moved at least this far (a twitch is not a flick). */
export const MIN_FLICK_DISTANCE = 24;
/** The finger must travel this far before it is a drag (a tap that wiggles stays a tap). */
export const DRAG_SLOP = 6;
/** How far past its resting place the sheet may be pulled UP (rubber band), px. */
export const PULL_UP_LIMIT = 36;
/** The exit: a critically damped spring that keeps the release speed (no overshoot, it is leaving anyway). */
const EXIT_SPRING: SpringSpec = { response: 0.3, damping: 1 };

export interface DragSample {
  /** ms (pointer event timestamp) */
  t: number;
  /** clientY */
  y: number;
}

export const shouldDismiss = (offset: number, velocity: number, height: number): boolean =>
  offset > 0 && (offset > height * DISMISS_FRACTION || (velocity > DISMISS_VELOCITY && offset > MIN_FLICK_DISTANCE));

/** The sheet follows the finger 1:1 downwards; pulling it up meets rubber-band resistance. */
export const dragOffset = (dy: number): number => (dy >= 0 ? dy : -rubberBand(-dy, PULL_UP_LIMIT));

/** The scrim thins out as the sheet leaves (never fully clear until it is gone). */
export const scrimOpacityFor = (offset: number, height: number): number =>
  1 - clamp(offset / Math.max(1, height), 0, 1) * 0.9;

/** Finger speed in px/ms over the last ~100 ms of movement (positive = downwards). */
export const releaseVelocity = (samples: readonly DragSample[], now: number, windowMs = 100): number => {
  if (samples.length < 2) return 0;
  const last = samples[samples.length - 1];
  let first = last;
  for (let i = samples.length - 1; i >= 0; i--) {
    if (now - samples[i].t > windowMs) break;
    first = samples[i];
  }
  const dt = last.t - first.t;
  return dt > 4 ? (last.y - first.y) / dt : 0;
};

const motionReduced = (): boolean => {
  try {
    if (document.documentElement.dataset.motion === 'reduced') return true;
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

interface DragTargets {
  getSheet: () => HTMLElement | null;
  getScrim: () => HTMLElement | null;
  /** Called once the sheet has left the screen (the owner then closes it for real). */
  onDismiss: () => void;
}

/** Pointer-down handler for the zones that can drag the sheet (grabber + header). */
export function useSheetDrag({ getSheet, getScrim, onDismiss }: DragTargets): (e: ReactPointerEvent<HTMLElement>) => void {
  const targets = useRef({ getSheet, getScrim, onDismiss });
  useEffect(() => {
    targets.current = { getSheet, getScrim, onDismiss };
  });
  const frame = useRef(0);
  const stopListening = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      stopListening.current?.();
    },
    []
  );

  return useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const sheet = targets.current.getSheet();
    if (!sheet) return;
    // The slide-in is still running (an animation beats an inline transform): let it land first.
    if (sheet.getAnimations?.().some((a) => a.playState === 'running')) return;

    cancelAnimationFrame(frame.current);
    stopListening.current?.();

    const height = sheet.offsetHeight;
    const startY = e.clientY;
    const pointerId = e.pointerId;
    const samples: DragSample[] = [{ t: e.timeStamp, y: e.clientY }];
    let dragging = false;
    let offset = 0;

    const paint = (y: number) => {
      sheet.style.transform = y === 0 ? '' : `translate3d(0, ${Math.round(y * 100) / 100}px, 0)`;
      const scrim = targets.current.getScrim();
      if (scrim) scrim.style.opacity = y === 0 ? '' : String(scrimOpacityFor(y, height));
    };

    // Runs a spring from `from` to `to` (carrying `velocity`), painting every frame; `done` fires when it settles.
    const run = (spec: SpringSpec, from: number, to: number, velocity: number, until: (s: SpringState) => boolean, maxMs: number, done: () => void) => {
      const t0 = performance.now();
      const step = (now: number) => {
        const t = now - t0;
        const s = springAt(spec, from, to, velocity, t);
        const settled = t >= maxMs || until(s);
        paint(settled ? to : s.x);
        if (settled) done();
        else frame.current = requestAnimationFrame(step);
      };
      frame.current = requestAnimationFrame(step);
    };

    const finish = (velocity: number, cancelled: boolean) => {
      sheet.removeAttribute('data-dragging');
      if (!dragging) return;
      // A cancelled gesture (the browser took the touch over) is never a decision: it springs back.
      if (!cancelled && shouldDismiss(offset, velocity, height)) {
        const leave = () => {
          // The CSS exit animation would restart from rest and jump the sheet back up: it is already gone.
          sheet.setAttribute('data-swiped', 'true');
          targets.current.onDismiss();
        };
        if (motionReduced()) return leave();
        run(EXIT_SPRING, offset, height + 24, Math.max(velocity, 0.4), (s) => s.x >= height + 8, 360, leave);
      } else if (motionReduced()) {
        paint(0);
      } else {
        run(SPRING_SNAP, offset, 0, cancelled ? 0 : velocity, (s) => Math.abs(s.x) < 0.4 && Math.abs(s.v) < 0.012, 700, () => paint(0));
      }
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dy = ev.clientY - startY;
      samples.push({ t: ev.timeStamp, y: ev.clientY });
      if (samples.length > 8) samples.shift();
      if (!dragging) {
        if (Math.abs(dy) < DRAG_SLOP) return;
        dragging = true;
        sheet.setAttribute('data-dragging', 'true');
      }
      offset = dragOffset(dy);
      paint(offset);
    };
    const onEnd = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      stop();
      finish(releaseVelocity(samples, ev.timeStamp), ev.type === 'pointercancel');
    };
    const stop = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      stopListening.current = null;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    stopListening.current = stop;
  }, []);
}
