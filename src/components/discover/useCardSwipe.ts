import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { haptic } from '@/lib/feel/haptics';
import { clamp, isArmed, springAt, springSettleMs, SPRING_SNAP, swipeProgress, throwKeyframes, throwPath, tiltFor, TILT_PER_PX, grabFactor, type ThrowBox } from '@/lib/feel/physics';

/**
 * Swipe-card gesture core for Discover. One implementation shared by touch,
 * mouse, pen and keyboard (Pointer Events), so the thresholds, fly-out and
 * snap-back are identical no matter how the card is moved.
 *
 * Platform rules (iOS WKWebView + Android System WebView):
 *  - the dragged element must have `touch-action: none` so neither browser
 *    steals the gesture for scrolling
 *  - a touch that starts within EDGE_GUARD px of the left/right screen edge is
 *    ignored, so the iOS edge swipe-back and Android gesture-nav keep working
 *  - touch pointers are captured implicitly by the browser; the mouse is captured
 *    explicitly, and only once a real drag begins (> CAPTURE_SLOP px), so plain
 *    taps still reach controls inside the card (photo taps, buttons)
 *  - pointercancel always snaps the card back (do NOT listen to lostpointercapture:
 *    releasing the implicit touch capture fires it and would cancel every drag)
 *
 * Performance model (unchanged from the previous inline version):
 *  - the card transform AND the heart/X stamps are written straight to the DOM
 *    inside a single requestAnimationFrame per frame - never through React state
 *  - React only hears about coarse changes (drag started/ended, direction
 *    flipped) through `onUiChange`, so the large Discover page does not
 *    re-render on every pointer move
 *
 * Feel model (src/lib/feel/physics.ts explains the why):
 *  - the card is an object, not an animation. It tracks the finger 1:1, leans by WHERE it was grabbed, and at release
 *    it keeps the finger's own velocity: a committed card is thrown from exactly where the hand left it, at exactly
 *    the hand's speed, then falls under gravity (the "drip"). How long it takes to leave is a result of the throw.
 *  - letting go short of the line springs back with a little overshoot, carrying the release velocity, and the card
 *    can be caught again mid-flight without jumping.
 *  - crossing the commit line is felt (an "arm" haptic) and seen (the stamp locks bigger); the stamp is driven by
 *    progress toward that line, so it is never already at full strength before the decision is made.
 *  - the card waiting behind rises a little as the front card is pulled away.
 */

export type SwipeDir = 'left' | 'right';

export const CARD_EXIT_MS = 620;
/**
 * The old fixed-time throw: a short push in the swipe direction, then gravity takes over and the card tips over and
 * falls completely out of view. Kept for the fallback paths (reduced motion, a card that cannot be copied, the
 * React-side transforms in the pages); the gesture itself now uses a velocity-true throw (see throwPath).
 */
export const CARD_EXIT_EASE = 'cubic-bezier(0.38, 0.1, 0.72, 0.5)';
export const CARD_REST_TRANSFORM = 'translate3d(0, 0, 0) rotate(0deg) scale(1)';
const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const SNAP_BACK = `transform 0.35s ${EASE_OUT}`;
const EDGE_GUARD = 16; // px - screen-edge strip left to the OS back gesture
const CAPTURE_SLOP = 6; // px of movement before the pointer is captured
const HOLD_SAFETY_MS = 1200; // longest a committed card waits for the parent to swap in the next one
/** A finger that has been still this long before lifting has no velocity (a pause is not a flick). */
const RELEASE_IDLE_MS = 90;
/** How the stamp pops when the card crosses the commit line. */
const STAMP_POP = 'transform 170ms cubic-bezier(0.34, 1.56, 0.64, 1), opacity 120ms ease-out';
const STAMP_POP_MS = 190;

// ---------------------------------------------------------------------------
// Pure helpers (unit tested)
// ---------------------------------------------------------------------------

/**
 * Horizontal distance that registers as a deliberate swipe on release: ~30% of the screen on touch (never under 100
 * or over 140 px) so a small nudge, a tap that wiggled, or a scroll never likes/passes anyone by accident.
 */
export function minSwipeDistance(viewportWidth: number, source: 'touch' | 'mouse'): number {
  return source === 'mouse' ? 100 : Math.min(Math.max(viewportWidth * 0.3, 100), 140);
}

/** A quick flick must still be a real gesture: fast, clearly sideways, and at least this far. */
const FLICK_MIN_DISTANCE = 70;
const FLICK_MIN_VELOCITY = 0.8; // px/ms

/**
 * Decide what a released drag means: 'left' / 'right' to commit, or null to snap back.
 * Rules (all must hold to commit): the move is mainly sideways (not a vertical drag / scroll), and it either went
 * far enough or was a fast flick that also travelled a real distance in the same direction.
 */
export function decideSwipe(opts: {
  deltaX: number;
  deltaY?: number;
  vx: number; // px/ms, smoothed
  viewportWidth: number;
  source: 'touch' | 'mouse';
}): SwipeDir | null {
  const { deltaX, deltaY = 0, vx, viewportWidth, source } = opts;
  const ax = Math.abs(deltaX);
  if (Math.abs(deltaY) > ax) return null; // mostly vertical: not a swipe
  const farEnough = ax > minSwipeDistance(viewportWidth, source);
  const isFlick = Math.abs(vx) > FLICK_MIN_VELOCITY && ax >= FLICK_MIN_DISTANCE && Math.sign(vx) === Math.sign(deltaX);
  if (!farEnough && !isFlick) return null;
  return deltaX > 0 ? 'right' : 'left';
}

