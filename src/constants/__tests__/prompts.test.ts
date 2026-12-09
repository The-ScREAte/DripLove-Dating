import { describe, expect, it } from 'vitest';
import { displayFavorites, parseFavorites } from '../favorites';
import { VIBE_CATEGORY, getVibe, withVibe } from '../vibe';
import {
  LEGACY_PROMPT_IDS,
  MAX_PROMPTS,
  MAX_PROMPT_ANSWER,
  PROMPTS,
  PROMPT_CATEGORIES,
  getPromptAnswers,
  isUsableAnswer,
  legacyColumnsFor,
  libraryAnswers,
  normalizePromptAnswers,
  promptCategoryLabel,
  promptQuestion,
  promptsInCategory,
  replacePromptId,
  sanitizePromptAnswer,
  savedLibraryPrompts,
  setPromptAnswer,
} from '../prompts';

describe('the prompt library', () => {
  it('has unique ids, a real category for each, and a question that fits one line of a card', () => {
    const ids = PROMPTS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    const categories = new Set(PROMPT_CATEGORIES.map((c) => c.id));
    for (const p of PROMPTS) {
      expect(categories.has(p.category), p.id).toBe(true);
      expect(p.text.trim().length, p.id).toBeGreaterThan(5);
      expect(p.text.length, p.id).toBeLessThanOrEqual(45);
      expect(/^[a-z][a-z0-9_]*$/.test(p.id), p.id).toBe(true);
    }
  });

  it('offers a balanced choice: 6 categories x 8 prompts, so every category is worth opening', () => {
    expect(PROMPT_CATEGORIES).toHaveLength(6);
    for (const c of PROMPT_CATEGORIES) expect(promptsInCategory(c.id), c.id).toHaveLength(8);
    expect(PROMPTS).toHaveLength(48);
  });

  it('keeps the three original questions in the library so nobody loses theirs', () => {
    for (const id of LEGACY_PROMPT_IDS) expect(PROMPTS.some((p) => p.id === id), id).toBe(true);
  });

  it('translates through the given function and falls back to English', () => {
    expect(promptQuestion('weirdly_good')).toBe("I'm weirdly good at…");
    expect(promptQuestion('weirdly_good', (k, d) => `${k}|${d}`)).toBe("prompts.items.weirdly_good|I'm weirdly good at…");
    expect(promptQuestion('nope')).toBe('');
    expect(promptCategoryLabel('roots', (k, d) => `${k}|${d}`)).toBe('prompts.categories.roots|Roots & culture');
  });
});

describe('sanitizePromptAnswer', () => {
  it('strips markup and angle brackets', () => {
    expect(sanitizePromptAnswer('<script>alert(1)</script>Jollof <b>always</b>')).toBe('Jollof always');
    expect(sanitizePromptAnswer('a < b > c')).not.toMatch(/[<>]/);
    expect(sanitizePromptAnswer('javascript:alert(1) hi')).not.toMatch(/javascript:/i);
  });

  it('makes it one line and keeps a single trailing space while typing (trimmed when saving)', () => {
    expect(sanitizePromptAnswer('line one\n\nline   two ')).toBe('line one line two ');
    expect(sanitizePromptAnswer('line one\n\nline   two ', { trim: true })).toBe('line one line two');
    expect(sanitizePromptAnswer('   hello')).toBe('hello');
  });

  it('caps the length and tolerates non-strings', () => {
    expect(sanitizePromptAnswer('x'.repeat(400))).toHaveLength(MAX_PROMPT_ANSWER);
    expect(sanitizePromptAnswer(undefined)).toBe('');
    expect(sanitizePromptAnswer(42)).toBe('');
  });

  it('knows what is worth saving', () => {
    expect(isUsableAnswer('ok')).toBe(true);
    expect(isUsableAnswer(' a ')).toBe(false);
    expect(isUsableAnswer('')).toBe(false);
    expect(isUsableAnswer(null)).toBe(false);
  });
});

