/**
 * Test Your Toast - levels, round building, scoring and rating (pure: no React, no storage, no network).
 *
 * Every scenario has a tier: 1 = a clear best reply, 2 = a real-life moment with a few tempting replies, 3 = delicate
 * or subtle, where the best reply has an extra edge. A level asks for a mix of tiers, so Warm Up really is easy and
 * Toast Master really is not. A round never repeats a scenario until the player has been through the whole pool.
 */
import type { Scenario } from '../data/games/types';
import { planMix, splitByWeight } from './mix';
import { drawGroups, shuffle, type Rng } from './random';

export { splitByWeight };

export type Tier = 1 | 2 | 3;
export const TIERS: Tier[] = [1, 2, 3];

export interface ToastLevel {
  name: string;
  difficulty: string;
  questionCount: number;
  /** Levels 4 and 5: the first wrong answer ends the round. */
  suddenDeath: boolean;
  /** Levels 1 and 2 show the verdict after every answer; the others keep it for the end. */
  instantFeedback: boolean;
  /** How the questions are spread over the tiers (weights, they need not sum to 1). */
  mix: Record<Tier, number>;
}

export const TOAST_LEVELS: Record<number, ToastLevel> = {
  1: { name: 'Warm Up', difficulty: 'Easy', questionCount: 5, suddenDeath: false, instantFeedback: true, mix: { 1: 0.8, 2: 0.2, 3: 0 } },
  2: { name: 'Starter', difficulty: 'Medium', questionCount: 7, suddenDeath: false, instantFeedback: true, mix: { 1: 0.55, 2: 0.45, 3: 0 } },
  3: { name: 'Smooth', difficulty: 'Hard', questionCount: 8, suddenDeath: false, instantFeedback: false, mix: { 1: 0.25, 2: 0.5, 3: 0.25 } },
  4: { name: 'Cold Open', difficulty: 'Very Hard', questionCount: 10, suddenDeath: true, instantFeedback: false, mix: { 1: 0.1, 2: 0.4, 3: 0.5 } },
  5: { name: 'Toast Master', difficulty: 'Elite', questionCount: 10, suddenDeath: true, instantFeedback: false, mix: { 1: 0, 2: 0.3, 3: 0.7 } },
};

export const LEVEL_NUMBERS = Object.keys(TOAST_LEVELS).map(Number);

export const levelConfig = (level: number): ToastLevel => TOAST_LEVELS[level] ?? TOAST_LEVELS[1];

/** The original packs have no tier: they are the clear-cut ones. */
export const tierOf = (scenario: Scenario): Tier => scenario.tier ?? 1;

/**
 * How many questions to take from each tier: the level's mix, but never more than a tier has. What a short tier cannot
 * give moves to the tiers the level likes most.
 */
export function planTiers(available: Record<Tier, number>, total: number, mix: Record<Tier, number>): Record<Tier, number> {
  return planMix(TIERS, available, total, mix);
}

/** The same scenario with its options in a new random order and `correctIndex` following the right answer. */
export function shuffleOptions(scenario: Scenario, rng: Rng = Math.random): Scenario {
  const order = shuffle(scenario.options.map((_, index) => index), rng);
  return {
    ...scenario,
    options: order.map((index) => scenario.options[index]),
    correctIndex: order.indexOf(scenario.correctIndex),
  };
}

export interface ToastRound {
  scenarios: Scenario[];
  /** The seen list to save: ids shown since the last fresh shuffle, oldest first. */
  seen: string[];
  /** True when a tier ran out of unseen scenarios and a new cycle began. */
  fresh: boolean;
}

/**
 * One round for a level: exactly the level's question count (or the whole bank if that is smaller), spread over the
 * tiers as the level asks, easiest first, each with its options shuffled. Only scenarios the player has not seen are
 * used until a tier runs out.
 */
export function buildToastRound(
  bank: readonly Scenario[],
  level: number,
  seen: readonly string[] = [],
  rng: Rng = Math.random,
): ToastRound {
  const cfg = levelConfig(level);
  const pools = TIERS.map((tier) => bank.filter((s) => tierOf(s) === tier));
  const available = { 1: pools[0].length, 2: pools[1].length, 3: pools[2].length } as Record<Tier, number>;
  const plan = planTiers(available, cfg.questionCount, cfg.mix);
  const drawn = drawGroups(TIERS.map((tier, i) => ({ pool: pools[i], count: plan[tier] })), seen, rng);
  return {
    scenarios: drawn.picked.flat().map((s) => shuffleOptions(s, rng)),
    seen: drawn.seen,
    fresh: drawn.fresh,
  };
}

/** Every third correct answer in a row earns one bonus point. */
export function streakBonus(streakAfterCorrect: number): number {
  return streakAfterCorrect >= 3 && streakAfterCorrect % 3 === 0 ? 1 : 0;
}

/** Share of correct answers, 0 to 100 (bonus points never lift it above 100). */
export function toastPercentage(correct: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, (correct / total) * 100));
}

export interface Rating { title: string; message: string }

export function rateToast(correct: number, total: number, endedEarly: boolean): Rating {
  if (endedEarly) return { title: 'Sudden death', message: 'One wrong answer ends the round. Check the review, then have another go.' };
  const pct = toastPercentage(correct, total);
  if (pct === 100) return { title: 'Perfect run', message: 'Flawless. You are a natural.' };
  if (pct >= 80) return { title: 'Smooth', message: 'Great instincts. Keep it up.' };
  if (pct >= 60) return { title: 'Solid', message: 'Good work. A little more and you are there.' };
  return { title: 'Still learning', message: 'Every round makes you sharper. Try again.' };
}

/** Whether a result deserves the celebration (sound and haptic): a finished round at 60 percent or better. */
export const isGoodToast = (correct: number, total: number, endedEarly: boolean): boolean =>
  !endedEarly && toastPercentage(correct, total) >= 60;

export const scenarioKey = (scenario: Scenario): string => String(scenario.id);
