import React, { useCallback, useEffect, useRef } from 'react';
import HoppingLogo from '@/components/HoppingLogo';
import { SPRING_SETTLE, SPRING_SNAP, haptic, isArmed, springAt, type SpringSpec } from '@/lib/feel';
import {
  PULL_HOLD,
  PULL_INTENT_PX,
  PULL_TRIGGER,
  fingerFor,
  pullFor,
  pullProgress,
  releaseVelocity,
  type PullSample,
} from './pullToRefreshMath';

// Pull-to-refresh with the same physics as the Discover deck: the indicator moves the instant the finger does, follows it
// closely, resists like a rubber band past the trigger distance, and on release a spring carries the speed of the hand
// into where it settles (see pullToRefreshMath.ts for the numbers).
//
// The indicator is a zero-height box at the top of the list with a small badge that slides in from above. Only
// transforms and opacity change (compositor-only), so the list never reflows while it moves; the old version animated an
// in-flow bar's HEIGHT on every frame, which re-laid-out the whole page. A page that wants the iOS look - the list itself
// following the finger and the badge revealed in the gap above it - puts `contentRef` on a wrapper around its rows;
// without it the badge simply slides over the content (what Liked Me does). The drag writes straight to those styles
// (no React state per touchmove); React is only involved when a refresh starts or ends.
//
// Everything is interruptible: touching the badge while it is still springing grabs it exactly where it is.

const MAX_GLIDE_MS = 1600;
/** The badge is a bit larger while the pull is armed (letting go now refreshes). */
const ARMED_SCALE = 1.16;

interface Options {
  onRefresh: () => unknown;
  isRefreshing: boolean;
  /** scrollTop of the list being pulled; a pull only starts at the very top. */
  getScrollTop: () => number;
  enabled?: boolean;
}

interface Gesture {
  startX: number;
  startY: number;
  /** finger travel already "in" the pull when this touch grabbed a moving badge */
  base: number;
  /** 'pending' until the touch has travelled far enough to tell a pull from a sideways swipe */
  axis: 'pending' | 'y';
  armed: boolean;
  /** the tick at the trigger line is played once per pull */
  ticked: boolean;
  samples: PullSample[];
}

interface Glide {
  to: number;
  raf: number;
}

