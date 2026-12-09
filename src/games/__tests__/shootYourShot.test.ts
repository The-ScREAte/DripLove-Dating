import { describe, expect, it } from 'vitest';
import { seeded } from '../random';
import {
  BUSY_MAX_LENGTH, CHALLENGES, MOODS, SHOT_LEVELS, SHOT_LEVEL_NUMBERS, buildShotRound, referenceWords, scoreShot,
  shotLevel, shotPercentage, shotTipText, stemWord, summariseShots, topicWords, type Challenge, type Mood,
} from '../shootYourShot';

const find = (name: string) => CHALLENGES.find((c) => c.name === name) as Challenge;
const profile = (mood: Mood, extra: Partial<Challenge> = {}): Challenge => ({
  id: 9000, name: 'Test', bio: 'Coffee enthusiast ☕ | Loves hiking 🥾 | Dog person 🐕', prompt: 'I just discovered the best hidden coffee shop!',
  image: '☕', mood, ...extra,
});

describe('stemWord', () => {
  it('lets different forms of a word meet', () => {
    expect(stemWord('hiking')).toBe(stemWord('hike'));
    expect(stemWord('hikes')).toBe(stemWord('hiking'));
    expect(stemWord('running')).toBe(stemWord('run'));
    expect(stemWord('Coffee')).toBe(stemWord('coffees'));
    expect(stemWord('dogs')).toBe(stemWord('dog'));
  });
});

describe('referenceWords', () => {
  it('keeps the telling words of a profile and drops filler and the name', () => {
    const refs = referenceWords(profile('curious', { name: 'Coffee' }));
    const words = [...refs.values()];
    expect(words).toContain('hiking');
    expect(words).toContain('dog');
    expect(words).not.toContain('just');
    expect(words).not.toContain('best');
    expect(words).not.toContain('coffee'); // it is the person's own name here
  });
  it('gives every profile at least three things a message could pick up on', () => {
    for (const c of CHALLENGES) {
      expect(referenceWords(c).size, `${c.id} ${c.name}`).toBeGreaterThanOrEqual(3);
      expect(topicWords(c).length, `${c.id} ${c.name} topics`).toBeGreaterThanOrEqual(2);
    }
  });
});

describe('scoreShot', () => {
  it('misses a bare hello, a blank message and anything too short', () => {
    for (const mood of MOODS) {
      expect(scoreShot('', profile(mood)).result).toBe('airball');
      expect(scoreShot('   ', profile(mood)).tips).toEqual(['empty']);
      expect(scoreShot('hey', profile(mood)).result).toBe('airball');
      expect(scoreShot('Hello!!', profile(mood)).tips[0]).toBe('greeting');
      expect(scoreShot('nice pic', profile(mood)).result).toBe('airball');
    }
  });

  it('misses an opener that is only about their looks, even a long one, but not a word like "photography"', () => {
    const looks = scoreShot('Hey beautiful, you look absolutely gorgeous in your pics', profile('curious'));
    expect(looks.result).toBe('airball');
    expect(looks.tips[0]).toBe('looksFirst');
    // "photography" and "shot" used to trip a substring check for "hot"
    const photo = profile('curious', { bio: 'Photographer 📷 | Street photography | Golden hour', prompt: 'Got the perfect shot today!', name: 'Riley' });
    expect(scoreShot('That perfect shot today sounds great! Which street was it on?', photo).result).toBe('swish');
  });

  it('misses anything explicit or pushy', () => {
    expect(scoreShot('Send me a pic and come over tonight', profile('curious')).tips).toEqual(['inappropriate']);
  });

  it('rewards picking up on their words and asking a question', () => {
    const good = scoreShot('Coffee and hiking? Which trail has the best cafe at the end?', profile('curious'));
    expect(good.result).toBe('swish');
    expect(good.tips).toEqual([]);
    expect(good.hits).toEqual(expect.arrayContaining(['coffee', 'hiking']));
  });

  it('gives a brick, with the missing piece named, to a friendly message that ignores their profile', () => {
    const out = scoreShot('How are you doing today, I hope you are having a good one', profile('neutral'));
    expect(out.result).toBe('brick');
    expect(out.tips).toContain('noReference');
    expect(shotTipText('noReference', profile('neutral'))).toMatch(/coffee/i);
  });

  it('asks a question: a statement about their interests stops at a brick', () => {
    const out = scoreShot('I also like hiking and coffee, they are great', profile('neutral'));
    expect(out.result).toBe('brick');
    expect(out.tips).toContain('noQuestion');
  });

  it('wants a busy person to get one short line', () => {
    const short = scoreShot('Coffee shop find? Where is it?', profile('busy'));
    expect(short.result).toBe('swish');
    const long = scoreShot(
      'I think that coffee shop you found sounds really interesting and I would love to hear about the whole story of how you found it and what the best drink there is',
      profile('busy'),
    );
    expect(long.result).not.toBe('swish');
    expect(long.tips).toContain('tooLong');
    expect('x'.repeat(BUSY_MAX_LENGTH + 1).length).toBeGreaterThan(BUSY_MAX_LENGTH);
  });

  it('wants a guarded person to get something specific, warm and curious', () => {
    const guarded = profile('guarded');
    expect(scoreShot('Hidden coffee shops are the best! Which drink should I order there?', guarded).result).toBe('swish');
    // specific and curious but cold
    const cold = scoreShot('Which hidden coffee shop was it', guarded);
    expect(cold.result).not.toBe('swish');
    expect(scoreShot('Hope you are doing well, what are you up to this weekend', guarded).result).not.toBe('swish');
  });

  it('is more forgiving with a curious person than a guarded one', () => {
    const msg = 'Love a good coffee spot. Where is it?';
    expect(scoreShot(msg, profile('curious')).result).toBe('swish');
    expect(scoreShot(msg, profile('guarded')).result).toBe('swish');
    const plain = 'Where is the coffee shop?';
    expect(scoreShot(plain, profile('curious')).result).toBe('swish');
    expect(scoreShot(plain, profile('guarded')).result).not.toBe('swish');
  });

  it('never returns more than two tips', () => {
    for (const mood of MOODS) {
      expect(scoreShot('ok so this is just some random text without anything', profile(mood)).tips.length).toBeLessThanOrEqual(2);
    }
  });

  it('works for every profile: a message that names one of their topics and asks about it is a swish', () => {
    for (const c of CHALLENGES) {
      const topic = topicWords(c)[0];
      const message = `Love that you are into ${topic}! What got you started?`;
      const out = scoreShot(message, c);
      expect(out.result, `${c.id} ${c.name} (${c.mood}): ${message}`).toBe('swish');
    }
  });

  it('works for every profile: a looks-only opener and a bare greeting never score', () => {
    for (const c of CHALLENGES) {
      expect(scoreShot('Hey beautiful, you look gorgeous', c).result).toBe('airball');
      expect(scoreShot('hi', c).result).toBe('airball');
    }
  });
});