/**
 * What letting go does. The "armed" cue is sticky (isArmed: it stays on for ARM_HYSTERESIS_PX after the commit line so it
 * does not flicker there), so a release that still SHOWS the armed look must commit - otherwise the stamp promises "letting
 * go now counts" and the card springs back because the finger eased off a few pixels. Everything else is decideSwipe.
 */
export function decideRelease(opts: {
  deltaX: number;
  deltaY?: number;
  vx: number;
  viewportWidth: number;
  source: 'touch' | 'mouse';
  /** The cue the person last saw (the hook's armed flag). */
  armed: boolean;
}): SwipeDir | null {
  const dir = decideSwipe(opts);
  if (dir) return dir;
  const { deltaX, deltaY = 0, viewportWidth, source, armed } = opts;
  if (!armed || Math.abs(deltaY) > Math.abs(deltaX)) return null;
  if (!isArmed(true, deltaX, minSwipeDistance(viewportWidth, source))) return null;
  return deltaX > 0 ? 'right' : 'left';
}

/**
 * Transform for the card while it follows the finger (free in both axes). `grab` = where the finger landed on the
 * card (-1 top edge .. +1 bottom edge): pulled by the top it leans into the travel, pulled by the bottom it swings
 * the other way. Without it the card leans with the travel.
 */
export function dragTransform(dx: number, dy: number, grab?: number | null): string {
  return `translate3d(${dx}px, ${dy}px, 0) rotate(${tiltFor(dx, grab)}deg) scale(1)`;
}

/** Transform for the fixed-time fly-away (fallbacks). `reduced` = plain slide + fade, no tilt/shrink. */
export function exitTransform(dir: SwipeDir, vw: number, vh: number, reduced = false): string {
  if (reduced) return `translate3d(${dir === 'right' ? vw * 1.5 : -vw * 1.5}px, 0, 0) rotate(0deg) scale(1)`;
  // Drifts out sideways while it drops past the bottom of the screen, tipping as it goes. Same size all the way
  // down (no shrinking), so it visibly falls instead of dissolving.
  const x = dir === 'right' ? vw * 0.85 : -vw * 0.85;
  const y = vh * 1.25;
  const rot = dir === 'right' ? 32 : -32;
  return `translate3d(${x}px, ${y}px, 0) rotate(${rot}deg) scale(0.96)`;
}

/**
 * Stamp (heart / X) look for a given horizontal drag distance. It is driven by how close the finger is to the COMMIT
 * line, not by raw pixels: nothing inside a small dead zone, growing steadily to full strength exactly where letting
 * go would commit, and a distinct, bigger "armed" look once past it - so the stamp tells you the decision is made
 * instead of being at full strength long before it is.
 */
export function stampLook(dist: number, dir: SwipeDir, commitDist = 100, armed = false): { opacity: number; transform: string } {
  const sign = dir === 'right' ? 1 : -1;
  if (armed) return { opacity: 1, transform: `scale(1.22) rotate(${sign * 9}deg)` };
  const p = swipeProgress(dist, commitDist);
  const opacity = Math.min(1, 0.9 * Math.sqrt(p) + 0.1 * p);
  const scale = 0.82 + 0.3 * p;
  const rot = sign * Math.min(Math.abs(dist) * 0.08, 9);
  return { opacity, transform: `scale(${scale}) rotate(${rot}deg)` };
}

const stampPopping = new WeakMap<HTMLElement, boolean>();

function setStamp(el: HTMLElement | null | undefined, look: { opacity: number; transform: string } | null, pop = false) {
  if (!el) return;
  // The transition is only on for the short moment the stamp pops (crossing the line); everywhere else the stamp
  // tracks the finger frame by frame with no easing.
  if (stampPopping.get(el) !== pop) {
    stampPopping.set(el, pop);
    el.style.transition = pop ? STAMP_POP : 'none';
  }
  if (look) {
    el.style.opacity = String(look.opacity);
    el.style.transform = look.transform;
  } else {
    el.style.opacity = '0';
  }
}

function lockStampEl(on: HTMLElement | null | undefined, off: HTMLElement | null | undefined, dir: SwipeDir) {
  setStamp(off, null);
  if (!on) return;
  stampPopping.set(on, false);
  on.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 120ms ease-out';
  on.style.opacity = '1';
  on.style.transform = `scale(1.3) rotate(${dir === 'right' ? 8 : -8}deg)`;
}

/** Marks the page as mid-swipe so decorative loops (card background icons) pause and cannot cost frames. */
function setSwiping(on: boolean) {
  if (typeof document === 'undefined') return;
  if (on) document.documentElement.setAttribute('data-dl-swiping', '');
  else document.documentElement.removeAttribute('data-dl-swiping');
}

/**
 * The falling card is a throwaway copy ("ghost") of the live card, so the live card is free at once: the next profile
 * is in place immediately and can be swiped straight away while earlier cards are still dropping off-screen.
 * Returns null when a copy cannot be made (the caller then falls back to animating the live card itself).
 */
let ghostStyleAdded = false;
/**
 * Keep the falling copy cheap: it only has to LOOK like the card for half a second. Images that are not on screen
 * (other photos in the carousel) are dropped so they are not decoded/painted again, and blur / animation effects are
 * switched off so the copy is a flat layer the GPU just moves.
 */
