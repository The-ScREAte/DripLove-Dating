// "More about me": the optional basics Tinder, Hinge and Bumble all offer that DripLove did not - faith, diet,
// pronouns and a hometown - plus the star sign, which is worked out from the birthday and never asked for.
//
// STORAGE (no schema change): one small object inside the reserved Vibe entry of `profiles.favorites`
//   about: { faith: 'christian', diet: 'halal', pronouns: ['she_her'], hometown: 'Kumasi, Ghana' }
// (see constants/vibe.ts). Everything is optional; leaving a field empty is the "prefer not to say" answer.
// Faith, diet and the star sign are language-neutral ids translated for the reader (`traits.faith.*`,
// `traits.diet.*`, `traits.zodiac.*`); pronouns are the same in every language; the hometown is free text.

export const MAX_PRONOUNS = 2;
export const MAX_HOMETOWN = 60;

export interface AboutOption {
  id: string;
  /** English fallback; translated as `traits.<group>.<id>`. */
  label: string;
  emoji?: string;
}

export const FAITH_OPTIONS: AboutOption[] = [
  { id: 'christian', label: 'Christian' },
  { id: 'muslim', label: 'Muslim' },
  { id: 'traditional', label: 'Traditional beliefs' },
  { id: 'spiritual', label: 'Spiritual, not religious' },
  { id: 'hindu', label: 'Hindu' },
  { id: 'buddhist', label: 'Buddhist' },
  { id: 'jewish', label: 'Jewish' },
  { id: 'agnostic', label: 'Agnostic' },
  { id: 'atheist', label: 'Atheist' },
  { id: 'other', label: 'Other' },
];

export const DIET_OPTIONS: AboutOption[] = [
  { id: 'omnivore', label: 'Omnivore' },
  { id: 'vegetarian', label: 'Vegetarian' },
  { id: 'vegan', label: 'Vegan' },
  { id: 'pescatarian', label: 'Pescatarian' },
  { id: 'halal', label: 'Halal' },
  { id: 'kosher', label: 'Kosher' },
  { id: 'other', label: 'Other' },
];

/** Pronouns read the same everywhere, so they are not translated. */
export const PRONOUN_OPTIONS: AboutOption[] = [
  { id: 'he_him', label: 'he/him' },
  { id: 'she_her', label: 'she/her' },
  { id: 'they_them', label: 'they/them' },
];

export interface AboutMe {
  faith?: string;
  diet?: string;
  pronouns?: string[];
  hometown?: string;
}

const FAITH_IDS = new Set(FAITH_OPTIONS.map((o) => o.id));
const DIET_IDS = new Set(DIET_OPTIONS.map((o) => o.id));
const PRONOUN_IDS = new Set(PRONOUN_OPTIONS.map((o) => o.id));

/**
 * A hometown is a place name: letters (any script), spaces and , . ' - ( ) &. Digits, links, handles and
 * markup are dropped so it can never carry a phone number or an address. While typing a single trailing space
 * is kept; when saving (`trim`) the ends are trimmed.
 */
export function sanitizeHometown(raw: unknown, opts: { trim?: boolean } = {}): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/<[^>]*>?/g, '')
    .replace(/[^\p{L}\p{M}\s,.'’()&-]/gu, '')
    .replace(/(\p{L})\.(?=\p{L})/gu, '$1 ') // "mail.com" is not a place: a dot inside a word becomes a space
    .replace(/\s+/g, ' ')
    .replace(/^ /, '')
    .slice(0, MAX_HOMETOWN);
  return opts.trim ? cleaned.trim() : cleaned;
}

/** Clean whatever was stored: known ids only, a bounded hometown, no empty fields. Undefined when nothing is left. */
export function normalizeAbout(raw: unknown): AboutMe | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: AboutMe = {};
  if (typeof r.faith === 'string' && FAITH_IDS.has(r.faith)) out.faith = r.faith;
  if (typeof r.diet === 'string' && DIET_IDS.has(r.diet)) out.diet = r.diet;
  if (Array.isArray(r.pronouns)) {
    const pronouns = [...new Set(r.pronouns.filter((p): p is string => typeof p === 'string' && PRONOUN_IDS.has(p)))].slice(0, MAX_PRONOUNS);
    if (pronouns.length > 0) out.pronouns = pronouns;
  }
  const hometown = sanitizeHometown(r.hometown, { trim: true });
  if (hometown.length >= 2) out.hometown = hometown;
  return Object.keys(out).length > 0 ? out : undefined;
}

