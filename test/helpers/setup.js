// -----------------------------------------------------------------------------
// The app against the SDK's fake Gladys, a scripted MobilityLabs and a
// virtual clock (gladys-testkit `testClock`: each clock read moves 1 µs,
// timers fire only through `advance`). MobilityLabs answers through a
// `world(call, api)` function: a JSON body (200, dated by the virtual clock),
// a Response, 'timeout' (never answers), 'network' (refused), or a promise of
// one of them.
//
// The answers are built after the examples of the official documentation
// (apidocs.emtmadrid.es) and the answers seen live without an account (no
// real credential in this project).
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { BusApp } from '../../src/app.js';
import { normalizeConfig } from '../../src/config.js';
import { buildDevices } from '../../src/devices.js';
import { createMemoryStore } from '../../src/store.js';
import { madridParts } from '../../src/time.js';
import { settle, testClock } from '../kit/clock.mjs';

export const SELECTOR = 'madrid-bus';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** Test credentials only, built at run time (never real ones). */
export const CLIENT_ID = ['test', 'client', 'id', '0001'].join('-');
export const PASS_KEY = ['pk', 'only', 'for', 'tests', '42'].join('_');
/** The tokens the fake login gives: `tok-1`, `tok-2`... padded to a UUID-like length. */
export const tokenOf = (n) => `tok-${String(n).padStart(4, '0')}-${'f'.repeat(8)}`;

/** 2026-12-04 20:46:49 UTC: 21:46:49 in Madrid (CET). */
export const START = Date.parse('2026-12-04T20:46:49Z');

export const HOME = {
  client_id: CLIENT_ID,
  pass_key: PASS_KEY,
  stop1_stop: '62',
};

/** The time `begin` lets the first round run (requests 1 s apart). */
export const BEGIN = 20 * SECOND;