function slimGhost(card: HTMLElement, ghost: HTMLElement) {
  if (!ghostStyleAdded) {
    ghostStyleAdded = true;
    const st = document.createElement('style');
    st.textContent =
      // `filter` is kept: the photo's soft reflection and backdrop are blurred with it, and stripping it made the card
      // visibly change (sharp mirrored bands) the instant it was let go. A static blur inside a layer that is only
      // moved is drawn once, not per frame; backdrop-filter re-samples what is behind it every frame, so that goes.
      '.dl-card-ghost,.dl-card-ghost *{animation:none!important;transition:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important}' +
      '.dl-card-ghost video,.dl-card-ghost canvas{display:none!important}';
    document.head.appendChild(st);
  }
  ghost.classList.add('dl-card-ghost');
  try {
    const bounds = card.getBoundingClientRect();
    const src = card.querySelectorAll('img');
    const dst = ghost.querySelectorAll('img');
    if (src.length === dst.length) {
      src.forEach((img, i) => {
        const r = img.getBoundingClientRect();
        const visible = r.right > bounds.left + 4 && r.left < bounds.right - 4 && r.bottom > bounds.top + 4 && r.top < bounds.bottom - 4;
        if (!visible) dst[i].remove();
      });
    }
  } catch {
    /* cosmetic only */
  }
}

/**
 * While the card springs back, the page's own CSS transition on it must not smooth the per-frame writes (the page
 * re-applies one when the drag ends, and would lag every frame of the spring behind the real motion).
 */
let springStyleAdded = false;
function ensureSpringStyle() {
  if (springStyleAdded || typeof document === 'undefined') return;
  springStyleAdded = true;
  const st = document.createElement('style');
  st.textContent = '[data-dl-spring]{transition:none!important}';
  document.head.appendChild(st);
}

/**
 * Chrome (Android WebView) only gives a NEW <img> element its pixels a task or more after it is created, even for a
 * photo already on screen, unless that URL was loaded by an image request moments before; WebKit (iOS) serves it from
 * memory at once. Without this, the falling copy and the card that takes over each painted one or more black frames
 * on Android only. Loading the photos of the card in hand and of the card waiting behind it through a plain Image()
 * when a drag starts makes every new copy of them complete immediately, so both platforms show the same frames.
 * Only photos that are already loaded are touched (no new downloads); the last few are kept so they stay warm.
 */
const warmed = new Map<string, HTMLImageElement>();
function warmImages(roots: Array<ParentNode | null | undefined>) {
  if (typeof Image === 'undefined') return;
  for (const root of roots) {
    root?.querySelectorAll?.('img').forEach((img) => {
      const url = img.currentSrc || img.getAttribute('src');
      if (!url || !img.complete || !img.naturalWidth) return;
      const prev = warmed.get(url);
      warmed.delete(url);
      if (prev) {
        warmed.set(url, prev);
        return;
      }
      const w = new Image();
      w.decoding = 'async';
      w.src = url;
      warmed.set(url, w);
    });
  }
  while (warmed.size > 16) warmed.delete(warmed.keys().next().value as string);
}

type PreviewProp = 'transform' | 'borderRadius' | 'filter' | 'opacity' | 'transition';

/**
 * The card waiting behind (NextCardPreview) rests smaller, blurred and dimmed, and is meant to be at full size and
 * sharp the instant a swipe commits. The page's own re-render for that is low priority and often lands only after
 * the next card has already taken over, so for a frame or two the waiting card showed small and blurred and then
 * jumped. Reveal it here on the DOM in the same frame the card is thrown; returns an undo that puts back exactly
 * what the page had written (used when the swipe is handed on or refused).
 */
function revealPreviews(card: HTMLElement): (() => void) | null {
  const els = card.parentElement?.querySelectorAll<HTMLElement>(':scope > [data-next-card-preview]');
  if (!els || els.length === 0) return null;
  const saved: Array<[HTMLElement, PreviewProp, string]> = [];
  const set = (el: HTMLElement | null, prop: PreviewProp, value: string) => {
    if (!el) return;
    saved.push([el, prop, el.style[prop]]);
    el.style[prop] = value;
  };
  els.forEach((el) => {
    // It has been rising as the card was pulled (see setPreviewProgress); the last step to full size is eased so the
    // hand-over is a motion, not a pop.
    set(el, 'transition', 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)');
    set(el, 'transform', 'scale(1)');
    set(el, 'borderRadius', el.dataset.revealedRadius || '0px');
    set(el.querySelector<HTMLElement>(':scope > [data-ncp-blur]'), 'filter', 'none');
    set(el.querySelector<HTMLElement>(':scope > [data-ncp-tint]'), 'opacity', '0');
  });
  return () => {
    for (let i = saved.length - 1; i >= 0; i--) {
      const [el, prop, value] = saved[i];
      el.style[prop] = value;
    }
  };
}

/** The waiting card rises a little as the front card is pulled toward the commit line (p: 0..1). */
function setPreviewProgress(els: HTMLElement[], p: number) {
  const q = clamp(p, 0, 1);
  for (const el of els) {
    const rest = Number(el.dataset.restScale) || 0.94;
    el.style.transform = `scale(${rest + (1 - rest) * 0.65 * q})`;
  }
}

/**
 * The card's box where it rests (transform off). The card's CSS transition is switched off while it is read: with one
 * running, Chromium starts it from the pose of the LAST FRAME (the drag pose), so the box comes out tilted and shifted
 * (measured: about 28% wider and 75px off after a flick). WebKit does not do this.
 */
