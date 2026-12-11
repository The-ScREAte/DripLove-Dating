// The one-tap openers on "It's a match!". Pure (no React, no network) so it is unit-tested.
//
// A match that nobody writes to is the biggest leak in a dating app, and the hardest part is the first line. So the match
// screen offers three easy, friendly ones; one tap sends it. They are short, warm and easy to ANSWER (a question beats a
// compliment), never flirtatious-explicit, and the same pair always sees the same three (so a re-render, or the second
// person's phone, never reshuffles them under a thumb).

import { sanitizeIcebreaker } from '@/utils/icebreaker';

export type OpenerMood = 'playful' | 'curious' | 'warm';

export interface MatchOpener {
  /** i18n key suffix: match.opener.<id> */
  id: string;
  mood: OpenerMood;
  /** English text; {{name}} is the other person's first name where it reads naturally. */
  text: string;
}

export const MATCH_OPENERS: readonly MatchOpener[] = [
  // playful
  { id: 'pizza', mood: 'playful', text: 'Quick one: pineapple on pizza, yes or no?' },
  { id: 'superpower', mood: 'playful', text: 'If you had one useless superpower, what would it be?' },
  { id: 'dancer', mood: 'playful', text: 'Honest question: great dancer or great pretender?' },
  { id: 'twoTruths', mood: 'playful', text: 'Two truths and a lie, you go first?' },
  { id: 'snack', mood: 'playful', text: "What's your go-to midnight snack?" },
  // curious
  { id: 'song', mood: 'curious', text: 'What song is on repeat for you right now?' },
  { id: 'weekend', mood: 'curious', text: 'What does a perfect weekend look like for you?' },
  { id: 'laugh', mood: 'curious', text: "What's the last thing that made you laugh out loud?" },
  { id: 'escape', mood: 'curious', text: 'Beach, mountains or a big city: where would you escape to?' },
  { id: 'fav', mood: 'curious', text: "What's your favourite way to spend a Sunday?" },
  { id: 'learn', mood: 'curious', text: "What's something you've been wanting to learn?" },
  // warm
  { id: 'hiName', mood: 'warm', text: 'Hi {{name}}, so glad we matched. How is your week going?' },
  { id: 'smile', mood: 'warm', text: "What's been making you smile lately?" },
  { id: 'nice', mood: 'warm', text: 'Hey {{name}}! You seem like someone fun to talk to. How are you?' },
  { id: 'goodDay', mood: 'warm', text: 'Hi {{name}}, how has your day been so far?' },
  { id: 'coffee', mood: 'warm', text: 'Coffee, tea, or something sweeter? Tell me everything.' },
];

const MOODS: readonly OpenerMood[] = ['playful', 'curious', 'warm'];

/** A small stable 32-bit hash (FNV-1a): the same input always gives the same number, on every device. */
export function hashString(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** The key one pair of people shares, whichever of them is looking. */
export const matchKey = (a: string, b: string): string => [a, b].sort().join(':');

/**
 * Three openers for a match: one playful, one curious, one warm, each chosen from its mood by the match's own hash, and
 * shown in an order that also depends on it. Deterministic: the same pair always sees the same three.
 */
export function pickOpeners(key: string, count = 3): MatchOpener[] {
  const h = hashString(key);
  const picked = MOODS.map((mood, i) => {
    const pool = MATCH_OPENERS.filter((o) => o.mood === mood);
    return pool[(h >>> (i * 5)) % pool.length];
  });
  // rotate so the mood that comes first varies from match to match
  const turn = h % picked.length;
  const ordered = [...picked.slice(turn), ...picked.slice(0, turn)];
  return ordered.slice(0, Math.max(0, Math.min(count, ordered.length)));
}

type Tr = (key: string, fallback: string, options?: Record<string, unknown>) => string;

/** The first name to use in a line: the first word, trimmed; empty when there is nothing sensible to say. */
export function firstNameOf(name: string | undefined | null): string {
  return (name || '').trim().split(/\s+/)[0] || '';
}

/**
 * The text of one opener for this person (translated when a translation exists, otherwise the English above). A line that
 * wants a name but has none reads as a plain greeting instead of leaving a hole in the sentence.
 */
export function openerText(opener: MatchOpener, name: string, tr: Tr): string {
  const first = firstNameOf(name);
  if (opener.text.includes('{{name}}') && !first) {
    const plain = opener.text.replace(/^(Hi|Hey) \{\{name\}\}[,!]?\s*/i, '').replace('{{name}}', '').trim();
    const capped = plain ? plain.charAt(0).toUpperCase() + plain.slice(1) : 'Hi, how is your week going?';
    return sanitizeIcebreaker(tr(`match.opener.${opener.id}Plain`, capped));
  }
  return sanitizeIcebreaker(tr(`match.opener.${opener.id}`, opener.text, { name: first }));
}
