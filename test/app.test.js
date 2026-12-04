// -----------------------------------------------------------------------------
// The app end to end on the fake Gladys, a scripted MobilityLabs and a
// virtual clock: what is sent, when, and what is published.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryStore } from '../src/store.js';
import {
  CLIENT_ID,
  F,
  HOME,
  HOUR,
  MINUTE,
  PASS_KEY,
  SECOND,
  START,
  arrival,
  arrivalsDoc,
  createApi,
  defaultWorld,
  json,
  local,
  loginDoc,
  published,
  setup,
  statusEn,
  tokenOf,
} from './helpers/setup.js';

const NEXT = F(1, '62', 'next');
const SECOND_F = F(1, '62', 'second');
const COUNT = F(1, '62', 'departures');
const SUMMARY = F(1, '62', 'summary');

test('first round: one login with the client id and passKey in headers, then one POST', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(
    s.api.calls.map((c) => [c.kind, c.method]),
    [
      ['login', 'GET'],
      ['arrivals', 'POST'],
    ],
  );
  const [login, arrivals] = s.api.calls;
  assert.equal(login.headers.get('x-clientid'), CLIENT_ID);
  assert.equal(login.headers.get('passkey'), PASS_KEY);
  assert.equal(login.headers.get('accept'), 'application/json');
  assert.match(login.headers.get('user-agent'), /^gladys-madrid-bus\/\d+\.\d+\.\d+ \(\+https:/);
  // The credentials never travel in a URL, the token never in the login.
  for (const call of s.api.calls) {
    assert.ok(!call.url.includes(CLIENT_ID) && !call.url.includes(PASS_KEY));
  }
  assert.equal(arrivals.headers.get('accesstoken'), tokenOf(1));
  assert.equal(arrivals.headers.get('x-clientid'), null);
  assert.equal(arrivals.headers.get('passkey'), null);
  assert.equal(arrivals.headers.get('content-type'), 'application/json');
  assert.equal(new URL(arrivals.url).pathname, '/v2/transport/busemtmad/stops/62/arrives/');
  const body = JSON.parse(arrivals.body);
  assert.equal(body.Text_EstimationsRequired_YN, 'Y');
  assert.equal(body.Text_StopRequired_YN, 'Y');
  assert.equal(body.DateTime_Referenced_Incidencies_YYYYMMDD, '20261204');
  assert.ok(arrivals.mono - login.mono >= SECOND, 'requests 1 s apart');
  assert.equal(s.api.peak, 1, 'one request in flight at most');
  assert.deepEqual(published(s.fake, NEXT), ['27 → PLAZA CASTILLA in 4 min (21:51)']);
  assert.deepEqual(published(s.fake, SECOND_F), ['45 → REINA VICTORIA in 11 min (21:57)']);
  assert.deepEqual(published(s.fake, COUNT), [2]);
  assert.match(published(s.fake, SUMMARY)[0], /^21:46 · 27 → PLAZA CASTILLA 4 min · 45/);
  assert.equal(s.fake.connectionStatus.connected, true);
});

test('the token is reused while valid, renewed before its end, extended by each call', async (t) => {
  const api = createApi((call, a) => {
    if (call.kind === 'login') {
      a.tokens += 1;
      return {
        code: '00',
        datetime: local(a.clock.now()),
        data: [{ accessToken: tokenOf(a.tokens), tokenSecExpiration: 300 }],
      };
    }
    return defaultWorld(call, a);
  });
  const s = await setup({ api, config: { ...HOME, refresh_seconds: 60 } });
  t.after(() => s.app.stop());
  await s.begin();
  // Each call extends the 300 s token: 10 rounds, one login.
  await s.wait(10 * MINUTE);
  assert.equal(api.count('login'), 1);
  assert.ok(api.count('arrivals') >= 10);
  // A token not used for longer than its life minus 30 s is renewed first.
  await s.app.start({ ...HOME, refresh_seconds: 600 });
  await s.wait(20 * MINUTE);
  assert.ok(api.count('login') >= 2);
  const tokens = api.calls
    .filter((c) => c.kind === 'arrivals')
    .map((c) => c.headers.get('accesstoken'));
  assert.ok(tokens.includes(tokenOf(2)));
});

