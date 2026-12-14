// Circle on the server deck ("v2"): which of the server's ranked people go into Recommended and Similar.
//
// The server (get_circle_ranked) ranks everyone with the same scores as the Discover deck and tags each person with the
// slot that earned the place (best_fit, fair_share, boost, explore, liked_you). This file only PICKS from that list -
// it never re-scores, so the server's Rank stays the order. Rules (spec):
//   - Recommended holds 4: at most 1 Boost, at least 1 Fair share (when the list has one).
//   - Similar holds the next 4 by Rank and never repeats anyone from Recommended (no other rule).
//   - The Drip Pick (shown above both rows) is never also in a row.
//   - Anyone to leave out (already in the other row, decided, ...) is passed in `exclude`.
// Pure functions: no network, no state - the page calls them when a row has to be BUILT (never when it is only opened:
// an existing batch of undecided people is never re-picked).

export const CIRCLE_ROW_SIZE = 4;
/** At most this many Boost cards in Recommended. */
export const CIRCLE_MAX_BOOST_PER_ROW = 1;

export interface CircleRanked {
  id: string;
  slot: string;
  rank: number;
}

const rankDesc = <T extends CircleRanked>(list: T[]): T[] =>
  // stable: equal ranks keep the server's order
  list.map((c, i) => ({ c, i })).sort((a, b) => (b.c.rank ?? 0) - (a.c.rank ?? 0) || a.i - b.i).map((x) => x.c);

/** Highest-ranked first, at most `limit`; `maxBoost` (when given) caps the Boost cards. */
const takeTop = <T extends CircleRanked>(ranked: T[], limit: number, maxBoost: number = Infinity): T[] => {
  const out: T[] = [];
  let boosts = 0;
  for (const c of ranked) {
    if (out.length >= limit) break;
    if (c.slot === 'boost') {
      if (boosts >= maxBoost) continue;
      boosts += 1;
    }
    out.push(c);
  }
  return out;
};

/**
 * Recommended: the 4 best-ranked, with the Boost cap, and a Fair share person guaranteed when one exists
 * (the lowest-ranked non-Boost pick makes room for the best-ranked Fair share).
 */
export function composeRecommended<T extends CircleRanked>(candidates: T[], exclude: ReadonlySet<string> = new Set()): T[] {
  const ranked = rankDesc(candidates.filter((c) => !exclude.has(c.id)));
  const picks = takeTop(ranked, CIRCLE_ROW_SIZE, CIRCLE_MAX_BOOST_PER_ROW);
  if (picks.some((c) => c.slot === 'fair_share')) return picks;
  const fair = ranked.find((c) => c.slot === 'fair_share' && !picks.includes(c));
  if (!fair) return picks;
  if (picks.length < CIRCLE_ROW_SIZE) return rankDesc([...picks, fair]);
  // make room: drop the lowest-ranked pick that is not the row's Boost card
  for (let i = picks.length - 1; i >= 0; i -= 1) {
    if (picks[i].slot !== 'boost') {
      const next = picks.slice();
      next.splice(i, 1, fair);
      return rankDesc(next);
    }
  }
  return picks;
}

/**
 * Similar: the next 4 from the SAME Rank order, never anyone in `exclude` (pass Recommended's ids there). No other
 * rule applies to this row: the Boost cap and the Fair share minimum belong to Recommended only.
 */
export function composeSimilar<T extends CircleRanked>(candidates: T[], exclude: ReadonlySet<string> = new Set()): T[] {
  return takeTop(rankDesc(candidates.filter((c) => !exclude.has(c.id))), CIRCLE_ROW_SIZE);
}

/** A row as shown: today's Drip Pick (shown above the rows) is never also in it. */
export const withoutDripPick = <T extends { id: string }>(batch: T[] | null | undefined, dripId: string | null | undefined): T[] =>
  (batch ?? []).filter((p) => !dripId || p.id !== dripId);

/**
 * One row from the server's ranked list, or null when the server had nobody to offer (an empty list, or nobody left after
 * the exclusions): the page then builds the row the old way. An empty row is never saved because of v2.
 */
export function composeCircleRowV2<T extends CircleRanked>(
  row: 'recommended' | 'similar',
  candidates: T[],
  exclude: ReadonlySet<string> = new Set()
): T[] | null {
  if (candidates.length === 0) return null;
  const picked = row === 'recommended' ? composeRecommended(candidates, exclude) : composeSimilar(candidates, exclude);
  return picked.length > 0 ? picked : null;
}

/** The Drip Pick card is open while the server says it is (expires_at in the future, or no expiry given). */
export const dripPickIsOpen = (pick: { expires_at?: string | null } | null | undefined, now: number = Date.now()): boolean => {
  if (!pick) return false;
  if (!pick.expires_at) return true;
  const t = new Date(pick.expires_at).getTime();
  return Number.isFinite(t) ? t > now : true;
};
