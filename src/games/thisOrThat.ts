/**
 * This or That: Dating Style - content and pure scoring.
 *
 * Every pair measures ONE axis. The first option (`plus`) leans to the axis's plus side, the second (`minus`)
 * to its minus side; the page shows them in random order. A round asks the same number of pairs per axis, so
 * no axis is decided by a single tap.
 *   energy: out & about (+)  vs  cozy & low-key (-)
 *   talk:   deep talk (+)    vs  playful banter (-)
 *   pace:   planner (+)      vs  go with the flow (-)
 */
import { drawGroups, shuffle, type Rng } from './random';
import { MORE_PAIRS } from './content/thisOrThat.more';

export type Axis = 'energy' | 'talk' | 'pace';
export const AXES: Axis[] = ['energy', 'talk', 'pace'];

export interface Choice { label: string; emoji: string }
export interface Pair { id: string; axis: Axis; prompt: string; plus: Choice; minus: Choice }

export const PER_AXIS = 4;
export const ROUND_SIZE = PER_AXIS * AXES.length;

const BASE_PAIRS: Pair[] = [
  // ---- energy: out & about (+) vs cozy (-) ----
  { id: 'e1', axis: 'energy', prompt: 'First date', plus: { label: 'Rooftop bar', emoji: '🌃' }, minus: { label: 'Cozy café', emoji: '☕' } },
  { id: 'e2', axis: 'energy', prompt: 'Friday night', plus: { label: 'Live music', emoji: '🎸' }, minus: { label: 'Movie night in', emoji: '🍿' } },
  { id: 'e3', axis: 'energy', prompt: 'Saturday', plus: { label: 'Day trip', emoji: '🚗' }, minus: { label: 'Lazy brunch', emoji: '🥞' } },
  { id: 'e4', axis: 'energy', prompt: 'Date idea', plus: { label: 'Night market', emoji: '🏮' }, minus: { label: 'Bookshop browse', emoji: '📚' } },
  { id: 'e5', axis: 'energy', prompt: 'Holiday', plus: { label: 'City break', emoji: '🏙️' }, minus: { label: 'Beach and a book', emoji: '🏖️' } },
  { id: 'e6', axis: 'energy', prompt: 'At the party', plus: { label: 'On the dance floor', emoji: '💃' }, minus: { label: 'Quiet corner chat', emoji: '🛋️' } },
  { id: 'e7', axis: 'energy', prompt: 'Dinner', plus: { label: 'A brand-new spot', emoji: '✨' }, minus: { label: 'Your favourite place', emoji: '🍲' } },
  { id: 'e8', axis: 'energy', prompt: 'Outdoors', plus: { label: 'Hiking trail', emoji: '🥾' }, minus: { label: 'Picnic in the park', emoji: '🧺' } },
  { id: 'e9', axis: 'energy', prompt: 'Weekend plans', plus: { label: 'Festival crowd', emoji: '🎪' }, minus: { label: 'Dinner with close friends', emoji: '🍝' } },
  { id: 'e10', axis: 'energy', prompt: 'Game night', plus: { label: 'Karaoke', emoji: '🎤' }, minus: { label: 'Board games', emoji: '🎲' } },
  { id: 'e11', axis: 'energy', prompt: 'Sunday morning', plus: { label: 'Sunrise run', emoji: '🌅' }, minus: { label: 'Sleeping in', emoji: '😴' } },
  { id: 'e12', axis: 'energy', prompt: 'Second date', plus: { label: 'Group hangout', emoji: '👯' }, minus: { label: 'Just the two of us', emoji: '🕯️' } },
  { id: 'e13', axis: 'energy', prompt: 'Fun day out', plus: { label: 'Theme park', emoji: '🎢' }, minus: { label: 'Gallery stroll', emoji: '🖼️' } },
  { id: 'e14', axis: 'energy', prompt: 'By the water', plus: { label: 'Beach party', emoji: '🎉' }, minus: { label: 'Sunset walk', emoji: '🌇' } },

  // ---- talk: deep (+) vs playful (-) ----
  { id: 't1', axis: 'talk', prompt: 'First chat', plus: { label: 'Big questions', emoji: '💭' }, minus: { label: 'Funny memes', emoji: '😂' } },
  { id: 't2', axis: 'talk', prompt: 'Texting style', plus: { label: 'Long voice notes', emoji: '🎙️' }, minus: { label: 'Quick witty texts', emoji: '⚡' } },
  { id: 't3', axis: 'talk', prompt: 'Over dinner', plus: { label: 'Dreams and goals', emoji: '🌠' }, minus: { label: 'Funniest stories', emoji: '🤣' } },
  { id: 't4', axis: 'talk', prompt: 'Sweet gesture', plus: { label: 'A heartfelt note', emoji: '💌' }, minus: { label: 'An inside joke', emoji: '😜' } },
  { id: 't5', axis: 'talk', prompt: 'Late at night', plus: { label: 'Deep talk', emoji: '🌙' }, minus: { label: 'Laughing fit', emoji: '😆' } },
  { id: 't6', axis: 'talk', prompt: 'Best question', plus: { label: '"What shaped you?"', emoji: '🧭' }, minus: { label: '"Hot take, go!"', emoji: '🔥' } },
  { id: 't7', axis: 'talk', prompt: 'Flirting', plus: { label: 'A meaningful compliment', emoji: '🌹' }, minus: { label: 'Playful teasing', emoji: '😏' } },
  { id: 't8', axis: 'talk', prompt: 'Watch together', plus: { label: 'Documentary', emoji: '🎬' }, minus: { label: 'Comedy special', emoji: '🎭' } },
  { id: 't9', axis: 'talk', prompt: 'Night out', plus: { label: 'Poetry night', emoji: '📝' }, minus: { label: 'Comedy club', emoji: '🤡' } },
  { id: 't10', axis: 'talk', prompt: 'On a first date', plus: { label: 'Learning their story', emoji: '📖' }, minus: { label: 'Making them laugh', emoji: '😄' } },
  { id: 't11', axis: 'talk', prompt: 'Early on', plus: { label: 'Talking about the future', emoji: '🔮' }, minus: { label: 'Keeping it light', emoji: '🎈' } },
  { id: 't12', axis: 'talk', prompt: 'Afternoon date', plus: { label: 'A walk and a real talk', emoji: '🚶' }, minus: { label: 'A game and some banter', emoji: '🎯' } },
  { id: 't13', axis: 'talk', prompt: 'Little gift', plus: { label: 'Something thoughtful', emoji: '🎁' }, minus: { label: 'Something silly', emoji: '🦆' } },
  { id: 't14', axis: 'talk', prompt: 'Good morning', plus: { label: 'A sweet message', emoji: '☀️' }, minus: { label: 'A funny meme', emoji: '🐸' } },

  // ---- pace: planner (+) vs go with the flow (-) ----
  { id: 'p1', axis: 'pace', prompt: 'Date timing', plus: { label: 'Booked a week ahead', emoji: '📅' }, minus: { label: '"Free tonight?"', emoji: '🌆' } },
  { id: 'p2', axis: 'pace', prompt: 'Dinner', plus: { label: 'Reservation made', emoji: '📝' }, minus: { label: 'Walk in and see', emoji: '🚪' } },
  { id: 'p3', axis: 'pace', prompt: 'Road trip', plus: { label: 'Full itinerary', emoji: '🗺️' }, minus: { label: 'Pick a direction', emoji: '🧭' } },
  { id: 'p4', axis: 'pace', prompt: 'Weekend', plus: { label: 'Plans by Wednesday', emoji: '🗓️' }, minus: { label: 'Decide on Saturday', emoji: '🎲' } },
  { id: 'p5', axis: 'pace', prompt: 'The date', plus: { label: 'A clear plan', emoji: '📋' }, minus: { label: 'See where it goes', emoji: '🌊' } },
  { id: 'p6', axis: 'pace', prompt: 'Getting serious', plus: { label: 'Know where we stand', emoji: '🤝' }, minus: { label: 'Let it unfold', emoji: '🌱' } },
  { id: 'p7', axis: 'pace', prompt: 'Phone call', plus: { label: 'Scheduled call', emoji: '⏰' }, minus: { label: 'Surprise call', emoji: '📞' } },
  { id: 'p8', axis: 'pace', prompt: 'Ordering food', plus: { label: 'My usual', emoji: '✅' }, minus: { label: 'Something random', emoji: '🎰' } },
  { id: 'p9', axis: 'pace', prompt: 'Packing', plus: { label: 'The night before', emoji: '🧳' }, minus: { label: 'On the way out', emoji: '🏃' } },
  { id: 'p10', axis: 'pace', prompt: 'Birthday', plus: { label: 'Planned dinner', emoji: '🍽️' }, minus: { label: 'Surprise adventure', emoji: '🎈' } },
  { id: 'p11', axis: 'pace', prompt: 'After a great date', plus: { label: 'Set the next one', emoji: '📌' }, minus: { label: 'See how we feel', emoji: '💫' } },
  { id: 'p12', axis: 'pace', prompt: 'In the kitchen', plus: { label: 'Follow the recipe', emoji: '📖' }, minus: { label: 'Cook by feel', emoji: '🧑‍🍳' } },
  { id: 'p13', axis: 'pace', prompt: 'New restaurant', plus: { label: 'Check reviews first', emoji: '⭐' }, minus: { label: 'Trust the vibe', emoji: '🔮' } },
  { id: 'p14', axis: 'pace', prompt: 'Holiday', plus: { label: 'Every day planned', emoji: '🗒️' }, minus: { label: 'No plans at all', emoji: '🏝️' } },
];