describe('levels and rounds', () => {
  it('get busier and more guarded as they go up', () => {
    const hard = SHOT_LEVEL_NUMBERS.map((n) => SHOT_LEVELS[n].moods.busy + SHOT_LEVELS[n].moods.guarded);
    expect(hard).toEqual(hard.slice().sort((a, b) => a - b));
    for (const n of SHOT_LEVEL_NUMBERS) {
      const m = SHOT_LEVELS[n].moods;
      expect(m.curious + m.neutral + m.busy + m.guarded).toBeCloseTo(1, 5);
    }
    expect(shotLevel(42)).toBe(SHOT_LEVELS[1]);
  });

  it('build a round of exactly the level size, with the moods the level asks for, easiest first', () => {
    const expected: Record<number, Record<Mood, number>> = {
      1: { curious: 2, neutral: 1, busy: 0, guarded: 0 },
      2: { curious: 2, neutral: 1, busy: 1, guarded: 0 },
      3: { curious: 1, neutral: 2, busy: 1, guarded: 1 },
      4: { curious: 1, neutral: 1, busy: 1, guarded: 2 },
      5: { curious: 0, neutral: 1, busy: 2, guarded: 2 },
    };
    for (const level of SHOT_LEVEL_NUMBERS) {
      const round = buildShotRound(level, [], seeded(level));
      expect(round.challenges).toHaveLength(SHOT_LEVELS[level].challenges);
      expect(new Set(round.challenges.map((c) => c.id)).size).toBe(round.challenges.length);
      for (const mood of MOODS) expect(round.challenges.filter((c) => c.mood === mood).length).toBe(expected[level][mood]);
      const rank = round.challenges.map((c) => MOODS.indexOf(c.mood));
      expect(rank).toEqual(rank.slice().sort((a, b) => a - b));
    }
  });

  it('never repeat a profile until a mood has been used up, then reshuffle and say so', () => {
    let seen: string[] = [];
    const shown = new Set<number>();
    const guarded = CHALLENGES.filter((c) => c.mood === 'guarded').length;
    const cleanRounds = Math.floor(guarded / 2); // level 5 takes 2 guarded per round
    for (let i = 0; i < cleanRounds; i++) {
      const out = buildShotRound(5, seen, seeded(i));
      expect(out.fresh).toBe(false);
      for (const c of out.challenges) {
        expect(shown.has(c.id)).toBe(false);
        shown.add(c.id);
      }
      seen = out.seen;
    }
    const next = buildShotRound(5, seen, seeded(77));
    expect(next.fresh).toBe(true);
    expect(next.challenges).toHaveLength(5);
  });

  it('use whatever exists when the pool is tiny', () => {
    const tiny = CHALLENGES.slice(0, 2);
    expect(buildShotRound(5, [], seeded(1), tiny).challenges.length).toBeLessThanOrEqual(2);
    expect(buildShotRound(3, [], seeded(1), []).challenges).toEqual([]);
  });
});

describe('percentages and summaries', () => {
  it('count a swish as 1 and a brick as half, never above 100', () => {
    expect(shotPercentage(3, 0, 3)).toBe(100);
    expect(shotPercentage(1, 2, 4)).toBe(50);
    expect(shotPercentage(0, 0, 0)).toBe(0);
    expect(shotPercentage(9, 9, 3)).toBe(100);
  });
  it('rate a round', () => {
    expect(summariseShots(90).title).toBe('Certified SWISH');
    expect(summariseShots(75).title).toBe('Solid shot');
    expect(summariseShots(55).title).toBe('Getting warm');
    expect(summariseShots(10).title).toBe('Airball recovery mode');
  });
});