const pad = (n, size = 2) => String(n).padStart(size, '0');
/** A Madrid local time as the API sends it: `2026-12-04T21:46:49.434851`. */
export const local = (ms) => {
  const p = madridParts(ms);
  const frac = String(Math.floor(ms % 1000)).padStart(3, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}.${frac}000`;
};

/** A feature id and a device id. */
export const F = (slot, id, key) => `ext:${SELECTOR}:stop:${slot}-${id}:${key}`;
export const D = (slot, id) => `ext:${SELECTOR}:stop:${slot}-${id}`;

/** The login answer of the documentation. */
export function loginDoc(
  now,
  { token = tokenOf(1), ttl = 86400, current = 5, daily = 250000 } = {},
) {
  return {
    code: '01',
    description: `Register user: test with token: ${token} `,
    datetime: local(now),
    data: [
      {
        updatedAt: '2019-05-08T07:23:40.7500000',
        userName: 'test',
        accessToken: token,
        tokenSecExpiration: ttl,
        email: 'someone@example.invalid',
        idUser: '00000000-0000-0000-0000-000000000000',
        apiCounter: {
          current,
          dailyUse: daily,
          owner: 0,
          licenceUse: 'Please mention EMT Madrid MobilityLabs as data source. Thank you and enjoy!',
        },
      },
    ],
  };
}

/** One arrival (the example of the documentation), `seconds` ahead. */
export function arrival(seconds, over = {}) {
  return {
    line: '27',
    stop: '62',
    isHead: 'False',
    destination: 'PLAZA CASTILLA',
    deviation: 0,
    bus: 540 + (seconds % 97),
    geometry: { type: 'Point', coordinates: [-3.69, 40.42] },
    estimateArrive: seconds,
    DistanceBus: 1000,
    positionTypeBus: '0',
    ...over,
  };
}

/** An arrivals answer dated `now`. */
export function arrivalsDoc(
  now,
  arrivals,
  { stop = '62', name = 'Castellana-Ministerio Interior' } = {},
) {
  return {
    code: '00',
    description: 'Data recovered  OK, (lapsed: 91 millsecs)',
    datetime: local(now),
    data: [
      {
        Arrive: arrivals,
        StopInfo: name
          ? [{ lines: [], stopId: stop, stopName: name, Direction: 'Pº de la Castellana, 20 ' }]
          : [],
        ExtraInfo: [],
        Incident: {},
      },
    ],
  };
}

export function json(body, { status = 200, date, headers = {} } = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...(date === null || date === undefined ? {} : { date: new Date(date).toUTCString() }),
      ...headers,
    },
  });
}

const abortable = (signal, kind) =>
  new Promise((_, reject) => {
    if (kind === 'network') reject(new TypeError('fetch failed'));
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

/** The kind of a request: `login`, `arrivals`. */
export function kindOf(url) {
  const u = new URL(url);
  if (u.pathname === '/v1/mobilitylabs/user/login/') return 'login';
  if (/^\/v2\/transport\/busemtmad\/stops\/\d+\/arrives\/$/.test(u.pathname)) return 'arrivals';
  return 'other';
}

/** The default MobilityLabs: a login that works, a 27 in 4 min and a 45 in 11 min. */
export function defaultWorld(call, api) {
  const now = api.clock.now();
  switch (call.kind) {
    case 'login':
      api.tokens += 1;
      return loginDoc(now, { token: tokenOf(api.tokens) });
    case 'arrivals':
      return arrivalsDoc(
        now,
        [
          arrival(4 * 60 + 10, { stop: call.stop }),
          arrival(11 * 60 + 5, { stop: call.stop, line: '45', destination: 'REINA VICTORIA' }),
        ],
        { stop: call.stop },
      );
    default:
      return 'network';
  }
}

/** A scripted MobilityLabs: every request is recorded with the virtual time. */
export function createApi(world = defaultWorld) {
  const api = { world, calls: [], open: 0, peak: 0, clock: null, tokens: 0 };
  api.fetch = async (url, init) => {
    const u = new URL(String(url));
    const kind = kindOf(String(url));
    const headers = new Headers(init?.headers ?? {});
    const call = {
      url: String(url),
      kind,
      stop: kind === 'arrivals' ? u.pathname.split('/')[5] : null,
      method: init?.method,
      headers,
      body: init?.body,
      init,
      at: api.clock.elapsed,
      mono: api.clock.monotonic(),
      wall: api.clock.now(),
    };
    api.calls.push(call);
    api.open += 1;
    api.peak = Math.max(api.peak, api.open);
    try {
      const answer = await api.world(call, api);
      if (answer === 'timeout' || answer === 'network') {
        return await abortable(init?.signal, answer);
      }
      if (answer instanceof Response) return answer;
      return json(answer, { date: api.clock.now() });
    } finally {
      api.open -= 1;
    }
  };
  api.count = (kind) => api.calls.filter((c) => c.kind === kind).length;
  return api;
}

/** The devices of a configuration as created by the user in Gladys. */
export function createdDevices(config) {
  const gladys = createFakeGladys({ selector: SELECTOR });
  return buildDevices(gladys, normalizeConfig(config));
}

export async function setup({
  config = HOME,
  devices,
  store = createMemoryStore(),
  api = createApi(),
  created = true,
  start = START,
  wall = { offset: 0 },
} = {}) {
  const gladys = createFakeGladys({
    selector: SELECTOR,
    config,
    devices: devices ?? (created ? createdDevices(config) : []),
  });
  await gladys.connect();
  const clock = testClock({ start });
  clock.wall = () => clock.now() + wall.offset;
  api.clock = clock;
  const lines = [];
  const log = (...args) => lines.push(args.map(String).join(' '));
  const app = new BusApp({
    gladys,
    logger: { lines, info: log, warn: log, error: log, debug: log },
    now: () => clock.wall(),
    monotonic: clock.monotonic,
    timers: clock.timers,
    store,
    fetchImpl: api.fetch,
  });
  const wait = async (ms) => {
    await clock.advance(ms);
    await settle(10);
  };
  /** Starts and lets the first round end. */
  const begin = async (cfg = config) => {
    await app.start(cfg);
    await wait(0);
    await wait(BEGIN);
  };
  return { app, gladys, fake: gladys.fake, clock, store, api, wait, begin, lines, wall };
}

/** The values published for a feature, in order. */
export const published = (fake, id) =>
  fake.states
    .filter((s) => s.device_feature_external_id === id)
    .map((s) => (s.text !== undefined ? s.text : s.state));

/** The status message in English. */
export const statusEn = (fake) => fake.connectionStatus?.message?.en ?? '';
