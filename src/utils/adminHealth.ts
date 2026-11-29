// Shapes and rules for the admin Dashboard "Health" card (data from admin_health_snapshot()).

export interface HealthSnapshot {
  generated_at: string;
  push_24h: { sent: number; failed: number; held_back: number; people_reached: number };
  push_1h: { sent: number; failed: number };
  devices: { ios: number; android: number; people: number };
  smart_suggestions_24h: { sent: number; opened: number };
  thumbnails: { photos: number; with_thumbnail: number };
  emails_on_hold: number;
  broadcast_waiting: number;
}

export type HealthLevel = 'ok' | 'warn' | 'bad' | 'idle';

/** A failure share at or above this is shown as a warning (amber); FAILURE_BAD and up is red. */
export const FAILURE_WARN = 0.2;
export const FAILURE_BAD = 0.5;
/** Below this many pushes in the window the share is too noisy to raise an alarm. */
export const FAILURE_MIN_SAMPLE = 5;

export interface FailureRate {
  total: number;
  /** 0..1, or null when nothing was attempted */
  rate: number | null;
  level: HealthLevel;
}

export function failureRate(sent: number | null | undefined, failed: number | null | undefined): FailureRate {
  const s = Math.max(0, Number(sent) || 0);
  const f = Math.max(0, Number(failed) || 0);
  const total = s + f;
  if (total === 0) return { total, rate: null, level: 'idle' };
  const rate = f / total;
  if (total < FAILURE_MIN_SAMPLE) return { total, rate, level: 'ok' };
  if (rate >= FAILURE_BAD) return { total, rate, level: 'bad' };
  if (rate >= FAILURE_WARN) return { total, rate, level: 'warn' };
  return { total, rate, level: 'ok' };
}

/** "12%" / "0.4%" / "-" */
export function formatShare(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return '-';
  const pct = rate * 100;
  if (pct > 0 && pct < 1) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
}

export function share(part: number | null | undefined, whole: number | null | undefined): number | null {
  const w = Number(whole) || 0;
  if (w <= 0) return null;
  return Math.min(1, Math.max(0, (Number(part) || 0) / w));
}

/** The headline alert for the card, or null when push delivery looks healthy. */
export function pushAlert(snapshot: Pick<HealthSnapshot, 'push_1h' | 'push_24h'>): { level: 'warn' | 'bad'; text: string } | null {
  const hour = failureRate(snapshot.push_1h?.sent, snapshot.push_1h?.failed);
  if (hour.level === 'warn' || hour.level === 'bad') {
    return {
      level: hour.level,
      text: `${formatShare(hour.rate)} of pushes failed in the last hour (${(snapshot.push_1h.failed || 0).toLocaleString()} of ${hour.total.toLocaleString()}). Check the Firebase / Apple push keys.`,
    };
  }
  return null;
}