function measureAtRest(card: HTMLElement): DOMRect {
  const liveTransition = card.style.transition;
  const liveTransform = card.style.transform;
  card.style.transition = 'none';
  card.style.transform = 'none';
  const r = card.getBoundingClientRect();
  card.style.transform = liveTransform;
  card.style.transition = liveTransition;
  return r;
}

function launchGhost(card: HTMLElement, from: string, to: string, ms: number, ghosts: Set<HTMLElement>, detach: boolean, frames?: Keyframe[], restRect?: DOMRect | null): HTMLElement | null {
  const parent = detach ? document.body : card.parentElement;
  if (!parent || typeof card.cloneNode !== 'function') return null;
  const ghost = card.cloneNode(true) as HTMLElement;
  ghost.removeAttribute('id');
  ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  ghost.removeAttribute('data-dl-spring');
  slimGhost(card, ghost);
  const st = ghost.style;
  if (detach) {
    // Lives on <body> so it survives the page replacing the card (e.g. a re-keyed component). The ghost lines up with the
    // card where it RESTS: flyOut measured that before touching the card; measure it here only if it could not.
    const r = restRect ?? measureAtRest(card);
    st.position = 'fixed';
    st.left = `${r.left}px`;
    st.top = `${r.top}px`;
    st.width = `${r.width}px`;
    st.height = `${r.height}px`;
    st.zIndex = '9999';
  } else {
    st.position = 'absolute';
    st.left = `${card.offsetLeft}px`;
    st.top = `${card.offsetTop}px`;
    st.width = `${card.offsetWidth}px`;
    st.height = `${card.offsetHeight}px`;
    st.zIndex = '12';
  }
  st.margin = '0';
  st.pointerEvents = 'none';
  st.visibility = 'visible';
  st.opacity = '';
  st.transition = 'none';
  st.transform = (frames && frames[0] && (frames[0].transform as string)) || from;
  if (detach) parent.appendChild(ghost);
  else parent.insertBefore(ghost, card.nextSibling);
  ghosts.add(ghost);
  const remove = () => {
    ghosts.delete(ghost);
    ghost.remove();
  };
  // Web Animations drive the fall: runs on the compositor and starts on the very next frame, with no reliance on a
  // forced reflow to separate "start" from "end" the way a CSS transition needs.
  if (typeof ghost.animate === 'function') {
    try {
      const anim =
        frames && frames.length > 1
          ? // the velocity-true throw: one keyframe per frame, played linearly
            ghost.animate(frames, { duration: ms, easing: 'linear', fill: 'forwards' })
          : ghost.animate([{ transform: from }, { transform: to }], { duration: ms, easing: CARD_EXIT_EASE, fill: 'forwards' });
      anim.onfinish = remove;
    } catch {
      st.transform = to;
    }
  } else {
    st.transform = to;
  }
  window.setTimeout(remove, ms + 80);
  return ghost;
}

function prefersReducedMotion(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.documentElement.dataset.motion === 'reduced') return true;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export interface SwipeUiPatch {
  isDragging?: boolean;
  swipeDirection?: SwipeDir | null;
  swipeDistance?: number;
}

/** Distance/stamps already update on the DOM; only direction changes need a page render. */
export function swipeUiPatch(previous: SwipeDir | null, direction: SwipeDir, distance: number): SwipeUiPatch | null {
  return previous === direction ? null : { swipeDirection: direction, swipeDistance: distance };
}

interface Options {
  /** The element that moves with the finger. */
  cardRef: React.RefObject<HTMLElement>;
  /** Heart shown while dragging right / X shown while dragging left (optional). */
  likeStampRef?: React.RefObject<HTMLElement>;
  passStampRef?: React.RefObject<HTMLElement>;
  /** True while something else (e.g. the report modal) must own touches. */
  isBlocked: () => boolean;
  /** Coarse UI state for the surrounding page (wrap in startTransition). */
  onUiChange: (patch: SwipeUiPatch) => void;
  /** A committed card started flying away / finished and was handed on. */
  onExitStart: (dir: SwipeDir) => void;
  onExitEnd: () => void;
  /** The fly-away finished: perform the like / pass. */
  onCommit: (dir: SwipeDir) => void;
  /**
   * Keep the card off-screen after onCommit instead of snapping it back to rest.
   * For decks whose parent advances asynchronously (it waits on the network, then swaps
   * in the next card): the old card must not flash back first. If the parent never
   * advances (limit reached, error) call `restore()` to bring the card back.
   */
  holdAfterCommit?: boolean;
  /** The page replaces the card element when the next profile arrives: let the falling copy live on <body>. */
  detachGhost?: boolean;
  /**
   * 'free' (default): the card follows the finger in both axes (Discover, Circle).
   * 'x': horizontal only - for cards that must also scroll vertically (set `touch-action: pan-y` on the element; the
   * browser then cancels the gesture on a vertical pan and the card springs back).
   */
  axis?: 'free' | 'x';
  /** Touch feedback at the commit line and on release. Default true. */
  haptics?: boolean;
  /**
   * A veto asked at the moment of release: return false when this swipe is not allowed right now (daily limit used up,
   * not loaded yet...). A refused swipe is NOT thrown away and brought back a second later: the card springs back like
   * any other short drag, and `onRefuse` tells the page why - the page owns the feedback (touch, toast or screen), because
   * only it knows the reason ("still loading" should not buzz like "you are out of swipes").
   */
  canCommit?: (dir: SwipeDir) => boolean;
  onRefuse?: (dir: SwipeDir) => void;
}

