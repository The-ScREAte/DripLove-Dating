import { describe, it, expect } from 'vitest';
import {
  REPORT_CATEGORIES,
  chunk,
  getReportCategory,
  isRecommendRemoval,
  likeSafe,
  mapWithConcurrency,
  matchReportsToImages,
  reportFilterExpression,
  reportMatchesFilter,
  storageObjectPath,
  summarizeBulk,
} from '../reportModeration';

const note = (label: string, recommend = false) =>
  `${recommend ? 'Recommend removing. ' : ''}${label}: something the reviewer saw. (Photo clean-up review)`;

describe('getReportCategory', () => {
  it('reads every category label at the start of a clean-up note', () => {
    for (const c of REPORT_CATEGORIES) {
      expect(getReportCategory(note(c.label))?.key).toBe(c.key);
      expect(getReportCategory(note(c.label, true))?.key).toBe(c.key);
    }
  });

  it('matches longer labels the review writes', () => {
    expect(getReportCategory(note('Not a real photo (cartoon, art or heavy filter)'))?.key).toBe('not_real');
    expect(getReportCategory(note('Promotion or contact details on the photo'))?.key).toBe('promo_contact');
    expect(getReportCategory(note('Not a photo of the member (ad, meme, graphic or screenshot)'))?.key).toBe('not_a_photo');
  });

  it('is case-insensitive and returns null for user reports', () => {
    expect(getReportCategory('screenshot of a photo: x')?.key).toBe('screenshot');
    expect(getReportCategory(null)).toBeNull();
    expect(getReportCategory('')).toBeNull();
    expect(getReportCategory('Report reviewed and ignored by admin')).toBeNull();
  });
});

describe('reportMatchesFilter', () => {
  it('splits user reports from clean-up review notes', () => {
    expect(reportMatchesFilter(null, 'user')).toBe(true);
    expect(reportMatchesFilter('Some admin comment', 'user')).toBe(true);
    expect(reportMatchesFilter(note('Screenshot of a photo'), 'user')).toBe(false);
    expect(reportMatchesFilter('Recommend removing. Nudity: x.', 'user')).toBe(false);
  });

  it('recommend chip only takes "Recommend removing" notes', () => {
    expect(isRecommendRemoval(note('Nudity', true))).toBe(true);
    expect(reportMatchesFilter(note('Nudity', true), 'recommend')).toBe(true);
    expect(reportMatchesFilter(note('Nudity'), 'recommend')).toBe(false);
  });

  it('all matches everything, unknown keys match nothing', () => {
    expect(reportMatchesFilter(null, 'all')).toBe(true);
    expect(reportMatchesFilter(note('Nudity'), 'nope')).toBe(false);
  });
});

describe('reportFilterExpression', () => {
  it('no filter for all', () => {
    expect(reportFilterExpression('all')).toBeNull();
    expect(reportFilterExpression('unknown-key')).toBeNull();
  });

  it('category filter covers the plain and the "Recommend removing." form', () => {
    expect(reportFilterExpression('screenshot')).toBe(
      'admin_notes.ilike.Screenshot of a photo*,admin_notes.ilike.Recommend removing_ Screenshot of a photo*',
    );
  });

  it('never leaks PostgREST reserved characters into a filter value', () => {
    // "Group photo, member unclear" has a comma, which would split the or() list.
    const expr = reportFilterExpression('unclear_subject')!;
    expect(expr).toBe(
      'admin_notes.ilike.Group photo_ member unclear*,admin_notes.ilike.Recommend removing_ Group photo_ member unclear*',
    );
    for (const c of REPORT_CATEGORIES) {
      const e = reportFilterExpression(c.key)!;
      const values = e.split(',admin_notes.').map((s) => s.replace(/^admin_notes\./, '').replace(/^ilike\./, ''));
      expect(values).toHaveLength(2);
      for (const v of values) expect(v).not.toMatch(/[,():"\\%]/);
    }
  });

  it('user reports = no note, or neither tagged nor recommended', () => {
    expect(reportFilterExpression('user')).toBe(
      'admin_notes.is.null,and(admin_notes.not.ilike.*clean-up review*,admin_notes.not.ilike.Recommend removing*)',
    );
  });

  it('likeSafe replaces wildcards and reserved characters', () => {
    expect(likeSafe('a,b.c:d(e)f"g\\h*i%j_k')).toBe('a_b_c_d_e_f_g_h_i_j_k');
    expect(likeSafe("Doesn't look / ok")).toBe("Doesn't look / ok");
  });
});

describe('chunk', () => {
  it('splits into fixed-size batches with a short tail', () => {
    const ids = Array.from({ length: 123 }, (_, i) => i);
    const parts = chunk(ids, 50);
    expect(parts.map((p) => p.length)).toEqual([50, 50, 23]);
    expect(parts.flat()).toEqual(ids);
  });

  it('handles empty input and rejects bad sizes', () => {
    expect(chunk([], 50)).toEqual([]);
    expect(() => chunk([1], 0)).toThrow();
  });
});

describe('mapWithConcurrency', () => {
  it('keeps order, caps parallelism and captures failures without rejecting', async () => {
    let inFlight = 0;
    let peak = 0;
    const res = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      if (n === 4) throw new Error('boom');
      return n * 10;
    });
    expect(peak).toBeLessThanOrEqual(3);
    expect(res.map((r) => (r.ok ? r.value : 'x'))).toEqual([10, 20, 30, 'x', 50, 60, 70]);
  });

  it('copes with no items', async () => {
    expect(await mapWithConcurrency([], 5, async () => 1)).toEqual([]);
  });
});

describe('matchReportsToImages', () => {
  it('pairs by owner + url (ignoring query strings) and leaves missing photos null', () => {
    const reports = [
      { id: 'r1', reported_user_id: 'u1', image_url: 'https://x/user-photos/u1/a.jpg' },
      { id: 'r2', reported_user_id: 'u2', image_url: 'https://x/user-photos/u1/a.jpg' }, // same url, other owner
      { id: 'r3', reported_user_id: 'u1', image_url: 'https://x/user-photos/u1/b.jpg?t=1' },
      { id: 'r4', reported_user_id: 'u3', image_url: 'https://x/user-photos/u3/gone.jpg' },
    ];
    const images = [
      { id: 'i1', user_id: 'u1', image_url: 'https://x/user-photos/u1/a.jpg' },
      { id: 'i2', user_id: 'u1', image_url: 'https://x/user-photos/u1/b.jpg' },
    ];
    const m = matchReportsToImages(reports, images);
    expect(m.map((x) => x.image?.id ?? null)).toEqual(['i1', null, 'i2', null]);
  });
});

describe('storageObjectPath', () => {
  it('takes the whole path after the bucket, decoded and without query', () => {
    expect(storageObjectPath('https://p.supabase.co/storage/v1/object/public/user-photos/u1/a%20b.jpg?v=2')).toBe('u1/a b.jpg');
    expect(storageObjectPath('https://elsewhere/img/c.png')).toBe('c.png');
    expect(storageObjectPath('')).toBeNull();
  });
});

describe('summarizeBulk', () => {
  it('reports all, partial and total failure clearly', () => {
    expect(summarizeBulk('Removed', 3, 3)).toMatchObject({ title: 'Removed 3', failed: false });
    expect(summarizeBulk('Removed', 48, 50)).toMatchObject({ title: 'Removed 48 of 50', failed: true });
    expect(summarizeBulk('Removed', 48, 50).description).toContain('2 didn');
    expect(summarizeBulk('Ignored', 0, 5)).toMatchObject({ title: 'Ignored failed', failed: true });
  });
});
