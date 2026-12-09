// Profile prompts: a library of conversation starters (the Hinge / Bumble idea) that a person answers in their
// own words. Up to MAX_PROMPTS show on a profile, each as a question and an answer.
//
// STORAGE (no schema change):
//   - the three original questions keep living in their own columns (fun_fact, perfect_first_date, last_googled),
//     so older app builds, the server and the admin tools keep working untouched;
//   - every other prompt is stored in the reserved Vibe entry of `profiles.favorites` as
//       prompts: [{ id: 'weirdly_good', answer: '...' }]
//     (see constants/vibe.ts).
// getPromptAnswers() reads both and legacyColumnsFor() / withVibe({ prompts }) write both, so the rest of the app
// only ever sees one ordered list: the original questions first, then the others in the order they were saved.
//
// Question texts are language-neutral ids; the question is translated for whoever is reading
// (`prompts.items.<id>`), the answer stays exactly as it was typed.

export const MAX_PROMPTS = 3;
export const MAX_PROMPT_ANSWER = 150;
/** An answer shorter than this is treated as empty (it is never saved or shown). */
export const MIN_PROMPT_ANSWER = 2;

export type PromptCategoryId = 'me' | 'dating' | 'roots' | 'fun' | 'life' | 'together';

export interface PromptCategory {
  id: PromptCategoryId;
  emoji: string;
  /** English fallback; translated as `prompts.categories.<id>`. */
  label: string;
}

export interface PromptDef {
  id: string;
  category: PromptCategoryId;
  /** English fallback; translated as `prompts.items.<id>`. */
  text: string;
}

export interface PromptAnswer {
  id: string;
  answer: string;
}

/** The three original questions: they keep their own profile columns. */
export const LEGACY_PROMPT_IDS = ['fun_fact', 'perfect_first_date', 'last_googled'] as const;
export type LegacyPromptId = (typeof LEGACY_PROMPT_IDS)[number];

export const PROMPT_CATEGORIES: PromptCategory[] = [
  { id: 'me', emoji: '🙋', label: 'About me' },
  { id: 'dating', emoji: '💘', label: 'Dating me' },
  { id: 'roots', emoji: '🌍', label: 'Roots & culture' },
  { id: 'fun', emoji: '🎉', label: 'Fun & random' },
  { id: 'life', emoji: '🌱', label: 'Life & goals' },
  { id: 'together', emoji: '🗓️', label: 'Together we could' },
];

