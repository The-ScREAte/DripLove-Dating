// Boost result card - small pure helpers (no React, no network): "once per Boost" memory and number formatting.

const SHOWN_KEY = (userId: string | null | undefined) => `dl_boost_result_shown:${userId || 'anon'}`;
/** Only the latest few are kept: a Boost a day for a week is plenty. */
const KEEP = 20;

function readShown(userId: string | null | undefined): string[] {
  try {
    const raw = window.localStorage.getItem(SHOWN_KEY(userId));
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Has the result card of this Boost already been shown on this device? */
export function hasShownBoostResult(userId: string | null | undefined, boostKey: string): boolean {
  return !!boostKey && readShown(userId).includes(boostKey);
}

/** Remember that this Boost's result card was shown (never throws: private mode / blocked storage just means "ask again"). */
export function markBoostResultShown(userId: string | null | undefined, boostKey: string): void {
  if (!boostKey) return;
  try {
    const list = readShown(userId).filter((k) => k !== boostKey);
    list.push(boostKey);
    window.localStorage.setItem(SHOWN_KEY(userId), JSON.stringify(list.slice(-KEEP)));
  } catch {
    /* ignore */
  }
}

/** "6x", "6.5x", "0.8x": one decimal at most, no trailing ".0". */
export function formatBoostMultiple(multiple: number): string {
  const rounded = Math.round(multiple * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}x`;
}

/** "8 PM" / "20:00" in the member's own clock style for a local hour 0-23. */
export function formatBoostHour(hour: number, locale?: string): string {
  const d = new Date(2000, 0, 1, Math.max(0, Math.min(23, Math.floor(hour))), 0, 0);
  try {
    return d.toLocaleTimeString(locale, { hour: 'numeric' });
  } catch {
    return `${String(d.getHours()).padStart(2, '0')}:00`;
  }
}
