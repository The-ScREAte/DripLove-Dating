/**
 * Red Flag or Green Flag - content, round building and rating (pure: no React, no storage, no network).
 *
 * Each scenario is something you might meet while dating (a profile, a behaviour or a message) with the right
 * answer and a short explanation. The scenarios live in ./content: the original 100 in redFlagGreenFlag.base.ts and
 * the newer ones in redFlagGreenFlag.more.ts.
 *
 * Every scenario has a tier: 1 = obvious, 2 = takes a second look, 3 = tricky (often "looks bad but is fine" or "looks
 * nice but is a warning sign"). A level asks for a mix of tiers, and every round is split evenly between red and green
 * flags so the answer cannot be guessed from the odds.
 */
import { BASE_SCENARIOS } from './content/redFlagGreenFlag.base';
import { MORE_SCENARIOS } from './content/redFlagGreenFlag.more';
import { planMix } from './mix';
import { drawGroups, shuffle, type Rng } from './random';

export type FlagType = 'profile' | 'behavior' | 'text';
export type FlagTier = 1 | 2 | 3;
export const FLAG_TIERS: FlagTier[] = [1, 2, 3];

export interface FlagScenario {
  id: number;
  type: FlagType;
  content: string;
  isRedFlag: boolean;
  /** Starts with "🚩 " for a red flag or "💚 " for a green flag, then one or two plain sentences. */
  explanation: string;
  /** 1 = obvious, 2 = takes a second look, 3 = tricky. Missing means 2. */
  tier?: FlagTier;
}

/** How hard each of the original 100 is (everything not listed is tier 2). The newer scenarios carry their own tier. */
const ORIGINAL_EASY = [
  1, 2, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 17, 18, 19, 20, 21, 24, 25, 26, 27, 29, 30, 35, 40, 41, 45, 47, 50, 51, 53,
  57, 59, 60, 61, 71, 72, 74, 76, 77, 78, 79, 81, 82, 84, 87, 89, 98,
];
const ORIGINAL_TRICKY = [22, 28, 31, 42, 43, 46, 49, 63, 64, 67, 70, 80, 85, 90, 91, 96, 100];

const originalTier = (id: number): FlagTier => (ORIGINAL_EASY.includes(id) ? 1 : ORIGINAL_TRICKY.includes(id) ? 3 : 2);

export const SCENARIOS: FlagScenario[] = [
  ...BASE_SCENARIOS.map((s) => ({ ...s, tier: s.tier ?? originalTier(s.id) })),
  ...MORE_SCENARIOS,
];

export const tierOfFlag = (scenario: FlagScenario): FlagTier => scenario.tier ?? 2;

export interface FlagLevel {
  name: string;
  difficulty: string;
  /** Scenarios in a round. */
  scenarios: number;
  /** How the scenarios are spread over the tiers (weights). */
  mix: Record<FlagTier, number>;
}

export const FLAG_LEVELS: Record<number, FlagLevel> = {
  1: { name: 'Basics', difficulty: 'Easy', scenarios: 5, mix: { 1: 0.8, 2: 0.2, 3: 0 } },
  2: { name: 'Instincts', difficulty: 'Medium', scenarios: 7, mix: { 1: 0.5, 2: 0.5, 3: 0 } },
  3: { name: 'Reality Check', difficulty: 'Hard', scenarios: 10, mix: { 1: 0.25, 2: 0.5, 3: 0.25 } },
  4: { name: 'No Excuses', difficulty: 'Very Hard', scenarios: 12, mix: { 1: 0.1, 2: 0.4, 3: 0.5 } },
  5: { name: 'Expert Mode', difficulty: 'Elite', scenarios: 15, mix: { 1: 0, 2: 0.35, 3: 0.65 } },
};

export const FLAG_LEVEL_NUMBERS = Object.keys(FLAG_LEVELS).map(Number);

export const flagLevel = (level: number): FlagLevel => FLAG_LEVELS[level] ?? FLAG_LEVELS[1];

export interface FlagRound {
  scenarios: FlagScenario[];
  /** The seen list to save: ids shown since the last fresh shuffle, oldest first. */
  seen: string[];
  /** True when a group ran out of unseen scenarios and a new cycle began. */
  fresh: boolean;
}

/**
 * One round for a level: the level's number of scenarios, spread over the tiers as the level asks and split evenly
 * between red and green flags (never more than one apart), easiest tier first, only scenarios the player has not seen
 * until a group runs out.
 */
export function buildFlagRound(
  level: number,
  seen: readonly string[] = [],
  rng: Rng = Math.random,
  pool: readonly FlagScenario[] = SCENARIOS,
): FlagRound {
  const cfg = flagLevel(level);
  const reds = FLAG_TIERS.map((t) => pool.filter((s) => tierOfFlag(s) === t && s.isRedFlag));
  const greens = FLAG_TIERS.map((t) => pool.filter((s) => tierOfFlag(s) === t && !s.isRedFlag));
  const availableByTier = Object.fromEntries(FLAG_TIERS.map((t, i) => [t, reds[i].length + greens[i].length])) as Record<FlagTier, number>;
  const tierPlan = planMix(FLAG_TIERS, availableByTier, cfg.scenarios, cfg.mix);

  // Split each tier's share evenly; an odd one out goes to whichever colour is behind so far.
  let balance = 0; // red minus green
  const groups = FLAG_TIERS.flatMap((tier, i) => {
    const share = tierPlan[tier];
    let red = Math.floor(share / 2);
    let green = share - red;
    if (share % 2 === 1) {
      const extraToRed = balance < 0 || (balance === 0 && rng() < 0.5);
      if (extraToRed) { red += 1; green -= 1; }
    }
    // A colour that is short in this tier hands the difference to the other.
    const split = {
      red: Math.min(red + Math.max(0, green - greens[i].length), reds[i].length),
      green: 0,
    };
    split.green = Math.min(share - split.red, greens[i].length);
    balance += split.red - split.green;
    return [{ pool: reds[i], count: split.red }, { pool: greens[i], count: split.green }];
  });

  const drawn = drawGroups(groups, seen, rng);
  // Easiest tier first; red and green mixed inside each tier.
  const scenarios = FLAG_TIERS.flatMap((_, i) => shuffle([...drawn.picked[i * 2], ...drawn.picked[i * 2 + 1]], rng));
  return { scenarios, seen: drawn.seen, fresh: drawn.fresh };
}

export interface FlagRating { title: string; message: string }

export function rateFlags(correct: number, total: number): FlagRating {
  const pct = total > 0 ? (correct / total) * 100 : 0;
  if (pct >= 90) return { title: 'Dating guru', message: 'Excellent judgment. Your red flag radar is on point.' };
  if (pct >= 75) return { title: 'Sharp observer', message: 'Great instincts. You know what to look for.' };
  if (pct >= 60) return { title: 'Learning fast', message: 'Not bad. A few more rounds and you will be a pro.' };
  return { title: 'Student mode', message: 'Everyone starts somewhere. Play again to sharpen your instincts.' };
}

export const flagPercentage = (correct: number, total: number): number =>
  total > 0 ? Math.max(0, Math.min(100, (correct / total) * 100)) : 0;

export const isGoodFlags = (correct: number, total: number): boolean => flagPercentage(correct, total) >= 60;
