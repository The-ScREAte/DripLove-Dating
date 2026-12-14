import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { useBackClose } from '@/utils/backStack';
import { useMemberTier } from '@/hooks/useGoldMember';
import { openPremiumUpgrade } from '@/popups';
import {
  activateBoost,
  closeBoostSheet,
  countWinsForBoost,
  getBoostBestTimes,
  leaveBoostResultView,
  queuedMinutesLeft,
  useBoostResultCard,
  useBoostResultView,
  useBoostStatus,
  useBoostWins,
  type BoostBestTimes,
} from '@/services/boost';
import { FREE_BOOST_MINUTES, GOLD_BOOST_MINUTES, PREMIUM_BOOST_MINUTES, formatBoostClock, formatBoostWait } from '@/utils/boost';
import { formatBoostHour } from '@/utils/boostResult';
import { BoostBolt, useBoostNow } from './BoostBolt';
import { boostResultLines } from './boostResultCopy';

/**
 * The tiny sheet behind the top timer and the card button:
 *  active  -> time left, what it does, what it brought so far; premium: "Boost again when it ends"
 *  ready   -> what a boost does + "Boost now"
 *  waiting -> next free boost in 5h + a "See plans" button (Silver any time, Gold longer)
 *  queued  -> the area is full: "Your Boost starts in about N minutes" (and the time when the server gave one)
 *  result  -> a finished Boost: seen by N people, likes, times your usual views; returned / extended when that happened
 * A Silver member sees a short "Gold boosts last N minutes" nudge only while Gold's boost is actually longer.
 * Ready also shows the busiest local hours and a quiet warning when the server provides them (nothing when it does not).
 */
