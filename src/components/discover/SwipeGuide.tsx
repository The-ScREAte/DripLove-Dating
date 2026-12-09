import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Heart, Pointer, X } from 'lucide-react';
import { haptic, swipeProgress } from '@/lib/feel';
import { CARD_REST_TRANSFORM, dragTransform, minSwipeDistance, stampLook, useCardSwipe, type SwipeDir } from './useCardSwipe';
import { DEMO_GRAB, catchPose, demoFrameAt, dismissAfterMs, type DemoFrame } from './swipeGuideDemo';

/**
 * First-run swipe guide for the Discover (DripCheck) tab.
 *
 * It is a card laid over the deck, and it is swiped with the SAME gesture engine as the real cards (a separate
 * useCardSwipe instance), so the first swipe a person ever makes teaches the real feel: the card follows the finger
 * 1:1, leans by where it was grabbed, locks its stamp at the commit line (arm haptic), springs back with a little
 * overshoot if let go short of the line and can be caught again mid-flight, and a committed card is thrown from
 * where the hand let go, at the hand's speed, then falls.
 *
 * While nobody is touching it, a hand demonstrates exactly that (see swipeGuideDemo.ts): grabs the card, drags it
 * toward the like side so the stamp fills and locks on the line, eases back, lets go, and the card springs home;
 * then the same toward the pass side. The demo makes no haptics (a phone that vibrates untouched is confusing) and
 * stops the moment a finger lands - the card stays exactly where it was caught - and starts again only if that
 * finger lets go without throwing the card.
 *
 * INVARIANTS (DiscoverPage depends on these):
 *  - Nothing in here touches the real card or counts as a like / pass: this component has no access to the deck.
 *  - It renders as `absolute inset-0` inside the Discover container (not fixed to the viewport): that box already
 *    excludes the small gap above the nav, so inset-0 lands exactly where the real card's edges do.
 *  - z-[10000], one above DiscoverTopBar's z-[9999]. The top bar portals its tabs to document.body as a LATER DOM
 *    sibling of the app root, so at an equal z-index it wins the paint-order tie and shows through the overlay's top
 *    strip. A strictly higher z-index removes the tie instead of depending on DOM order.
 *  - While it is mounted it carries role="dialog" - for its whole life, including the moments after the throw: the
 *    deck's own arrow-key shortcut (DiscoverPage ignores keys while a dialog is open) would otherwise see the role
 *    vanish between this component's key handler and its own and swipe the real card. Its own arrow keys dismiss it.
 *  - The popup coordinator (open / once per account / 25 s auto-close) stays in DiscoverPage: this component only
 *    calls `onDismiss` once the card has been thrown and the confirmation has been seen.
 *
 * Motion tiers (<html data-motion>, see src/motion.css): "full" runs everything; "lite" drops the decorative extras
 * (the legend icons following the card); "reduced" (or prefers-reduced-motion) shows a still hint instead of the
 * looping demo, and the card itself moves the way the real card does in reduced motion (a short plain slide).
 */

interface SwipeGuideProps {
  /** Close the guide (the popup coordinator unmounts it). Called once, after the throw and the confirmation. */
  onDismiss: () => void;
}

type MotionTier = 'full' | 'lite' | 'reduced';

function readMotionTier(): MotionTier {
  if (typeof document === 'undefined') return 'full';
  const m = document.documentElement.dataset.motion;
  if (m === 'reduced') return 'reduced';
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'reduced';
  } catch {
    /* no matchMedia: treat as full */
  }
  return m === 'lite' ? 'lite' : 'full';
}

function useMotionTier(): MotionTier {
  const [tier, setTier] = useState<MotionTier>(readMotionTier);
  useEffect(() => {
    let mq: MediaQueryList | null = null;
    try {
      mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    } catch {
      mq = null;
    }
    const update = () => setTier(readMotionTier());
    mq?.addEventListener?.('change', update);
    return () => mq?.removeEventListener?.('change', update);
  }, []);
  return tier;
}

// ---------------------------------------------------------------------------
// Timings
// ---------------------------------------------------------------------------

