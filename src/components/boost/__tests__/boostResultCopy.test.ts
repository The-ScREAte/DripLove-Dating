import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import type { BoostResult } from '@/services/boost';
import { boostResultLines } from '../boostResultCopy';

// i18next's two call shapes: t(key, 'Default', vars) and t(key, { count, defaultValue_one, ... })
const t = ((_k: string, a?: string | Record<string, unknown>, b?: Record<string, unknown>) => {
  const o: Record<string, unknown> = typeof a === 'string' ? { ...(b ?? {}), defaultValue: a } : a ?? {};
  const plural = typeof o.count === 'number' ? (o.count === 1 ? o.defaultValue_one : o.defaultValue_other) : undefined;
  return String(plural ?? o.defaultValue ?? _k).replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o[k] ?? ''));
}) as unknown as TFunction;

const base: BoostResult = { key: 'b1', seen: 142, likes: 9, multiple: 6, extendedMinutes: null, returned: false, endedAt: 1 };

describe('Boost result card words', () => {
  it('the main line', () => {
    expect(boostResultLines(base, t)).toEqual({ main: 'Seen by 142 people · 9 likes · 6x your usual views', returned: null, extended: null });
  });
  it('singulars, and no multiple when the server did not say', () => {
    expect(boostResultLines({ ...base, seen: 1, likes: 1, multiple: null }, t).main).toBe('Seen by 1 person · 1 like');
  });
  it('returned', () => {
    expect(boostResultLines({ ...base, returned: true, multiple: 1.4 }, t)).toMatchObject({
      main: 'Seen by 142 people · 9 likes · 1.4x your usual views',
      returned: 'Your Boost was returned - it did not reach 3x your usual views. You can use it again.',
    });
  });
  it('extended, with and without the minutes', () => {
    expect(boostResultLines({ ...base, extendedMinutes: 30 }, t).extended).toBe('We extended your Boost by 30 minutes');
    expect(boostResultLines({ ...base, extendedMinutes: 0 }, t).extended).toBe('We extended your Boost to give it more reach');
  });
});