const BoostSheet: React.FC<{ userId?: string | null; isPremium?: boolean }> = ({ userId, isPremium }) => {
  const { t } = useTranslation();
  const status = useBoostStatus();
  const member = useMemberTier(userId, isPremium);
  useBoostWins(); // re-render when likes / messages come in
  const [busy, setBusy] = useState(false);
  // `busy` only changes after the next render, so two taps in the same moment would both start a Boost: this one is read at once
  const startingRef = useRef(false);
  const [note, setNote] = useState<string | null>(null);
  const cta = useRef<HTMLButtonElement | null>(null);
  const active = !!status?.active;
  const now = useBoostNow(true);
  const resultCard = useBoostResultCard();
  const resultView = useBoostResultView();
  const [best, setBest] = useState<BoostBestTimes | null>(null);
  const wantBest = !!status && !status.active && status.canActivate && !status.queued;
  useEffect(() => {
    if (!wantBest) return undefined;
    let alive = true;
    void getBoostBestTimes().then((b) => alive && setBest(b));
    return () => {
      alive = false;
    };
  }, [wantBest]);
  useBackClose(true, closeBoostSheet, { escape: false });

  if (!status) return null;
  const left = active && status.endsAt ? status.endsAt - now : 0;
  const waitMs = status.nextFreeAt ? status.nextFreeAt - now : 0;
  const queuedLeft = !active && status.queued ? queuedMinutesLeft(status, now) : null;
  const state: 'result' | 'queued' | 'active' | 'ready' | 'waiting' =
    resultView && resultCard
      ? 'result'
      : active && left > 0
        ? 'active'
        : status.queued && !active
          ? 'queued'
          : status.canActivate
            ? 'ready'
            : 'waiting';
  const counts = countWinsForBoost(status.boostId);
  const minutes = status.durationMinutes || (status.isPremium ? PREMIUM_BOOST_MINUTES : FREE_BOOST_MINUTES);
  // Boosts earned from the login streak (day 3 / 7 / 30). Silver and Gold Boost any time, so they never show this.
  const streakCredits = status.isPremium ? 0 : status.rewardCredits;

  // Silver = a paid member who is not on Gold. Until the plan is read, the server's own boost length tells them apart.
  const silver = member.loaded ? member.silver : status.isPremium && status.durationMinutes < GOLD_BOOST_MINUTES;
  // paid or not, from the live member tier when it is known (the boost status only catches up after the next server read)
  const paid = member.loaded ? member.premium : status.isPremium;
  const seePlans = () => {
    closeBoostSheet();
    openPremiumUpgrade();
  };
  const goGold = () => {
    closeBoostSheet();
    openPremiumUpgrade({ plan: 'gold' });
  };
  const goldNudge = silver && GOLD_BOOST_MINUTES > minutes ? (
    <div className="boost-gold-nudge">
      <p className="boost-note">{t('boost.sheet.goldNudge', 'Gold boosts last {{gold}} minutes.', { gold: GOLD_BOOST_MINUTES })}</p>
      <Button variant="quiet" size="sm" className="shrink-0 text-yellow-300" onClick={goGold}>
        {t('boost.sheet.goGold', 'Go Gold')}
      </Button>
    </div>
  ) : null;
  const OVERLOADED_TEXT = () => t('boost.sheet.overloaded', 'You have a lot waiting - catch up on your likes and replies first, then Boost');
  const hoursHint = (): string | null => {
    const top = (best?.busiest ?? [])
      .slice(0, 2)
      .map((b) => b.hourLocal)
      .sort((a, b) => a - b)
      .map((h) => formatBoostHour(h));
    if (!top.length) return null;
    return top.length === 1
      ? t('boost.sheet.busiestOne', 'Busiest around {{hour}} near you.', { hour: top[0] })
      : t('boost.sheet.busiestTwo', 'Busiest around {{first}} and {{second}} near you.', { first: top[0], second: top[1] });
  };
  const boostNow = async () => {
    if (busy || startingRef.current) return;
    startingRef.current = true;
    setBusy(true);
    setNote(null);
    const rect = cta.current?.getBoundingClientRect();
    try {
      const launchFrom = rect
        ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, size: 44 }
        : { x: window.innerWidth / 2, y: window.innerHeight - 120, size: 44 };
      const res = await activateBoost({ launchFrom });
      if (res.kind === 'ok') {
        closeBoostSheet();
      } else if (res.kind === 'error') {
        setNote(t('boost.sheet.error', "Couldn't start your Boost. Please try again."));
      } else if (res.kind === 'overloaded') {
        setNote(OVERLOADED_TEXT());
      }
      // queued: the sheet itself turns into the "starts in about N minutes" state (the status is queued now)
    } finally {
      startingRef.current = false;
      setBusy(false);
    }
  };

  const streakLine = (): string | null => {
    if (streakCredits <= 0) return null;
    // Today's free Boost goes first; once it is used, the next one comes from the streak.
    if (status.nextFreeAt) {
      return t('boost.sheet.streakUse', { count: streakCredits, defaultValue_one: "Today's free Boost is used. This one is from your streak ({{count}} saved).", defaultValue_other: "Today's free Boost is used. This one is from your streak ({{count}} saved)." });
    }
    return t('boost.sheet.streakSaved', { count: streakCredits, defaultValue_one: '+ {{count}} Boost saved from your streak', defaultValue_other: '+ {{count}} Boosts saved from your streak' });
  };

  const resultLine = (): string | null => {
    if (!counts.likes && !counts.messages) return null;
    const likes = t('boost.sheet.likes', { count: counts.likes, defaultValue: '{{count}} likes' });
    const messages = t('boost.sheet.messages', { count: counts.messages, defaultValue: '{{count}} messages' });
    if (counts.likes && counts.messages) return t('boost.sheet.resultsBoth', '{{likes}} and {{messages}} so far', { likes, messages });
    return t('boost.sheet.resultsOne', '{{what}} so far', { what: counts.likes ? likes : messages });
  };

  return (
    <Sheet open onOpenChange={(o) => !o && closeBoostSheet()}>
      <SheetContent side="bottom" className="boost-sheet" aria-describedby="boost-sheet-desc" onOpenAutoFocus={(e) => e.preventDefault()}>
        <div className="boost-grab" aria-hidden="true" />
        <div className="boost-body">
          <span className="boost-emblem" data-state={state} aria-hidden="true">
            <BoostBolt size={26} tone="white" />
          </span>

          {state === 'result' && resultCard && (() => {
            const lines = boostResultLines(resultCard, t);
            return (
              <>
                <SheetTitle className="boost-title">{t('boost.result.title', 'Your Boost results')}</SheetTitle>
                <SheetDescription id="boost-sheet-desc" className="boost-sub">
                  {lines.main}
                </SheetDescription>
                {lines.extended && <p className="boost-note">{lines.extended}</p>}
                {lines.returned && <p className="boost-results">{lines.returned}</p>}
                <Button variant="primary" size="lg" className="w-full" onClick={closeBoostSheet}>
                  {t('boost.sheet.ok', 'Got it')}
                </Button>
                {resultCard.returned && status.canActivate && !status.queued && (
                  <Button variant="quiet" size="sm" className="w-full text-white/80" onClick={leaveBoostResultView}>
                    {t('boost.result.again', 'Boost again')}
                  </Button>
                )}
              </>
            );
          })()}

          {state === 'queued' && (
            <>
              <SheetTitle className="boost-title">
                {queuedLeft !== null
                  ? t('boost.sheet.queuedTitle', 'Your Boost starts in about {{minutes}} minutes', { minutes: queuedLeft })
                  : t('boost.sheet.queuedTitleSoon', 'Your Boost starts soon')}
              </SheetTitle>
              <SheetDescription id="boost-sheet-desc" className="boost-sub">
                {t('boost.sheet.queuedBody', 'Lots of people are boosting near you right now. Yours starts by itself, so you can close this.')}
              </SheetDescription>
              {status.scheduledFor && (
                <p className="boost-note">
                  {t('boost.sheet.queuedAt', 'Scheduled for {{time}}', { time: new Date(status.scheduledFor).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) })}
                </p>
              )}
              <Button variant="primary" size="lg" className="w-full" onClick={closeBoostSheet}>
                {t('boost.sheet.ok', 'Got it')}
              </Button>
            </>
          )}

          {state === 'active' && (
            <>
              <SheetTitle className="boost-title">{t('boost.sheet.activeTitle', "You're boosted")}</SheetTitle>
              <div className="boost-clock" role="timer" aria-live="off">
                {formatBoostClock(left)}
              </div>
              <SheetDescription id="boost-sheet-desc" className="boost-sub">
                {t('boost.sheet.activeBody', 'You appear first in DripCheck until the timer ends.')}
              </SheetDescription>
              {resultLine() && <p className="boost-results">{resultLine()}</p>}
              <p className="boost-note">
                {paid
                  ? t('boost.sheet.premiumAgain', 'You can Boost again when it ends.')
                  : t('boost.sheet.freeNext', 'Your next free Boost is tomorrow. Boost any time with Silver.')}
              </p>
              {streakLine() && <p className="boost-note boost-streak">{streakLine()}</p>}
              <Button variant="primary" size="lg" className="w-full" onClick={closeBoostSheet}>
                {t('boost.sheet.ok', 'Got it')}
              </Button>
              {!paid && (
                <Button variant="quiet" size="sm" className="w-full text-yellow-300/90" onClick={seePlans}>
                  {t('boost.sheet.getPremium', 'See plans')}
                </Button>
              )}
              {goldNudge}
            </>
          )}

          {state === 'ready' && (
            <>
              <SheetTitle className="boost-title">{t('boost.sheet.readyTitle', 'Boost your profile')}</SheetTitle>
              <SheetDescription id="boost-sheet-desc" className="boost-sub">
                {t('boost.sheet.readyBody', 'Appear first in DripCheck for {{minutes}} minutes.', { minutes })}
              </SheetDescription>
              <p className="boost-note">{hoursHint() ?? t('boost.sheet.tip', 'Tip: most people swipe in the evening.')}</p>
              {best?.quietNow && (
                <p className="boost-note">{t('boost.sheet.quietNow', 'It is quiet near you right now, so a Boost may reach fewer people. Later in the day is busier.')}</p>
              )}
              {!best?.quietNow && best?.startsInMinutes ? (
                <p className="boost-note">{t('boost.sheet.busyNow', 'Boosts are busy near you: yours would start in about {{minutes}} minutes.', { minutes: best.startsInMinutes })}</p>
              ) : null}
              {streakLine() && <p className="boost-note boost-streak">{streakLine()}</p>}
              {(note || status.overloaded) && (
                <p className="boost-error" role="alert">
                  {note ?? OVERLOADED_TEXT()}
                </p>
              )}
              <Button ref={cta} variant="primary" size="lg" className="w-full" loading={busy} disabled={!!status.overloaded} onClick={boostNow}>
                <BoostBolt size={16} tone="white" />
                <span>{t('boost.sheet.boostNow', 'Boost now')}</span>
              </Button>
              {/* a Free member can Boost once a day: show them where Silver (any time) and Gold (longer) are, right where they are looking */}
              {!paid && (
                <Button variant="quiet" size="sm" className="w-full text-yellow-300/90" onClick={seePlans}>
                  {t('boost.sheet.getPremium', 'See plans')}
                </Button>
              )}
              {goldNudge}
            </>
          )}

          {state === 'waiting' && (
            <>
              <SheetTitle className="boost-title">
                {waitMs > 0
                  ? t('boost.sheet.waitTitle', 'Next free Boost in {{time}}', { time: formatBoostWait(waitMs) })
                  : t('boost.sheet.waitTitleSoon', 'Your free Boost is almost ready')}
              </SheetTitle>
              <SheetDescription id="boost-sheet-desc" className="boost-sub">
                {t('boost.sheet.waitBody', 'Free: one {{free}}-minute Boost a day. Silver: {{silver}} minutes any time. Gold: {{gold}}.', {
                  free: FREE_BOOST_MINUTES,
                  silver: PREMIUM_BOOST_MINUTES,
                  gold: GOLD_BOOST_MINUTES,
                })}
              </SheetDescription>
              <Button variant="premium" size="lg" className="w-full" onClick={seePlans}>
                {t('boost.sheet.getPremium', 'See plans')}
              </Button>
              <Button variant="quiet" size="sm" className="w-full text-white/80" onClick={closeBoostSheet}>
                {t('boost.sheet.notNow', 'Not now')}
              </Button>
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
};

export default BoostSheet;