/** Every pair: the original ones above plus the newer ones in ./content/thisOrThat.more.ts. */
export const PAIRS: Pair[] = [...BASE_PAIRS, ...MORE_PAIRS];

export interface RoundItem { pair: Pair; plusFirst: boolean }

export interface RoundDraw {
  round: RoundItem[];
  /** The seen list to save: ids shown since the last fresh shuffle, oldest first. */
  seen: string[];
  /** True when every pair of some axis had been shown and a new cycle began. */
  fresh: boolean;
}

/**
 * One round: PER_AXIS pairs per axis the player has not seen yet (until an axis runs out), shuffled together, each with
 * its sides in random order.
 */
export function buildRoundFromSeen(seen: readonly string[] = [], rng: Rng = Math.random): RoundDraw {
  const groups = AXES.map((axis) => ({ pool: PAIRS.filter((p) => p.axis === axis), count: PER_AXIS }));
  const drawn = drawGroups(groups, seen, rng);
  const round = shuffle(drawn.picked.flat(), rng).map((pair) => ({ pair, plusFirst: rng() < 0.5 }));
  return { round, seen: drawn.seen, fresh: drawn.fresh };
}

/** A round for a newest-first "recent" list (the older helper's shape). */
export function buildRound(recent: readonly string[] = [], rng: Rng = Math.random): RoundItem[] {
  return buildRoundFromSeen(recent.slice().reverse(), rng).round;
}

