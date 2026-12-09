import { describe, expect, it } from 'vitest';
import {
  INTEREST_ICONS,
  MAX_PINNED_SHARED_INTERESTS,
  interestIconFor,
  pinnedSharedInterests,
  sharedInterestsWithIcon,
} from '../interestIcons';

describe('INTEREST_ICONS (the same map the Circle overview cards draw their badges from)', () => {
  it('has exactly the twenty interest tags, each with an icon', () => {
    expect(Object.keys(INTEREST_ICONS)).toEqual([
      'Travel', 'Music', 'Movies', 'Sports', 'Reading', 'Cooking', 'Photography', 'Dancing', 'Gaming', 'Art',
      'Fitness', 'Nature', 'Technology', 'Fashion', 'Food', 'Animals', 'Adventure', 'Comedy', 'Beach', 'Mountains',
    ]);
    for (const icon of Object.values(INTEREST_ICONS)) expect(icon).toBeTruthy();
  });

  it('interestIconFor only answers for real tags (never an inherited Object property)', () => {
    expect(interestIconFor('Music')).toBe(INTEREST_ICONS.Music);
    expect(interestIconFor('Chess')).toBeUndefined();
    expect(interestIconFor('constructor')).toBeUndefined();
    expect(interestIconFor('toString')).toBeUndefined();
    expect(interestIconFor('music')).toBeUndefined();
  });
});

describe('sharedInterestsWithIcon / pinnedSharedInterests', () => {
  it('keeps the person\'s order, only what the viewer also picked, only tags with an icon', () => {
    expect(sharedInterestsWithIcon(['Travel', 'Chess', 'Music', 'Art'], ['Art', 'Chess', 'Music'])).toEqual(['Music', 'Art']);
  });

  it('pins at most three', () => {
    expect(MAX_PINNED_SHARED_INTERESTS).toBe(3);
    const all = ['Travel', 'Music', 'Movies', 'Sports'];
    expect(sharedInterestsWithIcon(all, all)).toHaveLength(4);
    expect(pinnedSharedInterests(all, all)).toEqual(['Travel', 'Music', 'Movies']);
  });

  it('does not double a repeated tag', () => {
    expect(sharedInterestsWithIcon(['Music', 'Music'], ['Music'])).toEqual(['Music']);
  });

  it('is empty for missing, non-array or non-string data', () => {
    expect(pinnedSharedInterests(undefined, ['Music'])).toEqual([]);
    expect(pinnedSharedInterests(['Music'], undefined)).toEqual([]);
    expect(pinnedSharedInterests(['Music'], [])).toEqual([]);
    expect(pinnedSharedInterests('Music', 'Music')).toEqual([]);
    expect(pinnedSharedInterests([1, null, 'Music'], [null, 'Music'])).toEqual(['Music']);
  });
});