test('a token refused on an old token: one new login, the stop read again; on a fresh token: a pause, no loop', async (t) => {
  let refuse = 1;
  const api = createApi((call, a) => {
    if (call.kind === 'arrivals' && call.headers.get('accesstoken') === tokenOf(refuse)) {
      return json(
        { code: '80', description: 'Error, token not found in cache', data: [] },
        {
          status: 401,
          date: a.clock.now(),
        },
      );
    }
    return defaultWorld(call, a);
  });
  refuse = 0;
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(api.count('login'), 1);
  // Token 1 now refused (expired on the server): one login, the stop read again.
  refuse = 1;
  await s.wait(MINUTE);
  assert.deepEqual(
    api.calls.slice(2).map((c) => c.kind),
    ['arrivals', 'login', 'arrivals'],
  );
  assert.equal(published(s.fake, NEXT).length, 2);
  // Every token refused: one login per round at most, then a pause.
  api.world = (call, a) =>
    call.kind === 'arrivals'
      ? json({ code: '80', data: [] }, { status: 401, date: a.clock.now() })
      : defaultWorld(call, a);
  const before = api.calls.length;
  await s.wait(MINUTE);
  const round = api.calls.slice(before).map((c) => c.kind);
  assert.deepEqual(round, ['arrivals', 'login', 'arrivals']);
  assert.match(statusEn(s.fake), /did not accept a token it had just given; paused until/);
  const paused = api.calls.length;
  await s.wait(30 * SECOND);
  assert.equal(api.calls.length, paused, 'nothing during the pause');
  assert.ok(!s.app.isRefused(), 'a token refused is never a refusal of the credentials');
});

