/**
 * Pure helpers for the admin Testimonies tab (success stories). The server merges both members' parts of one match
 * into a single story (admin_list_success_stories); these decide labels and stat formatting. Stories are only collected: the admin can look at them and delete them.
 */

export type StoryStatus = 'pending_review' | 'approved' | 'published' | 'rejected' | 'withdrawn';

export interface StoryPartView {
  id: string;
  user_id: string;
  note: string | null;
  feeling: string | null;
  media: { path: string; type: 'image' | 'video' }[];
  display_name: 'first_name' | 'initials' | 'anonymous';
  shown_as: string;
  first_name: string | null;
  /** A block or report now exists between this member and their match. */
  safety_flag: boolean;
  submitted_at: string;
  updated_at: string;
}

export interface StoryView {
  id: string;
  match_id: string;
  status: StoryStatus;
  admin_note: string | null;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  reviewed_at: string | null;
  sides: number;
  parts: StoryPartView[];
}

export const isStoryStatus = (v: unknown): v is StoryStatus => typeof v === 'string' && ['pending_review', 'approved', 'published', 'rejected', 'withdrawn'].includes(v);

/** "Both sides" once both members of the match submitted; otherwise "One side". */
export function sideLabel(story: Pick<StoryView, 'sides' | 'parts'>): 'Both sides' | 'One side' {
  const n = Math.max(Number(story.sides) || 0, story.parts?.length ?? 0);
  return n >= 2 ? 'Both sides' : 'One side';
}

/** Parses the server's list defensively: anything malformed is dropped rather than crashing the tab. */
export function parseStories(raw: unknown): StoryView[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object' && typeof (s as { id?: unknown }).id === 'string')
    .map((s) => ({
      id: s.id as string,
      match_id: String(s.match_id ?? ''),
      status: isStoryStatus(s.status) ? s.status : 'pending_review',
      admin_note: typeof s.admin_note === 'string' ? s.admin_note : null,
      created_at: String(s.created_at ?? ''),
      updated_at: String(s.updated_at ?? ''),
      published_at: typeof s.published_at === 'string' ? s.published_at : null,
      reviewed_at: typeof s.reviewed_at === 'string' ? s.reviewed_at : null,
      sides: Number(s.sides) || 0,
      parts: Array.isArray(s.parts)
        ? (s.parts as Record<string, unknown>[]).map((p) => ({
            id: String(p.id ?? ''),
            user_id: String(p.user_id ?? ''),
            note: typeof p.note === 'string' ? p.note : null,
            feeling: typeof p.feeling === 'string' ? p.feeling : null,
            media: Array.isArray(p.media)
              ? (p.media as Record<string, unknown>[])
                  .filter((m) => m && typeof m.path === 'string')
                  .map((m) => ({ path: m.path as string, type: m.type === 'video' ? 'video' : 'image' }) as const)
              : [],
            display_name:
              p.display_name === 'initials' || p.display_name === 'anonymous' ? p.display_name : ('first_name' as const),
            shown_as: typeof p.shown_as === 'string' && p.shown_as ? p.shown_as : 'Member',
            first_name: typeof p.first_name === 'string' ? p.first_name : null,
            safety_flag: p.safety_flag === true,
            submitted_at: String(p.submitted_at ?? ''),
            updated_at: String(p.updated_at ?? ''),
          }))
        : [],
    }));
}

export interface FollowUpStats {
  milestones: Record<string, number>;
  milestones_30d: number;
  waiting: number;
  skipped: Record<string, number>;
  follow_ups_sent: number;
  follow_ups_answered: number;
  response_rate: number | null;
  ratings: Record<string, number>;
  stories_received: number;
  stories: Record<string, number>;
  opted_out: number;
}

const numMap = (v: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (v && typeof v === 'object') for (const [k, n] of Object.entries(v as Record<string, unknown>)) out[k] = Number(n) || 0;
  return out;
};

export function parseStats(raw: unknown): FollowUpStats {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rate = r.response_rate;
  return {
    milestones: numMap(r.milestones),
    milestones_30d: Number(r.milestones_30d) || 0,
    waiting: Number(r.waiting) || 0,
    skipped: numMap(r.skipped),
    follow_ups_sent: Number(r.follow_ups_sent) || 0,
    follow_ups_answered: Number(r.follow_ups_answered) || 0,
    response_rate: rate === null || rate === undefined || Number.isNaN(Number(rate)) ? null : Number(rate),
    ratings: numMap(r.ratings),
    stories_received: Number(r.stories_received) || 0,
    stories: numMap(r.stories),
    opted_out: Number(r.opted_out) || 0,
  };
}

/** "62.5%" or "—" when nothing has been sent yet. */
export const formatRate = (rate: number | null): string => (rate === null ? '—' : `${Math.round(rate * 10) / 10}%`);

export const MILESTONE_LABEL: Record<string, string> = {
  phone: 'Numbers swapped',
  handle: 'Socials swapped',
  date: 'Dates agreed',
  call: 'Calls agreed',
};

export interface ConfigField {
  key: 'delay_hours' | 'date_followup_hour_utc' | 'remind_after_days' | 'dismiss_hours' | 'max_reminders' | 'request_window_hours';
  label: string;
  hint: string;
  min: number;
  max: number;
}

/** Same limits as admin_set_follow_up_config on the server. */
export const CONFIG_FIELDS: ConfigField[] = [
  { key: 'delay_hours', label: 'Follow up after (hours)', hint: 'Time after a milestone before both get the follow-up', min: 1, max: 720 },
  { key: 'date_followup_hour_utc', label: 'Day-after-date hour (UTC)', hint: 'A date that named a day is followed up the next day at this hour', min: 0, max: 23 },
  { key: 'remind_after_days', label: 'Remind after (days)', hint: '"Not yet - still planning to" asks again after this', min: 1, max: 30 },
  { key: 'dismiss_hours', label: 'Closed card returns after (hours)', hint: 'A dismissed card comes back after this', min: 1, max: 168 },
  { key: 'max_reminders', label: 'Max reminders', hint: 'Per member, per milestone', min: 0, max: 5 },
  { key: 'request_window_hours', label: 'Answer window (hours)', hint: 'A request only counts if answered within this', min: 1, max: 336 },
];

/** Client-side check before saving; returns the first problem or null. */
export function validateConfig(values: Record<string, string>): string | null {
  for (const f of CONFIG_FIELDS) {
    const raw = values[f.key];
    if (raw === undefined || raw === '') return `${f.label} is required`;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < f.min || n > f.max) return `${f.label} must be a whole number from ${f.min} to ${f.max}`;
  }
  return null;
}

/** Who the follow-up feature is on for (deck_config follow_up.mode). Older configs only had enabled true/false. */
export type RolloutMode = 'off' | 'test' | 'live';

export const ROLLOUT_MODES: { value: RolloutMode; label: string; hint: string }[] = [
  { value: 'off', label: 'Off', hint: 'Nothing is detected and no follow-ups go out. Waiting follow-ups keep until it is on again.' },
  { value: 'test', label: 'Test accounts', hint: 'Only matches where both members are test accounts. Real members are untouched.' },
  { value: 'live', label: 'Everyone', hint: 'Live for all members (each can still turn it off in Settings).' },
];

export function readMode(cfg: Record<string, unknown>): RolloutMode {
  if (cfg.mode === 'off' || cfg.mode === 'test' || cfg.mode === 'live') return cfg.mode;
  return cfg.enabled === false ? 'off' : 'live';
}
