// Streak rewards - the network side (same pattern as src/services/boost.ts).
//
// After the daily login is recorded, the app asks the server once whether a reward is waiting to be announced
// (take_streak_reward: day 3 / 7 / 30 earn free Boosts, see supabase/migrations/20261211110000_streak_boost_rewards.sql).
//
// FEATURE DETECTION: until that migration is applied the RPC does not exist. Every failure here - missing function,
// network, anything - means "no reward": nothing is shown, nothing is promised, nothing throws.

import { supabase } from '@/integrations/supabase/client';
import { isMissingBackendError, loadBoost, openBoostSheet } from '@/services/boost';
import { NO_STREAK_REWARD, parseStreakReward, type StreakRewardState } from '@/utils/streakRewards';

interface LooseClient {
  rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
}
// The generated Database types don't know the new function until it is applied and the types are regenerated.
const sb = supabase as unknown as LooseClient;

let backendMissing = false;
let lastEligible = false;

/** Whether rewards apply to this member as far as the last answer said (false until the server has answered). */
export const getStreakRewardsEligible = (): boolean => lastEligible;

/** Asks the server for the reward to announce now. Marks it announced, so it comes back at most once. */
export async function takeStreakReward(): Promise<StreakRewardState> {
  if (backendMissing) return NO_STREAK_REWARD;
  try {
    const { data, error } = await sb.rpc('take_streak_reward');
    if (error) {
      if (isMissingBackendError(error)) backendMissing = true;
      return NO_STREAK_REWARD;
    }
    const state = parseStreakReward(data);
    lastEligible = state.eligible;
    return state;
  } catch {
    return NO_STREAK_REWARD;
  }
}

/** The streak card's "Use it now": make sure the Boost state is fresh, then open the Boost sheet. */
export async function openBoostFromStreak(): Promise<void> {
  try {
    await loadBoost(true);
  } catch {
    /* the sheet simply shows what it has */
  }
  openBoostSheet();
}

/** Tests / sign-out. */
export function resetStreakRewards(): void {
  backendMissing = false;
  lastEligible = false;
}
