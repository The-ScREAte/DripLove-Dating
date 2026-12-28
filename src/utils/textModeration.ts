// Bad word filter for chat text (simple, client-side).
//
// Matches whole words, never parts of ordinary words: the old `includes()` check refused "Let's hang out" (hang),
// "Whatever you prefer" (hate), "Nice skills" (kill), "Send me the document" (cum), "I live in Essex" (sex) and
// "I studied analysis" (anal). Everyday words that are normal in a dating chat (hang, kill, hate, blood, shoot, suck,
// oral, damn, ...) are not on the list; slurs, explicit sexual terms and child-abuse terms are.
//
// Three kinds of entry:
// - INSIDE_WORDS: caught even inside a longer word ("bullshit", "motherfucking", "fuckboy") - they never occur in clean words.
// - WITH_ENDINGS: whole word plus -s/-es/-ed/-ing/-in/-er/-ers ("raping", "bitches", "wanker").
// - WHOLE_WORDS: whole word or a plain plural only - short roots that start ordinary words ("cum" in "cumin",
//   "cock" in "cocky", "spic" in "spicy", "dick" in "Dickens"), so "cumming"/"pussies" are listed as words of their own.

const INSIDE_WORDS = ['fuck', 'shit', 'nigger', 'nigga', 'faggot', 'motherfuck', 'blowjob', 'handjob', 'rimjob', 'gangbang', 'childporn', 'cumshot'] as const;

const WITH_ENDINGS = [
  'bitch', 'slut', 'whore', 'bastard', 'wank', 'retard', 'porn', 'rape', 'rapist', 'molest', 'pedophile', 'paedophile',
  'masturbate', 'masturbat', 'ejaculat', 'orgasm', 'fisting', 'douche',
] as const;

const WHOLE_WORDS = [
  'asshole', 'dick', 'dickhead', 'cunt', 'piss', 'cock', 'pussy', 'pussies', 'twat', 'wanker',
  'fag', 'spastic', 'kike', 'chink', 'gook', 'spic', 'wetback', 'tranny', 'dyke',
  'xxx', 'cum', 'cumming', 'jizz', 'dildo', 'vibrator', 'buttplug', 'butt plug', 'gang bang', 'bdsm', 'bondage', 'anal',
  'incest', 'zoophile', 'bestiality', 'beastiality', 'child porn', 'loli', 'lolicon',
  'nazi', 'heil hitler', 'kkk',
] as const;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const alt = (words: readonly string[]) => words.map((w) => escape(w).replace(/ /g, '\\s+')).join('|');

const INSIDE = new RegExp(`(?:${alt(INSIDE_WORDS)})`);
const ENDINGS = new RegExp(`(?:^|[^a-z])(?:${alt(WITH_ENDINGS)})(?:e|s|es|ed|ing|in|er|ers|ion)?(?=$|[^a-z])`);
const WHOLE = new RegExp(`(?:^|[^a-z])(?:${alt(WHOLE_WORDS)})(?:s)?(?=$|[^a-z])`);

export function containsBadWords(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return INSIDE.test(lower) || ENDINGS.test(lower) || WHOLE.test(lower);
}

/** For tests. */
export const BAD_WORD_LIST: readonly string[] = [...INSIDE_WORDS, ...WITH_ENDINGS, ...WHOLE_WORDS];
