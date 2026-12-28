/**
 * Match follow-ups & success stories (server: supabase/migrations/20261227100000_match_follow_ups.sql).
 *
 * The server spots milestones in chats (number / handle swapped, date / call agreed - only when both take part) and,
 * about 48 hours later, gives each member one private follow-up card. Everything here is a thin wrapper around those
 * RPCs: the app never reads chat text for this and never sees the other member's answers.
 */
import { supabase } from '@/integrations/supabase/client';

export type Milestone = 'phone' | 'handle' | 'date' | 'call';
export type FollowUpStep = 'did_it' | 'plan' | 'rating' | 'story';
export type Rating = 'great' | 'okay' | 'not_good';
export type DisplayNameChoice = 'first_name' | 'initials' | 'anonymous';

export interface FollowUpCard {
  id: string;
  match_id: string;
  partner_id: string;
  milestone: Milestone;
  step: FollowUpStep;
  partner_name: string;
  partner_photo: string | null;
  reminders_used: number;
  max_reminders: number;
  /** "Not yet - still planning" asks again after this many days (admin setting). */
  remind_after_days: number;
}

export interface StoryMedia {
  path: string;
  type: 'image' | 'video';
}

export interface MyStoryPart {
  id: string;
  submitted_at: string;
  note: string | null;
  feeling: string | null;
  display_name: DisplayNameChoice;
  media: StoryMedia[];
  status: StoryStatus;
  partner_name: string | null;
}

export type StoryStatus = 'pending_review' | 'approved' | 'published' | 'rejected' | 'withdrawn';

export const STORY_BUCKET = 'success-stories';
/** Photos / videos are optional: at most this many per story, videos up to 50 MB. */
export const MAX_STORY_MEDIA = 3;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

// The generated Database types do not know these RPCs yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (name: string, args?: Record<string, unknown>) => (supabase.rpc as any)(name, args) as Promise<{ data: any; error: { message: string } | null }>;

const isMilestone = (v: unknown): v is Milestone => v === 'phone' || v === 'handle' || v === 'date' || v === 'call';
const isStep = (v: unknown): v is FollowUpStep => v === 'did_it' || v === 'plan' || v === 'rating' || v === 'story';

/** Validates what the server sent; anything malformed is treated as "no card". */
export function parseFollowUpCard(raw: unknown): FollowUpCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || typeof r.match_id !== 'string' || !isMilestone(r.milestone)) return null;
  return {
    id: r.id,
    match_id: r.match_id,
    partner_id: typeof r.partner_id === 'string' ? r.partner_id : '',
    milestone: r.milestone,
    step: isStep(r.step) ? r.step : 'did_it',
    partner_name: typeof r.partner_name === 'string' && r.partner_name.trim() ? r.partner_name : 'your match',
    partner_photo: typeof r.partner_photo === 'string' && r.partner_photo ? r.partner_photo : null,
    reminders_used: Number(r.reminders_used) || 0,
    max_reminders: Number.isFinite(Number(r.max_reminders)) ? Number(r.max_reminders) : 2,
    remind_after_days: Number(r.remind_after_days) >= 1 ? Math.round(Number(r.remind_after_days)) : 3,
  };
}

export async function fetchMyFollowUp(): Promise<FollowUpCard | null> {
  const { data, error } = await rpc('get_my_follow_up');
  if (error) throw new Error(error.message);
  return parseFollowUpCard(data);
}

export type AnswerNext = 'rating' | 'plan' | 'reminding' | 'done' | 'story' | 'safety' | 'story_form' | 'later';

export async function answerFollowUp(id: string, step: FollowUpStep | 'dismiss', value?: string, note?: string): Promise<AnswerNext> {
  const { data, error } = await rpc('answer_follow_up', { p_id: id, p_step: step, p_value: value ?? null, p_note: note ?? null });
  if (error) throw new Error(error.message);
  return (data?.next as AnswerNext) ?? 'done';
}

export interface StoryInput {
  followUpId: string;
  note: string;
  feeling: string;
  displayName: DisplayNameChoice;
  consent: boolean;
  media: StoryMedia[];
}

export async function submitStory(input: StoryInput): Promise<void> {
  const { data, error } = await rpc('submit_success_story', {
    p_follow_up_id: input.followUpId,
    p_note: input.note,
    p_feeling: input.feeling,
    p_display_name: input.displayName,
    p_consent: input.consent,
    p_media: input.media,
  });
  if (error) throw new Error(error.message);
  // an edited story: files the new version no longer uses are deleted
  const removed = Array.isArray(data?.removed_media) ? (data.removed_media as StoryMedia[]).map((m) => m.path).filter(Boolean) : [];
  if (removed.length) void removeStoryMedia(removed);
}

const safeName = (name: string) => name.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '').slice(-60) || 'file';

