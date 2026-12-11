import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Flame, X } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { BoostBolt } from '@/components/boost/BoostBolt';
import { getStreakLevel } from '@/utils/activityWeighting';
import { FREE_BOOST_MINUTES } from '@/utils/boost';
import { daysToNextReward, type StreakRewardInfo } from '@/utils/streakRewards';

interface StreakFlashProps {
  currentStreak: number;
  /** `converted`: the member tapped "Use it now" (the popup coordinator records that as a conversion). */
  onClose: (converted?: boolean) => void;
  /** A free Boost earned today (day 3 / 7 / 30), announced on the card. */
  reward?: StreakRewardInfo | null;
  /** Rewards apply to this member: the card says how many days to the next one. False for Silver / Gold. */
  rewardEligible?: boolean;
  /** "Use it now": take the member to their Boost. */
  onUseReward?: () => void;
}

// Motion is the shared pop-up vocabulary (src/motion.css): the scrim fades, the card pops in with the one
// celebratory overshoot (.dl-modal-spring) and leaves with .dl-modal-out. EXIT_DURATION just outlasts that exit
// (--dl-dur-exit = 150ms) so the card is unmounted the moment it has finished leaving.
const EXIT_DURATION = 160; // ms
const AUTO_CLOSE_MS = 30_000;
const LEVEL_SIZE = 5;

