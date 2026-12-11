import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SPRING_SETTLE, SPRING_SNAP, haptic, isArmed, springAt, type SpringSpec } from '@/lib/feel';
import {
  PULL_HOLD,
  PULL_MAX_HOLD_MS,
  PULL_TRIGGER,
  dragGain,
  fingerFor,
  hasSettled,
  holdRemaining,
  isDeliberatePull,
  pullAxis,
  pullFor,
  pullProgress,
  releaseVelocity,
  type PullSample,
} from './pullToRefreshMath';

// Pull-to-refresh for the three list pages that have one (Profile, Liked Me, Chat).
//
// A refresh has to be MEANT, so it never fires while scrolling:
//   - a pull only starts when the list is at the very top AND has come to rest there (a flick that carried it to the
//     top is still "scrolling" for a moment - touching it then is catching it, not pulling);
//   - it must be a clearly vertical, downward drag (not a sideways swipe, a diagonal wobble or a drag up);
//   - it must travel a real distance, and take a moment to get there: a flick whips across the trigger line in a few
//     frames, so a pull that reaches the line that fast is a flick however long the finger then rests (and catching a
//     page that is still springing back from one is never a refresh either);
//   - one finger only, never from a slider, a text field, a draggable photo, or a dialog on top of the page;
//   - if the system cancels the touch, nothing refreshes - the page just settles back.
//
// The page follows the finger with a little weight (the whole list moves down and the badge is revealed in the gap above
// it), resists like a rubber band past the trigger distance, and on release a spring carries the speed of the hand into
// where it settles. The badge then hops for at least PULL_MIN_HOLD_MS while the page loads fresh, and stays until the data
// has arrived (but never longer than PULL_MAX_HOLD_MS).
//
// It costs nothing while you scroll: no per-move React state (the drag writes straight to the two elements' transform and
// opacity - compositor-only, so nothing is laid out while it moves), one passive scroll listener that stores a timestamp,
// and the list is promoted to its own layer only while it is displaced. React is involved only when a refresh starts or
// ends. Everything is interruptible: touching the badge while it is still springing grabs it exactly where it is.

const MAX_GLIDE_MS = 1600;
/** The badge is a bit larger while the pull is armed (letting go now refreshes). */
const ARMED_SCALE = 1.16;

/** Touches that start on these are the control's own gesture, never a pull. */
const NO_PULL_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [role="slider"], [aria-roledescription="sortable"], [data-no-pull]';

interface Options {
  /** Loads the page fresh. The badge keeps hopping until this settles (and for at least PULL_MIN_HOLD_MS). */
  onRefresh: () => unknown;
  /** True while the page is already refreshing for some other reason; keeps the badge open and blocks a second pull. */
  isRefreshing?: boolean;
  /**
   * The element that scrolls the page being pulled (a pull only starts at its very top). `page` is the element the
   * touch handlers are on, for a page that is scrolled by an ancestor (see scrollerOf).
   */
  getScroller: (page: HTMLElement) => HTMLElement | null;
  enabled?: boolean;
}

