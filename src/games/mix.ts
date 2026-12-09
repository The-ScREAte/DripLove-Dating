/**
 * Planning helpers for rounds that mix categories (tiers, moods ...): how many items to take from each, given the
 * weights a level asks for and how many items each category actually has. Pure: no React, no storage.
 */

/** Splits `total` over the weights by largest remainder, so the parts always add up to `total`. */
export function splitByWeight(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + Math.max(0, b), 0);
  if (total <= 0 || sum <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (Math.max(0, w) / sum) * total);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of byRemainder) {
    if (left <= 0) break;
    parts[index] += 1;
    left -= 1;
  }
  return parts;
}

/**
 * How many items to take from each category: the weights' split of `total`, but never more than a category has.
 * What a short category cannot give moves to the categories the weights like most, then to any with room left.
 */
export function planMix<K extends string | number>(
  keys: readonly K[],
  available: Record<K, number>,
  total: number,
  weights: Record<K, number>,
): Record<K, number> {
  const goal = splitByWeight(total, keys.map((k) => weights[k]));
  const plan = {} as Record<K, number>;
  let leftover = 0;
  keys.forEach((key, i) => {
    const take = Math.min(goal[i], available[key]);
    plan[key] = take;
    leftover += goal[i] - take;
  });
  const favourites = keys.slice().sort((a, b) => weights[b] - weights[a]);
  for (const pass of [favourites, keys]) {
    for (const key of pass) {
      if (leftover <= 0) break;
      const add = Math.min(available[key] - plan[key], leftover);
      plan[key] += add;
      leftover -= add;
    }
  }
  return plan;
}
