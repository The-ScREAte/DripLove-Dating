/**
 * Shared, pure randomness helpers for the solo mini-games (This or That, Love Languages, Two Truths & a Lie,
 * First Date Spinner). No React, no network: everything here takes an optional `rng` so tests can make it
 * deterministic.
 *
 * "Fresh" rounds: each game remembers the ids it showed most recently (newest first) and the next round is
 * built from items the player has NOT seen recently, topping up with the least-recently-seen ones only when
 * the pool runs short. With a pool at least twice the round size, two rounds in a row never share an item.
 */
export type Rng = () => number;

/** Small deterministic generator (mulberry32): the same seed always gives the same sequence. */
export function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates shuffle into a new array (the input is never mutated). */
export function shuffle<T>(items: readonly T[], rng: Rng = Math.random): T[] {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Picks `count` distinct items, preferring ones whose id is not in `recent` (newest-first list). When there
 * are not enough unseen items, the least-recently-seen ones fill the gap. The result is shuffled.
 */
export function pickFresh<T extends { id: string }>(
  pool: readonly T[],
  count: number,
  recent: readonly string[] = [],
  rng: Rng = Math.random,
): T[] {
  const n = Math.max(0, Math.min(count, pool.length));
  const recentRank = new Map<string, number>();
  recent.forEach((id, i) => { if (!recentRank.has(id)) recentRank.set(id, i); });
  const unseen = shuffle(pool.filter((item) => !recentRank.has(item.id)), rng);
  if (unseen.length >= n) return unseen.slice(0, n);
  // Oldest first: a bigger index in `recent` means it was seen longer ago.
  const seen = pool
    .filter((item) => recentRank.has(item.id))
    .sort((a, b) => (recentRank.get(b.id) ?? 0) - (recentRank.get(a.id) ?? 0));
  return shuffle([...unseen, ...seen.slice(0, n - unseen.length)], rng);
}

/**
 * Draws ONE item for "again!" style games (the date spinner): never the same as the last one shown, and
 * avoids the last few while the pool allows it.
 */
export function drawFresh<T extends { id: string }>(
  pool: readonly T[],
  recent: readonly string[] = [],
  rng: Rng = Math.random,
): T | null {
  if (pool.length === 0) return null;
  if (pool.length === 1) return pool[0];
  // Keep at least one candidate: avoid as many recent ones as the pool can spare.
  const avoid = new Set(recent.slice(0, pool.length - 1));
  const candidates = pool.filter((item) => !avoid.has(item.id));
  return candidates[Math.floor(rng() * candidates.length)] ?? candidates[0] ?? null;
}

/** New newest-first recent list: `ids` go to the front, duplicates removed, capped at `cap`. */
export function rememberRecent(recent: readonly string[], ids: readonly string[], cap = 60): string[] {
  const out: string[] = [];
  for (const id of [...ids.slice().reverse(), ...recent]) {
    if (!out.includes(id)) out.push(id);
    if (out.length >= cap) break;
  }
  return out;
}

const storageKey = (game: string) => `driplove:games:recent:${game}`;

/** Reads a game's recent ids from this device. Never throws (private mode / blocked storage -> []). */
export function loadRecent(game: string): string[] {
  try {
    const raw = window.localStorage.getItem(storageKey(game));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Saves a game's recent ids on this device only (no database). Never throws. */
export function saveRecent(game: string, ids: readonly string[]): void {
  try {
    window.localStorage.setItem(storageKey(game), JSON.stringify(ids));
  } catch {
    // Storage full or blocked - freshness is a nicety, never break the game over it.
  }
}
