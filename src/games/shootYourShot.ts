/**
 * Shoot Your Shot - content, round building and message scoring (pure: no React, no storage, no network).
 *
 * Each challenge is a short profile (name, bio, one prompt) and a mood that sets how forgiving the person is. The
 * profiles live in ./content: the original 70 in shootYourShot.base.ts and the newer ones in shootYourShot.more.ts.
 *
 * A message is scored on what a real person notices: did it pick up on something they shared, does it ask something,
 * does it sound warm, is it the right length for their mood. Their own words (bio and prompt) are what "picking up on
 * something" is measured against, so every profile works without a hand-made keyword list.
 */
import { BASE_CHALLENGES } from './content/shootYourShot.base';
import { MORE_CHALLENGES } from './content/shootYourShot.more';
import { planMix } from './mix';
import { drawGroups, type Rng } from './random';

export type Mood = 'neutral' | 'busy' | 'curious' | 'guarded';
export const MOODS: Mood[] = ['curious', 'neutral', 'busy', 'guarded'];

export interface Challenge {
  id: number;
  name: string;
  /** Three short facts joined with " | ", most with one emoji. */
  bio: string;
  /** The line they posted; the message should pick up on it or on the bio. */
  prompt: string;
  /** One emoji shown as their picture. */
  image: string;
  mood: Mood;
}

export const CHALLENGES: Challenge[] = [...BASE_CHALLENGES, ...MORE_CHALLENGES];

// ---------------------------------------------------------------------------------------------------------------------
// Levels and rounds
// ---------------------------------------------------------------------------------------------------------------------

export interface ShotLevel {
  name: string;
  difficulty: string;
  /** Seconds to write the message. */
  timeLimit: number;
  /** Profiles in a round. */
  challenges: number;
  /** How the profiles are spread over the moods (weights): the higher the level, the busier and more guarded they are. */
  moods: Record<Mood, number>;
}

export const SHOT_LEVELS: Record<number, ShotLevel> = {
  1: { name: 'Warm Up', difficulty: 'Easy', timeLimit: 60, challenges: 3, moods: { curious: 0.6, neutral: 0.4, busy: 0, guarded: 0 } },
  2: { name: 'Quick Hands', difficulty: 'Medium', timeLimit: 45, challenges: 4, moods: { curious: 0.4, neutral: 0.35, busy: 0.25, guarded: 0 } },
  3: { name: 'Pressure', difficulty: 'Hard', timeLimit: 35, challenges: 5, moods: { curious: 0.2, neutral: 0.3, busy: 0.25, guarded: 0.25 } },
  4: { name: 'Clutch', difficulty: 'Very Hard', timeLimit: 25, challenges: 5, moods: { curious: 0.1, neutral: 0.2, busy: 0.3, guarded: 0.4 } },
  5: { name: 'No Mercy', difficulty: 'Elite', timeLimit: 20, challenges: 5, moods: { curious: 0, neutral: 0.1, busy: 0.4, guarded: 0.5 } },
};

export const SHOT_LEVEL_NUMBERS = Object.keys(SHOT_LEVELS).map(Number);

export const shotLevel = (level: number): ShotLevel => SHOT_LEVELS[level] ?? SHOT_LEVELS[1];

export interface ShotRound {
  challenges: Challenge[];
  /** The seen list to save: ids shown since the last fresh shuffle, oldest first. */
  seen: string[];
  /** True when a mood ran out of unseen profiles and a new cycle began. */
  fresh: boolean;
}

/**
 * One round for a level: the level's number of profiles, spread over the moods as the level asks (easygoing first, the
 * most guarded last), only profiles the player has not seen until a mood runs out.
 */
export function buildShotRound(
  level: number,
  seen: readonly string[] = [],
  rng: Rng = Math.random,
  pool: readonly Challenge[] = CHALLENGES,
): ShotRound {
  const cfg = shotLevel(level);
  const byMood = MOODS.map((mood) => pool.filter((c) => c.mood === mood));
  const available = Object.fromEntries(MOODS.map((m, i) => [m, byMood[i].length])) as Record<Mood, number>;
  const plan = planMix(MOODS, available, cfg.challenges, cfg.moods);
  const drawn = drawGroups(MOODS.map((mood, i) => ({ pool: byMood[i], count: plan[mood] })), seen, rng);
  return { challenges: drawn.picked.flat(), seen: drawn.seen, fresh: drawn.fresh };
}

// ---------------------------------------------------------------------------------------------------------------------
// What each mood needs, shown to the player
// ---------------------------------------------------------------------------------------------------------------------

export interface MoodHint { key: string; label: string; hint: string }

export const MOOD_HINTS: Record<Mood, MoodHint> = {
  curious: { key: 'games.shot.mood.curious', label: 'Curious', hint: 'Open to a chat. Show real interest.' },
  neutral: { key: 'games.shot.mood.neutral', label: 'Easygoing', hint: 'Be natural and specific.' },
  busy: { key: 'games.shot.mood.busy', label: 'Busy', hint: 'Keep it short and direct.' },
  guarded: { key: 'games.shot.mood.guarded', label: 'Guarded', hint: 'Be specific, warm, and ask something real.' },
};