describe('normalizePromptAnswers (what is stored in the Vibe entry)', () => {
  it('keeps known library prompts only, once each, cleaned, at most three', () => {
    const out = normalizePromptAnswers([
      { id: 'weirdly_good', answer: '  <i>parallel parking</i> ' },
      { id: 'weirdly_good', answer: 'duplicate' },
      { id: 'fun_fact', answer: 'legacy ids live in their own columns' },
      { id: 'made_up', answer: 'unknown id' },
      { id: 'geek_out', answer: '' },
      { id: 'simple_pleasures', answer: 'Sunday markets' },
      { id: 'green_flags', answer: 'Kind to waiters' },
      { id: 'dealbreaker', answer: 'Rudeness' },
      { id: 'karaoke', answer: 'Too many' },
    ]);
    expect(out.map((a) => a.id)).toEqual(['weirdly_good', 'simple_pleasures', 'green_flags']);
    expect(out[0].answer).toBe('parallel parking');
    expect(out).toHaveLength(MAX_PROMPTS);
  });

  it('tolerates whatever the database hands back', () => {
    for (const bad of [null, undefined, 'x', 7, {}, [null, 3, 'a', { id: 4 }, { id: 'weirdly_good', answer: 9 }]]) {
      expect(normalizePromptAnswers(bad)).toEqual([]);
    }
  });
});

describe('getPromptAnswers: one ordered list from the old columns and the new entry', () => {
  const favorites = [{ category: VIBE_CATEGORY, prompts: [{ id: 'weirdly_good', answer: 'Packing a suitcase' }] }];

  it('lists the original three first (fixed order), then the others as saved', () => {
    const list = getPromptAnswers({ last_googled: 'jollof or banku', fun_fact: 'I can juggle', favorites });
    expect(list.map((a) => a.id)).toEqual(['fun_fact', 'last_googled', 'weirdly_good']);
  });

  it('never lists an empty, whitespace-only or one-letter answer', () => {
    expect(getPromptAnswers({ fun_fact: '   ', perfect_first_date: 'a', last_googled: null, favorites: [] })).toEqual([]);
  });

  it('reads raw jsonb, a missing profile and garbage without throwing', () => {
    expect(getPromptAnswers(null)).toEqual([]);
    expect(getPromptAnswers(undefined)).toEqual([]);
    expect(getPromptAnswers({ favorites: 'nope' })).toEqual([]);
    expect(getPromptAnswers({ favorites: [null, 3, { category: VIBE_CATEGORY, prompts: 'x' }] })).toEqual([]);
  });

  it('is what the editor wrote: split into the old columns and the entry, then read back identically', () => {
    const answers = [
      { id: 'weirdly_good', answer: 'Packing a suitcase' },
      { id: 'fun_fact', answer: 'I can juggle' },
      { id: 'perfect_first_date', answer: 'Suya and a long walk' },
    ];
    const columns = legacyColumnsFor(answers);
    expect(columns).toEqual({ fun_fact: 'I can juggle', perfect_first_date: 'Suya and a long walk', last_googled: '' });
    const saved = withVibe([], { prompts: libraryAnswers(answers) });
    const back = getPromptAnswers({ ...columns, favorites: JSON.parse(JSON.stringify(saved)) });
    expect(back.map((a) => a.id)).toEqual(['fun_fact', 'perfect_first_date', 'weirdly_good']);
    expect(back.find((a) => a.id === 'weirdly_good')?.answer).toBe('Packing a suitcase');
  });
});