/** One answer: which side of the pair was chosen. */
export interface Answer { pairId: string; side: 1 | -1 }

export type Lean = 'plus' | 'minus' | 'balanced';
export interface AxisResult { axis: Axis; plusShare: number; lean: Lean }

/** Share of answers on the plus side per axis (0..1), with a lean once it is clearly one way (>= 60%). */
export function scoreAxes(answers: readonly Answer[], pairs: readonly Pair[] = PAIRS): Record<Axis, AxisResult> {
  const byId = new Map(pairs.map((p) => [p.id, p]));
  const out = {} as Record<Axis, AxisResult>;
  for (const axis of AXES) {
    const sides = answers.filter((a) => byId.get(a.pairId)?.axis === axis).map((a) => a.side);
    const plus = sides.filter((s) => s === 1).length;
    const share = sides.length ? plus / sides.length : 0.5;
    const lean: Lean = share >= 0.6 ? 'plus' : share <= 0.4 ? 'minus' : 'balanced';
    out[axis] = { axis, plusShare: share, lean };
  }
  return out;
}

export type StyleId = 'explorer' | 'spark' | 'romantic' | 'cozy';

export interface DatingStyle {
  id: StyleId;
  name: string;
  emoji: string;
  summary: string;
  firstDate: string;
  lookFor: string;
  opener: string;
}