export const isAboutEmpty = (about: AboutMe | null | undefined): boolean => !normalizeAbout(about);

/** The about-me answers saved in the Vibe entry of a favorites list (raw jsonb or parsed). */
export function savedAbout(favorites: unknown): AboutMe {
  if (!Array.isArray(favorites)) return {};
  const vibe = favorites.find(
    (f): f is { category: string; about?: unknown } => !!f && typeof f === 'object' && (f as { category?: unknown }).category === 'Vibe',
  );
  return normalizeAbout(vibe?.about) ?? {};
}

export const optionLabel = (
  group: 'faith' | 'diet' | 'pronouns',
  id: string,
  t?: (key: string, fallback: string) => string,
): string => {
  const list = group === 'faith' ? FAITH_OPTIONS : group === 'diet' ? DIET_OPTIONS : PRONOUN_OPTIONS;
  const fallback = list.find((o) => o.id === id)?.label ?? '';
  if (!fallback) return '';
  return group === 'pronouns' || !t ? fallback : t(`traits.${group}.${id}`, fallback);
};

// ---------------------------------------------------------------------------------------------------------------
// Star sign (from the birthday)
// ---------------------------------------------------------------------------------------------------------------

export interface ZodiacSign {
  id: string;
  emoji: string;
  label: string;
}

export const ZODIAC_SIGNS: ZodiacSign[] = [
  { id: 'aries', emoji: '♈️', label: 'Aries' },
  { id: 'taurus', emoji: '♉️', label: 'Taurus' },
  { id: 'gemini', emoji: '♊️', label: 'Gemini' },
  { id: 'cancer', emoji: '♋️', label: 'Cancer' },
  { id: 'leo', emoji: '♌️', label: 'Leo' },
  { id: 'virgo', emoji: '♍️', label: 'Virgo' },
  { id: 'libra', emoji: '♎️', label: 'Libra' },
  { id: 'scorpio', emoji: '♏️', label: 'Scorpio' },
  { id: 'sagittarius', emoji: '♐️', label: 'Sagittarius' },
  { id: 'capricorn', emoji: '♑️', label: 'Capricorn' },
  { id: 'aquarius', emoji: '♒️', label: 'Aquarius' },
  { id: 'pisces', emoji: '♓️', label: 'Pisces' },
];

/** [sign before the cutoff day, sign from the cutoff day on] for each month, January first. */
const SIGN_BY_MONTH: Array<[cutoff: number, before: string, from: string]> = [
  [20, 'capricorn', 'aquarius'],
  [19, 'aquarius', 'pisces'],
  [21, 'pisces', 'aries'],
  [20, 'aries', 'taurus'],
  [21, 'taurus', 'gemini'],
  [21, 'gemini', 'cancer'],
  [23, 'cancer', 'leo'],
  [23, 'leo', 'virgo'],
  [23, 'virgo', 'libra'],
  [23, 'libra', 'scorpio'],
  [22, 'scorpio', 'sagittarius'],
  [22, 'sagittarius', 'capricorn'],
];

/** The star sign id for a YYYY-MM-DD birthday, or null for anything that is not a real date. */
export function zodiacOf(dateOfBirth: string | null | undefined): string | null {
  if (typeof dateOfBirth !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth.trim());
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const [cutoff, before, from] = SIGN_BY_MONTH[month - 1];
  return day >= cutoff ? from : before;
}

export const zodiacSign = (id: string | null | undefined): ZodiacSign | undefined => ZODIAC_SIGNS.find((z) => z.id === id);

export const zodiacLabel = (id: string, t?: (key: string, fallback: string) => string): string => {
  const sign = zodiacSign(id);
  if (!sign) return '';
  return t ? t(`traits.zodiac.${id}`, sign.label) : sign.label;
};
