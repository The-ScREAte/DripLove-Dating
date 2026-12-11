// Streak rewards - pure helpers (no React, no network) so they can be unit tested.
//
// The daily login streak pays at day 3, 7 and 30 (the server decides and grants; see
// supabase/migrations/20261211110000_streak_boost_rewards.sql). This file only knows the milestones - to show "2 more
// days to a free Boost" - and how to read the server's answer.

/** The streak days that earn a free Boost. */
export const STREAK_REWARD_MILESTONES = [3, 7, 30] as const;

/** How many Boosts each milestone is worth (what the server grants; used for copy and as a fallback). */
export const STREAK_REWARD_BOOSTS: Record<number, number> = { 3: 1, 7: 1, 30: 3 };

/** The next reward day after `streak` (the streak the member is on today), or null once day 30 is behind them. */
export function nextRewardMilestone(streak: number): number | null {
  const s = Number.isFinite(streak) ? Math.max(0, Math.floor(streak)) : 0;
  return STREAK_REWARD_MILESTONES.find((m) => m > s) ?? null;
}

/** "2 more days to a free Boost": which day it is and how many days away. Null after day 30. */
export function daysToNextReward(streak: number): { milestone: number; days: number; boosts: number } | null {
  const milestone = nextRewardMilestone(streak);
  if (milestone === null) return null;
  const s = Math.max(0, Math.floor(streak));
  return { milestone, days: milestone - s, boosts: STREAK_REWARD_BOOSTS[milestone] ?? 1 };
}

/** What take_streak_reward() told the app to celebrate. */
export interface StreakRewardInfo {
  /** The milestone day (3, 7 or 30); the highest one if several were announced at once. */
  milestone: number;
  /** Boosts earned (summed when several were announced at once). */
  boosts: number;
}

/** The server's whole answer: what to announce, how many Boosts the member has saved up, and whether rewards apply to them. */
export interface StreakRewardState {
  reward: StreakRewardInfo | null;
  /** Boosts saved up and not yet used. */
  available: number;
  /** false for Silver / Gold (their Boosts are unlimited: no credits, no "free Boost in N days"). */
  eligible: boolean;
}

/** The state when the backend cannot answer (migration not applied, offline): nothing to show, nothing promised. */
export const NO_STREAK_REWARD: StreakRewardState = { reward: null, available: 0, eligible: false };

const asCount = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** Reads the jsonb from take_streak_reward(); anything unexpected is "no reward" (never throws). */
export function parseStreakReward(raw: unknown): StreakRewardState {
  const row = (Array.isArray(raw) ? raw[0] : raw) as Record<string, unknown> | null | undefined;
  if (!row || typeof row !== 'object') return NO_STREAK_REWARD;
  const list = Array.isArray(row.rewards) ? (row.rewards as Array<Record<string, unknown>>) : [];
  let milestone = 0;
  let boosts = 0;
  for (const r of list) {
    const m = asCount(r?.milestone);
    const c = asCount(r?.credits);
    if (!m || !c) continue;
    milestone = Math.max(milestone, m);
    boosts += c;
  }
  return {
    reward: milestone ? { milestone, boosts } : null,
    available: asCount(row.credits_available),
    eligible: row.eligible === true,
  };
}
