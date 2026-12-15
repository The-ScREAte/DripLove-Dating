/**
 * Spreads archived members through a deck instead of parking them all at the end.
 * About `share` (15%) of the result is archived, never inside the first three cards; real members keep their order,
 * and any archived members left over after the real ones run out are appended, so every archived member still comes up.
 */
export const ARCHIVED_SHARE = 0.15;

export function mixArchived<T>(active: readonly T[], archived: readonly T[], share: number = ARCHIVED_SHARE): T[] {
  if (archived.length === 0) return [...active];
  const ratio = share <= 0 || share >= 1 ? 0 : share / (1 - share);
  const out: T[] = [];
  let used = 0;
  active.forEach((card, index) => {
    out.push(card);
    const due = Math.floor((index + 1) * ratio);
    while (used < due && used < archived.length && out.length >= 3) {
      out.push(archived[used]);
      used += 1;
    }
  });
  return out.concat(archived.slice(used));
}
