/**
 * Love Languages - content and pure scoring.
 *
 * A round is one forced choice for every pair of the five languages (10 questions), so each language shows up
 * exactly four times and the result can't be skewed by the question mix. Each side is a fresh statement for its
 * language, drawn without repeats inside the round and avoiding the previous round where the pool allows.
 */
import { drawGroups, shuffle, type Rng } from './random';
import { MORE_ASKS, MORE_TEXTS } from './content/loveLanguages.more';

export type LoveLanguage = 'words' | 'time' | 'acts' | 'gifts' | 'touch';
export const LANGUAGES: LoveLanguage[] = ['words', 'time', 'acts', 'gifts', 'touch'];

export interface Statement { id: string; lang: LoveLanguage; text: string }

const s = (lang: LoveLanguage, texts: string[]): Statement[] =>
  texts.map((text, i) => ({ id: `${lang}${i + 1}`, lang, text }));

const BASE_STATEMENTS: Statement[] = [
  ...s('words', [
    'They text after the date to say how much they enjoyed it.',
    'They tell you exactly what they admire about you.',
    'They hype you up before a big day.',
    'They leave you a sweet note to find later.',
    'They say "I\'m proud of you" and really mean it.',
    'They notice and compliment something you worked hard on.',
    'They tell their friends great things about you.',
    'They send a long message about why they like you.',
  ]),
  ...s('time', [
    'They put their phone away for the whole date.',
    'They plan a full afternoon just for the two of you.',
    'They call just to hear about your day.',
    'They join you for something you love, even if it\'s new to them.',
    'A long walk where you talk about everything.',
    'They make time for you in a really busy week.',
    'A slow Sunday breakfast together, no rush.',
    'They really listen and ask follow-up questions.',
  ]),
  ...s('acts', [
    'They fix the thing that\'s been bugging you for weeks.',
    'They help you get ready for a big move.',
    'They bring you food when you\'re too busy to cook.',
    'They handle the booking and the plan so you can relax.',
    'They run an errand for you on a hectic day.',
    'They make sure you got home safe.',
    'They help you prep for an interview or exam.',
    'They cook your favourite meal from scratch.',
  ]),
  ...s('gifts', [
    'They bring a little treat they saw and thought of you.',
    'A small souvenir from their trip, just for you.',
    'They remember your favourite snack and bring it along.',
    'A birthday gift that shows they really listened.',
    'Flowers, just because.',
    'A book they think you\'d love, with a note inside.',
    'A playlist they made just for you.',
    'A keepsake from your first date.',
  ]),
  ...s('touch', [
    'A long hug when you see each other.',
    'Holding hands on a walk.',
    'Sitting close together during a movie.',
    'A reassuring hand on your shoulder when you\'re stressed.',
    'Walking arm in arm.',
    'A warm hug goodbye.',
    'Leaning on each other at a concert.',
    'A gentle hand squeeze when you\'re nervous.',
  ]),
];

/**
 * The original statements plus the newer ones from ./content/loveLanguages.more.ts. The newer ones continue each
 * language's numbering (words9, time9 ...), so every id stays stable.
 */
export const STATEMENTS: Statement[] = [
  ...BASE_STATEMENTS,
  ...LANGUAGES.flatMap((lang) => {
    const have = BASE_STATEMENTS.filter((x) => x.lang === lang).length;
    return MORE_TEXTS[lang].map((text, i) => ({ id: `${lang}${have + i + 1}`, lang, text }));
  }),
];

export interface Question { id: string; a: Statement; b: Statement }

export interface LoveDraw {
  questions: Question[];
  /** A question to ask a match, picked from the ones not used lately. */
  ask: string;
  /** The seen list to save: ids shown since the last fresh shuffle, oldest first. */
  seen: string[];
  /** True when some language ran out of unseen statements (or the questions did) and a new cycle began. */
  fresh: boolean;
}

/** The "ask a match" questions as drawable items (ids are positions in ASK_A_MATCH, which only ever grows). */
const askItems = () => ASK_A_MATCH.map((text, i) => ({ id: `ask${i + 1}`, text }));

/**
 * All 10 language pairs, each with a statement per side the player has not seen yet, in random order and random sides;
 * plus one question to ask a match.
 */