test('refused credentials (code 84): never sent again, said, two prints in /data', async (t) => {
  const api = createApi((call, a) =>
    call.kind === 'login'
      ? json({ code: '84', description: '', data: [] }, { status: 405, date: a.clock.now() })
      : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(api.count('login'), 1);
  assert.equal(api.count('arrivals'), 0);
  await s.wait(30 * MINUTE);
  assert.equal(api.count('login'), 1, 'never sent again by the rounds');
  assert.match(statusEn(s.fake), /refused the client id and passKey/);
  const refused = s.store.data.refused;
  assert.match(refused.a, /^[0-9a-f]{2}$/);
  assert.match(refused.b, /^[0-9a-f]{2}$/);
  assert.equal(s.fake.connectionStatus.connected, false);
  // A restart with the same credentials: still refused, nothing sent.
  const s2 = await setup({ api: createApi(api.world), store: s.store });
  t.after(() => s2.app.stop());
  await s2.begin();
  await s2.wait(5 * MINUTE);
  assert.equal(s2.api.calls.length, 0);
  // Other credentials: tried at once.
  await s2.app.start({ ...HOME, pass_key: `${PASS_KEY}x` });
  await s2.wait(2 * MINUTE);
  assert.equal(s2.api.count('login'), 1);
});

test('the button retries refused credentials once (30 s apart), never reads the arrivals', async (t) => {
  let refuse = true;
  const api = createApi((call, a) =>
    call.kind === 'login' && refuse
      ? json({ code: '84', data: [] }, { status: 405, date: a.clock.now() })
      : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(api.count('login'), 1);
  const message = await s.app.testConnection();
  assert.match(message.en, /30 s/, 'too soon after the login of the round');
  await s.wait(30 * SECOND);
  await s.app.testConnection();
  assert.equal(api.count('login'), 2);
  assert.equal(api.count('arrivals'), 0, 'the button never reads');
  refuse = false;
  await s.wait(30 * SECOND);
  await s.app.testConnection();
  assert.equal(api.count('login'), 3);
  assert.equal(s.app.isRefused(), false);
  assert.equal(s.store.data.refused, null);
  await s.wait(2 * MINUTE);
  assert.ok(api.count('arrivals') >= 1, 'the rounds read again');
  // Not refused: the button only shows the status, no request.
  const calls = api.calls.length;
  const shown = await s.app.testConnection();
  assert.equal(api.calls.length, calls);
  assert.match(shown.en, /Castellana/);
});

test('HTTP 401 and 403 at the login or the arrivals are never a refusal', async (t) => {
  for (const status of [401, 403]) {
    for (const where of ['login', 'arrivals']) {
      const api = createApi((call, a) =>
        call.kind === where
          ? json({ code: '99', data: [] }, { status, date: a.clock.now() })
          : defaultWorld(call, a),
      );
      const s = await setup({ api });
      t.after(() => s.app.stop());
      await s.begin();
      assert.equal(s.app.isRefused(), false, `${status} ${where}`);
      assert.equal(s.store.data.refused, null);
      if (status === 403 || where === 'login') {
        assert.match(statusEn(s.fake), /paused until/, `${status} ${where}`);
      }
      await s.app.stop();
    }
  }
});

test('429 with Retry-After: every request paused, the pause kept in /data across a restart', async (t) => {
  let limit = true;
  const api = createApi((call, a) =>
    call.kind === 'arrivals' && limit
      ? json('', { status: 429, date: a.clock.now(), headers: { 'retry-after': '1800' } })
      : defaultWorld(call, a),
  );
  const store = createMemoryStore();
  const s = await setup({ api, store });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(api.count('arrivals'), 1);
  assert.match(statusEn(s.fake), /slow down \(429\); paused until/);
  const until = store.data.pause.until;
  assert.ok(Math.abs(until - (START + 1800 * SECOND)) < 5 * SECOND);
  await s.wait(20 * MINUTE);
  assert.equal(api.calls.length, 2, 'nothing during the pause');
  await s.app.stop();
  // A restart 10 minutes later: still paused until the same time.
  limit = false;
  const s2 = await setup({ api: createApi(api.world), store, start: START + 10 * MINUTE });
  t.after(() => s2.app.stop());
  await s2.begin();
  await s2.wait(10 * MINUTE);
  assert.equal(s2.api.calls.length, 0);
  await s2.wait(12 * MINUTE);
  assert.ok(s2.api.count('arrivals') >= 1, 'read again after the pause');
});

test('5xx: pauses doubled, bounded; a success ends them', async (t) => {
  const api = createApi((call, a) =>
    call.kind === 'arrivals'
      ? json('', { status: 503, date: a.clock.now() })
      : defaultWorld(call, a),
  );
  const s = await setup({ api, config: { ...HOME, refresh_seconds: 30 } });
  t.after(() => s.app.stop());
  await s.begin();
  const tries = () => api.calls.filter((c) => c.kind === 'arrivals').map((c) => c.at);
  await s.wait(12 * MINUTE);
  const at = tries();
  assert.ok(at.length >= 4);
  assert.ok(at[1] - at[0] >= MINUTE - SECOND);
  assert.ok(at[2] - at[1] >= 2 * MINUTE - SECOND, 'doubled');
  assert.ok(at[3] - at[2] >= 4 * MINUTE - SECOND, 'doubled again');
  api.world = defaultWorld;
  await s.wait(10 * MINUTE);
  assert.equal(s.store.data.pause, null);
});

test('the daily budget: counted and saved before each request, never exceeded', async (t) => {
  const store = createMemoryStore();
  const api = createApi((call, a) => {
    // The count reached /data before the request left.
    call.counted = store.data?.quota?.count;
    return defaultWorld(call, a);
  });
  const config = { ...HOME, daily_budget: 500, refresh_seconds: 30 };
  const s = await setup({ api, store, config });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(
    api.calls.map((c) => c.counted),
    [1, 2],
  );
  // 500 a day, 90 %: one stop every 173 s at most (86400 / 450 = 192 s).
  assert.match(statusEn(s.fake), /Reads every 192 s \(not 30 s\)/);
  store.data = { ...store.data, quota: { ...store.data.quota, count: 499 } };
  s.app.persisted.quota.count = 499;
  await s.wait(4 * MINUTE);
  assert.equal(s.app.persisted.quota.count, 500);
  const sent = api.calls.length;
  await s.wait(HOUR);
  assert.equal(api.calls.length, sent, 'the budget is never exceeded');
  assert.match(statusEn(s.fake), /daily budget is spent/);
});

test('MobilityLabs daily counter reached at login: a pause until after Madrid midnight', async (t) => {
  const api = createApi((call, a) =>
    call.kind === 'login' ? loginReached(a) : defaultWorld(call, a),
  );
  function loginReached(a) {
    a.tokens += 1;
    return {
      code: '01',
      datetime: local(a.clock.now()),
      data: [
        {
          accessToken: tokenOf(a.tokens),
          tokenSecExpiration: 86400,
          apiCounter: { current: 250000, dailyUse: 250000 },
        },
      ],
    };
  }
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(api.count('arrivals'), 0);
  assert.match(
    statusEn(s.fake),
    /daily limit of the application is reached; paused until Dec 5, 00:05/,
  );
});

test('a restart never reads sooner than the interval; an unchanged configuration either', async (t) => {
  const store = createMemoryStore();
  const s = await setup({ store, config: { ...HOME, refresh_seconds: 300 } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('arrivals'), 1);
  await s.app.start({ ...HOME, refresh_seconds: 300 });
  await s.wait(MINUTE);
  await s.app.connected();
  await s.wait(MINUTE);
  await s.app.scan();
  await s.wait(MINUTE);
  assert.equal(s.api.count('arrivals'), 1);
  await s.app.stop();
  const s2 = await setup({
    store,
    start: START + 2 * MINUTE,
    config: { ...HOME, refresh_seconds: 300 },
  });
  t.after(() => s2.app.stop());
  await s2.begin();
  await s2.wait(2 * MINUTE);
  assert.equal(s2.api.calls.length, 0, 'within the interval of the previous process');
  await s2.wait(2 * MINUTE);
  assert.equal(s2.api.count('login'), 1, 'the token is never in /data: a new login');
  assert.equal(s2.api.count('arrivals'), 1);
});

test('/data unreadable: never overwritten, the first read waits 30 s, read again every 10 s', async (t) => {
  const store = createMemoryStore(
    { salt: 'a'.repeat(32), lastAttemptAt: START - 1000 },
    { status: 'unreadable' },
  );
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(25 * SECOND);
  assert.equal(s.api.calls.length, 0);
  await s.wait(10 * SECOND);
  assert.ok(s.api.calls.length >= 1);
  assert.equal(store.saves, 0, 'never written while unreadable');
  assert.match(statusEn(s.fake), /unreadable: left untouched/);
  store.status = undefined;
  await s.wait(11 * SECOND);
  assert.ok(store.saves >= 1, 'merged and written once readable');
  assert.ok(store.data.quota.count >= 2, 'the count of memory kept');
});

test('a save that fails is said; a slow one is only late', async (t) => {
  const store = createMemoryStore();
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.begin();
  store.failSave = true;
  await s.wait(MINUTE);
  assert.match(statusEn(s.fake), /could not be written in \/data/);
  store.failSave = false;
  let release;
  store.hold = new Promise((resolve) => (release = resolve));
  await s.wait(MINUTE);
  assert.doesNotMatch(statusEn(s.fake), /could not be written/);
  release();
});

test('getConfig failing in connected: retried, spaced out, then started', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  let fail = 2;
  const real = s.gladys.getConfig.bind(s.gladys);
  s.gladys.getConfig = async () => {
    if (fail > 0) {
      fail -= 1;
      throw new Error('down');
    }
    return real();
  };
  const run = s.app.connected();
  await s.wait(0);
  assert.match(statusEn(s.fake), /could not be read from Gladys; next try in 5 s/);
  await s.wait(5 * SECOND);
  assert.match(statusEn(s.fake), /next try in 10 s/);
  await s.wait(10 * SECOND);
  await run;
  await s.wait(30 * SECOND);
  assert.equal(s.api.count('arrivals'), 1);
});

test('an answer far from the local clock or without Date publishes nothing', async (t) => {
  for (const variant of ['skew', 'nodate', 'stamp']) {
    const api = createApi((call, a) => {
      if (call.kind !== 'arrivals') return defaultWorld(call, a);
      const now = a.clock.now();
      const body = arrivalsDoc(variant === 'nodate' ? now : now - 10 * MINUTE, [arrival(200)]);
      if (variant === 'nodate') return json(body);
      // skew: the Date and the stamp agree, both 10 min behind the local clock.
      return json(body, { date: variant === 'skew' ? now - 10 * MINUTE : now });
    });
    const s = await setup({ api });
    t.after(() => s.app.stop());
    await s.begin();
    assert.deepEqual(published(s.fake, NEXT), [], variant);
    assert.match(statusEn(s.fake), /nothing published/, variant);
    await s.app.stop();
  }
});

test('an empty stop is said only once the API named it; an error code is asked again after 30 min', async (t) => {
  let mode = 'unnamed';
  const api = createApi((call, a) => {
    if (call.kind !== 'arrivals') return defaultWorld(call, a);
    const now = a.clock.now();
    if (mode === 'unnamed') return arrivalsDoc(now, [], { name: null });
    if (mode === 'error') return { code: '90', datetime: local(now), data: [] };
    return arrivalsDoc(now, []);
  });
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, NEXT), []);
  assert.match(statusEn(s.fake), /has not named this stop yet/);
  mode = 'named';
  await s.wait(MINUTE);
  assert.deepEqual(published(s.fake, NEXT), ['No bus expected (read 21:47)']);
  assert.deepEqual(published(s.fake, COUNT), [0]);
  mode = 'error';
  const before = api.count('arrivals');
  await s.wait(MINUTE);
  assert.equal(api.count('arrivals'), before + 1);
  assert.match(statusEn(s.fake), /error for this stop/);
  await s.wait(25 * MINUTE);
  assert.equal(api.count('arrivals'), before + 1, 'not asked again within 30 min');
  await s.wait(6 * MINUTE);
  assert.equal(api.count('arrivals'), before + 2);
});