export const PROMPTS: PromptDef[] = [
  // About me
  { id: 'fun_fact', category: 'me', text: 'A fun fact about me' },
  { id: 'weirdly_good', category: 'me', text: "I'm weirdly good at…" },
  { id: 'friends_say', category: 'me', text: "My friends say I'm…" },
  { id: 'simple_pleasures', category: 'me', text: 'My simple pleasures' },
  { id: 'geek_out', category: 'me', text: 'I geek out on…' },
  { id: 'unpopular_opinion', category: 'me', text: 'My most unpopular opinion' },
  { id: 'always_carry', category: 'me', text: 'I never leave home without…' },
  { id: 'talk_for_hours', category: 'me', text: 'I could talk for hours about…' },
  // Dating me
  { id: 'perfect_first_date', category: 'dating', text: 'My perfect first date' },
  { id: 'win_me_over', category: 'dating', text: 'The way to win me over' },
  { id: 'green_flags', category: 'dating', text: 'Green flags I look for' },
  { id: 'dating_me_is', category: 'dating', text: 'Dating me is like…' },
  { id: 'love_language', category: 'dating', text: 'My love language is…' },
  { id: 'ask_me_out', category: 'dating', text: 'The best way to ask me out' },
  { id: 'looking_for', category: 'dating', text: "I'm looking for someone who…" },
  { id: 'dealbreaker', category: 'dating', text: 'A dealbreaker for me' },
  // Roots & culture
  { id: 'home_is', category: 'roots', text: 'Home to me is…' },
  { id: 'dish_home', category: 'roots', text: 'The dish that tastes like home' },
  { id: 'love_culture', category: 'roots', text: 'What I love most about my culture' },
  { id: 'family_tradition', category: 'roots', text: "A family tradition I'll always keep" },
  { id: 'song_home', category: 'roots', text: 'The song that takes me back home' },
  { id: 'teach_word', category: 'roots', text: 'A word from my language you should learn' },
  { id: 'parents_say', category: 'roots', text: 'My parents always say…' },
  { id: 'celebrate', category: 'roots', text: 'My favorite way to celebrate' },
  // Fun & random
  { id: 'last_googled', category: 'fun', text: 'The last thing I googled' },
  { id: 'two_truths', category: 'fun', text: 'Two truths and a lie' },
  { id: 'karaoke', category: 'fun', text: 'My go-to karaoke song' },
  { id: 'guilty_pleasure', category: 'fun', text: 'My guilty pleasure' },
  { id: 'irrational_fear', category: 'fun', text: 'My most irrational fear' },
  { id: 'useless_talent', category: 'fun', text: 'My most useless talent' },
  { id: 'dance_move', category: 'fun', text: 'My signature dance move' },
  { id: 'movie_quote', category: 'fun', text: 'A movie line I quote too often' },
  // Life & goals
  { id: 'life_goal', category: 'life', text: 'A life goal of mine' },
  { id: 'proud_of', category: 'life', text: "I'm most proud of…" },
  { id: 'learning', category: 'life', text: "I'm currently learning…" },
  { id: 'five_years', category: 'life', text: 'In five years, I see myself…' },
  { id: 'bucket_list', category: 'life', text: 'Top of my bucket list' },
  { id: 'grateful_for', category: 'life', text: "I'm grateful for…" },
  { id: 'best_advice', category: 'life', text: "The best advice I've received" },
  { id: 'changed_mind', category: 'life', text: 'Something that changed my mind' },
  // Together we could
  { id: 'together_we_could', category: 'together', text: 'Together, we could…' },
  { id: 'perfect_saturday', category: 'together', text: 'Our perfect Saturday' },
  { id: 'road_trip', category: 'together', text: 'A must-have on our road trip playlist' },
  { id: 'cook_for_you', category: 'together', text: "I'd cook this for you" },
  { id: 'weekend_away', category: 'together', text: 'A weekend away with me looks like…' },
  { id: 'movie_night', category: 'together', text: 'Movie night with me means…' },
  { id: 'adventure', category: 'together', text: 'The adventure I want to share' },
  { id: 'lazy_sunday', category: 'together', text: 'A lazy Sunday with me' },
];

const BY_ID = new Map(PROMPTS.map((p) => [p.id, p]));

export const getPromptDef = (id: string): PromptDef | undefined => BY_ID.get(id);
export const isKnownPromptId = (id: unknown): id is string => typeof id === 'string' && BY_ID.has(id);
export const isLegacyPromptId = (id: unknown): id is LegacyPromptId =>
  typeof id === 'string' && (LEGACY_PROMPT_IDS as readonly string[]).includes(id);

export const promptsInCategory = (category: PromptCategoryId): PromptDef[] => PROMPTS.filter((p) => p.category === category);

type Translate = (key: string, fallback: string) => string;

/** The question text for a prompt id, translated when `t` is given (unknown ids give ''). */
export const promptQuestion = (id: string, t?: Translate): string => {
  const def = BY_ID.get(id);
  if (!def) return '';
  return t ? t(`prompts.items.${id}`, def.text) : def.text;
};

export const promptCategoryLabel = (id: PromptCategoryId, t?: Translate): string => {
  const cat = PROMPT_CATEGORIES.find((c) => c.id === id);
  if (!cat) return '';
  return t ? t(`prompts.categories.${id}`, cat.label) : cat.label;
};

/**
 * A free-text answer: no markup, one line, bounded. While typing (`trim` false) a single trailing space is kept so
 * the person can type the next word; when saving (`trim` true) the ends are trimmed.
 */
export function sanitizePromptAnswer(raw: unknown, opts: { trim?: boolean } = {}): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<[^>]*>?/g, '')
    .replace(/[<>]/g, '')
    .replace(/javascript:|vbscript:/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/^ /, '')
    .slice(0, MAX_PROMPT_ANSWER);
  return opts.trim ? cleaned.trim() : cleaned;
}