/** Rest before the very first sweep: the entrance finishes and the tagline gets read first. */
const FIRST_LEAD_MS = 700;
/** After a finger lets go without throwing: the card has settled, then the demo waits this long before it plays again. */
const RESUME_AFTER_MS = 1100;
/** Safety: never wait longer than this for the spring-back to finish before scheduling the demo again. */
const SETTLE_WAIT_MAX_MS = 2000;
/** Committed: the payoff haptic lands once the card is clearly on its way. */
const SUCCESS_HAPTIC_MS = 150;
/** Committed: the confirmation appears as the card clears the middle of the screen. */
const CONFIRM_IN_MS = 140;
/** The confirmation fades over this long, just before the guide closes. */
const CONFIRM_LEAVE_MS = 160;

/** How the demo's stamp pops when the card reaches the line (same curve as the real card's, see useCardSwipe). */
const STAMP_POP = 'transform 170ms cubic-bezier(0.34, 1.56, 0.64, 1), opacity 120ms ease-out';
const STAMP_POP_MS = 190;

// ---------------------------------------------------------------------------
// The demo runner: plays the pure schedule onto the DOM (transform / opacity only, no React state per frame)
// ---------------------------------------------------------------------------

type PointerKind = 'touch' | 'mouse';

/** The kind of pointer this device mostly has: the demo is drawn against the commit line that pointer would meet. */
function primaryPointer(): PointerKind {
  try {
    return window.matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse';
  } catch {
    return 'touch';
  }
}

interface DemoRunner {
  /** Play the demo from the top; `leadMs` of stillness first. */
  start(leadMs: number): void;
  stop(): void;
  /** Forget everything the demo drew on the hand / legend (the CSS defaults - hidden, or the still hint - apply again). */
  clear(): void;
  running(): boolean;
  /** Where the card is right now (px, + = right), as the demo last drew it. */
  pose(): number;
}

interface RunnerTargets {
  card: React.RefObject<HTMLElement>;
  like: React.RefObject<HTMLElement>;
  pass: React.RefObject<HTMLElement>;
  hand: React.RefObject<HTMLElement>;
  /** the two legend icons: they follow the card on the way out (written as CSS variables on this element only) */
  legend: React.RefObject<HTMLElement>;
  /** decorative extras (legend icons following the card) only on "full" */
  rich: () => boolean;
}

function paintStamp(el: HTMLElement | null, look: { opacity: number; transform: string } | null, pop: boolean) {
  if (!el) return;
  const want = pop ? STAMP_POP : 'none';
  if (el.style.transition !== want) el.style.transition = want;
  if (look) {
    el.style.opacity = String(look.opacity);
    el.style.transform = look.transform;
  } else if (el.style.opacity !== '0') {
    el.style.opacity = '0';
  }
}

