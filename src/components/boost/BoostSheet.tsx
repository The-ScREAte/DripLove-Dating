import React, { useRef, useState } from 'react';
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
  useBoostStatus,
  useBoostWins,
} from '@/services/boost';
import { FREE_BOOST_MINUTES, GOLD_BOOST_MINUTES, PREMIUM_BOOST_MINUTES, formatBoostClock, formatBoostWait } from '@/utils/boost';
import { BoostBolt, useBoostNow } from './BoostBolt';

/**
 * The tiny sheet behind the top timer and the card button:
 *  active  -> time left, what it does, what it brought so far; premium: "Boost again when it ends"
 *  ready   -> what a boost does + "Boost now"
 *  waiting -> next free boost in 5h + a "See plans" button (Silver any time, Gold longer)
 * A Silver member also sees a short "Gold boosts last 30 minutes" nudge on the active and ready sheets.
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
  useBackClose(true, closeBoostSheet, { escape: false });

  if (!status) return null;
  const left = active && status.endsAt ? status.endsAt - now : 0;
  const waitMs = status.nextFreeAt ? status.nextFreeAt - now : 0;
  const state: 'active' | 'ready' | 'waiting' = active && left > 0 ? 'active' : status.canActivate ? 'ready' : 'waiting';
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
  const goldNudge = silver ? (
    <div className="boost-gold-nudge">
      <p className="boost-note">{t('boost.sheet.goldNudge', 'Gold boosts last {{gold}} minutes.', { gold: GOLD_BOOST_MINUTES })}</p>
      <Button variant="quiet" size="sm" className="shrink-0 text-yellow-300" onClick={goGold}>
        {t('boost.sheet.goGold', 'Go Gold')}
      </Button>
    </div>
  ) : null;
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
      }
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
              <p className="boost-note">{t('boost.sheet.tip', 'Tip: most people swipe in the evening.')}</p>
              {streakLine() && <p className="boost-note boost-streak">{streakLine()}</p>}
              {note && (
                <p className="boost-error" role="alert">
                  {note}
                </p>
              )}
              <Button ref={cta} variant="primary" size="lg" className="w-full" loading={busy} onClick={boostNow}>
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
