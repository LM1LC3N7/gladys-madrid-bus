// -----------------------------------------------------------------------------
// The MobilityLabs API of the Madrid buses: one request with an honest
// User-Agent, a bounded time and a bounded body (cut before it is read in
// full); then each answer read strictly into small objects. Nothing here
// retries, waits or keeps state: the app paces the requests and decides.
//
// As documented on apidocs.emtmadrid.es (read on 2026-12-04) and, for the
// parts reachable without an account, checked on the live service that day:
//   - login (GET v1/mobilitylabs/user/login/), "protected" way: the headers
//     `X-ClientId` and `passKey` of an application registered on
//     MobilityLabs (the portal e-mail and password never travel). The answer
//     `code` "00" or "01" carries `accessToken` and `tokenSecExpiration`
//     (seconds, "auto-extend each time the API is invoked") and `apiCounter`
//     (`current`, `dailyUse`). Seen live: an unknown client id and passKey
//     answer HTTP 405 with `code` "84"; no credential at all, 200 with "99";
//   - arrivals (POST v2/transport/busemtmad/stops/<stop>/arrives/), the
//     token in the `accessToken` header: `code` "00" and `data[0].Arrive`
//     (`line`, `stop`, `destination`, `bus`, `estimateArrive` in seconds,
//     999999 = beyond 45 min, 90 for the night lines) and `StopInfo`. Seen
//     live: an unknown token answers HTTP 401 with `code` "80";
//   - `datetime` is a local Madrid time without offset.
//
// The credentials and the token travel in headers only: never in a URL, a
// log line, the status or /data.
// -----------------------------------------------------------------------------

import {
  FAR_SECONDS,
  HORIZON_SECONDS,
  MAX_BODY_BYTES,
  MAX_ITEMS,
  PAUSE_MAX,
  REQUEST_TIMEOUT,
  TOKEN_PATTERN,
  TOKEN_TTL_MAX,
  TOKEN_TTL_MIN,
  USER_AGENT,
} from './constants.js';
import { readMadridTime } from './time.js';

const RETRY_AFTER_MAX_SECONDS = PAUSE_MAX / 1000;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const TEXT_MAX = 200;

/**
 * One request. Resolves `{ status, json, serverDate, retryAfter }` once an
 * answer came (any status: the API puts its codes in the body of some
 * errors), `json` null when the body is not a small JSON object; or
 * `{ status: 0, kind }` when no answer came (`network`, `timeout`) or the
 * body is too large (`too_big`). Never throws, never says the URL nor a header.
 */
export async function request(
  target,
  { method = 'GET', headers = {}, body, signal, fetchImpl = fetch, timers = globalThis } = {},
) {
  const controller = new AbortController();
  // A stop of the app aborts the request in flight.
  signal?.addEventListener('abort', () => controller.abort(), { once: true });
  let timedOut = false;
  const timer = timers.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT);
  let response;
  try {
    response = await fetchImpl(target, {
      method,
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, ...headers },
      ...(body === undefined ? {} : { body }),
      redirect: 'error',
      signal: controller.signal,
    });
  } catch {
    timers.clearTimeout(timer);
    return { status: 0, kind: timedOut ? 'timeout' : 'network', serverDate: null };
  }
  const serverDate = readHttpDate(response.headers.get('date'));
  const status = response.status;
  const retryAfter = readRetryAfter(response.headers.get('retry-after'), serverDate);
  try {
    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return { status: 0, kind: 'too_big', serverDate };
    }
    const text = await readBounded(response);
    if (text === null) return { status: 0, kind: 'too_big', serverDate };
    const type = response.headers.get('content-type') ?? '';
    let json = null;
    if (/\bjson\b/i.test(type)) {
      try {
        const parsed = JSON.parse(text);
        json = isObject(parsed) ? parsed : null;
      } catch {
        json = null;
      }
    }
    return { status, json, serverDate, retryAfter };
  } catch {
    return { status: 0, kind: timedOut ? 'timeout' : 'network', serverDate };
  } finally {
    timers.clearTimeout(timer);
    // A body left unread is released, never kept open.
    response.body?.cancel?.().catch?.(() => {});
  }
}

/** The body as text, or `null` past `max` bytes (the rest never read). */
async function readBounded(response, max = MAX_BODY_BYTES) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

/** An HTTP date (`Fri, 04 Dec 2026 20:46:49 GMT`) in ms, or `null`. */
export function readHttpDate(value) {
  if (
    typeof value !== 'string' ||
    !/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value.trim())
  ) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** `Retry-After` in ms (seconds or an HTTP date read against the server's). */
export function readRetryAfter(value, serverDate) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^\d{1,9}$/.test(text)) return Math.min(Number(text), RETRY_AFTER_MAX_SECONDS) * 1000;
  const at = readHttpDate(text);
  if (at !== null && serverDate !== null) return Math.max(0, at - serverDate);
  return null;
}

/** A text from the API, bounded, without control bytes; `''` when absent. */
export function readString(value, max = TEXT_MAX) {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
  if (typeof value !== 'string') return '';
  const clean = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  return [...clean].slice(0, max).join('');
}

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** A whole number sent as a number or a string of digits, or null. */
function readWhole(value, max = 1e9) {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^\d{1,10}$/.test(text.trim())) return null;
  const n = Number(text);
  return n <= max ? n : null;
}

/** The two-digit result code of an answer ("00", "84"), or null. */
export const readCode = (json) =>
  isObject(json) && typeof json.code === 'string' && /^\d{2}$/.test(json.code) ? json.code : null;