// ---------------------------------------------------------------------------------------------------------------------
// Scoring a message
// ---------------------------------------------------------------------------------------------------------------------

export type ShotResult = 'swish' | 'brick' | 'airball';

export type ShotTip =
  | 'empty' | 'inappropriate' | 'greeting' | 'looksFirst' | 'tooShort'
  | 'noReference' | 'noQuestion' | 'tooLong' | 'noWarmth';

export interface ShotScore {
  result: ShotResult;
  /** Up to two things that would have helped, most useful first. Empty for a swish. */
  tips: ShotTip[];
  /** The profile words the message picked up (as written in the profile). */
  hits: string[];
}

/** Words that appear in many bios and say nothing about the person. */
const STOPWORDS = new Set(`
  about after again also always another anyone around back because been before being best better between both came cant
  come could does doing dont down each enough even ever every everything feel finally first from gave give goes going
  gone good great have here hers hold home into just keep kind know last like little long look love loved loves loving
  made make many more most much must myself need never next nice nothing once only other over really right same said
  seem show since some something still such sure take than that thats their them then there these they thing things
  think this those though three time today tomorrow tonight took tried truly turn very want wanted well were what when
  where which while will with without work working worth would year years your yours enthusiast lover addict fanatic
  junkie nerd geek person people life living vibes vibe small big new old day days week weekend weekends whole
  the and you for but not are was has had her his him she our out can did get got how its let may now off one put say
  see too two use way who why yes yet any all fan fans own got
`.split(/\s+/).filter(Boolean));

/** A rough stem so "hiking", "hikes" and "hike" meet in the middle. */
export function stemWord(raw: string): string {
  let w = raw.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1); // plural: hikes -> hike
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('er')) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  if (w.length > 3 && /([^aeiou\d])\1$/.test(w)) w = w.slice(0, -1); // runn -> run
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1); // hike -> hik, coffee -> coffe
  return w;
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** The meaningful words of a profile's bio and prompt: stem -> the word as written. */
export function referenceWords(challenge: Challenge): Map<string, string> {
  const own = new Set(wordsOf(challenge.name));
  const refs = new Map<string, string>();
  for (const word of wordsOf(`${challenge.bio} ${challenge.prompt}`)) {
    const hasDigit = /\d/.test(word);
    if (own.has(word) || STOPWORDS.has(word)) continue;
    if (word.length < 3 && !(hasDigit && word.length >= 2)) continue;
    const stem = stemWord(word);
    if (stem.length >= 3 && !refs.has(stem)) refs.set(stem, word);
  }
  return refs;
}

/** One telling word from each of the bio's facts (for hints), spelled as in the profile. */
export function topicWords(challenge: Challenge): string[] {
  const own = new Set(wordsOf(challenge.name));
  const out: string[] = [];
  for (const fact of challenge.bio.split('|')) {
    // keep the capital letters as the profile writes them ("Dallas", not "dallas")
    const words: string[] = fact.match(/[\p{L}\p{N}]+/gu) ?? [];
    const word = words.find((w) => w.length >= 4 && !STOPWORDS.has(w.toLowerCase()) && !own.has(w.toLowerCase()));
    if (word) out.push(word);
  }
  return out;
}

const EXPLICIT = /\b(sex|sexy|sexual|nude|nudes|naked|horny|hook ?up|booty|body count|send (me )?(a |some )?(pic|pics|photo|photos)|come over|netflix and chill|dtf)\b/i;
const LOOKS = /\b(beautiful|gorgeous|handsome|pretty|cute|stunning|hot|fine girl|fine boy|sexy)\b/i;
const GREETING = /^(hey+|hi+|hello+|hiya|howdy|sup|yo|oya|chale|charley|good (morning|afternoon|evening))[\s,.!?]*$/i;
const QUESTION_START = /^(what|how|which|where|when|why|who|do you|did you|are you|have you|would you|could you|can you|is it|was it|ever)\b/i;
const WARM = /!|\p{Extended_Pictographic}|\b(haha+|hehe+|lol|lmao|love|loved|loving|respect|congrats|congratulations|amazing|awesome|impressive|brilliant|proud|wow|ei|chale|well done|honestly|obsessed|jealous|legend|fun|funny)\b/iu;

const THRESHOLDS: Record<Mood, { swish: number; brick: number }> = {
  curious: { swish: 4, brick: 2 },
  neutral: { swish: 5, brick: 3 },
  busy: { swish: 5, brick: 3 },
  guarded: { swish: 6, brick: 4 },
};

/** A busy person gets one short line. */
export const BUSY_MAX_LENGTH = 90;

