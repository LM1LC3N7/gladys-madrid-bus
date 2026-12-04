// -----------------------------------------------------------------------------
// The configuration filled in by the user, read strictly: an empty field is
// absent (never 0), a number is a plain decimal, an id holds only what the
// API uses in its ids. A refused field is named by its key, never echoed
// back; the client id and the passKey are never echoed, logged nor kept
// anywhere but in memory.
// -----------------------------------------------------------------------------

import {
  BUDGET_DEFAULT,
  BUDGET_MAX,
  BUDGET_MIN,
  CLIENT_ID_PATTERN,
  LINE_LABEL,
  LINES_MAX,
  NAME_MAX,
  PASS_KEY_PATTERN,
  REFRESH_DEFAULT,
  REFRESH_MAX,
  REFRESH_MIN,
  STOP_ID,
  STOP_SLOTS,
} from './constants.js';

export const LANGUAGES = ['en', 'fr'];

// Any control character (C0, DEL, C1): never in a name, an id or a secret.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** The keys of the fields of a watched stop (manifest `config_schema`). */
export const stopKeys = (slot) => ({
  name: `stop${slot}_name`,
  id: `stop${slot}_stop`,
  lines: `stop${slot}_lines`,
});

const isBlank = (value) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/**
 * A number typed by the user: `null` when blank, `NaN` when not a plain
 * decimal (`Number('')` is 0, `Number('1e3')` 1000: both refused here).
 */
export function readNumber(value) {
  if (isBlank(value)) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const text = value.trim();
  return /^[-+]?\d{1,7}(\.\d{1,6})?$/.test(text) ? Number(text) : NaN;
}

/** A whole number in a range: `null` when blank, `undefined` when refused. */
function readInteger(value, min, max) {
  const number = readNumber(value);
  if (number === null) return null;
  if (Number.isNaN(number) || !Number.isInteger(number) || number < min || number > max) {
    return undefined;
  }
  return number;
}

/** A free text: `null` when blank, `undefined` when refused (control byte). */
function readText(value) {
  if (isBlank(value)) return null;
  if (typeof value !== 'string' || CONTROL.test(value)) return undefined;
  return value.trim().replace(/\s+/g, ' ');
}

/** A secret or an id: `null` when blank, `undefined` when refused (never echoed). */
export function readSecret(value, pattern) {
  if (isBlank(value)) return null;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return pattern.test(text) ? text : undefined;
}

/** Line labels, comma or semicolon separated, upper case, unique, bounded. */
export function readLines(value) {
  if (isBlank(value)) return { lines: [] };
  if (typeof value !== 'string' || CONTROL.test(value)) return { error: 'lines_invalid' };
  const lines = [];
  for (const part of value.split(/[,;]/)) {
    const text = part.trim();
    if (!text) continue;
    if (!LINE_LABEL.test(text)) return { error: 'lines_invalid' };
    const line = text.toUpperCase();
    if (!lines.includes(line)) lines.push(line);
  }
  if (lines.length > LINES_MAX) return { error: 'lines_too_many' };
  return { lines };
}

function readStop(raw, slot) {
  const keys = stopKeys(slot);
  const value = raw[keys.id];
  if (isBlank(value)) return {};
  const errors = [];
  const id = typeof value === 'number' ? String(value) : String(value).trim();
  if (!STOP_ID.test(id) || Number(id) === 0) errors.push({ field: keys.id, code: 'stop_invalid' });
  const lines = readLines(raw[keys.lines]);
  if (lines.error) errors.push({ field: keys.lines, code: lines.error });
  const name = readText(raw[keys.name]);
  if (name === undefined || (name && [...name].length > NAME_MAX)) {
    errors.push({ field: keys.name, code: 'name_invalid' });
  }
  if (errors.length > 0) return { errors };
  // A stop number is a number: "062" and "62" are the same stop.
  return {
    watch: { slot, id: String(Number(id)), name: name || null, lines: lines.lines },
    errors: [],
  };
}

/**
 * The configuration the app runs with. `watches` holds the valid stops only;
 * `errors` names each refused field (never its value). Credentials are used
 * only as a pair: a passKey without its client id (or the reverse) is no
 * credential, and the status says so.
 */
export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const errors = [];
  const language = LANGUAGES.includes(source.language) ? source.language : 'en';
  let refreshSeconds = readInteger(source.refresh_seconds, REFRESH_MIN, REFRESH_MAX);
  if (refreshSeconds === undefined) errors.push({ field: 'refresh_seconds', code: 'refresh' });
  refreshSeconds = refreshSeconds ?? REFRESH_DEFAULT;
  let dailyBudget = readInteger(source.daily_budget, BUDGET_MIN, BUDGET_MAX);
  if (dailyBudget === undefined) errors.push({ field: 'daily_budget', code: 'budget' });
  dailyBudget = dailyBudget ?? BUDGET_DEFAULT;
  const clientId = readSecret(source.client_id, CLIENT_ID_PATTERN);
  if (clientId === undefined) errors.push({ field: 'client_id', code: 'client_id_invalid' });
  const passKey = readSecret(source.pass_key, PASS_KEY_PATTERN);
  if (passKey === undefined) errors.push({ field: 'pass_key', code: 'pass_key_invalid' });
  let credentials = null;
  if (clientId && passKey) credentials = { clientId, passKey };
  else if (clientId && passKey === null)
    errors.push({ field: 'pass_key', code: 'pass_key_missing' });
  else if (passKey && clientId === null)
    errors.push({ field: 'client_id', code: 'client_id_missing' });
  const watches = [];
  for (const slot of STOP_SLOTS) {
    const result = readStop(source, slot);
    if (result.watch) watches.push(result.watch);
    errors.push(...(result.errors ?? []));
  }
  return { language, refreshSeconds, dailyBudget, credentials, watches, errors };
}

/** The key of a watch in the maps and in /data: `stop1`..`stop4`. */
export const watchKey = (watch) => `stop${watch.slot}`;