export function buildLoveRound(seen: readonly string[] = [], rng: Rng = Math.random): LoveDraw {
  // Each language appears in 4 of the 10 pairs - draw 4 distinct statements per language up front.
  const groups = [
    ...LANGUAGES.map((lang) => ({ pool: STATEMENTS.filter((x) => x.lang === lang), count: LANGUAGES.length - 1 })),
    { pool: askItems(), count: 1 },
  ];
  const drawn = drawGroups(groups, seen, rng);
  const per = new Map<LoveLanguage, Statement[]>();
  LANGUAGES.forEach((lang, i) => per.set(lang, drawn.picked[i] as Statement[]));
  const pairs: Question[] = [];
  for (let i = 0; i < LANGUAGES.length; i++) {
    for (let j = i + 1; j < LANGUAGES.length; j++) {
      const a = per.get(LANGUAGES[i])!.pop()!;
      const b = per.get(LANGUAGES[j])!.pop()!;
      const [first, second] = rng() < 0.5 ? [a, b] : [b, a];
      pairs.push({ id: `${first.id}-${second.id}`, a: first, b: second });
    }
  }
  const ask = (drawn.picked[LANGUAGES.length][0] as { text: string } | undefined)?.text ?? ASK_A_MATCH[0];
  return { questions: shuffle(pairs, rng), ask, seen: drawn.seen, fresh: drawn.fresh };
}

/** A round of questions for a newest-first "recent" list (the older helper's shape). */
export function buildRound(recent: readonly string[] = [], rng: Rng = Math.random): Question[] {
  return buildLoveRound(recent.slice().reverse(), rng).questions;
}

export interface Ranked { lang: LoveLanguage; count: number; share: number }
export interface LoveResult { ranked: Ranked[]; primary: LoveLanguage[]; total: number }

/** Counts picks per language, ranked high to low (ties keep the fixed LANGUAGES order). `primary` holds every tie for first. */
export function scoreLanguages(picks: readonly LoveLanguage[]): LoveResult {
  const total = picks.length;
  const ranked = LANGUAGES
    .map((lang) => {
      const count = picks.filter((p) => p === lang).length;
      return { lang, count, share: total ? count / total : 0 };
    })
    .sort((x, y) => y.count - x.count);
  const top = ranked[0]?.count ?? 0;
  const primary = total ? ranked.filter((r) => r.count === top).map((r) => r.lang) : [];
  return { ranked, primary, total };
}

export interface LanguageInfo {
  name: string;
  emoji: string;
  bar: string;
  meaning: string;
  onADate: string;
  tellThem: string;
  spotIt: string;
}

export const INFO: Record<LoveLanguage, LanguageInfo> = {
  words: {
    name: 'Words of Affirmation',
    emoji: '💬',
    bar: 'from-pink-500 to-rose-400',
    meaning: 'You feel cared for when people say it out loud: kind words, real compliments, a message that shows they were thinking of you.',
    onADate: 'Say what you enjoyed, specifically. "I loved how you talked about your sister" lands far better than "you\'re cool".',
    tellThem: 'A sweet text after a date goes a long way with me.',
    spotIt: 'They compliment details and send thoughtful messages without being asked.',
  },
  time: {
    name: 'Quality Time',
    emoji: '⏳',
    bar: 'from-purple-500 to-fuchsia-400',
    meaning: 'Undivided attention is your love. Phones down, real conversation, time that was clearly set aside for you.',
    onADate: 'Pick dates where you can talk: a walk, a café, a quiet table. Ask follow-up questions and really listen.',
    tellThem: 'Give me your full attention and I\'m happy anywhere.',
    spotIt: 'They make time even when busy, and remember what you told them last time.',
  },
  acts: {
    name: 'Acts of Service',
    emoji: '🛠️',
    bar: 'from-amber-400 to-orange-500',
    meaning: 'Actions speak loudest for you. Effort, follow-through and small helpful things make you feel looked after.',
    onADate: 'Handle the plan, be on time, and check they got home okay. Reliability is romantic to you.',
    tellThem: 'Plans that actually happen? That\'s my love language.',
    spotIt: 'They follow through on what they say and offer help before you ask.',
  },
  gifts: {
    name: 'Thoughtful Gifts',
    emoji: '🎁',
    bar: 'from-sky-400 to-indigo-500',
    meaning: 'It\'s not about price. A small thing that proves someone was thinking of you means the world.',
    onADate: 'Small and personal wins: their favourite snack, a song you think they\'d like, a postcard from somewhere you went.',
    tellThem: 'Remember my favourite snack and you\'ve basically won me over.',
    spotIt: 'They remember little details and bring them back up in sweet ways.',
  },
  touch: {
    name: 'Physical Touch',
    emoji: '🤝',
    bar: 'from-emerald-400 to-teal-500',
    meaning: 'Warmth and closeness help you feel connected: a hug hello, holding hands, sitting close.',
    onADate: 'Take it at their pace. A warm greeting and reading their comfort level shows respect and care.',
    tellThem: 'I\'m a hugger. Fair warning.',
    spotIt: 'They\'re warm and relaxed around you, and always respect your space.',
  },
};

/** Questions that reveal a match's love language in a normal chat. */
const BASE_ASKS: string[] = [
  'What\'s the nicest thing someone has done for you lately?',
  'How do you like to be cheered up after a long day?',
  'What makes you feel most appreciated by the people close to you?',
  'What\'s a small gesture that would totally make your week?',
];

export const ASK_A_MATCH: string[] = [...BASE_ASKS, ...MORE_ASKS];
