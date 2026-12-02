/**
 * Order inside a match tab (Sign Match, My Energy).
 *
 * The tab's server pool (get_sign_match_pool / get_energy_match_pool) gives every person a closeness score and,
 * since 20261202200000_archived_profile_tiers, a tier:
 *   0 active member
 *   1 archived, recent, with a photo      2 archived, really old, with a photo
 *   3 archived, recent, no photo          4 archived, really old, no photo
 *
 * Order: archived people without a photo always go last (they only fill the tab); everyone else closest first,
 * then active before archived and recent before old on an equal score, then the deck's own order. Active members
 * are all tier 0, so their order is exactly what it was before tiers existed. A pool without tiers (older server)
 * ranks by score and deck order only, as before.
 */
export const ARCHIVED_WITHOUT_PHOTO_TIER = 3;

export type CategoryPoolRanking = {
  score: ReadonlyMap<string, number>;
  tier?: ReadonlyMap<string, number>;
};

export function rankByCategoryPool<T extends { id: string }>(people: readonly T[], pool: CategoryPoolRanking): T[] {
  return people
    .map((p, i) => {
      const tier = pool.tier?.get(p.id) ?? 0;
      return { p, i, s: pool.score.get(p.id) ?? 0, tier, fill: tier >= ARCHIVED_WITHOUT_PHOTO_TIER ? 1 : 0 };
    })
    .sort((a, b) => a.fill - b.fill || b.s - a.s || a.tier - b.tier || a.i - b.i)
    .map((x) => x.p);
}

/** Tier per person from a pool response; empty when the server does not send tiers. */
export function poolTiers(rows: ReadonlyArray<{ id: string; tier?: unknown }>): Map<string, number> {
  const tiers = new Map<string, number>();
  for (const r of rows) {
    const t = Number(r.tier);
    if (r.tier != null && Number.isFinite(t)) tiers.set(r.id, t);
  }
  return tiers;
}