export const STYLES: Record<StyleId, DatingStyle> = {
  explorer: {
    id: 'explorer',
    name: 'The Explorer',
    emoji: '🧭',
    summary: 'You want new places and real conversation. Your best dates move, and they go somewhere meaningful.',
    firstDate: 'Wander a market, a museum or a new neighbourhood, then sit down somewhere quiet to swap stories.',
    lookFor: 'Curious people who ask good questions and say yes to trying something new.',
    opener: "What's a place you've been that changed how you see things?",
  },
  spark: {
    id: 'spark',
    name: 'The Spark',
    emoji: '⚡',
    summary: 'You bring the energy. You click through shared fun, and laughing together is your real test.',
    firstDate: 'Something with a little play: mini golf, bowling, an arcade or a busy food market.',
    lookFor: "People who don't take themselves too seriously and can match your energy.",
    opener: 'Settle a debate for me: best street food in town. Go.',
  },
  romantic: {
    id: 'romantic',
    name: 'The Romantic',
    emoji: '🌙',
    summary: 'You date for real connection. Calm settings and long talks are where you shine.',
    firstDate: 'Coffee in a calm café or a sunset walk somewhere public, where you can actually hear each other.',
    lookFor: 'Good listeners who remember the small things and are open about how they feel.',
    opener: "What's something small that always makes your day better?",
  },
  cozy: {
    id: 'cozy',
    name: 'The Cozy Charmer',
    emoji: '☕',
    summary: 'Easygoing, warm and funny. You make people feel at home fast.',
    firstDate: 'A board-game café, a dessert spot or a relaxed brunch. Low pressure, lots of laughs.',
    lookFor: 'Kind, easygoing people who are happy to keep things simple and fun.',
    opener: 'Important question before we go any further: sweet or savoury breakfast?',
  },
};

export interface PaceNote { title: string; tip: string }

export const PACE_NOTES: Record<Lean, PaceNote> = {
  plus: { title: 'Planner', tip: 'You like knowing the plan. Suggest a day and time early: it shows effort, and matches feel it.' },
  minus: { title: 'Go with the flow', tip: 'You love a last-minute plan. Give matches a little notice too, since not everyone can drop everything.' },
  balanced: { title: 'Flexible', tip: 'You can plan or wing it. Offer a simple plan, then stay open to their ideas.' },
};

export const AXIS_LABELS: Record<Axis, { plus: string; minus: string }> = {
  energy: { plus: 'Out & about', minus: 'Cozy' },
  talk: { plus: 'Deep talk', minus: 'Playful' },
  pace: { plus: 'Planner', minus: 'Spontaneous' },
};

export interface StyleResult {
  style: DatingStyle;
  axes: Record<Axis, AxisResult>;
  pace: PaceNote;
}

/** The dating style for a finished round. An exact 50/50 on an axis counts toward its plus side. */
export function datingStyle(answers: readonly Answer[], pairs: readonly Pair[] = PAIRS): StyleResult {
  const axes = scoreAxes(answers, pairs);
  const out = axes.energy.plusShare >= 0.5;
  const deep = axes.talk.plusShare >= 0.5;
  const id: StyleId = out ? (deep ? 'explorer' : 'spark') : (deep ? 'romantic' : 'cozy');
  return { style: STYLES[id], axes, pace: PACE_NOTES[axes.pace.lean] };
}