test('texts: line filter, beyond the horizon (999999), arriving, night line', async (t) => {
  const api = createApi((call, a) => {
    if (call.kind !== 'arrivals') return defaultWorld(call, a);
    return arrivalsDoc(a.clock.now(), [
      arrival(999999, { line: 'N26', destination: 'ALUCHE' }),
      arrival(999999, { line: '27' }),
      arrival(20, { line: '45', destination: 'REINA VICTORIA' }),
    ]);
  });
  const s = await setup({ api, config: { ...HOME, stop1_lines: '27, n26' } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, NEXT), [
    '27 → PLAZA CASTILLA in more than 45 min (read 21:46)',
  ]);
  assert.deepEqual(published(s.fake, SECOND_F), ['N26 → ALUCHE in more than 90 min (read 21:46)']);
  assert.deepEqual(published(s.fake, COUNT), [0]);
  await s.app.start({ ...HOME, stop1_lines: '45' });
  await s.wait(MINUTE);
  assert.match(published(s.fake, NEXT).at(-1), /^45 → REINA VICTORIA arriving \(21:4\d\)$/);
});

test('French texts and names', async (t) => {
  const s = await setup({ config: { ...HOME, language: 'fr' } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(published(s.fake, NEXT), ['27 → PLAZA CASTILLA dans 4 min (21:51)']);
  assert.match(s.fake.connectionStatus.message.fr, /prochain 27 dans 4 min/);
  const names = s.fake.discoveredDevices.map((d) => d.name);
  assert.deepEqual(names, ['Castellana-Ministerio Interior (bus)']);
});

test('the credentials and the token never reach the logs, the status, /data nor Gladys', async (t) => {
  const store = createMemoryStore();
  let mode = 0;
  const api = createApi((call, a) => {
    mode += 1;
    if (mode === 3) return json('', { status: 500, date: a.clock.now() });
    if (mode === 5 && call.kind === 'arrivals')
      return json({ code: '80', data: [] }, { status: 401, date: a.clock.now() });
    return defaultWorld(call, a);
  });
  const s = await setup({ api, store });
  t.after(() => s.app.stop());
  await s.begin();
  await s.wait(20 * MINUTE);
  await s.app.testConnection();
  await s.app.stop();
  const seen = JSON.stringify([
    s.lines,
    store.data,
    s.fake.connectionStatus,
    s.fake.states,
    s.fake.discoveredDevices,
  ]);
  for (const secret of [CLIENT_ID, PASS_KEY, tokenOf(1), tokenOf(2), 'tok-']) {
    assert.ok(!seen.includes(secret), secret);
  }
});

test('stop(): no timer, no request after it', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  await s.app.stop();
  const calls = s.api.calls.length;
  await s.wait(HOUR);
  assert.equal(s.api.calls.length, calls);
  assert.equal(s.clock.pending, 0);
});

test('a stop that times out does not hold the others; four stops, one request each', async (t) => {
  const config = { ...HOME, stop2_stop: '72', stop3_stop: '1500', stop4_stop: '4' };
  const api = createApi((call, a) =>
    call.kind === 'arrivals' && call.stop === '72' ? 'timeout' : defaultWorld(call, a),
  );
  const s = await setup({ api, config });
  t.after(() => s.app.stop());
  await s.app.start(config);
  await s.wait(0);
  await s.wait(40 * SECOND);
  assert.deepEqual(
    api.calls.filter((c) => c.kind === 'arrivals').map((c) => c.stop),
    ['62', '72', '1500', '4'],
  );
  assert.equal(published(s.fake, F(4, '4', 'departures')).length, 1);
  assert.match(statusEn(s.fake), /did not answer in time/);
  assert.equal(s.fake.connectionStatus.connected, true);
});

test('stop() cuts the request in flight at once', async (t) => {
  const api = createApi((call, a) =>
    call.kind === 'arrivals' ? 'timeout' : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(0);
  await s.wait(2 * SECOND);
  assert.equal(api.open, 1, 'the arrivals request hangs');
  await s.app.stop();
  await s.wait(0);
  assert.equal(api.open, 0);
  assert.equal(s.clock.pending, 0);
});

test('the count of the day starts again at Madrid midnight; a day after tomorrow in /data is not believed', async (t) => {
  // 22:58 UTC = 23:58 in Madrid.
  const start = Date.parse('2026-12-04T22:58:00Z');
  const store = createMemoryStore();
  const s = await setup({ store, start });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(store.data.quota.day, '2026-12-04');
  assert.equal(store.data.quota.count, 2);
  await s.wait(3 * MINUTE);
  assert.equal(store.data.quota.day, '2026-12-05');
  assert.ok(store.data.quota.count <= 2, `${store.data.quota.count} counted on the new day`);
  await s.app.stop();
  const print = store.data.quota.cred;
  const future = createMemoryStore({
    salt: store.data.salt,
    quota: { day: '2026-12-20', count: 10000, cred: print },
  });
  const s2 = await setup({ store: future });
  t.after(() => s2.app.stop());
  await s2.begin();
  assert.ok(s2.api.count('arrivals') >= 1, 'a spent budget of a far day is not believed');
});

test('one login per round: a failed login is not tried again for each stop', async (t) => {
  const config = { ...HOME, stop2_stop: '72', stop3_stop: '73' };
  const api = createApi((call, a) => (call.kind === 'login' ? 'network' : defaultWorld(call, a)));
  const s = await setup({ api, config });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(api.count('login'), 1);
  assert.match(statusEn(s.fake), /could not be reached/, 'every stop says the login failure');
  assert.doesNotMatch(statusEn(s.fake), /did not accept a token/);
  await s.wait(MINUTE);
  assert.equal(api.count('login'), 2);
  assert.match(statusEn(s.fake), /could not be reached/);
});

test('a pause counts nothing: no token (login path), a valid token (stop path), the button', async (t) => {
  let mode = 'ok';
  const api = createApi((call, a) => {
    if (mode === '429') return json('', { status: 429, date: a.clock.now() });
    if (mode === 'refused' && call.kind === 'login') {
      return json({ code: '84', data: [] }, { status: 405, date: a.clock.now() });
    }
    return defaultWorld(call, a);
  });
  const store = createMemoryStore();
  const s = await setup({ api, store });
  t.after(() => s.app.stop());
  await s.begin();
  mode = '429';
  await s.wait(MINUTE);
  const counted = store.data.quota.count;
  await s.wait(MINUTE);
  assert.equal(store.data.quota.count, counted, 'paused with a valid token: nothing counted');
  // Refused, then paused: the button counts and sends nothing.
  s.app.token = null;
  s.app.markRefused(s.app.credString());
  const sent = api.calls.length;
  await s.wait(10 * SECOND);
  assert.ok(s.app.pausedFor() > 0, 'still paused');
  await s.app.testConnection();
  assert.equal(api.calls.length, sent);
  assert.equal(s.app.persisted.quota.count, counted);
});

test('changing the credentials lifts the refusal at once, in memory and in /data', async (t) => {
  const api = createApi((call, a) =>
    call.kind === 'login'
      ? json({ code: '84', data: [] }, { status: 405, date: a.clock.now() })
      : defaultWorld(call, a),
  );
  const store = createMemoryStore();
  const s = await setup({ api, store });
  t.after(() => s.app.stop());
  await s.begin();
  assert.ok(store.data.refused);
  await s.app.start({ ...HOME, pass_key: `${PASS_KEY}2` });
  assert.equal(s.app.isRefused(), false);
  assert.equal(s.app.persisted.refused, null);
});

// --- Corrections after the review r1 -----------------------------------------

test('arrivals that always answer 401 code 80: the pauses double, a login never lifts them (24 h)', async (t) => {
  const api = createApi((call, a) =>
    call.kind === 'arrivals'
      ? json(
          { code: '80', description: 'token not found', data: [] },
          { status: 401, date: a.clock.now() },
        )
      : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(0);
  for (let hour = 0; hour < 24; hour += 1) await s.wait(HOUR);
  const logins = api.count('login');
  assert.ok(logins >= 8, `the pauses end and start again (${logins} logins)`);
  assert.ok(logins <= 15, `at most a dozen logins a day, not hundreds (${logins})`);
  assert.ok(s.app.persisted.pause.level5xx >= 8, 'the level survived the logins');
});

test('a login alone does not reset the pause levels; a read of arrivals does', async (t) => {
  let fail = true;
  const api = createApi((call, a) =>
    call.kind === 'arrivals' && fail
      ? json('', { status: 503, date: a.clock.now() })
      : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.app.persisted.pause.level5xx, 1);
  s.app.token = null;
  s.app.pauseUntilMono = null;
  s.app.roundSeq += 1;
  s.app.loginFailure = null;
  const got = await s.app.ensureToken(s.app.gen);
  assert.ok(got.token, 'login done');
  assert.equal(s.app.persisted.pause.level5xx, 1, 'not reset by the login');
  fail = false;
  await s.wait(5 * MINUTE);
  assert.equal(s.store.data.pause, null, 'reset by a successful read');
});

test('one unreadable item among readable ones: nothing new is published, the status says it', async (t) => {
  let bad = false;
  const api = createApi((call, a) =>
    call.kind === 'arrivals' && bad
      ? arrivalsDoc(a.clock.now(), [arrival(300), arrival('soon', { line: '45' }), arrival(600)])
      : defaultWorld(call, a),
  );
  const s = await setup({ api });
  t.after(() => s.app.stop());
  await s.begin();
  const before = published(s.fake, COUNT).length;
  bad = true;
  await s.wait(2 * MINUTE);
  assert.equal(published(s.fake, COUNT).length, before, 'no counter, no next bus published');
  assert.equal(published(s.fake, NEXT).length, before);
  assert.match(statusEn(s.fake), /cannot be read/);
});

test('an edit just after a restart never reads before the minimum interval (/data readable or not)', async (t) => {
  const store = createMemoryStore();
  const first = await setup({ store });
  await first.begin();
  await first.app.stop();
  for (const [name, st] of [
    ['readable', store],
    ['unreadable', createMemoryStore(undefined, { status: 'unreadable' })],
  ]) {
    const s = await setup({ store: st, start: START + 10 * SECOND });
    t.after(() => s.app.stop());
    await s.app.start(HOME);
    await s.wait(0);
    await s.wait(10 * SECOND);
    await s.app.start({ ...HOME, stop1_stop: '72' });
    await s.wait(5 * SECOND);
    assert.equal(s.api.calls.length, 0, `${name}: not read at once`);
    await s.wait(30 * SECOND);
    assert.ok(s.api.count('arrivals') >= 1, `${name}: read after the minimum`);
  }
});

test('a token too short for the round: still one login per round', async (t) => {
  const config = { ...HOME, stop2_stop: '72', stop3_stop: '73', refresh_seconds: 600 };
  const api = createApi((call, a) => {
    if (call.kind === 'login') {
      a.tokens += 1;
      return loginDoc(a.clock.now(), { token: tokenOf(a.tokens), ttl: 60 });
    }
    return 'timeout';
  });
  const s = await setup({ api, config });
  t.after(() => s.app.stop());
  await s.app.start(config);
  await s.wait(0);
  await s.wait(100 * SECOND);
  assert.equal(api.count('login'), 1, 'the token ended inside the round: no second login');
  assert.ok(api.count('arrivals') >= 2);
});

test('two stops with an error code on the same token: the token is dropped, a login 30 min later', async (t) => {
  const config = { ...HOME, stop2_stop: '72' };
  const api = createApi((call, a) =>
    call.kind === 'arrivals'
      ? json({ code: '81', data: [] }, { date: a.clock.now() })
      : defaultWorld(call, a),
  );
  const s = await setup({ api, config });
  t.after(() => s.app.stop());
  await s.begin(config);
  assert.equal(api.count('login'), 1);
  assert.equal(s.app.token, null);
  await s.wait(HOUR);
  const logins = api.count('login');
  assert.ok(logins >= 2 && logins <= 3, `a login about every 30 min at most (${logins})`);
  // One stop alone: nothing to tell its error from a wrong number, the token stays.
  const one = await setup({ api: createApi(api.world) });
  t.after(() => one.app.stop());
  await one.begin();
  assert.ok(one.app.token);
});

test('stop(): the state of the round cut short is saved (a pause set during the round)', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.store.data.pause, null);
  s.app.startPause({ kind: 'rate', status: 429 });
  await s.app.stop();
  assert.equal(s.store.data.pause.kind, 'rate');
});

test('stop() hands back within 2 s when /data does not answer', async () => {
  const s = await setup();
  await s.begin();
  let release;
  s.store.hold = new Promise((resolve) => (release = resolve));
  let done = false;
  const stopping = s.app.stop().then(() => (done = true));
  await s.wait(2100);
  assert.equal(done, true);
  release();
  await stopping;
});

test('call(): nothing leaves during a pause; one request in flight at a time', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  const spec = {
    url: `${s.app.base}/v2/transport/busemtmad/stops/62/arrives/`,
    method: 'POST',
    headers: {},
    body: '{}',
  };
  s.app.startPause({ kind: 'rate', status: 429 });
  const sent = s.api.calls.length;
  const out = await s.app.call(spec, s.app.gen);
  assert.equal(out.kind, 'paused');
  assert.equal(s.api.calls.length, sent);
  s.app.clearPause();
  s.api.world = (call, a) =>
    new Promise((resolve) => a.clock.timers.setTimeout(() => resolve(defaultWorld(call, a)), 5000));
  const both = Promise.all([s.app.call(spec, s.app.gen), s.app.call(spec, s.app.gen)]);
  for (let i = 0; i < 14; i += 1) await s.wait(SECOND);
  await both;
  assert.equal(s.api.calls.length, sent + 2);
  assert.equal(s.api.peak, 1);
});

test('isRefused(): in the process, the exact pair decides, whatever the prints of /data say', async (t) => {
  const s = await setup();
  t.after(() => s.app.stop());
  await s.begin();
  const app = s.app;
  app.persisted.refused = { a: app.credPrint('a'), b: app.credPrint('b') };
  app.acceptedCred = null;
  app.refusedCred = 'another pair';
  assert.equal(app.isRefused(), false);
  app.refusedCred = null;
  assert.equal(app.isRefused(), true, 'after a restart the two prints decide');
});