describe('answer list helpers', () => {
  it('sets an answer in place or adds it at the end', () => {
    const list = [{ id: 'fun_fact', answer: 'a1' }];
    expect(setPromptAnswer(list, 'fun_fact', 'new')).toEqual([{ id: 'fun_fact', answer: 'new' }]);
    expect(setPromptAnswer(list, 'karaoke', 'x1')).toEqual([...list, { id: 'karaoke', answer: 'x1' }]);
  });

  it('swaps a prompt for another one, keeping place and answer, and refuses a duplicate', () => {
    const list = [{ id: 'fun_fact', answer: 'one' }, { id: 'karaoke', answer: 'two' }];
    expect(replacePromptId(list, 'fun_fact', 'geek_out')).toEqual([{ id: 'geek_out', answer: 'one' }, { id: 'karaoke', answer: 'two' }]);
    expect(replacePromptId(list, 'fun_fact', 'karaoke')).toEqual(list);
  });
});

describe('prompts inside the favorites list', () => {
  it('survive the favorites parser (the Profile save runs every list through it) and never show as a favorite', () => {
    const base = parseFavorites([{ category: 'Movies' }, { category: 'Sports' }, { category: 'Art' }]);
    const next = withVibe(base, { values: ['honesty'], prompts: [{ id: 'dish_home', answer: 'Waakye with fried plantain' }] });
    const parsed = parseFavorites(JSON.parse(JSON.stringify(next)));
    expect(displayFavorites(parsed)).toHaveLength(3);
    expect(savedLibraryPrompts(parsed)).toEqual([{ id: 'dish_home', answer: 'Waakye with fried plantain' }]);
    expect(getVibe(parsed).values).toEqual(['honesty']);
  });

  it('are kept when only the values change, and a values-only entry stays exactly as it was', () => {
    const withPrompt = withVibe([], { prompts: [{ id: 'karaoke', answer: 'Sweet Mother' }] });
    const changed = withVibe(withPrompt, { values: ['humor'] });
    expect(savedLibraryPrompts(changed)).toHaveLength(1);
    expect(withVibe([], { values: ['humor'] })).toEqual([{ category: VIBE_CATEGORY, values: ['humor'], genres: [] }]);
  });

  it('clearing the last prompt removes the entry; an older app that only knows values/genres still reads them', () => {
    const one = withVibe([], { prompts: [{ id: 'karaoke', answer: 'Sweet Mother' }] });
    expect(withVibe(one, { prompts: [] })).toEqual([]);
    const both = withVibe([], { values: ['humor'], genres: ['jazz'], prompts: [{ id: 'karaoke', answer: 'Sweet Mother' }] });
    const entry = both.find((f) => f.category === VIBE_CATEGORY);
    expect(entry?.values).toEqual(['humor']);
    expect(entry?.genres).toEqual(['jazz']);
  });

  it('uses the same reserved category name the prompts module looks for', () => {
    expect(VIBE_CATEGORY).toBe('Vibe');
  });
});

describe('sign-up saves prompts and about-me through the same paths as the Profile tab', () => {
  it('writes the three original questions to their columns and the rest to the Vibe entry; a skip writes nothing', async () => {
    const { buildOptionalProfileFields, buildFavorites } = await import('@/components/onboarding/optionalFields');
    const { initialFormData } = await import('../formData');
    expect(buildOptionalProfileFields({ ...initialFormData })).toEqual({});
    const out = buildOptionalProfileFields({
      ...initialFormData,
      prompts: [{ id: 'fun_fact', answer: 'I can juggle' }, { id: 'karaoke', answer: 'Sweet Mother' }, { id: 'geek_out', answer: '' }],
      faith: 'muslim',
      pronouns: ['she_her'],
      hometown: ' Tamale ',
    });
    expect(out.fun_fact).toBe('I can juggle');
    expect(out.last_googled).toBe('');
    const fav = buildFavorites({ ...initialFormData, prompts: [{ id: 'karaoke', answer: 'Sweet Mother' }], faith: 'muslim', hometown: ' Tamale ' }) ?? [];
    expect(savedLibraryPrompts(fav)).toEqual([{ id: 'karaoke', answer: 'Sweet Mother' }]);
    expect(fav.find((f) => f.category === VIBE_CATEGORY)?.about).toEqual({ faith: 'muslim', hometown: 'Tamale' });
  });
});