/** Uploads one optional photo/video into the member's own folder of the private bucket (photos are compressed first). */
export async function uploadStoryMedia(userId: string, file: File): Promise<StoryMedia> {
  const type: StoryMedia['type'] = file.type.startsWith('video/') ? 'video' : 'image';
  if (type === 'video' && file.size > MAX_VIDEO_BYTES) throw new Error('Videos can be up to 50 MB.');
  let body: File = file;
  if (type === 'image') {
    try {
      const { compressImage } = await import('@/utils/imageCompression');
      body = await compressImage(file);
    } catch {
      body = file; // the original still uploads
    }
  }
  const path = `${userId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName(file.name)}`;
  const { error } = await supabase.storage.from(STORY_BUCKET).upload(path, body, { contentType: body.type || file.type, upsert: false });
  if (error) throw new Error(error.message);
  return { path, type };
}

const CLEANUP_KEY = 'dl_story_media_cleanup';
const readCleanup = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(CLEANUP_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
};
const writeCleanup = (paths: string[]) => {
  try {
    if (paths.length) localStorage.setItem(CLEANUP_KEY, JSON.stringify(Array.from(new Set(paths)).slice(-200)));
    else localStorage.removeItem(CLEANUP_KEY);
  } catch {
    // storage unavailable: nothing to remember
  }
};

/**
 * Deletes story files (storage API: the database cannot delete stored files itself). Tries three times; whatever still
 * fails is remembered on this device and retried by retryStoryMediaCleanup() on the next launch. Resolves to true when
 * everything is gone.
 */
export async function removeStoryMedia(paths: string[]): Promise<boolean> {
  if (paths.length === 0) return true;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { error } = await supabase.storage.from(STORY_BUCKET).remove(paths);
      if (!error) return true;
    } catch {
      // network: try again
    }
    await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
  }
  writeCleanup([...readCleanup(), ...paths]);
  return false;
}

/** Retries deletions that failed earlier on this device (called on launch). */
export async function retryStoryMediaCleanup(): Promise<void> {
  const pending = readCleanup();
  if (pending.length === 0) return;
  try {
    const { error } = await supabase.storage.from(STORY_BUCKET).remove(pending);
    if (!error) writeCleanup([]);
  } catch {
    // keep them for next time
  }
}

/** Account deletion: every story file in the member's own folder. */
export async function removeAllMyStoryMedia(userId: string): Promise<void> {
  const { data } = await supabase.storage.from(STORY_BUCKET).list(userId, { limit: 1000 });
  const paths = (data ?? []).map((f) => `${userId}/${f.name}`);
  await removeStoryMedia(paths);
}

/** Signed links (1 hour) for private story media; works for the owner and for admins. */
export async function signStoryMedia(paths: string[]): Promise<Record<string, string>> {
  if (paths.length === 0) return {};
  const { data, error } = await supabase.storage.from(STORY_BUCKET).createSignedUrls(paths, 3600);
  if (error) throw new Error(error.message);
  const out: Record<string, string> = {};
  for (const row of data ?? []) if (row.path && row.signedUrl) out[row.path] = row.signedUrl;
  return out;
}

export async function fetchMyStoryParts(): Promise<MyStoryPart[]> {
  const { data, error } = await rpc('get_my_success_story_parts');
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? (data as MyStoryPart[]) : [];
}

/** Withdraws the member's part: gone from review and publication at once; the files are removed too. */
export async function withdrawStoryPart(part: Pick<MyStoryPart, 'id' | 'media'>): Promise<void> {
  const { error } = await rpc('withdraw_my_success_story_part', { p_part_id: part.id });
  if (error) throw new Error(error.message);
  // the part is already gone from review and publication; now the files (retried on next launch if offline)
  await removeStoryMedia((part.media ?? []).map((m) => m.path));
}

export interface MilestoneSettings {
  detection_enabled: boolean;
  notice_seen: boolean;
  /** The server has follow-ups switched on for THIS member (off / test accounts / everyone). Nothing about them is shown unless true. */
  live: boolean;
}

export async function fetchMilestoneSettings(): Promise<MilestoneSettings> {
  const { data, error } = await rpc('get_my_milestone_settings');
  if (error) throw new Error(error.message);
  return { detection_enabled: data?.detection_enabled !== false, notice_seen: data?.notice_seen === true, live: data?.live === true };
}

export async function saveMilestoneSettings(patch: { detectionEnabled?: boolean; noticeSeen?: boolean }): Promise<MilestoneSettings> {
  const { data, error } = await rpc('set_my_milestone_settings', {
    p_detection_enabled: patch.detectionEnabled ?? null,
    p_notice_seen: patch.noticeSeen ?? null,
  });
  if (error) throw new Error(error.message);
  return { detection_enabled: data?.detection_enabled !== false, notice_seen: data?.notice_seen === true, live: data?.live === true };
}
