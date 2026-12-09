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

// ---------------------------------------------------------------------------------------------------------------------
// "Seen" rotation: nothing comes back until the whole pool has been shown.
//
// `seen` is the list of ids shown since the last fresh shuffle, oldest first. A draw takes only unseen items; once the
// pool cannot fill a round it shows what is left, reshuffles the rest of the pool into a new cycle (never putting the
// last few shown straight back) and says so with `fresh: true`, so the screen can tell the player.
// ---------------------------------------------------------------------------------------------------------------------

type WithId = { id: string | number };
const keyOf = (item: WithId): string => String(item.id);

export interface Draw<T> {
  /** The chosen items, shuffled. */
  picked: T[];
  /** The new seen list to save (the input is never mutated). */
  seen: string[];
  /** True when the pool ran out and a new cycle began in this draw. */
  fresh: boolean;
}

/** Appends ids to a seen list, skipping ones already in it. */
function appendSeen(seen: readonly string[], ids: readonly string[]): string[] {
  const out = seen.slice();
  const have = new Set(out);
  for (const id of ids) {
    if (!have.has(id)) { have.add(id); out.push(id); }
  }
  return out;
}

/**
 * Draws up to `count` distinct items from `pool`, never one in `seen` until the pool is used up.
 * When fewer than `count` unseen items remain, they are all shown and the round is topped up from a fresh cycle that
 * leaves out the items shown most recently while the pool allows it.
 */
export function drawUnseen<T extends WithId>(
  pool: readonly T[],
  count: number,
  seen: readonly string[] = [],
  rng: Rng = Math.random,
): Draw<T> {
  const n = Math.max(0, Math.min(Math.floor(count), pool.length));
  if (n === 0) return { picked: [], seen: seen.slice(), fresh: false };

  const seenSet = new Set(seen);
  const unseen = shuffle(pool.filter((item) => !seenSet.has(keyOf(item))), rng);
  if (unseen.length >= n) {
    const picked = unseen.slice(0, n);
    return { picked, seen: appendSeen(seen, picked.map(keyOf)), fresh: false };
  }

  // The pool is used up: everything still unseen goes in this round, the rest comes from a new cycle.
  const need = n - unseen.length;
  const unseenIds = new Set(unseen.map(keyOf));
  const candidates = pool.filter((item) => !unseenIds.has(keyOf(item)));
  const poolIds = new Set(pool.map(keyOf));
  // Newest-last: the items shown just before this moment are the ones to keep out of the first picks.
  const shownLately = seen.filter((id) => poolIds.has(id) && !unseenIds.has(id));
  const skip = Math.min(shownLately.length, Math.max(0, candidates.length - need), n);
  const avoid = new Set(skip > 0 ? shownLately.slice(shownLately.length - skip) : []);
  const topUp = shuffle(candidates.filter((item) => !avoid.has(keyOf(item))), rng).slice(0, need);

  const picked = shuffle([...unseen, ...topUp], rng);
  // New cycle for this pool: forget its old entries, remember what this round showed.
  const others = seen.filter((id) => !poolIds.has(id));
  return { picked, seen: appendSeen(others, [...unseen, ...topUp].map(keyOf)), fresh: true };
}

export interface DrawGroup<T> { pool: readonly T[]; count: number }

/**
 * Draws from several pools in turn (for example one per category) against one shared seen list. `fresh` is true when
 * any of the pools started a new cycle.
 */
export function drawGroups<T extends WithId>(
  groups: readonly DrawGroup<T>[],
  seen: readonly string[] = [],
  rng: Rng = Math.random,
): { picked: T[][]; seen: string[]; fresh: boolean } {
  let current = seen.slice();
  let fresh = false;
  const picked: T[][] = [];
  for (const group of groups) {
    const result = drawUnseen(group.pool, group.count, current, rng);
    picked.push(result.picked);
    current = result.seen;
    fresh = fresh || result.fresh;
  }
  return { picked, seen: current, fresh };
}

const seenKey = (game: string) => `driplove:games:seen:${game}`;
const SEEN_VERSION = 1;

/** The saved shape: `{ v: 1, ids: [...] }`. */
export function serializeSeen(ids: readonly string[]): string {
  return JSON.stringify({ v: SEEN_VERSION, ids });
}

/** Reads a saved seen list defensively: wrong shapes, non-strings and duplicates are dropped; never throws. */
export function parseSeen(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? (parsed as { ids?: unknown }).ids : null);
    if (!Array.isArray(list)) return [];
    return appendSeen([], list.filter((x): x is string => typeof x === 'string'));
  } catch {
    return [];
  }
}

/**
 * Reads a game's seen list from this device. When `validIds` is given, ids that no longer exist in the content are
 * dropped. Private mode or blocked storage give an empty list.
 */
export function loadSeen(game: string, validIds?: Iterable<string>): string[] {
  try {
    const ids = parseSeen(window.localStorage.getItem(seenKey(game)));
    if (!validIds) return ids;
    const valid = new Set(validIds);
    return ids.filter((id) => valid.has(id));
  } catch {
    return [];
  }
}

/** Saves a game's seen list on this device only (no database). Never throws. */
export function saveSeen(game: string, ids: readonly string[]): void {
  try {
    window.localStorage.setItem(seenKey(game), serializeSeen(ids));
  } catch {
    // Storage full or blocked - rotation is a nicety, never break the game over it.
  }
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
