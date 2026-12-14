import React, { useSyncExternalStore, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { openPremiumUpgrade } from '@/popups';
import { activateBoost, isBoostQueued, openBoostSheet, queuedMinutesLeft, useBoostAvailable, useBoostLaunch, useBoostStatus } from '@/services/boost';
import { boostProgress, formatBoostWait } from '@/utils/boost';
import { BoostSeal, useBoostNow } from './BoostBolt';
import { DROP_MS, RISE_MS, boostButtonToRest, setBoostDetailsOpen, setBoostShowcase, setBoostShowOffAllowed, useBoostPhase } from './boostAttention';
import './boost.css';

/** Size of the seal at its rest spot (boost.css .dl-boost-size). */
export const BOOST_REST_SCALE = 0.6;

/**
 * The Boost control on the DripCheck card: a zigzag "seal" (only its edge turns; the bolt stays upright).
 * It rests small and still under the report button at the top right of the card, and now and then "shows off":
 * drops to the showcase spot above the expand button, turns with its glow, waits, and glides back up
 * (boostAttention.ts decides when; the motion is CSS only).
 *  ready   -> colour; a tap boosts at once and plays the launch animation from wherever the seal is
 *  active  -> colour + a white ring of the time left (stays at the rest spot); a tap opens the boost sheet
 *  waiting -> (free, today's boost used) grey with a small "16h" tag (stays at the rest spot); a tap opens the plans page
 * Rendered from the card caption (so it only exists while there is a card on the DripCheck tab), drawn in a fixed
 * layer next to the report button. Hidden entirely until the backend answers (and for good without it).
 */
/**
 * placement 'card' (default): rests under the report button on the DripCheck card and does the periodic show-off.
 * placement 'float': a quiet floating button low on the right of other screens (Circle, the Chat list) - same states and
 * actions, no show-off.
 */
// While a swipe screen other than DripCheck (Circle's profile preview) shows Boost at the top, the floating one hides.
let topCount = 0;
const topListeners = new Set<() => void>();
const subscribeTop = (cb: () => void) => {
  topListeners.add(cb);
  return () => topListeners.delete(cb);
};

/**
 * Circle: where the seal goes in the page's sticky title row ("Circle Up" ... [likes pill]). Floating low on the right
 * it covered the category tiles' counts and lock badges. The row never scrolls, so a fixed seal centred on it, just
 * left of the likes pill (or at the row's right edge before the pill has loaded), never overlaps page content.
 * Re-measured when the row changes (the pill appears / its text changes) and on resize. Null = row not on screen.
 */
const BUTTON_PX = 62; // .dl-boost-btn size outside the float placement
function useCircleTitleDock(enabled: boolean): { top: number; right: number } | null {
  const [dock, setDock] = useState<{ top: number; right: number } | null>(null);
  useLayoutEffect(() => {
    if (!enabled) return undefined;
    let raf = 0;
    let observed: Element | null = null;
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(() => schedule()) : null;
    const measure = () => {
      raf = 0;
      const panel = Array.from(document.querySelectorAll<HTMLElement>('.dl-tab-panel')).find((p) => p.style.display !== 'none');
      const title = panel?.querySelector<HTMLElement>('.ci-title');
      const row = title?.parentElement?.parentElement ?? null;
      const tr = title?.getBoundingClientRect();
      if (!row || !tr || !tr.height) {
        setDock(null);
        return;
      }
      if (row !== observed) {
        mo?.disconnect();
        mo?.observe(row, { childList: true, subtree: true, characterData: true });
        observed = row;
      }
      const pill = row.querySelector<HTMLElement>('[aria-label*="Circle likes left"]');
      const pr = pill?.getBoundingClientRect();
      const rowRight = row.getBoundingClientRect().right;
      // 6px gap to the pill; at the row's right padding (24px) when there is no pill yet
      const anchorX = pr && pr.width ? pr.left - 6 : rowRight - 24;
      const next = { top: Math.round(tr.top + tr.height / 2 - BUTTON_PX / 2), right: Math.round(window.innerWidth - anchorX - 4) };
      setDock((prev) => (prev && prev.top === next.top && prev.right === next.right ? prev : next));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    // The Circle page may mount a moment after the tab switch (first visit): a few retries, then the observers.
    const retries = [120, 400, 1000].map((ms) => window.setTimeout(schedule, ms));
    window.addEventListener('resize', schedule);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      retries.forEach(clearTimeout);
      window.removeEventListener('resize', schedule);
      mo?.disconnect();
    };
  }, [enabled]);
  return enabled ? dock : null;
}

export const BoostButton: React.FC<{ hidden?: boolean; placement?: 'card' | 'float' | 'top' | 'circle' }> = ({ hidden = false, placement = 'card' }) => {
  const isCard = placement === 'card';
  const circleDock = useCircleTitleDock(placement === 'circle');
  const topShown = useSyncExternalStore(subscribeTop, () => topCount > 0, () => false);
  useEffect(() => {
    if (placement !== 'top') return undefined;
    topCount += 1;
    topListeners.forEach((l) => l());
    return () => {
      topCount -= 1;
      topListeners.forEach((l) => l());
    };
  }, [placement]);
  const { t } = useTranslation();
  const available = useBoostAvailable();
  const status = useBoostStatus();
  // While the launch animation's bolt is out, the seal waits empty and pops back in as the bolt lands on it.
  const launch = useBoostLaunch();
  const landing = !!launch && !launch.arrived;
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLButtonElement | null>(null);
  const discRef = useRef<HTMLSpanElement | null>(null);
  const showcaseRef = useRef<HTMLSpanElement | null>(null);
  const active = !!status?.active;
  const now = useBoostNow(active || isBoostQueued(status) || (!!status && !status.canActivate && !!status.nextFreeAt));
  const { phase, phaseAt, offset } = useBoostPhase();
  // A queued Boost (the area is full) looks like a running one without the ring: it is on its way, a tap opens the sheet.
  const queued = isBoostQueued(status);
  const state: 'ready' | 'active' | 'waiting' | null = !status ? null : active || queued ? 'active' : status.canActivate ? 'ready' : 'waiting';
  const live = available === true && !!state;

  // Show-offs only while a boost can be started.
  useEffect(() => {
    if (!isCard) return;
    setBoostShowOffAllowed(live && state === 'ready');
  }, [live, state, isCard]);
  useEffect(() => {
    if (!isCard) return;
    setBoostDetailsOpen(hidden);
  }, [hidden, isCard]);
  // Where the showcase spot is, relative to the rest spot (measured when a show-off starts).
  useLayoutEffect(() => {
    if (!live || !isCard) return undefined;
    setBoostShowcase(() => {
      const a = showcaseRef.current?.getBoundingClientRect();
      const b = ref.current?.getBoundingClientRect();
      if (!a || !b || !a.width || !b.width) return null;
      return { x: Math.round(a.left + a.width / 2 - (b.left + b.width / 2)), y: Math.round(a.top + a.height / 2 - (b.top + b.height / 2)) };
    });
    return () => setBoostShowcase(null);
  }, [live, isCard]);

  if (!live || !status || !state) return null;
  if ((placement === 'float' || placement === 'circle') && topShown) return null;
  // On Circle the seal sits in the page's fixed title row, just left of the likes pill, where it never covers a tile.
  // Until that row is measured (or on a Circle view without it) it floats low on the right like on the Chat list.
  const where = placement === 'circle' ? (circleDock ? 'circle' : 'float') : placement;

  const progress = active && status.endsAt ? boostProgress(status.endsAt, status.durationMinutes, now) : 0;
  const waitMs = status.nextFreeAt ? status.nextFreeAt - now : 0;

  const onClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    if (state === 'waiting' && !status.isPremium) {
      // Today's free boost is used: Silver boosts any time (the plans page shows Silver and Gold).
      openPremiumUpgrade();
      return;
    }
    if (state !== 'ready') {
      openBoostSheet();
      return;
    }
    setBusy(true);
    // The launch starts from wherever the seal is right now (rest spot or showcase spot), at its current size.
    const rect = discRef.current?.getBoundingClientRect();
    if (isCard) boostButtonToRest();
    try {
      const launchFrom = rect
        ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, size: rect.width }
        : { x: window.innerWidth - 40, y: 120, size: 30 };
      const res = await activateBoost({ launchFrom });
      if (res.kind !== 'ok' && res.kind !== 'missing') {
        openBoostSheet();
      }
    } finally {
      setBusy(false);
    }
  };

  // Spoken durations for screen readers ("12 minutes", "16 hours"); the badge itself shows "12m" / "16h".
  const spoken = (ms: number) => {
    const minutes = Math.max(1, Math.ceil(ms / 60_000));
    if (minutes < 60) return t('boost.button.minutes', { count: minutes, defaultValue: '{{count}} minutes' });
    const hours = Math.max(1, Math.round(minutes / 60));
    return t('boost.button.hours', { count: hours, defaultValue: '{{count}} hours' });
  };
  const leftMs = active && status.endsAt ? status.endsAt - now : 0;
  const waitText = waitMs > 0 ? formatBoostWait(waitMs) : '';
  // Today's free Boost is used but Boosts earned from the login streak are saved up: a tap spends one.
  const streakLeft = state === 'ready' && !status.isPremium && !!status.nextFreeAt ? status.rewardCredits : 0;

  const queuedLeft = queued ? queuedMinutesLeft(status, now) : null;
  const label =
    queued
      ? queuedLeft !== null
        ? t('boost.sheet.queuedTitle', 'Your Boost starts in about {{minutes}} minutes', { minutes: queuedLeft })
        : t('boost.sheet.queuedTitleSoon', 'Your Boost starts soon')
      : state === 'active'
      ? leftMs > 0
        ? t('boost.button.activeLeft', 'Boost on, {{time}} left', { time: spoken(leftMs) })
        : t('boost.button.active', 'Boost is on')
      : state === 'waiting'
        ? t('boost.button.waiting', 'Next free Boost in {{time}}', { time: spoken(waitMs) })
        : streakLeft > 0
          ? t('boost.button.readyStreak', { count: streakLeft, defaultValue_one: 'Use a streak Boost ({{count}} left)', defaultValue_other: 'Use a streak Boost ({{count}} left)' })
          : t('boost.button.ready', 'Boost your profile');
  const fullLabel = state === 'waiting' && !status.isPremium ? `${label}. ${t('boost.button.upsell', 'Boost any time with Silver')}` : label;

  // A drop / rise already under way when this card mounted continues where it is.
  const since = Date.now() - phaseAt;
  const moveStyle = {
    '--dl-boost-dx': `${offset.x}px`,
    '--dl-boost-dy': `${offset.y}px`,
    animationDelay: phase === 'drop' ? `${-Math.min(DROP_MS, since)}ms` : phase === 'rise' ? `${-Math.min(RISE_MS, since)}ms` : undefined,
  } as React.CSSProperties;

  return (
    <>
      {/* the showcase spot above the expand button (never visible; only measured) */}
      {isCard && <span ref={showcaseRef} className="dl-boost-showcase" aria-hidden="true" />}
      {createPortal(
        <button
          ref={ref}
          type="button"
          onClick={onClick}
          aria-label={fullLabel}
          title={fullLabel}
          aria-busy={busy || undefined}
          className="dl-under-popup dl-boost-btn dl-focus"
          data-state={state}
          data-busy={busy ? 'true' : undefined}
          data-landing={landing ? 'true' : undefined}
          data-phase={isCard ? phase : 'rest'}
          data-placement={where}
          style={where === 'circle' && circleDock ? { top: circleDock.top, right: circleDock.right } : undefined}
        >
          <span className="dl-boost-move" style={isCard ? moveStyle : undefined}>
            <span className="dl-boost-size">
              <span ref={discRef} className="dl-boost-disc">
                <BoostSeal
                  size={where === 'float' ? 64 : 54}
                  boltSize={where === 'float' ? (state === 'active' ? 26 : 28) : state === 'active' ? 22 : 25}
                  tone={state === 'waiting' ? 'gray' : 'color'}
                  progress={state === 'active' && !queued ? progress : null}
                />
              </span>
            </span>
            {state === 'waiting' && waitText && <span className="dl-boost-wait">{waitText}</span>}
            {streakLeft > 0 && <span className="dl-boost-wait dl-boost-credits">×{streakLeft}</span>}
          </span>
        </button>,
        document.body
      )}
    </>
  );
};

export default BoostButton;
