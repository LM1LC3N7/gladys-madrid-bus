// -----------------------------------------------------------------------------
// Madrid local time. The API gives its time stamps in local Madrid time
// without an offset ("2026-12-04T21:49:29.639804"): they are placed on the
// UTC time line with the rules of Europe/Madrid (summer time included). Pure
// functions, no clock read.
// -----------------------------------------------------------------------------

import { TIME_ZONE } from './constants.js';

const FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** The local fields of a UTC time in Madrid: `{ year, month, day, hour, minute, second }`. */
export function madridParts(ms) {
  const p = {};
  for (const { type, value } of FORMAT.formatToParts(new Date(ms))) {
    if (type !== 'literal') p[type] = Number(value);
  }
  return p;
}

/**
 * A local Madrid time to UTC ms. Madrid is 1 h (CET) or 2 h (CEST) ahead of
 * UTC: the reading that shows the same local time wins; in the hour repeated
 * in the fall, the first of the two (CEST); in the hour skipped in spring,
 * the offset before the change (CET).
 */
export function madridToUtc(year, month, day, hour = 0, minute = 0, second = 0, ms = 0) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  for (const candidate of [guess - 2 * 3600 * 1000, guess - 3600 * 1000]) {
    const p = madridParts(candidate);
    if (p.day === day && p.hour === hour && p.minute === minute) return candidate;
  }
  return guess - 3600 * 1000;
}

// ISO without offset, as the API sends: 2026-12-04T21:49:29.639804
const PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/;

function valid(y, mo, d, h, mi, s) {
  if (y < 2000 || y > 2200 || mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return false;
  const back = new Date(Date.UTC(y, mo - 1, d));
  return back.getUTCMonth() === mo - 1 && back.getUTCDate() === d;
}

/**
 * A local time of the API in UTC ms, or `null` when it cannot be read. A time
 * carrying an offset or a `Z` is refused: the API never sends one, a
 * different format means a change to look at, not a guess.
 */
export function readMadridTime(value) {
  if (typeof value !== 'string') return null;
  const m = PATTERN.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (!valid(y, mo, d, h, mi, s)) return null;
  const ms = m[7] === undefined ? 0 : Math.floor(Number(`0.${m[7]}`) * 1000);
  return madridToUtc(y, mo, d, h, mi, s, ms);
}

const pad = (n) => String(n).padStart(2, '0');

/** The local date in Madrid, `"2026-12-04"`: the day of the daily quota. */
export function madridDay(ms) {
  const p = madridParts(ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** The next local midnight in Madrid after `ms`, in UTC ms. */
export function nextMadridMidnight(ms) {
  const p = madridParts(ms);
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return madridToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}