/**
 * The answer of the login:
 *   `{ ok: true, token, ttl, counter }` (`counter`: `{ current, daily }` or null);
 *   `{ ok: false, kind: 'refused' }` for the code seen with unknown credentials;
 *   `{ ok: false, kind }` otherwise (`rate`, `server`, `http`, `api_error`, `format`).
 * HTTP 401 and 403 alone are never a refusal: only the code says it.
 */
export function readLogin(answer) {
  const code = readCode(answer.json);
  if (code === '84') return { ok: false, kind: 'refused' };
  if (answer.status === 429) return { ok: false, kind: 'rate' };
  if (answer.status >= 500) return { ok: false, kind: 'server' };
  if (answer.status !== 200) return { ok: false, kind: 'http' };
  if (code === null) return { ok: false, kind: 'format' };
  if (code !== '00' && code !== '01') return { ok: false, kind: 'api_error' };
  const data = Array.isArray(answer.json.data) ? answer.json.data[0] : null;
  if (!isObject(data)) return { ok: false, kind: 'format' };
  const token = typeof data.accessToken === 'string' ? data.accessToken.trim() : '';
  const ttl = readWhole(data.tokenSecExpiration);
  if (!TOKEN_PATTERN.test(token) || ttl === null || ttl < TOKEN_TTL_MIN || ttl > TOKEN_TTL_MAX) {
    return { ok: false, kind: 'format' };
  }
  let counter = null;
  if (isObject(data.apiCounter)) {
    const current = readWhole(data.apiCounter.current);
    const daily = readWhole(data.apiCounter.dailyUse);
    if (current !== null && daily !== null && daily > 0) counter = { current, daily };
  }
  return { ok: true, token, ttl, counter };
}

/** One arrival, or null when it cannot be read. */
export function readArrival(item) {
  if (!isObject(item)) return null;
  const line = readString(item.line, 12);
  const stop = readWhole(item.stop, 99999);
  const seconds = readWhole(item.estimateArrive);
  if (!/^[A-Za-z0-9]{1,6}$/.test(line) || stop === null || seconds === null) return null;
  const far = seconds >= FAR_SECONDS || seconds > HORIZON_SECONDS;
  return {
    line: line.toUpperCase(),
    stop: String(stop),
    destination: readString(item.destination, 60),
    bus: readString(item.bus, 12),
    seconds: far ? null : seconds,
    far,
  };
}

/**
 * The answer of the arrivals of one stop:
 *   `{ ok: true, at, arrivals, stopName, stopSeen }` (`at`: the `datetime`
 *   of the answer; `stopSeen`: StopInfo names the stop asked);
 *   `{ ok: false, kind }`: `token` (401 or code 80: the token is unknown),
 *   `rate`, `server`, `http` (403 included), `api_error` (another code),
 *   `format`, `unreadable` (items that cannot be read), `no_date`.
 */
export function readArrivals(answer, stop) {
  const code = readCode(answer.json);
  if (answer.status === 401 || code === '80') return { ok: false, kind: 'token' };
  if (answer.status === 429) return { ok: false, kind: 'rate' };
  if (answer.status >= 500) return { ok: false, kind: 'server' };
  if (answer.status !== 200) return { ok: false, kind: 'http' };
  if (code === null) return { ok: false, kind: 'format' };
  if (code !== '00') return { ok: false, kind: 'api_error' };
  const at = readMadridTime(answer.json.datetime);
  if (at === null) return { ok: false, kind: 'no_date' };
  const data = answer.json.data;
  if (!Array.isArray(data) || data.length > MAX_ITEMS) return { ok: false, kind: 'format' };
  const block = data[0] ?? {};
  if (!isObject(block)) return { ok: false, kind: 'format' };
  const items = block.Arrive ?? [];
  if (!Array.isArray(items) || items.length > MAX_ITEMS) return { ok: false, kind: 'format' };
  const arrivals = [];
  let bad = 0;
  for (const item of items) {
    const arrival = readArrival(item);
    if (arrival) {
      if (arrival.stop === stop) arrivals.push(arrival);
      continue;
    }
    // An unreadable item of another stop does not matter; any other may be a bus
    // of this stop whose time is lost: a read that says "27 in 5 min" while a
    // closer bus is unknown would be wrong.
    const other = isObject(item) ? readWhole(item.stop, 99999) : null;
    if (other === null || String(other) === stop) bad += 1;
  }
  if (bad > 0) return { ok: false, kind: 'unreadable' };
  let stopName = null;
  let stopSeen = false;
  const infos = Array.isArray(block.StopInfo) ? block.StopInfo.slice(0, MAX_ITEMS) : [];
  for (const info of infos) {
    if (!isObject(info) || readWhole(info.stopId, 99999) !== Number(stop)) continue;
    stopSeen = true;
    stopName = readString(info.stopName, 60) || null;
  }
  return { ok: true, at, arrivals, stopName, stopSeen, unreadable: bad };
}

/** The body of an arrivals request (documented fields; no incidents asked). */
export const arrivalsBody = (day) =>
  JSON.stringify({
    cultureInfo: 'EN',
    Text_StopRequired_YN: 'Y',
    Text_EstimationsRequired_YN: 'Y',
    Text_IncidencesRequired_YN: 'N',
    DateTime_Referenced_Incidencies_YYYYMMDD: day.replaceAll('-', ''),
  });