export function useCardSwipe(options: Options) {
  // Latest options without re-creating handlers (the page re-renders a lot).
  const opts = useRef(options);
  useLayoutEffect(() => {
    opts.current = options;
  });

  const settleTimer = useRef<number | null>(null);
  const restoreRef = useRef<(() => void) | null>(null);
  const start = useRef({ x: 0, y: 0 });
  const delta = useRef({ x: 0, y: 0 });
  const dragging = useRef(false);
  const exiting = useRef(false);
  const rafId = useRef<number | null>(null);
  const exitTimer = useRef<number | null>(null);
  // The frame between "the card was thrown" and "the page is told" (ghost path); unmounting inside it must cancel it too.
  const throwFrame = useRef<number | null>(null);
  const lastPushed = useRef<{ dir: SwipeDir | null; dist: number }>({ dir: null, dist: 0 });
  const velocity = useRef({ lastX: 0, lastY: 0, lastT: 0, vx: 0, vy: 0 });
  const maxMove = useRef(0);
  const sourceRef = useRef<'touch' | 'mouse'>('touch');
  const pointerId = useRef<number | null>(null);
  const captured = useRef(false);
  const ghosts = useRef<Set<HTMLElement>>(new Set());
  const previewUndo = useRef<(() => void) | null>(null);
  /** Where the finger landed on the card: -1 top .. +1 bottom. Decides which way it leans. */
  const grabRef = useRef<number | null>(null);
  /** The finger is past the commit line: letting go commits. */
  const armed = useRef(false);
  const stampPopUntil = useRef(0);
  /** The cards waiting behind this one (they rise a little as it is pulled away). */
  const previewEls = useRef<HTMLElement[]>([]);
  /** The spring-back in progress (so it can be caught mid-flight). */
  const snap = useRef<{ raf: number | null; pose: { x: number; y: number; rot: number } }>({ raf: null, pose: { x: 0, y: 0, rot: 0 } });
  const undoPreviewReveal = () => {
    const undo = previewUndo.current;
    previewUndo.current = null;
    undo?.();
  };

  const cancelFrame = () => {
    if (rafId.current !== null) {
      cancelAnimationFrame(rafId.current);
      rafId.current = null;
    }
  };

  const stopSnap = () => {
    const s = snap.current;
    if (s.raf !== null) {
      cancelAnimationFrame(s.raf);
      s.raf = null;
    }
    opts.current.cardRef.current?.removeAttribute('data-dl-spring');
  };

  /**
   * Let go short of the line: the card springs back to rest, starting at the speed the finger had (so it never stalls
   * or kicks), overshooting a little and settling. Driven frame by frame so it can be caught again mid-flight.
   */
  const springBack = (x0: number, y0: number, vx: number, vy: number) => {
    const card = opts.current.cardRef.current;
    if (!card) return;
    const swipeAxis = opts.current.axis === 'x';
    const yStart = swipeAxis ? 0 : y0;
    const rot0 = tiltFor(x0, grabRef.current);
    if (prefersReducedMotion() || (Math.abs(x0) < 0.5 && Math.abs(yStart) < 0.5)) {
      card.style.transition = SNAP_BACK;
      card.style.transform = CARD_REST_TRANSFORM;
      setPreviewProgress(previewEls.current, 0);
      return;
    }
    ensureSpringStyle();
    stopSnap();
    card.setAttribute('data-dl-spring', '');
    card.style.transition = 'none';
    const vyEff = swipeAxis ? 0 : vy;
    // the lean changes with x, so its rate follows the finger's horizontal speed
    const vr = TILT_PER_PX * grabFactor(grabRef.current) * vx;
    const settle = Math.max(
      springSettleMs(SPRING_SNAP, x0, 0, vx),
      springSettleMs(SPRING_SNAP, yStart, 0, vyEff),
      springSettleMs(SPRING_SNAP, rot0, 0, vr),
    );
    const commit = minSwipeDistance(window.innerWidth, sourceRef.current);
    const t0 = performance.now();
    snap.current.pose = { x: x0, y: yStart, rot: rot0 };
    const tick = (ts: number) => {
      const s = snap.current;
      const t = Math.max(0, (ts || performance.now()) - t0);
      if (t >= settle) {
        card.style.transform = CARD_REST_TRANSFORM;
        s.raf = null;
        s.pose = { x: 0, y: 0, rot: 0 };
        card.removeAttribute('data-dl-spring');
        setPreviewProgress(previewEls.current, 0);
        return;
      }
      const px = springAt(SPRING_SNAP, x0, 0, vx, t).x;
      const py = springAt(SPRING_SNAP, yStart, 0, vyEff, t).x;
      const pr = springAt(SPRING_SNAP, rot0, 0, vr, t).x;
      s.pose = { x: px, y: py, rot: pr };
      card.style.transform = `translate3d(${px}px, ${py}px, 0) rotate(${pr}deg) scale(1)`;
      setPreviewProgress(previewEls.current, Math.abs(px) / commit);
      s.raf = requestAnimationFrame(tick);
    };
    snap.current.raf = requestAnimationFrame(tick);
  };

  const begin = (x: number, y: number, t: number, source: 'touch' | 'mouse') => {
    if (opts.current.isBlocked() || exiting.current) return false;
    sourceRef.current = source;
    // Caught mid-spring: the card is where it is, the drag simply carries on from there (no jump to centre).
    let offX = 0;
    let offY = 0;
    if (snap.current.raf !== null) {
      offX = snap.current.pose.x;
      offY = snap.current.pose.y;
      stopSnap();
    }
    start.current = { x: x - offX, y: y - offY };
    delta.current = { x: offX, y: offY };
    maxMove.current = 0;
    velocity.current = { lastX: x, lastY: y, lastT: t, vx: 0, vy: 0 };
    armed.current = false;
    stampPopUntil.current = 0;
    // Drop any snap-back still easing so the card tracks the finger 1:1.
    const card = opts.current.cardRef.current;
    grabRef.current = null;
    if (card) {
      card.style.transition = 'none';
      try {
        // where on the card the finger landed decides which way it leans (top: with the travel, bottom: against it)
        const r = card.getBoundingClientRect();
        if (r.height > 0) grabRef.current = clamp((y - (r.top + r.height / 2)) / (r.height / 2), -1, 1);
        previewEls.current = Array.from(card.parentElement?.querySelectorAll<HTMLElement>(':scope > [data-next-card-preview]') ?? []);
        warmImages([card, ...previewEls.current]);
      } catch {
        /* cosmetic only */
      }
    }
    dragging.current = true;
    setSwiping(true);
    lastPushed.current = { dir: null, dist: 0 };
    opts.current.onUiChange({ isDragging: true, swipeDirection: null, swipeDistance: 0 });
    return true;
  };

  const move = (x: number, y: number, t: number) => {
    if (!dragging.current) return;
    const vel = velocity.current;
    const dt = t - vel.lastT;
    if (dt > 0) {
      vel.vx = 0.8 * ((x - vel.lastX) / dt) + 0.2 * vel.vx;
      vel.vy = 0.8 * ((y - vel.lastY) / dt) + 0.2 * vel.vy;
      vel.lastX = x;
      vel.lastY = y;
      vel.lastT = t;
    }
    delta.current = { x: x - start.current.x, y: y - start.current.y };
    maxMove.current = Math.max(maxMove.current, Math.abs(delta.current.x), Math.abs(delta.current.y));
    if (rafId.current !== null) return;
    rafId.current = requestAnimationFrame((ts) => {
      rafId.current = null;
      // The drag may have ended (and an exit started) before this frame ran;
      // writing now would stomp the exit transform.
      if (!dragging.current) return;
      const { x: dx, y: dyRaw } = delta.current;
      const o = opts.current;
      const dy = o.axis === 'x' ? 0 : dyRaw;
      if (o.cardRef.current) o.cardRef.current.style.transform = dragTransform(dx, dy, grabRef.current);

      const dir: SwipeDir = dx > 0 ? 'right' : 'left';
      const dist = Math.abs(dx);
      const commit = minSwipeDistance(window.innerWidth, sourceRef.current);

      // The commit line: crossing it is felt (haptic) and seen (the stamp locks bigger). A mostly-vertical drag never arms.
      const wasArmed = armed.current;
      const nowArmed = isArmed(wasArmed, dist, commit) && Math.abs(dyRaw) <= dist;
      if (nowArmed !== wasArmed) {
        armed.current = nowArmed;
        stampPopUntil.current = ts + STAMP_POP_MS;
        if (nowArmed && o.haptics !== false) haptic('arm');
      }
      const pop = ts < stampPopUntil.current;

      // Stamps follow the finger every frame, straight on the DOM.
      setStamp(o.likeStampRef?.current, dir === 'right' ? stampLook(dist, 'right', commit, armed.current) : null, pop);
      setStamp(o.passStampRef?.current, dir === 'left' ? stampLook(dist, 'left', commit, armed.current) : null, pop);
      setPreviewProgress(previewEls.current, dist / commit);

      // The stamps and waiting card already track distance directly above.
      // Publishing distance every 16px re-rendered the entire Discover page
      // repeatedly during a drag, even though no React view uses that distance.
      const lp = lastPushed.current;
      const patch = swipeUiPatch(lp.dir, dir, dist);
      if (patch) {
        lastPushed.current = { dir, dist };
        o.onUiChange(patch);
      }
    });
  };

  const resetStamps = useCallback(() => {
    setSwiping(false);
    const o = opts.current;
    for (const el of [o.likeStampRef?.current, o.passStampRef?.current]) {
      if (el) {
        stampPopping.set(el, false);
        el.style.transition = 'none';
      }
    }
    setStamp(o.likeStampRef?.current, null);
    setStamp(o.passStampRef?.current, null);
    armed.current = false;
    stampPopUntil.current = 0;
  }, []);

  /** While the card falls, the decision stays on it at full strength (heart = like, X = pass) so it is always clear what was chosen. */
  const lockStamp = useCallback((dir: SwipeDir) => {
    const o = opts.current;
    lockStampEl(dir === 'right' ? o.likeStampRef?.current : o.passStampRef?.current, dir === 'right' ? o.passStampRef?.current : o.likeStampRef?.current, dir);
  }, []);

  /**
   * Fly the card away in `dir`, then hand the decision to the page. `release` = where the finger left the card and how
   * fast it was moving: the throw starts exactly there, at exactly that speed.
   */
  const flyOut = useCallback((dir: SwipeDir, release?: { x: number; y: number; vx: number; vy: number }) => {
    if (exiting.current) return;
    exiting.current = true;
    const o = opts.current;
    const reduced = prefersReducedMotion();
    const card = o.cardRef.current;
    const rel = release ?? { x: 0, y: 0, vx: 0, vy: 0 };

    // The throw itself: starts where the hand let go, at the hand's speed, then gravity. Its duration is a result.
    let path: ReturnType<typeof throwPath> | null = null;
    let restRect: DOMRect | null = null;
    if (card && !reduced) {
      try {
        // measured before the card is touched at all (and handed to the ghost, so it is not measured twice)
        const r = measureAtRest(card);
        restRect = r;
        const box: ThrowBox | undefined = r.width > 0 && r.height > 0 ? { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height } : undefined;
        path = throwPath({
          dir: dir === 'right' ? 1 : -1,
          x0: rel.x,
          y0: o.axis === 'x' ? 0 : rel.y,
          vx: rel.vx,
          vy: o.axis === 'x' ? 0 : rel.vy,
          grab: grabRef.current,
          vw: window.innerWidth,
          vh: window.innerHeight,
          box,
        });
      } catch {
        path = null;
      }
    }
    const ms = reduced ? 140 : path ? Math.round(path.duration) : CARD_EXIT_MS;
    const liveTransform = card?.style.transform || CARD_REST_TRANSFORM; // where the finger left the card
    if (o.haptics !== false) haptic(dir === 'right' ? 'medium' : 'light');
    if (card) {
      // Written directly: the live transform was set imperatively, so React's
      // own style update alone can land a frame late and the card would spring
      // back to centre before vanishing.
      card.style.transition = reduced ? `transform ${ms}ms ease-out, opacity ${ms}ms ease-out` : `transform ${ms}ms ${CARD_EXIT_EASE}`;
      card.style.transform = exitTransform(dir, window.innerWidth, window.innerHeight, reduced);
      if (reduced) card.style.opacity = '0';
    }
    lockStamp(dir);
    if (card) {
      undoPreviewReveal();
      try {
        previewUndo.current = revealPreviews(card);
      } catch {
        /* cosmetic only */
      }
    }
    o.onExitStart(dir);

    // Fast path: drop a copy of the card and hand the decision on straight away.
    if (card && !reduced) {
      const from = liveTransform;
      const frames = path ? (throwKeyframes(path) as unknown as Keyframe[]) : undefined;
      const ghost = launchGhost(card, from, exitTransform(dir, window.innerWidth, window.innerHeight), ms, ghosts.current, !!o.detachGhost, frames, restRect);
      if (ghost) {
        card.style.visibility = 'hidden';
        card.style.transition = 'none';
        card.style.transform = CARD_REST_TRANSFORM;
        resetStamps(); // the live card's heart / X start clean for the next profile
        // Let the first frame of the fall paint BEFORE the page does its (heavy) re-render for the next profile,
        // so the drop starts instantly and the main thread is free for the next touch as soon as possible.
        throwFrame.current = requestAnimationFrame(() => {
          throwFrame.current = null;
          exitTimer.current = window.setTimeout(() => {
            exitTimer.current = null;
            opts.current.onCommit(dir);
            // The parent swaps in the next card (settle()); if it never does (limit reached, error) bring the card back.
            settleTimer.current = window.setTimeout(() => {
              settleTimer.current = null;
              if (exiting.current) restoreRef.current?.();
            }, HOLD_SAFETY_MS);
          }, 0);
        });
        return;
      }
    }

    exitTimer.current = window.setTimeout(() => {
      exitTimer.current = null;
      const cur = opts.current;
      cur.onCommit(dir);
      if (cur.holdAfterCommit) {
        // Card stays gone until the parent swaps it (settle()) or restore() runs. Safety net: if the parent never
        // advances, bring the card back rather than leaving an empty screen.
        settleTimer.current = window.setTimeout(() => {
          settleTimer.current = null;
          if (exiting.current) restoreRef.current?.();
        }, HOLD_SAFETY_MS);
        return;
      }
      // Reset the (reused) card in place so the next profile appears without
      // flying in from off-screen.
      const c = cur.cardRef.current;
      resetStamps();
      if (c) {
        c.style.transition = 'none';
        c.style.transform = CARD_REST_TRANSFORM;
        c.style.opacity = '';
      }
      undoPreviewReveal();
      setPreviewProgress(previewEls.current, 0);
      cur.onExitEnd();
      exiting.current = false;
    }, ms);
  }, [resetStamps, lockStamp]);

  /**
   * With `holdAfterCommit`: the parent has swapped in the next card - put the (reused) element back at
   * rest instantly, with no transition, so the new card appears in place the same frame it renders.
   * Safe to call at any time; does nothing unless a swipe is waiting to be handed on.
   */
  const settle = useCallback(() => {
    if (!exiting.current) return;
    if (settleTimer.current !== null) {
      window.clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
    const cur = opts.current;
    const c = cur.cardRef.current;
    resetStamps();
    if (c) {
      c.style.transition = 'none';
      c.style.transform = CARD_REST_TRANSFORM;
      c.style.opacity = '';
      c.style.visibility = '';
      // Make the browser register this jump BEFORE onExitEnd lets React put the card's transition back; otherwise
      // both land in one style recalc and the card slides in from off-screen instead of appearing in place.
      void c.offsetWidth;
    }
    undoPreviewReveal();
    // The waiting card goes back to its resting size explicitly (undoing the reveal restores whatever it was mid-drag).
    setPreviewProgress(previewEls.current, 0);
    cur.onExitEnd();
    exiting.current = false;
  }, [resetStamps]);

  /** Bring a held (flown-away) card back to rest - used when the parent did not advance. */
  const restore = useCallback(() => {
    if (settleTimer.current !== null) {
      window.clearTimeout(settleTimer.current);
      settleTimer.current = null;
    }
    const o = opts.current;
    const c = o.cardRef.current;
    resetStamps();
    if (c) {
      c.style.transition = `transform 0.35s ${EASE_OUT}, opacity 0.2s ease-out`;
      c.style.transform = CARD_REST_TRANSFORM;
      c.style.opacity = '';
      c.style.visibility = '';
    }
    undoPreviewReveal();
    setPreviewProgress(previewEls.current, 0);
    o.onExitEnd();
    exiting.current = false;
  }, [resetStamps]);
  useLayoutEffect(() => {
    restoreRef.current = restore;
    return () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    };
  }, [restore]);

  /** True when the page vetoes this swipe (and has been told why through onRefuse). */
  const refuses = (dir: SwipeDir): boolean => {
    const o = opts.current;
    if (!o.canCommit || o.canCommit(dir)) return false;
    o.onRefuse?.(dir);
    return true;
  };

  const finish = (endX: number, source: 'touch' | 'mouse', t: number) => {
    if (!dragging.current) return;
    dragging.current = false;
    cancelFrame(); // a frame left queued would overwrite the exit transform
    lastPushed.current = { dir: null, dist: 0 };
    const x0 = endX - start.current.x;
    const y0 = delta.current.y;
    delta.current = { x: 0, y: 0 };
    // A finger that paused before lifting is not flicking: only a release that is still moving carries speed.
    const moving = t - velocity.current.lastT <= RELEASE_IDLE_MS;
    const vx = moving ? velocity.current.vx : 0;
    const vy = moving ? velocity.current.vy : 0;
    const o = opts.current;
    const dir = decideRelease({
      deltaX: x0,
      deltaY: y0,
      vx,
      viewportWidth: window.innerWidth,
      source,
      armed: armed.current,
    });
    o.onUiChange({ isDragging: false, swipeDirection: null, swipeDistance: 0 });
    // A refused swipe is handled exactly like a drag that did not reach the line: the card never leaves, it springs back.
    if (dir && !refuses(dir)) {
      flyOut(dir, { x: x0, y: y0, vx, vy });
    } else {
      resetStamps();
      springBack(x0, y0, vx, vy);
    }
  };

  const cancel = () => {
    if (!dragging.current) return;
    dragging.current = false;
    cancelFrame();
    lastPushed.current = { dir: null, dist: 0 };
    const x0 = delta.current.x;
    const y0 = delta.current.y;
    delta.current = { x: 0, y: 0 };
    resetStamps();
    springBack(x0, y0, 0, 0);
    opts.current.onUiChange({ isDragging: false, swipeDirection: null, swipeDistance: 0 });
  };

  // ---- pointer (touch, mouse, pen) ----------------------------------------
  const releaseCapture = (el: Element | null, id: number | null) => {
    if (!el || id === null || !captured.current) return;
    try {
      if (el.hasPointerCapture?.(id)) el.releasePointerCapture(id);
    } catch {
      /* already released */
    }
    captured.current = false;
  };

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (!e.isPrimary) return;
    if (pointerId.current !== null) {
      // A new PRIMARY pointer can only go down once the previous one is gone, so that pointer's up/cancel never reached
      // us (the card was hidden or unmounted mid-drag, or a mouse button was let go outside the window). Let go of the
      // stale drag - otherwise this lock would ignore every future touch and the deck would be dead.
      pointerId.current = null;
      captured.current = false;
      if (dragging.current) cancel();
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.pointerType === 'touch') {
      const w = window.innerWidth;
      if (e.clientX < EDGE_GUARD || e.clientX > w - EDGE_GUARD) return;
    }
    if (!begin(e.clientX, e.clientY, e.timeStamp, e.pointerType === 'mouse' ? 'mouse' : 'touch')) return;
    pointerId.current = e.pointerId;
    captured.current = false;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerId !== pointerId.current) return;
    if (e.pointerType === 'mouse' && !captured.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > CAPTURE_SLOP) {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
        captured.current = true;
      } catch {
        /* capture is best-effort */
      }
    }
    move(e.clientX, e.clientY, e.timeStamp);
  }, []);

  const onPointerUp = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerId !== pointerId.current) return;
    pointerId.current = null;
    releaseCapture(e.currentTarget, e.pointerId);
    finish(e.clientX, sourceRef.current, e.timeStamp);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The browser/OS took the gesture over (system gesture, incoming call, capture lost):
  // there is no pointerup, so snap back instead of leaving the card stuck mid-drag.
  const onPointerCancel = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerId !== pointerId.current) return;
    pointerId.current = null;
    releaseCapture(e.currentTarget, e.pointerId);
    cancel();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Never leave frames or timers behind.
  useEffect(
    () => () => {
      cancelFrame();
      stopSnap();
      setSwiping(false);
      if (exitTimer.current !== null) window.clearTimeout(exitTimer.current);
      if (throwFrame.current !== null) cancelAnimationFrame(throwFrame.current);
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
      ghosts.current.forEach((g) => { if (g.parentElement !== document.body) g.remove(); });
      ghosts.current.clear();
    },
    [],
  );

  return {
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel },
    /** Same fly-away as a gesture - for keyboard / future buttons. */
    commitSwipe: useCallback(
      (dir: SwipeDir) => {
        if (dragging.current || opts.current.isBlocked()) return;
        if (refuses(dir)) return;
        stopSnap();
        flyOut(dir);
      },
      [flyOut],
    ),
    restore,
    settle,
    isExiting: () => exiting.current,
    /** True if the last gesture moved enough that a trailing click is not a tap. */
    didDrag: () => maxMove.current > 10,
  };
}