interface Gesture {
  startX: number;
  startY: number;
  /** finger travel already "in" the pull when this touch grabbed a moving badge */
  base: number;
  /** 'pending' until the touch has travelled far enough to tell a pull from a scroll or a sideways swipe */
  axis: 'pending' | 'pull';
  /** the page-following finger travel so far (px): the finger's own travel, less what a fast drag did not drag along */
  eff: number;
  /** the previous move, to measure how fast the finger is going */
  lastDy: number;
  lastT: number;
  /** when the pull began (ms, the touch clock): where it took over from the drag, or when a finger caught the badge */
  startedAt: number;
  /** the pull has reached the trigger line (judged once, at the moment it did) */
  crossed: boolean;
  /** it got there too fast: a flick, which can never refresh, however long the finger then rests */
  flick: boolean;
  armed: boolean;
  /** the tick at the trigger line is played once per pull */
  ticked: boolean;
  /** the element whose scrollTop must stay 0 for this to remain a pull */
  scroller: HTMLElement;
  /** where the indicator was on the last move */
  lastPull: number;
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

/** The element that scrolls `el` vertically: `el` itself when it is the scroller, otherwise its nearest scrolling ancestor. */
export function scrollerOf(el: HTMLElement | null): HTMLElement | null {
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}

export function usePullToRefresh({ onRefresh, isRefreshing = false, getScroller, enabled = true }: Options) {
  const badgeRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  /** a wrapper around the page's rows that moves down with the pull, revealing the badge in the gap above it */
  const contentRef = useRef<HTMLDivElement>(null);
  /** where the badge is painted right now (px of pull) and how fast it is moving (px/ms) */
  const pos = useRef(0);
  const vel = useRef(0);
  const glide = useRef<Glide | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const armedLook = useRef(false);
  const mounted = useRef(true);
  /** a pull-started refresh is running (it holds at least PULL_MIN_HOLD_MS) */
  const holdingRef = useRef(false);
  const [holding, setHolding] = useState(false);
  const active = isRefreshing || holding;

  // --- "has the list come to rest?" - one passive listener that only stores a timestamp ---
  const lastScrollAt = useRef(Number.NEGATIVE_INFINITY); // never scrolled
  const watched = useRef<HTMLElement | null>(null);
  const noteScroll = useRef(() => {
    lastScrollAt.current = performance.now();
  });
  const watch = (el: HTMLElement | null) => {
    if (watched.current === el) return;
    watched.current?.removeEventListener('scroll', noteScroll.current);
    watched.current = el;
    el?.addEventListener('scroll', noteScroll.current, { passive: true });
  };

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
    if (gesture.current) return; // a finger is down: its release decides
    const to = active ? PULL_HOLD : 0;
    if (glide.current?.to === to) return; // already on its way (the release that started this refresh)
    springTo(to, SPRING_SETTLE, vel.current);
  }, [active, springTo]);

  useEffect(() => {
    mounted.current = true;
    const noteScrollFn = noteScroll.current;
    return () => {
      mounted.current = false;
      stop();
      watched.current?.removeEventListener('scroll', noteScrollFn);
      watched.current = null;
    };
  }, [stop]);

  // The page can unmount and remount this indicator: paint the current state onto the fresh nodes instead of showing
  // them hidden while a refresh is still running. (React attaches a child's ref before its parent's, so the badge, ring
  // and pop refs are already set when this runs.)
  const onAnchorMount = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      armedLook.current = false;
      paint(pos.current);
    },
    [paint]
  );

  /** Starts the refresh and holds the badge open for at least PULL_MIN_HOLD_MS, until the data is in. */
  const startRefresh = () => {
    if (holdingRef.current) return;
    holdingRef.current = true;
    setHolding(true);
    const startedAt = performance.now();
    const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
    const work = (async () => {
      try {
        await onRefresh();
      } catch {
        // the page reports its own failures; the badge just finishes
      }
    })();
    void (async () => {
      await Promise.race([work, sleep(PULL_MAX_HOLD_MS)]);
      const wait = holdRemaining(startedAt, performance.now());
      if (wait > 0) await sleep(wait);
      holdingRef.current = false;
      if (mounted.current) setHolding(false);
    })();
  };

  const onTouchStart = (e: React.TouchEvent) => {
    gesture.current = null;
    if (!enabled || active || e.touches.length !== 1) return;
    const target = e.target as Element | null;
    // A dialog or sheet portalled on top of this page still bubbles its touches here through React: not ours.
    if (!target || !(e.currentTarget as Element).contains(target)) return;
    if (target.closest?.(NO_PULL_SELECTOR)) return;
    const scroller = getScroller(e.currentTarget as HTMLElement);
    watch(scroller);
    if (!scroller || scroller.scrollTop > 0) return;
    const touch = e.touches[0];
    if (!touch) return;
    const grabbing = pos.current > 0.5; // the finger lands on a badge that is still moving
    // A list that just stopped on the top edge (it was flicked there) is still being scrolled, not pulled.
    if (!grabbing && !hasSettled(performance.now(), lastScrollAt.current)) return;
    stop(); // grab the badge wherever it is: the finger takes over from there
    const base = fingerFor(pos.current);
    // Catching a page that is already stretched to the line (springing back from a flick) is not a pull to the line.
    const caughtStretched = pos.current >= PULL_TRIGGER;
    gesture.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      base,
      axis: base > 0 ? 'pull' : 'pending',
      eff: base,
      lastDy: 0,
      lastT: e.nativeEvent.timeStamp || performance.now(),
      startedAt: e.nativeEvent.timeStamp || performance.now(),
      crossed: caughtStretched,
      flick: caughtStretched,
      armed: false,
      ticked: caughtStretched,
      scroller,
      lastPull: pos.current,
      samples: [],
    };
  };

  /** Lets go of a drag that turned out not to be a pull: the page settles back, nothing refreshes. */
  const abandon = () => {
    gesture.current = null;
    paintArmed(false);
    if (pos.current > 0) springTo(active ? PULL_HOLD : 0, SPRING_SNAP, vel.current);
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const g = gesture.current;
    const touch = e.touches[0];
    if (!g || !touch) return;
    // Scrolling the list (or momentum carrying it off the top), or a second finger, is not a pull.
    if (e.touches.length !== 1 || g.scroller.scrollTop > 0) {
      abandon();
      return;
    }
    const now = e.nativeEvent.timeStamp || performance.now();
    const dx = touch.clientX - g.startX;
    const dy = touch.clientY - g.startY;
    if (g.axis === 'pending') {
      const axis = pullAxis(dx, dy);
      if (axis === 'pending') return;
      if (axis === 'none') {
        abandon(); // scrolling, or a sideways swipe: not ours
        return;
      }
      g.axis = 'pull';
      g.lastDy = dy; // the pull starts from zero here: no jump when it takes over
      g.lastT = now;
      g.startedAt = now;
    }
    // The page follows a finger at a pulling pace one to one, and less and less as it speeds up into a flick.
    const delta = dy - g.lastDy;
    const speed = delta / Math.max(8, now - g.lastT);
    g.lastDy = dy;
    g.lastT = now;
    g.eff = Math.max(0, g.eff + (delta > 0 ? delta * dragGain(speed) : delta));
    if (g.eff <= 0) {
      // pushed back up past where it started: the page goes back with the finger
      if (pos.current > 0) paint(0);
      g.lastPull = 0;
      g.samples.length = 0;
      return;
    }
    const pull = pullFor(g.eff);
    paint(pull);
    g.lastPull = pull;
    g.samples.push({ t: now, p: pull });
    if (g.samples.length > 8) g.samples.shift();
    if (!g.crossed && pull >= PULL_TRIGGER) {
      g.crossed = true;
      g.flick = !isDeliberatePull(now - g.startedAt); // how long it took to get to the line
    }
    const armed = !g.flick && isArmed(g.armed, pull, PULL_TRIGGER);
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
    const now = e.nativeEvent.timeStamp || performance.now();
    const v = releaseVelocity(g.samples, now);
    // Past the line, and it was a pull that got there (not a flick).
    const commit = g.axis === 'pull' && !g.flick && isArmed(g.armed, g.lastPull, PULL_TRIGGER);
    if (commit && !active) {
      haptic('medium'); // the refresh fires
      springTo(PULL_HOLD, SPRING_SETTLE, v);
      startRefresh();
    } else {
      // (a refresh that started some other way while the finger was down keeps the badge open)
      springTo(active ? PULL_HOLD : 0, SPRING_SNAP, v);
    }
  };

  // The system took the touch away (a gesture of its own, an incoming call): that is never a request to refresh.
  const onTouchCancel = () => {
    if (gesture.current) abandon();
  };

  return {
    handlers: { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel },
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
              <img
                src="/driplove-logo.webp"
                alt=""
                width={26}
                height={26}
                draggable={false}
                className={active ? 'ptr-hop' : undefined}
                style={{ width: 26, height: 26, objectFit: 'contain' }}
              />
            </div>
          </div>
        </div>
      </div>
    ),
  };
}
