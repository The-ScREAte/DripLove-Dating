import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { recordRatingMoment } from '@/rating/ratingMoments';
import { takeStreakReward } from '@/services/streakRewards';
import { NO_STREAK_REWARD, type StreakRewardInfo } from '@/utils/streakRewards';

export interface DailyStreakResult {
  currentStreak: number;
  longestStreak: number;
  isNewDay: boolean;
  /** A reward earned today that the streak card should announce (day 3 / 7 / 30), or null. */
  reward: StreakRewardInfo | null;
  /** Rewards apply to this member (false for Silver / Gold, and until the server has answered). */
  rewardEligible: boolean;
}

/**
 * Records today's login and, on a new day, asks the server whether a streak reward is waiting to be announced.
 * Null when the login could not be recorded. A reward lookup that fails or does not exist yet (the migration is not
 * applied) is just "no reward" - it never costs the streak card.
 */
export async function loadDailyStreak(userId: string): Promise<DailyStreakResult | null> {
  const { data, error } = await supabase.rpc('record_daily_login', { p_user_id: userId });
  if (error || !data || data.length === 0) return null;
  const row = data[0];
  const rewardState = row.is_new_day ? await takeStreakReward() : NO_STREAK_REWARD;
  return {
    currentStreak: row.current_streak,
    longestStreak: row.longest_streak,
    isNewDay: row.is_new_day,
    reward: rewardState.reward,
    rewardEligible: rewardState.eligible,
  };
}

/**
 * Records today's login once per app session (see record_daily_login in
 * supabase/migrations/20260920180000_daily_login_streak.sql) and surfaces
 * the result so MainApp can show the streak flash. The RPC itself is
 * idempotent per calendar day (UTC) - is_new_day comes back false on a
 * second call the same day - but we also guard client-side so remounts
 * within one session (tab switches, etc.) never call it twice.
 */
export const useDailyStreak = (userId: string | undefined) => {
  const [streak, setStreak] = useState<DailyStreakResult | null>(null);
  // The UTC day the streak was last recorded for. Re-checked when the app returns to the foreground and
  // once a minute, so an app that simply stays open across midnight (or is resumed the next day) still
  // records the new day - it used to be once per session, i.e. until the app was closed.
  const lastDayRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!userId) return undefined;
    lastDayRef.current = null;

    const record = async () => {
      if (inFlightRef.current) return;
      const day = new Date().toISOString().slice(0, 10);
      if (lastDayRef.current === day) return;
      inFlightRef.current = true;
      try {
        const result = await loadDailyStreak(userId);
        if (!result) return;
        lastDayRef.current = day;

        // A 7 / 14 / 30 day streak is a proud moment - a good time (after the
        // flash) for the store-review engine to consider asking.
        if (result.isNewDay && [7, 14, 30].includes(result.currentStreak)) {
          recordRatingMoment('streak_milestone');
        }
        setStreak(result);
      } catch {
        // Silently fail - the streak is a nice-to-have, never block login on it.
        void 0;
      } finally {
        inFlightRef.current = false;
      }
    };

    void record();
    const onVisible = () => {
      if (!document.hidden) void record();
    };
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(onVisible, 60_000);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, [userId]);

  // Called by the flash UI once it's done showing, so it never reappears
  // for the rest of this session even if something re-renders MainApp.
  const dismiss = () => setStreak((prev) => (prev ? { ...prev, isNewDay: false } : prev));

  return { streak, dismiss };
};