/**
 * Scores one message for one profile. Points: picking up on their words (2, plus 1 for a second word), asking a
 * question (2), warmth (1), a sensible length (1). Each mood needs its own total and has one condition on top: a busy
 * person needs a short line, a guarded person needs warmth and a question.
 */
export function scoreShot(message: string, challenge: Challenge): ShotScore {
  const text = message.trim().replace(/\s+/g, ' ');
  const len = text.length;
  if (len === 0) return { result: 'airball', tips: ['empty'], hits: [] };
  if (EXPLICIT.test(text)) return { result: 'airball', tips: ['inappropriate'], hits: [] };
  if (GREETING.test(text)) return { result: 'airball', tips: ['greeting', 'noReference'], hits: [] };

  const refs = referenceWords(challenge);
  const hits: string[] = [];
  for (const word of wordsOf(text)) {
    const stem = stemWord(word);
    const original = refs.get(stem);
    if (original && !hits.includes(original)) hits.push(original);
  }
  const question = text.includes('?') || QUESTION_START.test(text);
  const warm = WARM.test(text);
  const busy = challenge.mood === 'busy';

  // Opening with their looks and nothing about them is the one thing that always misses.
  if (hits.length === 0 && LOOKS.test(text)) return { result: 'airball', tips: ['looksFirst', 'noReference'], hits };
  if (len < 10) return { result: 'airball', tips: ['tooShort', 'noReference'], hits };

  let points = 0;
  if (hits.length >= 1) points += 2;
  if (hits.length >= 2) points += 1;
  if (question) points += 2;
  if (warm) points += 1;
  if (len >= (busy ? 14 : 20) && len <= (busy ? BUSY_MAX_LENGTH : 160)) points += 1;

  const need = THRESHOLDS[challenge.mood];
  const engaging = question || (hits.length >= 2 && warm && len >= 40);
  let swishOk = points >= need.swish && engaging && hits.length >= 1;
  if (busy) swishOk = swishOk && len <= BUSY_MAX_LENGTH && question;
  if (challenge.mood === 'guarded') swishOk = swishOk && warm && question;

  const result: ShotResult = swishOk ? 'swish' : points >= need.brick ? 'brick' : 'airball';
  if (result === 'swish') return { result, tips: [], hits };

  const tips: ShotTip[] = [];
  if (hits.length === 0) tips.push('noReference');
  if (!question) tips.push('noQuestion');
  if (busy && len > BUSY_MAX_LENGTH) tips.push('tooLong');
  if (challenge.mood === 'guarded' && !warm) tips.push('noWarmth');
  if (len < 25 && !tips.includes('noReference')) tips.push('tooShort');
  return { result, tips: tips.slice(0, 2), hits };
}

/** The English line for a tip; `noReference` names a couple of things from their profile as a hint. */
export function shotTipText(tip: ShotTip, challenge: Challenge): string {
  switch (tip) {
    case 'empty': return 'Write something before the time runs out: one detail from their profile and a question.';
    case 'inappropriate': return 'Keep it respectful. Leave out anything sexual or pushy.';
    case 'greeting': return 'A bare hello gives them nothing to answer.';
    case 'looksFirst': return 'Opening with their looks feels generic. Mention something they shared instead.';
    case 'tooShort': return 'A little more, please: one detail from their profile and a question.';
    case 'noReference': {
      const topics = topicWords(challenge).slice(0, 2);
      return topics.length ? `Pick up on something they shared, like ${topics.join(' or ')}.` : 'Pick up on something from their bio or their post.';
    }
    case 'noQuestion': return 'End with a question they can answer in one line.';
    case 'tooLong': return `They are busy. One short line, under about ${BUSY_MAX_LENGTH} characters, works best.`;
    case 'noWarmth': return 'Add a touch of warmth or humour so it does not read like a template.';
  }
}

export const SHOT_RESULTS: Record<ShotResult, { title: string; message: string; emoji: string }> = {
  swish: { title: 'SWISH!', message: 'You picked up on their interests and asked a question. That is how you stand out.', emoji: '🏀✨' },
  brick: { title: 'BRICK', message: 'Hit the rim but did not go in. Mention something specific from their profile, then ask a question.', emoji: '📦' },
  airball: { title: 'AIRBALL', message: 'Missed this time. It was too short or too general. Show you read their profile and let your personality in.', emoji: '💨' },
};

/** Share of the round scored: a swish counts 1, a brick half. */
export function shotPercentage(swish: number, brick: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, ((swish + brick * 0.5) / total) * 100));
}

export function summariseShots(percentage: number): { title: string; message: string } {
  if (percentage >= 85) return { title: 'Certified SWISH', message: 'You referenced their vibe and kept it engaging. This is how you get replies.' };
  if (percentage >= 70) return { title: 'Solid shot', message: 'Good instincts. Add one specific detail and a question to level up.' };
  if (percentage >= 50) return { title: 'Getting warm', message: 'You are close. Be more specific and avoid generic openers.' };
  return { title: 'Airball recovery mode', message: 'Read the prompt, name something specific, then ask a playful question.' };
}