function createDemoRunner(targets: RunnerTargets): DemoRunner {
  let raf = 0;
  let t = 0;
  let last = 0;
  let running = false;
  let kind: PointerKind = 'touch';
  let x = 0;
  let armed = false;
  let popUntil = 0;
  // what was last written, so a still frame costs nothing
  const shown = { x: NaN, hand: NaN, press: NaN, like: NaN, pass: NaN, stamp: '' };

  const apply = (f: DemoFrame, ts: number) => {
    const card = targets.card.current;
    if (!card) return;
    const commit = minSwipeDistance(window.innerWidth, kind);

    if (f.x !== shown.x) {
      card.style.transform = f.x === 0 ? CARD_REST_TRANSFORM : dragTransform(f.x, 0, DEMO_GRAB);
      shown.x = f.x;
      x = f.x;
    }

    // The stamp follows progress to the line and locks on it - the same law (stampLook) the real card uses.
    if (f.armed !== armed) {
      armed = f.armed;
      popUntil = ts + STAMP_POP_MS;
    }
    const dist = Math.abs(f.x);
    const pop = ts < popUntil;
    const stampKey = `${f.x > 0 ? 'r' : f.x < 0 ? 'l' : '-'}${dist.toFixed(2)}${f.armed ? 'a' : ''}${pop ? 'p' : ''}`;
    if (stampKey !== shown.stamp) {
      shown.stamp = stampKey;
      paintStamp(targets.like.current, f.x > 0 ? stampLook(dist, 'right', commit, f.armed) : null, pop);
      paintStamp(targets.pass.current, f.x < 0 ? stampLook(dist, 'left', commit, f.armed) : null, pop);
    }

    const hand = targets.hand.current;
    if (hand && (f.hand !== shown.hand || f.press !== shown.press)) {
      shown.hand = f.hand;
      shown.press = f.press;
      hand.style.setProperty('--sg-o', f.hand.toFixed(3));
      hand.style.setProperty('--sg-press', f.press.toFixed(3));
    }

    // The legend icon on the side the card is heading toward swells (the other dims): ties "heart = right" to the motion.
    const legend = targets.legend.current;
    if (legend && targets.rich()) {
      const p = swipeProgress(dist, commit);
      const like = f.x > 0 ? Math.round(p * 1000) / 1000 : 0;
      const pass = f.x < 0 ? Math.round(p * 1000) / 1000 : 0;
      if (like !== shown.like) {
        shown.like = like;
        legend.style.setProperty('--sg-like', String(like));
      }
      if (pass !== shown.pass) {
        shown.pass = pass;
        legend.style.setProperty('--sg-pass', String(pass));
      }
    }
  };

  const frame = (ts: number) => {
    raf = 0;
    if (!running) return;
    // A stalled frame (tab hidden, long task) must not skip the story ahead: advance at most ~3 frames.
    const dt = last ? Math.min(48, Math.max(0, ts - last)) : 16;
    last = ts;
    t += dt;
    apply(demoFrameAt(t, minSwipeDistance(window.innerWidth, kind)), ts);
    raf = requestAnimationFrame(frame);
  };

  /** forget what was last written (the next frame writes everything again) */
  const forget = () => {
    shown.x = NaN;
    shown.hand = NaN;
    shown.press = NaN;
    shown.like = NaN;
    shown.pass = NaN;
    shown.stamp = '';
    armed = false;
    popUntil = 0;
  };
  /** a restart must not flash whatever the hand / legend were showing when the demo was last stopped */
  const resetVisuals = () => {
    targets.hand.current?.style.setProperty('--sg-o', '0');
    targets.hand.current?.style.setProperty('--sg-press', '0');
    targets.legend.current?.style.setProperty('--sg-like', '0');
    targets.legend.current?.style.setProperty('--sg-pass', '0');
    forget();
  };

  return {
    start(leadMs) {
      if (running) return;
      const card = targets.card.current;
      if (!card) return;
      // The hook may have left a CSS transition on the card (its own snap-back); the demo writes every frame itself.
      card.style.transition = 'none';
      card.removeAttribute('data-dl-spring');
      resetVisuals();
      kind = primaryPointer();
      x = 0;
      running = true;
      t = -Math.max(0, leadMs);
      last = 0;
      raf = requestAnimationFrame(frame);
    },
    stop() {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      // stamps stop animating by themselves: from here on only a finger (useCardSwipe) writes them
      for (const el of [targets.like.current, targets.pass.current]) if (el) el.style.transition = 'none';
      // the legend icons settle back (they ease while a finger is on the card, see [data-sg-engaged])
      const legend = targets.legend.current;
      if (legend && (shown.like || shown.pass)) {
        legend.style.setProperty('--sg-like', '0');
        legend.style.setProperty('--sg-pass', '0');
        shown.like = 0;
        shown.pass = 0;
      }
    },
    clear() {
      const hand = targets.hand.current;
      hand?.style.removeProperty('--sg-o');
      hand?.style.removeProperty('--sg-press');
      const legend = targets.legend.current;
      legend?.style.removeProperty('--sg-like');
      legend?.style.removeProperty('--sg-pass');
      forget();
    },
    running: () => running,
    pose: () => x,
  };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function SwipeGuide({ onDismiss }: SwipeGuideProps) {
  const { t } = useTranslation();
  const taglineId = useId();
  const tier = useMotionTier();
  const tierRef = useRef<MotionTier>(tier);
  tierRef.current = tier;

  const rootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const likeStampRef = useRef<HTMLDivElement>(null);
  const passStampRef = useRef<HTMLDivElement>(null);
  const handRef = useRef<HTMLDivElement>(null);
  const legendRef = useRef<HTMLDivElement>(null);

  /** thrown in this direction (set synchronously, so decisions made in the same tick can read it) */
  const committedRef = useRef<SwipeDir | null>(null);
  const [committed, setCommitted] = useState<SwipeDir | null>(null);
  const [confirm, setConfirm] = useState<'off' | 'in' | 'out'>('off');
  /** a real finger is on the card */
  const draggingRef = useRef(false);
  /** while the demo's pose is being handed to the gesture engine, its own callbacks are not a finger's */
  const handoffRef = useRef(false);
  const resumeRaf = useRef(0);
  const resumeTimer = useRef(0);

  const onDismissRef = useRef(onDismiss);
  useLayoutEffect(() => {
    onDismissRef.current = onDismiss;
  });

  const runnerRef = useRef<DemoRunner | null>(null);
  if (!runnerRef.current) {
    runnerRef.current = createDemoRunner({
      card: cardRef,
      like: likeStampRef,
      pass: passStampRef,
      hand: handRef,
      legend: legendRef,
      rich: () => tierRef.current === 'full',
    });
  }
  const runner = runnerRef.current;

  const clearResume = useCallback(() => {
    if (resumeRaf.current) cancelAnimationFrame(resumeRaf.current);
    if (resumeTimer.current) window.clearTimeout(resumeTimer.current);
    resumeRaf.current = 0;
    resumeTimer.current = 0;
  }, []);

  /**
   * The finger let go without throwing the card: once it has settled, wait a beat, then demonstrate again (reduced
   * motion: just bring the still hint back).
   */
  const scheduleResume = useCallback(() => {
    clearResume();
    if (committedRef.current) return;
    const t0 = performance.now();
    const waitForRest = () => {
      resumeRaf.current = 0;
      const card = cardRef.current;
      if (!card || committedRef.current) return;
      // useCardSwipe marks the card while its spring-back is still running and removes the mark when it settles
      if (card.hasAttribute('data-dl-spring') && performance.now() - t0 < SETTLE_WAIT_MAX_MS) {
        resumeRaf.current = requestAnimationFrame(waitForRest);
        return;
      }
      resumeTimer.current = window.setTimeout(
        () => {
          resumeTimer.current = 0;
          if (committedRef.current || draggingRef.current) return;
          // start first: it puts the hand / legend at rest, THEN the "a finger is here" mark can go without a flash
          if (tierRef.current !== 'reduced') runner.start(0);
          rootRef.current?.removeAttribute('data-sg-engaged');
        },
        tierRef.current === 'reduced' ? 0 : RESUME_AFTER_MS,
      );
    };
    resumeRaf.current = requestAnimationFrame(waitForRest);
  }, [clearResume, runner]);

  const swipe = useCardSwipe({
    cardRef,
    likeStampRef,
    passStampRef,
    isBlocked: () => false,
    onUiChange: (patch) => {
      if (handoffRef.current) return;
      if (patch.isDragging === true) {
        draggingRef.current = true;
      } else if (patch.isDragging === false) {
        draggingRef.current = false;
        // `finish` reports the release first and starts the throw right after, in the same call: look once it is over.
        window.setTimeout(() => {
          if (!committedRef.current && !draggingRef.current) scheduleResume();
        }, 0);
      }
    },
    onExitStart: (dir) => {
      committedRef.current = dir;
      clearResume();
      runner.stop();
      setCommitted(dir);
    },
    onExitEnd: () => undefined,
    onCommit: () => {
      // From here the live card must never be seen again, whatever the engine does to it (it resets a card it
      // thinks is being reused): the thrown copy is the only one that shows.
      rootRef.current?.setAttribute('data-sg-done', '');
    },
    holdAfterCommit: false,
    detachGhost: false,
  });
  const { handlers, commitSwipe } = swipe;

  /**
   * A finger lands while the demo has the card displaced. The gesture engine only knows how to catch a card that is
   * springing back under ITS OWN spring, so give it exactly that situation (finger down, dragged there, let go) in the
   * same tick; the real finger then lands on a card that is mid-spring and catches it where it is - no jump, and the
   * line / stamp / commit decision are measured from the card's real position, like on the real deck.
   * Past the line the card is first eased back to just short of it (see catchPose): a card caught on the line would
   * throw itself on a tap.
   */
  const catchDemoPose = useCallback((kind: PointerKind) => {
    const card = cardRef.current;
    const x0 = runner.pose();
    runner.stop();
    if (!card || Math.abs(x0) <= 0.5) return;
    const commit = minSwipeDistance(window.innerWidth, kind);
    const x = catchPose(x0, commit);
    card.style.transform = dragTransform(x, 0, DEMO_GRAB);
    handoffRef.current = true;
    try {
      const r = card.getBoundingClientRect();
      const cx = r.left + r.width / 2 - x;
      const cy = r.top + r.height / 2 + DEMO_GRAB * (r.height / 2);
      const now = performance.now();
      const ev = (clientX: number, timeStamp: number) =>
        ({ pointerId: -7, pointerType: 'touch', isPrimary: true, button: 0, clientX, clientY: cy, timeStamp, currentTarget: card }) as unknown as React.PointerEvent<HTMLElement>;
      handlers.onPointerDown(ev(cx, now));
      handlers.onPointerMove(ev(cx + x, now + 1));
      handlers.onPointerCancel(ev(cx + x, now + 1));
    } catch {
      /* cosmetic: without the hand-over the card simply starts from the middle */
    } finally {
      handoffRef.current = false;
    }
    // the engine cleared the stamps with the (pretend) release; draw them as they were, the finger's first move takes over
    const dir: SwipeDir = x > 0 ? 'right' : 'left';
    const look = stampLook(Math.abs(x), dir, commit, false);
    paintStamp(x > 0 ? likeStampRef.current : passStampRef.current, look, false);
  }, [handlers, runner]);

  const onPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (committedRef.current) return;
    if (e.isPrimary && !draggingRef.current) {
      clearResume();
      rootRef.current?.setAttribute('data-sg-engaged', '');
      if (runner.running()) catchDemoPose(e.pointerType === 'mouse' ? 'mouse' : 'touch');
    }
    handlers.onPointerDown(e);
    if (!draggingRef.current && e.isPrimary) {
      // the engine did not take this touch (screen edge, right button...): carry on with the demo afterwards
      scheduleResume();
    }
  };

  // The demo plays for as long as the guide is up (and nobody is touching it).
  useEffect(() => {
    if (tier === 'reduced') {
      runner.stop();
      runner.clear();
      return undefined;
    }
    runner.start(FIRST_LEAD_MS);
    rootRef.current?.removeAttribute('data-sg-engaged');
    return () => {
      runner.stop();
      clearResume();
    };
  }, [tier, runner, clearResume]);

  // Keyboard parity with the deck (desktop / switch control): the arrow keys throw the guide away, either way.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (committedRef.current || draggingRef.current) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault();
      clearResume();
      rootRef.current?.setAttribute('data-sg-engaged', '');
      runner.stop();
      const card = cardRef.current;
      if (card) card.style.transform = CARD_REST_TRANSFORM;
      commitSwipe(e.key === 'ArrowRight' ? 'right' : 'left');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [clearResume, commitSwipe, runner]);

  // Thrown: a small payoff, then the guide closes once the card has visibly left and the confirmation has been read.
  useEffect(() => {
    if (!committed) return undefined;
    let throwMs = 0;
    try {
      const ghost = rootRef.current?.querySelector<HTMLElement>('.dl-card-ghost');
      throwMs = Number(ghost?.getAnimations?.()[0]?.effect?.getTiming?.().duration) || 0;
    } catch {
      throwMs = 0;
    }
    const closeAt = dismissAfterMs(throwMs);
    const timers = [
      window.setTimeout(() => haptic('success'), SUCCESS_HAPTIC_MS),
      window.setTimeout(() => setConfirm('in'), CONFIRM_IN_MS),
      window.setTimeout(() => setConfirm('out'), closeAt - CONFIRM_LEAVE_MS),
      window.setTimeout(() => onDismissRef.current(), closeAt),
    ];
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [committed]);

  const tagline = t('discover.swipeGuide.tagline', 'Love awaits — a beautiful journey begins by swiping on DripLove.');
  const caption = t('discover.swipeGuide.caption', 'Swipe to connect');
  const passLabel = t('discover.swipeGuide.swipeLeft', 'Swipe Left');
  const likeLabel = t('discover.swipeGuide.swipeRight', 'Swipe Right');
  const nopeName = t('discover.swipeGuide.nope', 'Nope');
  const likeName = t('discover.swipeGuide.like', 'Like');
  const gotIt = t('discover.swipeGuide.gotIt', "You've got it");

  const step = (i: number) => ({ '--i': i }) as React.CSSProperties;

  return (
    <div
      ref={rootRef}
      className="sg-root absolute inset-0 z-[10000]"
      role="dialog"
      aria-labelledby={taglineId}
      data-sg-static={tier === 'reduced' ? '' : undefined}
      data-sg-tier={tier}
      style={committed ? { pointerEvents: 'none' } : undefined}
    >
      <style>{GUIDE_CSS}</style>
      {/* Entrance on a wrapper, never on the card: an animation would override the card's transform while it runs. */}
      <div className="sg-enter dl-pop">
        <div
          ref={cardRef}
          className="sg-card"
          style={{ touchAction: 'none', willChange: 'transform' }}
          onPointerDown={onPointerDown}
          onPointerMove={handlers.onPointerMove}
          onPointerUp={handlers.onPointerUp}
          onPointerCancel={handlers.onPointerCancel}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="sg-content dl-stagger">
            <p id={taglineId} className="sg-tagline font-brush" style={step(0)}>
              {tagline}
            </p>

            <div className="sg-stage" aria-hidden="true" style={step(1)}>
              {/* Like (heart) / pass (X) stamps - the same ones the real card shows, driven on the DOM by the engine. */}
              <div className="sg-stamp-slot sg-stamp-slot--like">
                <div ref={likeStampRef} className="sg-stamp" style={{ opacity: 0, willChange: 'transform, opacity', transition: 'none' }}>
                  <Heart className="sg-heart sg-heart--back" style={{ color: '#ef4444', fill: '#ef4444' }} />
                  <Heart className="sg-heart" style={{ color: '#dc2626', fill: '#dc2626' }} />
                </div>
              </div>
              <div className="sg-stamp-slot sg-stamp-slot--pass">
                <div ref={passStampRef} className="sg-stamp" style={{ opacity: 0, willChange: 'transform, opacity', transition: 'none' }}>
                  <X className="sg-x" strokeWidth={3} style={{ color: '#ffffff' }} />
                </div>
              </div>

              {/* The still hint for reduced motion */}
              <ChevronLeft className="sg-chev sg-chev--l" strokeWidth={2.2} />
              <ChevronRight className="sg-chev sg-chev--r" strokeWidth={2.2} />

              {/* The hand: a touch dot (where the fingertip is) with the hand drawn from it. Child of the card, so it
                  rides with the card exactly as a held card would. */}
              <div ref={handRef} className="sg-hand">
                <span className="sg-hand__ring" />
                <span className="sg-hand__dot" />
                <Pointer className="sg-hand__glyph" strokeWidth={1.8} />
              </div>
            </div>

            <p className="sg-caption" style={step(2)}>
              {caption}
            </p>

            <div ref={legendRef} className="sg-legend" style={step(3)}>
              <div className="sg-legend__item sg-legend__item--pass">
                <div className="sg-legend__icon sg-legend__icon--pass" role="img" aria-label={nopeName}>
                  <X className="sg-legend__glyph" style={{ color: '#ef4444' }} strokeWidth={3} />
                </div>
                <span className="sg-legend__label">{passLabel}</span>
              </div>
              <div className="sg-legend__item sg-legend__item--like">
                <div className="sg-legend__icon sg-legend__icon--like" role="img" aria-label={likeName}>
                  <Heart className="sg-legend__glyph" style={{ color: 'white' }} strokeWidth={0} fill="white" />
                </div>
                <span className="sg-legend__label">{likeLabel}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {committed && confirm !== 'off' && (
        <div className="sg-done-pos">
          <div className={`sg-done${confirm === 'out' ? ' sg-done--out' : ''}`} role="status">
            <span className="dl-check-box sg-done__badge" data-state="checked">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path className="dl-check-path" d="M5 12.5l4.5 4.5L19 7" />
              </svg>
            </span>
            <span>{gotIt}</span>
          </div>
        </div>
      )}
    </div>
  );
}