/** True when an answer has enough in it to be saved and shown. */
export const isUsableAnswer = (answer: unknown): boolean =>
  typeof answer === 'string' && sanitizePromptAnswer(answer, { trim: true }).length >= MIN_PROMPT_ANSWER;

/**
 * The prompts stored in the Vibe entry (never the original three): known ids only, one answer per id, answers
 * cleaned, empty ones dropped. Tolerates whatever the database hands back.
 */
export function normalizePromptAnswers(raw: unknown): PromptAnswer[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: PromptAnswer[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { id, answer } = item as { id?: unknown; answer?: unknown };
    if (!isKnownPromptId(id) || isLegacyPromptId(id) || seen.has(id)) continue;
    const cleaned = sanitizePromptAnswer(answer, { trim: true });
    if (cleaned.length < MIN_PROMPT_ANSWER) continue;
    seen.add(id);
    out.push({ id, answer: cleaned });
  }
  return out.slice(0, MAX_PROMPTS);
}

export interface PromptSource {
  fun_fact?: string | null;
  perfect_first_date?: string | null;
  last_googled?: string | null;
  favorites?: unknown;
}

/** The library prompts saved in the Vibe entry of a favorites list (raw jsonb or parsed). */
export function savedLibraryPrompts(favorites: unknown): PromptAnswer[] {
  if (!Array.isArray(favorites)) return [];
  const vibe = favorites.find(
    (f): f is { category: string; prompts?: unknown } => !!f && typeof f === 'object' && (f as { category?: unknown }).category === 'Vibe',
  );
  return normalizePromptAnswers(vibe?.prompts);
}

/**
 * Every prompt a person answered, as one ordered list: the original three first (fixed order), then the others in
 * the order they were saved. Empty and unknown answers never appear.
 */
export function getPromptAnswers(source: PromptSource | null | undefined): PromptAnswer[] {
  if (!source) return [];
  const legacy: PromptAnswer[] = [];
  for (const id of LEGACY_PROMPT_IDS) {
    const answer = sanitizePromptAnswer(source[id], { trim: true });
    if (answer.length >= MIN_PROMPT_ANSWER) legacy.push({ id, answer });
  }
  const shown = new Set(legacy.map((a) => a.id));
  return [...legacy, ...savedLibraryPrompts(source.favorites).filter((a) => !shown.has(a.id))];
}

/** The values for the three original columns ('' when that question is not in the list). */
export function legacyColumnsFor(answers: readonly PromptAnswer[]): Record<LegacyPromptId, string> {
  const out: Record<LegacyPromptId, string> = { fun_fact: '', perfect_first_date: '', last_googled: '' };
  for (const a of answers) {
    if (!isLegacyPromptId(a.id)) continue;
    const cleaned = sanitizePromptAnswer(a.answer, { trim: true });
    out[a.id] = cleaned.length >= MIN_PROMPT_ANSWER ? cleaned : '';
  }
  return out;
}

/** The answers that live in the Vibe entry (everything except the original three). */
export const libraryAnswers = (answers: readonly PromptAnswer[]): PromptAnswer[] =>
  normalizePromptAnswers(answers.filter((a) => !isLegacyPromptId(a.id)));

/** A new answer list with `id` set (added at the end when new, replaced in place when present). */
export function setPromptAnswer(answers: readonly PromptAnswer[], id: string, answer: string): PromptAnswer[] {
  const next = answers.some((a) => a.id === id)
    ? answers.map((a) => (a.id === id ? { id, answer } : a))
    : [...answers, { id, answer }];
  return next;
}

/** Swap one prompt for another, keeping its place and answer. */
export function replacePromptId(answers: readonly PromptAnswer[], fromId: string, toId: string): PromptAnswer[] {
  if (fromId === toId || answers.some((a) => a.id === toId)) return [...answers];
  return answers.map((a) => (a.id === fromId ? { id: toId, answer: a.answer } : a));
}
