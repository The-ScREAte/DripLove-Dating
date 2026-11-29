/**
 * Date of birth typed as Day / Month / Year (three small fields) instead of the
 * phone's calendar picker, which on Android opens on today's date and makes
 * people scroll back decades. The form still stores one YYYY-MM-DD string, so
 * validation (getDateOfBirthError: real date, not in the future, 18+) and
 * everything downstream is unchanged.
 */

export interface DobParts {
  day: string;
  month: string; // '1'..'12' or ''
  year: string;
}

/** Marker stored when all three parts are filled in but don't make a real date (31 February...). */
export const INVALID_DOB = 'invalid-date';

const pad = (n: number) => String(n).padStart(2, '0');

/** YYYY-MM-DD -> parts ('' when the stored value isn't a full date). */
export function splitDob(iso: string | null | undefined): DobParts {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return { day: '', month: '', year: '' };
  return { day: String(Number(m[3])), month: String(Number(m[2])), year: m[1] };
}

/**
 * Parts -> what the form stores:
 *  - ''           while any part is still missing (or the year isn't 4 digits yet)
 *  - INVALID_DOB  when all parts are there but it isn't a real calendar date
 *  - YYYY-MM-DD   otherwise (age rules are checked by getDateOfBirthError)
 */
export function composeDob({ day, month, year }: DobParts): string {
  const d = day.trim();
  const mo = month.trim();
  const y = year.trim();
  if (!d || !mo || !/^\d{4}$/.test(y)) return '';
  if (!/^\d{1,2}$/.test(d) || !/^\d{1,2}$/.test(mo)) return INVALID_DOB;
  const dn = Number(d);
  const mn = Number(mo);
  const yn = Number(y);
  if (yn < 1900 || mn < 1 || mn > 12 || dn < 1) return INVALID_DOB;
  // Day must exist in that month (UTC so no time zone can shift it).
  const daysInMonth = new Date(Date.UTC(yn, mn, 0)).getUTCDate();
  if (dn > daysInMonth) return INVALID_DOB;
  return `${yn}-${pad(mn)}-${pad(dn)}`;
}

/** Only digits, at most `max` of them (people paste "17th", "1996 " ...). */
export const digitsOnly = (value: string, max: number) => value.replace(/\D/g, '').slice(0, max);