export default SwipeGuide;

// ---------------------------------------------------------------------------
// CSS (the guide owns its look). Motion comes from the shared tokens in src/motion.css; only transform / opacity move.
// ---------------------------------------------------------------------------

const GUIDE_CSS = `
.sg-root { -webkit-tap-highlight-color: transparent; }
.sg-enter { position: absolute; inset: 0; }

/* The card. No backdrop-filter on purpose: the thrown copy is a flat layer (the engine strips blur from it), so a blurred
   card would visibly change the instant it is let go, and a blur behind a moving card costs frames on weak phones. */
.sg-card {
  position: absolute; inset: 0;
  display: flex; align-items: center; justify-content: center;
  overflow: hidden;
  border-radius: 24px;
  border: 2px solid rgba(236, 72, 153, 0.65);
  background:
    radial-gradient(120% 62% at 50% 0%, rgba(236, 72, 153, 0.2) 0%, rgba(236, 72, 153, 0) 62%),
    linear-gradient(180deg, rgba(20, 11, 26, 0.9) 0%, rgba(8, 6, 12, 0.93) 100%);
  box-shadow: 0 0 36px rgba(236, 72, 153, 0.16), inset 0 0 0 1px rgba(255, 255, 255, 0.05);
  transform-origin: 50% 50%;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
  cursor: grab;
}
.sg-card:active { cursor: grabbing; }

/* Once thrown, the live card must not come back whatever the engine does to it. */
[data-sg-done] .sg-card:not(.dl-card-ghost) { visibility: hidden !important; }

.sg-content {
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: clamp(10px, 2.8vh, 30px);
  width: 100%; box-sizing: border-box;
  padding: 0 clamp(14px, 5vw, 28px);
  text-align: center;
}
.sg-tagline {
  margin: 0; max-width: 320px;
  font-size: clamp(22px, 3.4vh, 30px); font-weight: 700; color: #fff;
  text-shadow: 0 2px 10px rgba(0, 0, 0, 0.6);
  text-wrap: balance;
}
.sg-caption {
  margin: 0; color: rgba(255, 255, 255, 0.85);
  font-size: 13px; font-weight: 500; letter-spacing: 0.025em;
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.5);
}

/* ---- the demonstration stage: stamps at the sides, the hand in the middle ---- */
.sg-stage { position: relative; width: 100%; height: clamp(92px, 17vh, 170px); direction: ltr; }
.sg-stamp-slot { position: absolute; top: 50%; transform: translateY(-50%); pointer-events: none; }
.sg-stamp-slot--like { left: clamp(10px, 5vw, 30px); }
.sg-stamp-slot--pass { right: clamp(10px, 5vw, 30px); }
.sg-stamp { position: relative; will-change: transform, opacity; }
.sg-root { --sg-heart: clamp(56px, 9.5vh, 88px); --sg-x: clamp(64px, 12vh, 104px); --sg-dot: clamp(46px, 6.6vh, 62px); --sg-glyph: calc(var(--sg-dot) * 0.88); }
.sg-heart { position: relative; display: block; width: var(--sg-heart); height: var(--sg-heart); filter: drop-shadow(0 6px 16px rgba(0, 0, 0, 0.35)); }
.sg-heart--back { position: absolute; top: -8px; left: -8px; opacity: 0.5; }
.sg-x { display: block; width: var(--sg-x); height: var(--sg-x); filter: drop-shadow(0 6px 16px rgba(0, 0, 0, 0.35)); }

/* The hand. --sg-o / --sg-press are written by the demo runner (0..1). */
.sg-hand {
  position: absolute; left: 50%; top: 50%; width: 0; height: 0;
  pointer-events: none;
  opacity: var(--sg-o, 0);
  transform: translate3d(0, calc((1 - var(--sg-o, 0)) * 16px), 0);
  will-change: transform, opacity;
}
.sg-hand__ring, .sg-hand__dot {
  position: absolute; left: 0; top: 0; width: var(--sg-dot); height: var(--sg-dot);
  margin: calc(var(--sg-dot) / -2) 0 0 calc(var(--sg-dot) / -2); border-radius: 50%;
}
.sg-hand__dot {
  background: radial-gradient(circle, rgba(255, 255, 255, 0.4) 0%, rgba(255, 255, 255, 0.16) 66%, rgba(255, 255, 255, 0.08) 100%);
  box-shadow: inset 0 0 0 1.5px rgba(255, 255, 255, 0.55), 0 4px 14px rgba(0, 0, 0, 0.35);
  transform: scale(calc(1 - 0.2 * var(--sg-press, 0)));
}
.sg-hand__ring {
  border: 2px solid rgba(255, 255, 255, 0.7);
  opacity: calc(var(--sg-press, 0) * 0.5);
  transform: scale(calc(1.55 - 0.55 * var(--sg-press, 0)));
}
.sg-hand__glyph {
  /* the fingertip of the glyph (8, 2 of its 24 grid) sits on the centre of the touch dot */
  position: absolute; left: calc(var(--sg-glyph) / -3); top: calc(var(--sg-glyph) / -12); width: var(--sg-glyph); height: var(--sg-glyph); color: #fff;
  filter: drop-shadow(0 3px 5px rgba(0, 0, 0, 0.6));
  transform: translate3d(0, calc(var(--sg-press, 0) * 2px), 0);
}
/* A finger is (or was just) on the card: the demonstration steps aside at once. */
[data-sg-engaged] .sg-hand { opacity: 0 !important; transition: opacity var(--dl-dur-fast, 140ms) var(--dl-ease-out, ease-out); }
[data-sg-engaged] .sg-legend__icon { transition: transform var(--dl-dur-fast, 140ms) var(--dl-ease-out, ease-out), opacity var(--dl-dur-fast, 140ms) var(--dl-ease-out, ease-out); }

/* Reduced motion: no looping demo - a still hint (the hand resting on the card, a chevron each way). */
.sg-chev { display: none; position: absolute; top: 50%; width: 26px; height: 26px; margin-top: -13px; color: rgba(255, 255, 255, 0.7); }
.sg-chev--l { left: calc(50% - 84px); }
.sg-chev--r { right: calc(50% - 84px); }
[data-sg-static] .sg-chev { display: block; }
[data-sg-static] .sg-hand { --sg-o: 0.92; }

/* ---- the legend: what each side means ---- */
.sg-legend { display: flex; justify-content: center; align-items: flex-start; gap: clamp(20px, 7vw, 44px); direction: ltr; }
.sg-legend__item { display: flex; flex-direction: column; align-items: center; gap: 8px; width: clamp(92px, 30vw, 116px); }
.sg-legend__icon {
  display: flex; align-items: center; justify-content: center; flex-shrink: 0;
  width: clamp(54px, 8.8vh, 80px); height: clamp(54px, 8.8vh, 80px); border-radius: 50%;
}
.sg-legend__icon--pass {
  background: rgba(255, 255, 255, 0.95); box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);
  transform: scale(calc(1 + 0.16 * var(--sg-pass, 0)));
  opacity: calc(1 - 0.5 * var(--sg-like, 0));
}
.sg-legend__icon--like {
  background: #e11d48; box-shadow: 0 4px 20px rgba(225, 29, 72, 0.5);
  transform: scale(calc(1 + 0.16 * var(--sg-like, 0)));
  opacity: calc(1 - 0.5 * var(--sg-pass, 0));
}
.sg-legend__glyph { width: 50%; height: 50%; }
.sg-legend__label {
  font-size: 12px; font-weight: 600; line-height: 1.2; letter-spacing: 0.02em; color: rgba(255, 255, 255, 0.82);
  text-shadow: 0 1px 6px rgba(0, 0, 0, 0.5);
}

/* Very short screens (landscape): keep the message and the legend, drop the demonstration so nothing is clipped. */
@media (max-height: 480px) {
  .sg-stage, .sg-caption { display: none; }
}

/* ---- the confirmation after the throw ---- */
.sg-done-pos { position: absolute; left: 50%; top: 44%; z-index: 20; transform: translate(-50%, -50%); pointer-events: none; }
@keyframes sg-done-out { to { opacity: 0; transform: translate3d(0, -6px, 0) scale(0.97); } }
.sg-done {
  display: flex; align-items: center; gap: 10px; white-space: nowrap;
  padding: 8px 16px 8px 9px; border-radius: 999px;
  color: #fff; font-size: 14px; font-weight: 600; letter-spacing: 0.01em;
  background: rgba(14, 10, 20, 0.88); border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
  animation: dl-pop var(--dl-dur, 220ms) var(--dl-ease-out, ease-out) backwards;
}
.sg-done--out { animation: sg-done-out var(--dl-dur-exit, 150ms) var(--dl-ease-out, ease-out) forwards; }
.sg-done__badge {
  display: flex; align-items: center; justify-content: center; flex-shrink: 0;
  width: 24px; height: 24px; border-radius: 50%; background: #e11d48; color: #fff;
}
html[data-motion="reduced"] .sg-done { animation: none; }
html[data-motion="reduced"] .sg-done--out { animation: none; opacity: 0; }
@media (prefers-reduced-motion: reduce) {
  .sg-done { animation: none; }
  .sg-done--out { animation: none; opacity: 0; }
}
`;