const motionReduced = (): boolean => {
  try {
    if (document.documentElement.dataset.motion === 'reduced') return true;
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
};

export function usePullToRefresh({ onRefresh, isRefreshing, getScrollTop, enabled = true }: Options) {
  const badgeRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  /** optional: a wrapper around the page's rows that moves down with the pull (see the note at the top) */
  const contentRef = useRef<HTMLDivElement>(null);
  /** where the badge is painted right now (px of pull) and how fast it is moving (px/ms) */
  const pos = useRef(0);
  const vel = useRef(0);
  const glide = useRef<Glide | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const refreshing = useRef(isRefreshing);
  const armedLook = useRef(false);

  const paint = useCallback((p: number) => {
    const pull = p > 0 ? p : 0;
    pos.current = pull;
    const badge = badgeRef.current;
    if (!badge) return;
    const progress = pullProgress(pull);
    badge.style.transform = `translate3d(0, ${(pull - PULL_HOLD).toFixed(2)}px, 0)`;
    badge.style.opacity = progress.toFixed(3);
    const ring = ringRef.current;
    if (ring) ring.style.transform = `scale(${(0.6 + 0.4 * progress).toFixed(3)})`;
    const content = contentRef.current;
    if (content) {
      // Promoted to its own layer only while it is displaced, so the list scrolls normally the rest of the time.
      content.style.willChange = pull > 0.01 ? 'transform' : '';
      content.style.transform = pull > 0.01 ? `translate3d(0, ${pull.toFixed(2)}px, 0)` : '';
    }
  }, []);

  const paintArmed = useCallback((on: boolean) => {
    if (armedLook.current === on) return;
    armedLook.current = on;
    const pop = popRef.current;
    if (pop) pop.style.transform = on ? `scale(${ARMED_SCALE})` : 'scale(1)';
  }, []);

  const stop = useCallback(() => {
    if (glide.current) cancelAnimationFrame(glide.current.raf);
    glide.current = null;
  }, []);

  /** Spring from wherever the badge is, carrying `v0` (px/ms), to `to`. Reduced motion: no spring, it just moves. */
  const springTo = useCallback(
    (to: number, spec: SpringSpec, v0: number) => {
      stop();
      if (motionReduced() || (Math.abs(pos.current - to) < 0.5 && Math.abs(v0) < 0.01)) {
        vel.current = 0;
        paint(to);
        return;
      }
      const from = pos.current;
      const t0 = performance.now();
      const run: Glide = { to, raf: 0 };
      glide.current = run;
      const step = (now: number) => {
        if (glide.current !== run) return;
        const t = now - t0;
        const s = springAt(spec, from, to, v0, t);
        vel.current = s.v;
        if (t > MAX_GLIDE_MS || (Math.abs(s.x - to) < 0.3 && Math.abs(s.v) < 0.01)) {
          glide.current = null;
          vel.current = 0;
          paint(to);
          return;
        }
        paint(s.x);
        run.raf = requestAnimationFrame(step);
      };
      run.raf = requestAnimationFrame(step);
    },
    [paint, stop]
  );

  // Stay open while refreshing; spring closed when it's done.
  useEffect(() => {
    refreshing.current = isRefreshing;
    if (gesture.current) return; // a finger is down: its release decides
    const to = isRefreshing ? PULL_HOLD : 0;
    if (glide.current?.to === to) return; // already on its way (the release that started this refresh)
    springTo(to, SPRING_SETTLE, vel.current);
  }, [isRefreshing, springTo]);

  useEffect(() => () => stop(), [stop]);

  // The list can unmount and remount this indicator (e.g. leaving and re-opening a conversation): paint the current
  // state onto the fresh nodes instead of showing them hidden while a refresh is still running. (React attaches a
  // child's ref before its parent's, so the badge, ring and pop refs are already set when this runs.)
  const onAnchorMount = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      armedLook.current = false;
      paint(pos.current);
    },
    [paint]
  );

  const onTouchStart = (e: React.TouchEvent) => {
    gesture.current = null;
    if (!enabled || isRefreshing || getScrollTop() > 0) return;
    const touch = e.touches[0];
    if (!touch) return;
    stop(); // grab the badge wherever it is: the finger takes over from there
    const base = fingerFor(pos.current);
    gesture.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      base,
      axis: base > 0 ? 'y' : 'pending',
      armed: isArmed(false, pos.current, PULL_TRIGGER),
      ticked: pos.current >= PULL_TRIGGER,
      samples: [],
    };
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const g = gesture.current;
    const touch = e.touches[0];
    if (!g || !touch) return;
    // Scrolling the list (or momentum carrying it off the top) is not a pull.
    if (getScrollTop() > 0) {
      gesture.current = null;
      paintArmed(false);
      if (pos.current > 0) springTo(0, SPRING_SNAP, vel.current);
      return;
    }
    const dx = touch.clientX - g.startX;
    const dy = touch.clientY - g.startY;
    if (g.axis === 'pending') {
      if (Math.abs(dx) < PULL_INTENT_PX && Math.abs(dy) < PULL_INTENT_PX) return;
      if (Math.abs(dx) > Math.abs(dy)) {
        gesture.current = null; // a sideways swipe: not ours
        return;
      }
      g.axis = 'y';
    }
    const finger = dy + g.base;
    if (finger <= 0) {
      // pushed back up past where it started: the badge goes back with the finger
      if (pos.current > 0) paint(0);
      g.samples.length = 0;
      return;
    }
    const pull = pullFor(finger);
    paint(pull);
    const t = e.nativeEvent.timeStamp || performance.now();
    g.samples.push({ t, p: pull });
    if (g.samples.length > 8) g.samples.shift();
    const armed = isArmed(g.armed, pull, PULL_TRIGGER);
    if (armed !== g.armed) {
      g.armed = armed;
      paintArmed(armed);
      if (armed && !g.ticked) {
        g.ticked = true;
        haptic('select');
      }
    }
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    paintArmed(false);
    const v = releaseVelocity(g.samples, e.nativeEvent.timeStamp || performance.now());
    if (g.armed && !isRefreshing) {
      haptic('medium'); // the refresh fires
      springTo(PULL_HOLD, SPRING_SETTLE, v);
      // If the page never reports a refresh (e.g. one was already running), close once it settles instead of
      // staying open.
      Promise.resolve(onRefresh()).finally(() => {
        if (!refreshing.current && glide.current?.to !== 0) springTo(0, SPRING_SETTLE, vel.current);
      });
    } else {
      // (a refresh that started some other way while the finger was down keeps the badge open)
      springTo(refreshing.current ? PULL_HOLD : 0, SPRING_SNAP, v);
    }
  };

  return {
    handlers: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel: onTouchEnd },
    contentRef,
    indicator: (
      <div ref={onAnchorMount} aria-hidden className="pointer-events-none relative z-30 h-0 w-full shrink-0">
        <div
          ref={badgeRef}
          className="absolute inset-x-0 top-0 flex items-center justify-center"
          style={{
            height: PULL_HOLD,
            opacity: 0,
            transform: `translate3d(0, ${-PULL_HOLD}px, 0)`,
            willChange: 'transform, opacity',
          }}
        >
          <div ref={ringRef} style={{ transform: 'scale(0.6)' }}>
            <div
              ref={popRef}
              className="grid h-10 w-10 place-items-center rounded-full border border-white/10 bg-neutral-950 shadow-[0_6px_18px_rgba(0,0,0,0.6)]"
              style={{ transition: 'transform var(--dl-dur-fast) var(--dl-ease-out)' }}
            >
              <HoppingLogo size={26} animate={isRefreshing} />
            </div>
          </div>
        </div>
      </div>
    ),
  };
}
