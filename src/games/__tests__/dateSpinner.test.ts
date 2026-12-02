import { describe, expect, it } from 'vitest';
import { seeded, rememberRecent } from '../random';
import { IDEAS, MAX_SAVED, VIBES, filterIdeas, inviteLine, nextIdea, toggleSaved, type Filters } from '../dateSpinner';

describe('date ideas', () => {
  it('has 40+ unique ideas, several per vibe and budget', () => {
    expect(IDEAS.length).toBeGreaterThanOrEqual(40);
    expect(new Set(IDEAS.map((i) => i.id)).size).toBe(IDEAS.length);
    for (const v of VIBES) expect(IDEAS.filter((i) => i.vibe === v.id).length).toBeGreaterThanOrEqual(8);
    expect(IDEAS.filter((i) => i.budget === 0).length).toBeGreaterThanOrEqual(8);
    for (const i of IDEAS) expect(i.why && i.tip && i.starter && i.invite).toBeTruthy();
  });
  it('every vibe still has ideas on the free budget', () => {
    for (const v of VIBES) expect(filterIdeas({ vibe: v.id, budget: 0 }).length).toBeGreaterThanOrEqual(3);
  });
});

describe('filterIdeas', () => {
  it('treats budget as a ceiling', () => {
    const low = filterIdeas({ vibe: 'any', budget: 1 });
    expect(low.every((i) => i.budget <= 1)).toBe(true);
    expect(low.some((i) => i.budget === 0)).toBe(true);
    expect(filterIdeas({ vibe: 'any', budget: 'any' })).toHaveLength(IDEAS.length);
  });
  it('filters by vibe', () => {
    expect(filterIdeas({ vibe: 'foodie', budget: 'any' }).every((i) => i.vibe === 'foodie')).toBe(true);
  });
});

describe('nextIdea', () => {
  it('never repeats the idea just shown, on any filter', () => {
    const filters: Filters[] = [{ vibe: 'any', budget: 'any' }, ...VIBES.map((v) => ({ vibe: v.id, budget: 0 as const }))];
    for (const f of filters) {
      let recent: string[] = [];
      let last = '';
      for (let i = 0; i < 60; i++) {
        const idea = nextIdea(f, recent, seeded(i))!;
        expect(idea.id).not.toBe(last);
        if (f.vibe !== 'any') expect(idea.vibe).toBe(f.vibe);
        last = idea.id;
        recent = rememberRecent(recent, [idea.id], 20);
      }
    }
  });
  it('avoids the last several ideas when the pool is big enough', () => {
    let recent: string[] = [];
    const seen: string[] = [];
    for (let i = 0; i < 15; i++) {
      const idea = nextIdea({ vibe: 'any', budget: 'any' }, recent, seeded(i))!;
      seen.push(idea.id);
      recent = rememberRecent(recent, [idea.id], 20);
    }
    expect(new Set(seen).size).toBe(15);
  });
});

describe('saved list', () => {
  it('toggles and caps at MAX_SAVED', () => {
    let saved: string[] = [];
    saved = toggleSaved(saved, 'a');
    saved = toggleSaved(saved, 'b');
    saved = toggleSaved(saved, 'c');
    expect(saved).toEqual(['a', 'b', 'c']);
    expect(toggleSaved(saved, 'd')).toHaveLength(MAX_SAVED);
    expect(toggleSaved(saved, 'b')).toEqual(['a', 'c']);
  });
});

describe('inviteLine', () => {
  it('reads as a natural question', () => {
    expect(inviteLine(IDEAS[0])).toBe(`Want to ${IDEAS[0].invite} this weekend?`);
    for (const i of IDEAS) expect(inviteLine(i)).toMatch(/^Want to [a-z].*\?$/);
  });
});
