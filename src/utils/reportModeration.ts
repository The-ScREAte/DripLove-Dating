// Pure helpers for Admin -> Content -> Reported Images: category chips derived
// from reported_images.admin_notes, the PostgREST filters behind them, and the
// batching used by the bulk actions. Kept free of React/Supabase so they can be
// unit tested.
//
// Photo clean-up review notes look like:
//   "[Recommend removing. ]<Label>: <what the reviewer saw>. (Photo clean-up review)"

export const CLEANUP_TAG = '(Photo clean-up review)';
export const RECOMMEND_PREFIX = 'Recommend removing';

export type ReportFilterKey = 'all' | 'recommend' | 'user' | string;

export interface ReportCategory {
  key: string;
  /** The label exactly as it starts the note (after an optional "Recommend removing. "). */
  label: string;
  /** Short chip text. */
  chip: string;
}

// Matching is by prefix, so a label that is the start of a longer one
// ("Promotion or contact details" -> "... on the photo") still matches.
export const REPORT_CATEGORIES: ReportCategory[] = [
  { key: 'screenshot', label: 'Screenshot of a photo', chip: 'Screenshot' },
  { key: 'suggestive', label: 'Suggestive / revealing', chip: 'Suggestive' },
  { key: 'no_person', label: 'No person in the photo', chip: 'No person' },
  { key: 'not_personal', label: "Doesn't look like the member's own photo", chip: 'Not their photo' },
  { key: 'not_real', label: 'Not a real photo', chip: 'Not a real photo' },
  { key: 'promo_contact', label: 'Promotion or contact details', chip: 'Promo / contact' },
  { key: 'unclear_subject', label: 'Group photo, member unclear', chip: 'Group photo' },
  // Other labels the clean-up review can write; their chips only show when they have reports.
  { key: 'nudity', label: 'Nudity', chip: 'Nudity' },
  { key: 'graphic', label: 'Graphic content', chip: 'Graphic' },
  { key: 'not_a_photo', label: 'Not a photo of the member', chip: 'Not a photo of them' },
  { key: 'child_only', label: 'Only a child is shown', chip: 'Child only' },
];

export function isCleanupNote(notes: string | null | undefined): boolean {
  if (!notes) return false;
  return notes.toLowerCase().includes('clean-up review') || notes.toLowerCase().startsWith(RECOMMEND_PREFIX.toLowerCase());
}

export function isRecommendRemoval(notes: string | null | undefined): boolean {
  return !!notes && notes.trimStart().toLowerCase().startsWith(RECOMMEND_PREFIX.toLowerCase());
}

/** Strips an optional leading "Recommend removing. " so the category label is at the start. */
function stripRecommend(notes: string): string {
  const t = notes.trimStart();
  if (!t.toLowerCase().startsWith(RECOMMEND_PREFIX.toLowerCase())) return t;
  return t.slice(RECOMMEND_PREFIX.length).replace(/^[\s.:,-]+/, '');
}

/** The category of a report's note, or null (user report or an unknown note). */
export function getReportCategory(notes: string | null | undefined): ReportCategory | null {
  if (!notes) return null;
  const body = stripRecommend(notes).toLowerCase();
  // Longest label first so a shorter label never shadows a longer one.
  const sorted = [...REPORT_CATEGORIES].sort((a, b) => b.label.length - a.label.length);
  return sorted.find((c) => body.startsWith(c.label.toLowerCase())) ?? null;
}

/**
 * Turns literal text into an ILIKE-safe pattern body for PostgREST: characters
 * that are either LIKE wildcards or reserved inside or()/and() (, . : ( ) " \ * % _)
 * become "_" (single-character wildcard). Over-matching by one character in
 * these fixed labels is harmless, and it avoids any quoting rules.
 */
export function likeSafe(text: string): string {
  return text.replace(/[,.:()"\\*%_]/g, '_');
}

/** PostgREST filters for a chip; apply `or` with .or(). `null` = no filter. */
export function reportFilterExpression(key: ReportFilterKey): string | null {
  if (key === 'all') return null;
  if (key === 'recommend') return `admin_notes.ilike.${likeSafe(RECOMMEND_PREFIX)}*`;
  if (key === 'user') {
    return `admin_notes.is.null,and(admin_notes.not.ilike.*clean-up review*,admin_notes.not.ilike.${likeSafe(RECOMMEND_PREFIX)}*)`;
  }
  const cat = REPORT_CATEGORIES.find((c) => c.key === key);
  if (!cat) return null;
  const label = likeSafe(cat.label);
  return `admin_notes.ilike.${label}*,admin_notes.ilike.${likeSafe(RECOMMEND_PREFIX)}_ ${label}*`;
}

/** Client-side mirror of reportFilterExpression, for tests and sanity checks. */
export function reportMatchesFilter(notes: string | null | undefined, key: ReportFilterKey): boolean {
  if (key === 'all') return true;
  if (key === 'recommend') return isRecommendRemoval(notes);
  if (key === 'user') return !isCleanupNote(notes);
  return getReportCategory(notes)?.key === key;
}

export function chunk<T>(items: T[], size: number): T[][] {
  if (size <= 0) throw new Error('chunk size must be positive');
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Runs `fn` over items with at most `limit` in flight; never rejects, returns per-item results in order. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<Array<{ ok: true; value: R } | { ok: false; error: unknown }>> {
  const results: Array<{ ok: true; value: R } | { ok: false; error: unknown }> = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { ok: true, value: await fn(items[i], i) };
      } catch (error) {
        results[i] = { ok: false, error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}

const stripQuery = (u: string) => u.split('?')[0];

export interface ReportRef { id: string; image_url: string; reported_user_id: string }
export interface ImageRow { id: string; image_url: string; user_id: string; moderation_status?: string | null }

/**
 * Pairs each report with the live user_images row it points at (same owner and
 * same URL, ignoring any query string). Reports with no row left (the member
 * already deleted the photo) come back with image = null.
 */
export function matchReportsToImages<R extends ReportRef, I extends ImageRow>(reports: R[], images: I[]): Array<{ report: R; image: I | null }> {
  const byKey = new Map<string, I>();
  for (const img of images) byKey.set(img.user_id + '|' + stripQuery(img.image_url), img);
  return reports.map((report) => ({
    report,
    image: byKey.get(report.reported_user_id + '|' + stripQuery(report.image_url)) ?? null,
  }));
}

/** Storage object path ("<userId>/<file>") inside the user-photos bucket for a public URL. */
export function storageObjectPath(imageUrl: string, bucket = 'user-photos'): string | null {
  const marker = `/${bucket}/`;
  const idx = imageUrl.indexOf(marker);
  if (idx >= 0) {
    const p = decodeURIComponent(imageUrl.slice(idx + marker.length).split('?')[0]);
    return p || null;
  }
  return imageUrl.split('?')[0].split('/').pop() || null;
}

export function summarizeBulk(verb: string, ok: number, total: number): { title: string; description: string; failed: boolean } {
  const failed = total - ok;
  if (failed === 0) return { title: `${verb} ${ok}`, description: `${ok} report${ok === 1 ? '' : 's'} done.`, failed: false };
  if (ok === 0) return { title: `${verb} failed`, description: `None of the ${total} went through. They're still selected so you can try again.`, failed: true };
  return {
    title: `${verb} ${ok} of ${total}`,
    description: `${failed} didn't go through and are still selected so you can try again.`,
    failed: true,
  };
}