// Shows once per calendar day, right after record_daily_login reports a
// fresh day (see useDailyStreak). Restrained, mostly-monochrome palette on
// purpose - the fire icon is already the one attention-grabbing element, so
// everything else (pill, progress dots, copy) stays white/gray/black with
// only a thin magenta accent, rather than competing with it in pink too.
const StreakFlash: React.FC<StreakFlashProps> = ({ currentStreak, onClose, reward = null, rewardEligible = false, onUseReward }) => {
  const { t } = useTranslation();
  const [isVisible, setIsVisible] = useState(false);
  const [isClosing, setIsClosing] = useState(false);

  const level = getStreakLevel(currentStreak);
  const dayInLevel = ((currentStreak - 1) % LEVEL_SIZE) + 1;
  const daysToNextLevel = LEVEL_SIZE - dayInLevel;
  const levelComplete = daysToNextLevel === 0;

  useEffect(() => {
    const t = setTimeout(() => setIsVisible(true), 10);
    return () => clearTimeout(t);
  }, []);

  // A reward earned today is the headline; on other days an eligible member sees how far the next one is.
  const nextReward = rewardEligible && !reward ? daysToNextReward(currentStreak) : null;

  const handleClose = (converted = false) => {
    setIsClosing(true);
    setIsVisible(false);
    setTimeout(() => onClose(converted), EXIT_DURATION);
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      if (!isClosing) handleClose();
    }, AUTO_CLOSE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isClosing]);

  return (
    <div
      aria-live="polite"
      className={`fixed inset-0 flex items-center justify-center z-[100000] p-4 ${
        isVisible ? 'pointer-events-auto' : 'pointer-events-none'
      }`}
    >
      <div
        onClick={() => handleClose()}
        className={`absolute inset-0 bg-black/75 ${isClosing ? 'dl-scrim-out' : 'dl-scrim-in'}`}
        style={{ willChange: 'opacity' }}
      />

      <Card
        role="dialog"
        aria-modal
        className={`max-w-sm w-full relative z-10 transform overflow-hidden rounded-3xl border border-pink-500/20 ${
          isClosing ? 'dl-modal-out' : 'dl-modal-spring'
        }`}
        style={{
          willChange: 'transform, opacity',
          background: 'linear-gradient(180deg, #1a0f14 0%, #0a0a0a 45%)',
        }}
      >
        {/* Very subtle magenta glow behind the icon - the only "flourish" in
            an otherwise flat black card, instead of pink showing up
            everywhere else too. */}
        <div
          className="absolute left-1/2 top-8 -translate-x-1/2 w-40 h-40 rounded-full pointer-events-none"
          style={{ background: 'radial-gradient(circle, rgba(236,72,153,0.18) 0%, rgba(236,72,153,0) 70%)' }}
        />

        <button
          type="button"
          onClick={() => handleClose()}
          aria-label={t('common.close')}
          className="absolute top-3 right-3 z-10 flex h-9 w-9 items-center justify-center rounded-full text-white/70 hover:text-white hover:bg-white/10 transition-[color,background-color,transform] [transition-duration:var(--dl-dur-fast)] active:scale-90 active:bg-white/15 active:text-white"
        >
          <X className="w-4 h-4" />
        </button>

        <CardContent className="relative p-6 text-center">
          <div className="flex justify-center mb-2">
            <div className="w-[52px] h-[52px] rounded-full bg-gradient-to-br from-orange-500 to-pink-600 flex items-center justify-center animate-streak-pulse">
              <Flame className="w-7 h-7 text-white fill-white" />
            </div>
          </div>

          <h1 className="text-3xl font-bold text-white uppercase tracking-wide mb-2.5">
            {t('streak.dayCount', { count: currentStreak })}
          </h1>

          <div className="inline-block px-2.5 py-0.5 rounded-full bg-white/[0.04] border border-white/10 text-pink-300/90 text-[11px] font-medium tracking-wide uppercase mb-4">
            {t('streak.levelLabel', { level })}
          </div>

          {/* Single segmented indicator - a filled dot/line up to the
              current day in this level, dark/subtle beyond it - instead of
              five separate equal-weight bars. */}
          <div className="flex items-center justify-center mb-4">
            {Array.from({ length: LEVEL_SIZE }, (_, i) => i + 1).map((day) => (
              <React.Fragment key={day}>
                <div
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    day <= dayInLevel ? 'bg-gradient-to-br from-orange-400 to-pink-500' : 'bg-white/15'
                  }`}
                />
                {day < LEVEL_SIZE && (
                  <div
                    className={`h-px w-6 sm:w-7 ${
                      day < dayInLevel ? 'bg-gradient-to-r from-orange-400 to-pink-500' : 'bg-white/10'
                    }`}
                  />
                )}
              </React.Fragment>
            ))}
          </div>

          {reward && (
            <div
              data-testid="streak-reward"
              className="mb-4 rounded-2xl border border-pink-400/30 bg-gradient-to-br from-pink-500/15 to-orange-500/10 px-4 py-3.5"
            >
              <div className="flex items-center justify-center gap-2 text-white font-semibold">
                <BoostBolt size={18} tone="white" />
                <span>
                  {t('streak.rewardTitle', {
                    count: reward.boosts,
                    defaultValue_one: 'You earned a free Boost',
                    defaultValue_other: 'You earned {{count}} free Boosts',
                  })}
                </span>
              </div>
              <p className="mt-1 text-xs leading-snug text-gray-300">
                {t('streak.rewardBody', 'Use it any time. It puts you first in DripCheck for {{minutes}} minutes.', { minutes: FREE_BOOST_MINUTES })}
              </p>
              <Button
                variant="primary"
                size="sm"
                className="mt-3 w-full"
                onClick={() => {
                  onUseReward?.();
                  handleClose(true);
                }}
              >
                {t('streak.rewardUse', 'Use it now')}
              </Button>
            </div>
          )}

          {nextReward && (
            <div
              data-testid="streak-reward-next"
              className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-pink-400/25 bg-pink-500/10 px-3 py-1 text-xs font-medium text-pink-200"
            >
              <BoostBolt size={13} tone="white" />
              <span>
                {nextReward.boosts > 1
                  ? t('streak.rewardNextMany', { count: nextReward.days, boosts: nextReward.boosts, defaultValue_one: '{{count}} more day to {{boosts}} free Boosts', defaultValue_other: '{{count}} more days to {{boosts}} free Boosts' })
                  : t('streak.rewardNext', { count: nextReward.days, defaultValue_one: '{{count}} more day to a free Boost', defaultValue_other: '{{count}} more days to a free Boost' })}
              </span>
            </div>
          )}

          <p className="text-gray-200 text-sm font-medium mb-1.5">
            {levelComplete
              ? t('streak.levelComplete', { level })
              : t('streak.daysToNextLevel', { count: daysToNextLevel, level: level + 1 })}
          </p>
          <p className="text-gray-500 text-xs leading-snug">
            {levelComplete ? t('streak.levelUpToday', { level: level + 1 }) : t('streak.priorityHint')}
          </p>
        </CardContent>
      </Card>

      <style>{`
        @keyframes streak-pulse { 0% { transform: scale(1) } 50% { transform: scale(1.06) } 100% { transform: scale(1) } }
        .animate-streak-pulse { animation: streak-pulse 1400ms ease-in-out infinite both; }
        @media (prefers-reduced-motion: reduce) { .animate-streak-pulse { animation: none; } }
        html[data-motion="reduced"] .animate-streak-pulse { animation: none; }
      `}</style>
    </div>
  );
};

export default StreakFlash;
