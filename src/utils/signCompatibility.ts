import { SIGN_COMPATIBILITY } from '@/constants/signCompatibility';
import { AFRICAN_SYMBOL_GROUPS } from '@/constants/africanSymbols';

// Two signs are compatible if either one explicitly lists the other in its
// curated compatibility set (checked in both directions, since the source
// data isn't perfectly symmetric - e.g. Gye Nyame lists Ankh but that
// doesn't guarantee Ankh's own entry lists Gye Nyame back), or if they're
// literally the same sign. A sign with no curated entry at all (see
// src/constants/signCompatibility.ts's header) still matches this way on
// an identical sign, just not on any other one yet.
const areSignsCompatible = (a: string, b: string): boolean => {
  if (a === b) return true;
  const aList = SIGN_COMPATIBILITY[a];
  if (aList?.includes(b)) return true;
  const bList = SIGN_COMPATIBILITY[b];
  if (bList?.includes(a)) return true;
  return false;
};

// True if the two members' signs are compatible. One sign each: only the first of an older multi-sign
// profile counts.
export const hasSignCompatibility = (mySigns: string[], theirSigns: string[]): boolean => {
  const mine = mySigns.find((s) => !!s);
  const theirs = theirSigns.find((s) => !!s);
  if (!mine || !theirs) return false;
  return areSignsCompatible(mine, theirs);
};

/** Each member has ONE cultural sign. Older profiles may still hold several; the first is the one that counts. */
export const primarySign = (signs: readonly (string | null | undefined)[] | null | undefined): string | null => {
  const first = Array.isArray(signs) ? signs.find((s) => typeof s === 'string' && s.trim() !== '') : null;
  return first ? first.trim() : null;
};

/** One sign, as a list (what cards and profiles display). */
export const oneSign = (signs: readonly (string | null | undefined)[] | null | undefined): string[] => {
  const s = primarySign(signs);
  return s ? [s] : [];
};

// ---------------------------------------------------------------------------------------------------------
// Sign Match closeness, 0-100, for ANY two signs - so everyone has matches, closest first.
//   100 same sign
//    92 each lists the other in SIGN_COMPATIBILITY      85 one lists the other
//    88 Western zodiac, same element                   78 Western zodiac, partner elements (fire-air, earth-water)
//    88 Chinese zodiac, same trine                     85 Chinese zodiac, secret friends     25 classic clash
//    65 two steps apart in the compatibility list      55 same culture (same symbol group)
//    40 anyone else                                    (30 = no sign at all - decided by the server)
// The highest rule that applies wins (a Chinese clash only lowers a pair nothing better connects).
// ---------------------------------------------------------------------------------------------------------
const WESTERN_ELEMENT: Record<string, 'fire' | 'earth' | 'air' | 'water'> = {
  Aries: 'fire', Leo: 'fire', Sagittarius: 'fire',
  Taurus: 'earth', Virgo: 'earth', Capricorn: 'earth',
  Gemini: 'air', Libra: 'air', Aquarius: 'air',
  Cancer: 'water', Scorpio: 'water', Pisces: 'water',
};
const PARTNER_ELEMENT = { fire: 'air', air: 'fire', earth: 'water', water: 'earth' } as const;
const CHINESE_TRINE: Record<string, number> = {
  Rat: 1, Dragon: 1, Monkey: 1, Ox: 2, Snake: 2, Rooster: 2, Tiger: 3, Horse: 3, Dog: 3, Rabbit: 4, Goat: 4, Pig: 4,
};
const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const CHINESE_FRIENDS = new Set([['Rat', 'Ox'], ['Tiger', 'Pig'], ['Rabbit', 'Dog'], ['Dragon', 'Rooster'], ['Snake', 'Monkey'], ['Horse', 'Goat']].map(([a, b]) => pairKey(a, b)));
const CHINESE_CLASH = new Set([['Rat', 'Horse'], ['Ox', 'Goat'], ['Tiger', 'Monkey'], ['Rabbit', 'Rooster'], ['Dragon', 'Dog'], ['Snake', 'Pig']].map(([a, b]) => pairKey(a, b)));

let groupOfSign: Map<string, string> | null = null;
let allSignNames: string[] = [];
const neighbours = new Map<string, Set<string>>();
/** Lazily built from the symbol catalogue: which culture each sign belongs to, and the two-way graph. */
const ensureIndex = () => {
  if (groupOfSign) return;
  groupOfSign = new Map();
  for (const g of AFRICAN_SYMBOL_GROUPS) for (const sym of g.symbols) groupOfSign.set(sym.name, g.id);
  allSignNames = [...groupOfSign.keys()];
  const link = (a: string, b: string) => {
    if (!neighbours.has(a)) neighbours.set(a, new Set());
    neighbours.get(a)!.add(b);
  };
  for (const [a, list] of Object.entries(SIGN_COMPATIBILITY)) for (const b of list) { link(a, b); link(b, a); }
};

/** How close two signs are (0-100); see the table above. */
export const signMatchScore = (mine: string | null, theirs: string | null): number => {
  if (!mine || !theirs) return 0;
  if (mine === theirs) return 100;
  ensureIndex();
  const aToB = !!SIGN_COMPATIBILITY[mine]?.includes(theirs);
  const bToA = !!SIGN_COMPATIBILITY[theirs]?.includes(mine);
  let best = aToB && bToA ? 92 : aToB || bToA ? 85 : 0;
  const ea = WESTERN_ELEMENT[mine];
  const eb = WESTERN_ELEMENT[theirs];
  if (ea && eb) best = Math.max(best, ea === eb ? 88 : PARTNER_ELEMENT[ea] === eb ? 78 : 0);
  const ca = CHINESE_TRINE[mine];
  const cb = CHINESE_TRINE[theirs];
  let chineseClash = false;
  if (ca && cb) {
    if (ca === cb) best = Math.max(best, 88);
    else if (CHINESE_FRIENDS.has(pairKey(mine, theirs))) best = Math.max(best, 85);
    else if (CHINESE_CLASH.has(pairKey(mine, theirs))) chineseClash = true;
  }
  if (best === 0) {
    const na = neighbours.get(mine);
    const nb = neighbours.get(theirs);
    if (na && nb && [...na].some((x) => nb.has(x))) best = 65;
  }
  if (best === 0 && groupOfSign!.get(mine) && groupOfSign!.get(mine) === groupOfSign!.get(theirs)) best = 55;
  if (best === 0) best = chineseClash ? 25 : 40;
  return best;
};

/** Every sign in the catalogue with its closeness to `mine`, closest first (sent to get_sign_match_pool). */
export const compatibleSigns = (mine: string | null): { sign: string; score: number }[] => {
  if (!mine) return [];
  ensureIndex();
  const names = new Set([...allSignNames, ...Object.keys(SIGN_COMPATIBILITY), mine]);
  return [...names].map((sign) => ({ sign, score: signMatchScore(mine, sign) })).sort((a, b) => b.score - a.score);
};
