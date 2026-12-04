// -----------------------------------------------------------------------------
// What a watched stop sees: its arrivals in an answer (its line filter), the
// minutes to wait counted against the time of the answer, and the texts of
// the device. Pure functions, no clock read.
// -----------------------------------------------------------------------------

import { SECOND, SUMMARY_MAX, WINDOW_MINUTES } from './constants.js';
import { formatClock, t } from './i18n.js';

/**
 * The departures of a watch in an arrivals answer read at `at` (the `Date`
 * of the answer): timed ones first by time, then those beyond the estimate
 * horizon (no time), by line.
 */
export function departures(watch, read, at) {
  const lines = new Set(watch.lines);
  const timed = [];
  const far = [];
  for (const arrival of read.arrivals) {
    if (lines.size > 0 && !lines.has(arrival.line)) continue;
    const entry = {
      id: `${arrival.line}-${arrival.bus}-${arrival.seconds}`,
      label: arrival.line,
      headsign: arrival.destination,
      far: arrival.far,
    };
    if (arrival.far) {
      far.push({ ...entry, at: null, minutes: null, due: false });
      continue;
    }
    const minutes = Math.floor(arrival.seconds / 60);
    timed.push({
      ...entry,
      at: at + arrival.seconds * SECOND,
      minutes,
      due: minutes === 0,
    });
  }
  timed.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  far.sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  return [...timed, ...far];
}

/** The departures counted on the counter: timed, within the next 30 minutes. */
export const countWithin = (list) =>
  list.filter((d) => !d.far && d.minutes < WINDOW_MINUTES).length;

const bound = (text, max) => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};

const groupLabel = (d) => (d.headsign ? `${d.label} → ${d.headsign}` : d.label);
/** A night line (label N…) has its horizon at 90 min, the others at 45. */
export const horizon = (d) => (/^N\d/.test(d.label) ? 90 : 45);

/**
 * The summary text: the read time (so that a summary left behind by a
 * failed read shows its age), then the departures by line and destination:
 * `"21:49 · 27 → Plaza Castilla 3, 9 min · 45 → Reina Victoria 12 min"`.
 */
export function summary(list, at, language) {
  const head = formatClock(at);
  const timed = list.filter((d) => !d.far);
  if (list.length === 0) return `${head} · ${t(language, 'noDeparture')}`;
  const shown = timed.filter((d) => d.minutes < WINDOW_MINUTES);
  if (shown.length === 0) {
    const first = list[0];
    const text = first.far
      ? t(language, 'farNext', { label: groupLabel(first), minutes: horizon(first) })
      : t(language, 'nextIn', { label: groupLabel(first), minutes: first.minutes });
    return bound(`${head} · ${text}`, SUMMARY_MAX);
  }
  const groups = new Map();
  for (const d of shown) {
    const key = `${d.label}\u0000${d.headsign}`;
    if (!groups.has(key)) groups.set(key, { label: groupLabel(d), minutes: [] });
    const group = groups.get(key);
    if (group.minutes.length < 3) group.minutes.push(d.minutes);
  }
  const parts = [...groups.values()].map((g) => `${g.label} ${g.minutes.join(', ')} min`);
  return bound(`${head} · ${parts.join(' · ')}`, SUMMARY_MAX);
}

/**
 * The text of the next or the following departure, with its clock time (so
 * that a text left behind by a failed read still tells the truth):
 * `"27 → Plaza Castilla in 4 min (21:53)"`. Without that departure:
 * `"No following bus (read 21:49)"`, never a number.
 */
export function departureText(d, at, language, which = 'next') {
  if (!d) {
    return t(language, which === 'next' ? 'noNext' : 'noSecond', { clock: formatClock(at) });
  }
  const label = groupLabel(d);
  if (d.far) {
    return bound(
      t(language, 'far', { label, minutes: horizon(d), clock: formatClock(at) }),
      SUMMARY_MAX,
    );
  }
  const clock = formatClock(d.at);
  return bound(
    d.due
      ? t(language, 'due', { label, clock })
      : t(language, 'departsIn', { label, minutes: d.minutes, clock }),
    SUMMARY_MAX,
  );
}
