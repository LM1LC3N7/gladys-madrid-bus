// -----------------------------------------------------------------------------
// The pure parts: configuration, reading of the answers, the bounded
// request, Madrid time, the /data file (errors injected, no chmod), and the
// prints of refused credentials (a new pair is always tried).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeConfig, readLines } from '../src/config.js';
import { readArrivals, readHttpDate, readLogin, readRetryAfter, request } from '../src/api.js';
import { MAX_STATE_BYTES, createFileStore, createMemoryStore } from '../src/store.js';
import { madridDay, madridToUtc, nextMadridMidnight, readMadridTime } from '../src/time.js';
import { BusApp } from '../src/app.js';
import {
  CLIENT_ID,
  HOME,
  PASS_KEY,
  SECOND,
  arrival,
  arrivalsDoc,
  createApi,
  defaultWorld,
  json,
  loginDoc,
  setup,
} from './helpers/setup.js';
import { testClock } from './kit/clock.mjs';

const NOW = Date.parse('2026-12-04T20:46:49Z');

test('configuration: strict numbers, stops, lines; credentials only as a pair, never echoed', () => {
  const ok = normalizeConfig({ ...HOME, stop2_stop: '0072', stop2_lines: '27; n26,27' });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.credentials, { clientId: CLIENT_ID, passKey: PASS_KEY });
  assert.deepEqual(
    ok.watches.map((w) => [w.slot, w.id, w.lines]),
    [
      [1, '62', []],
      [2, '72', ['27', 'N26']],
    ],
  );
  const bad = normalizeConfig({
    client_id: CLIENT_ID,
    stop1_stop: '0',
    stop2_stop: '12a',
    stop3_stop: '62',
    stop3_lines: '27, 4-5',
    refresh_seconds: '',
    daily_budget: '1e4',
  });
  assert.equal(bad.credentials, null, 'a client id without passKey is no credential');
  assert.equal(bad.refreshSeconds, 60, 'blank is the default, never 0');
  assert.equal(bad.dailyBudget, 10000);
  assert.deepEqual(
    bad.errors.map((e) => `${e.field}:${e.code}`),
    [
      'daily_budget:budget',
      'pass_key:pass_key_missing',
      'stop1_stop:stop_invalid',
      'stop2_stop:stop_invalid',
      'stop3_lines:lines_invalid',
    ],
  );
  assert.equal(normalizeConfig({ pass_key: PASS_KEY }).errors[0].code, 'client_id_missing');
  const crlf = normalizeConfig({
    client_id: `${CLIENT_ID}\r\nX-Evil: 1`,
    pass_key: `a\nb${PASS_KEY}`,
  });
  assert.equal(crlf.credentials, null, 'no CR/LF ever reaches a header');
  for (const passKey of [`${PASS_KEY}\r\nX: 1`, `${PASS_KEY} x`, `${PASS_KEY}\u00e9`]) {
    const one = normalizeConfig({ client_id: CLIENT_ID, pass_key: passKey });
    assert.equal(one.credentials, null);
    assert.deepEqual(one.errors[0], { field: 'pass_key', code: 'pass_key_invalid' });
  }
  assert.ok(!JSON.stringify(crlf.errors).includes(CLIENT_ID));
  assert.ok(!JSON.stringify(crlf.errors).includes(PASS_KEY));
  assert.equal(readLines('1,2,3,4,5,6,7,8,9').error, 'lines_too_many');
  assert.equal(normalizeConfig({ refresh_seconds: '29' }).errors[0].code, 'refresh');
  assert.equal(normalizeConfig({ refresh_seconds: 30.5 }).errors[0].code, 'refresh');
});

test('login: 84 is the refusal (any status); 401/403/5xx/429/other codes never are', () => {
  const answer = (status, body) => ({ status, json: body });
  assert.equal(readLogin(answer(405, { code: '84' })).kind, 'refused');
  assert.equal(readLogin(answer(200, { code: '84' })).kind, 'refused');
  assert.equal(readLogin(answer(401, { code: '99' })).kind, 'http');
  assert.equal(readLogin(answer(403, null)).kind, 'http');
  assert.equal(readLogin(answer(429, null)).kind, 'rate');
  assert.equal(readLogin(answer(502, null)).kind, 'server');
  assert.equal(readLogin(answer(200, { code: '99', data: [] })).kind, 'api_error');
  assert.equal(readLogin(answer(200, null)).kind, 'format');
  const good = readLogin(answer(200, loginDoc(NOW, { ttl: 984 })));
  assert.equal(good.ok, true);
  assert.equal(good.ttl, 984);
  assert.deepEqual(good.counter, { current: 5, daily: 250000 });
  for (const ttl of [0, 59, 8 * 86400, '12a', null]) {
    assert.equal(readLogin(answer(200, loginDoc(NOW, { ttl }))).kind, 'format', String(ttl));
  }
  assert.equal(readLogin(answer(200, loginDoc(NOW, { token: 'a b' }))).kind, 'format');
});

test('arrivals: token, codes, the stop asked only, far, unreadable, bounded', () => {
  const ok = (body, status = 200) => readArrivals({ status, json: body }, '62');
  assert.equal(ok({ code: '80' }, 401).kind, 'token');
  assert.equal(ok({ code: '80' }).kind, 'token');
  assert.equal(ok({ code: '99' }, 403).kind, 'http');
  assert.equal(ok(null, 429).kind, 'rate');
  assert.equal(ok({ code: '90', datetime: '2026-12-04T21:46:49' }).kind, 'api_error');
  assert.equal(ok({ code: '00', datetime: '2026-12-04T21:46:49Z', data: [] }).kind, 'no_date');
  const read = ok(
    arrivalsDoc(NOW, [
      arrival(70),
      arrival(999999),
      arrival(4 * 3600),
      arrival(30, { stop: '63' }),
      arrival('soon', { stop: '63' }),
    ]),
  );
  assert.equal(read.ok, true);
  assert.equal(read.at, NOW);
  assert.equal(read.stopSeen, true);
  assert.deepEqual(
    read.arrivals.map((a) => [a.seconds, a.far]),
    [
      [70, false],
      [null, true],
      [null, true],
    ],
  );
  assert.equal(ok(arrivalsDoc(NOW, [arrival(-5)])).kind, 'unreadable');
  // One unreadable item among readable ones: a bus of this stop may be lost, nothing is read.
  for (const bad of [
    arrival('soon'),
    arrival(null),
    arrival(1.5),
    arrival(30, { line: '' }),
    null,
  ]) {
    assert.equal(ok(arrivalsDoc(NOW, [arrival(300), bad, arrival(600)])).kind, 'unreadable');
  }
  assert.equal(ok(arrivalsDoc(NOW, [arrival(300), arrival(30, { stop: 'x' })])).kind, 'unreadable');
  assert.equal(ok(arrivalsDoc(NOW, [arrival('12a')])).kind, 'unreadable');
  assert.equal(ok(arrivalsDoc(NOW, new Array(301).fill(arrival(5)))).kind, 'format');
  assert.equal(ok(arrivalsDoc(NOW, [], { name: null })).stopSeen, false);
});

test('request: a body too large is cut before it is read in full; a silent server times out', async () => {
  let pulled = 0;
  const big = () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(64 * 1024));
          if (pulled > 100) controller.close();
        },
      }),
      { headers: { 'content-type': 'application/json' } },
    );
  const r = await request('https://x.invalid/', { fetchImpl: async () => big() });
  assert.equal(r.kind, 'too_big');
  assert.ok(pulled < 20, `${pulled} chunks read`);
  const declared = await request('https://x.invalid/', {
    fetchImpl: async () =>
      new Response('{}', {
        headers: { 'content-length': '9999999', 'content-type': 'application/json' },
      }),
  });
  assert.equal(declared.kind, 'too_big');
  const clock = testClock();
  const pending = request('https://x.invalid/', {
    timers: clock.timers,
    fetchImpl: (url, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      ),
  });
  await clock.advance(15 * SECOND);
  assert.equal((await pending).kind, 'timeout');
  const network = await request('https://x.invalid/', {
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
  });
  assert.equal(network.kind, 'network');
  const text = await request('https://x.invalid/', {
    fetchImpl: async () =>
      json('<html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  });
  assert.equal(text.json, null);
  assert.equal(readHttpDate('Fri, 04 Dec 2026 20:46:49 GMT'), NOW);
  assert.equal(readHttpDate('yesterday'), null);
  assert.equal(readRetryAfter('120', null), 120 * SECOND);
  assert.equal(readRetryAfter('99999999', null), 6 * 3600 * SECOND, 'bounded to 6 h');
  assert.equal(readRetryAfter('Fri, 04 Dec 2026 20:47:49 GMT', NOW), 60 * SECOND);
});

test('Madrid time: CET, CEST, the skipped and the repeated hour, midnight', () => {
  assert.equal(readMadridTime('2026-12-04T21:46:49.434851'), NOW + 434);
  assert.equal(readMadridTime('2026-07-01T12:00:00'), Date.parse('2026-07-01T10:00:00Z'));
  // 2026-03-29 02:30 does not exist: read with the offset before the change (CET).
  assert.equal(madridToUtc(2026, 3, 29, 2, 30), Date.parse('2026-03-29T01:30:00Z'));
  // 2026-10-25 02:30 happens twice: the first (CEST).
  assert.equal(madridToUtc(2026, 10, 25, 2, 30), Date.parse('2026-10-25T00:30:00Z'));
  assert.equal(readMadridTime('2026-02-30T10:00:00'), null);
  assert.equal(readMadridTime('2026-12-04T21:46:49+01:00'), null);
  // 23:30 UTC on Dec 4 is already Dec 5 in Madrid.
  assert.equal(madridDay(Date.parse('2026-12-04T23:30:00Z')), '2026-12-05');
  assert.equal(nextMadridMidnight(NOW), Date.parse('2026-12-04T23:00:00Z'));
  assert.equal(
    nextMadridMidnight(Date.parse('2026-03-28T12:00:00Z')),
    Date.parse('2026-03-28T23:00:00Z'),
  );
  assert.equal(
    nextMadridMidnight(Date.parse('2026-03-29T12:00:00Z')),
    Date.parse('2026-03-29T22:00:00Z'),
  );
});

test('FileStore.load: absent, EACCES, EIO, EISDIR, truncated JSON, too large are not empty', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'madrid-bus-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.json');
  assert.equal(createFileStore(file).load().status, 'absent');
  const failing = (code) => ({
    statSync: () => {
      throw Object.assign(new Error(code), { code });
    },
  });
  for (const code of ['EACCES', 'EIO', 'EPERM']) {
    assert.equal(createFileStore(file, failing(code)).load().status, 'unreadable', code);
  }
  const readFails = (code) => ({
    statSync: () => ({ isFile: () => true, size: 10 }),
    readFileSync: () => {
      throw Object.assign(new Error(code), { code });
    },
  });
  assert.equal(createFileStore(file, readFails('EIO')).load().status, 'unreadable');
  assert.equal(createFileStore(dir).load().status, 'unreadable', 'EISDIR');
  await writeFile(file, '{"salt":"ab');
  assert.equal(createFileStore(file).load().status, 'unreadable', 'truncated');
  await writeFile(file, JSON.stringify({ pad: 'x'.repeat(MAX_STATE_BYTES) }));
  assert.equal(createFileStore(file).load().status, 'unreadable', 'too large');
  await writeFile(file, '[]');
  assert.equal(createFileStore(file).load().status, 'unreadable');
  const store = createFileStore(file);
  await store.save({ salt: 'a'.repeat(32) });
  assert.deepEqual(store.load(), { status: 'ok', data: { salt: 'a'.repeat(32) } });
});

test('an unreadable /data never resets the count of the day without the memory one', async (t) => {
  const store = createMemoryStore(undefined, { status: 'unreadable' });
  const s = await setup({ store });
  t.after(() => s.app.stop());
  await s.app.start(HOME);
  await s.wait(40 * SECOND);
  const counted = s.app.persisted.quota.count;
  assert.ok(counted >= 2);
  // The file comes back with a smaller count of the same credentials.
  const salt = 'c'.repeat(32);
  const probe = new BusApp({ gladys: s.gladys, store: createMemoryStore() });
  probe.persisted.salt = salt;
  probe.config = normalizeConfig(HOME);
  store.data = {
    salt,
    quota: { day: '2026-12-04', count: 1, cred: probe.credPrint('a') },
  };
  store.status = undefined;
  await s.wait(11 * SECOND);
  assert.equal(store.data.salt, salt);
  assert.ok(store.data.quota.count >= counted);
});

/** Credentials whose two prints, under `salt`, equal those of `base` (bounded search). */
function colliding(salt, base, both) {
  const app = new BusApp({ gladys: {}, store: createMemoryStore() });
  app.persisted.salt = salt;
  const cred = (k) => `${CLIENT_ID}\u0000${k}`;
  const a = app.credPrint('a', cred(base));
  const b = app.credPrint('b', cred(base));
  for (let i = 0; i < 3_000_000; i += 1) {
    const key = `${base}${i}`;
    if (app.credPrint('a', cred(key)) !== a) continue;
    if ((app.credPrint('b', cred(key)) === b) === both) return key;
  }
  assert.fail('no collision found within the bound');
}

test('new credentials are always tried in the process, even when both prints coincide', async (t) => {
  const salt = 'd'.repeat(32);
  const other = colliding(salt, PASS_KEY, true);
  const api = createApi((call, a) =>
    call.kind === 'login' && call.headers.get('passkey') === PASS_KEY
      ? json({ code: '84', data: [] }, { status: 405, date: a.clock.now() })
      : defaultWorld(call, a),
  );
  const store = createMemoryStore({ salt });
  const s = await setup({ api, store });
  t.after(() => s.app.stop());
  await s.begin();
  assert.deepEqual(store.data.refused, {
    a: s.app.credPrint('a'),
    b: s.app.credPrint('b'),
  });
  await s.app.start({ ...HOME, pass_key: other });
  await s.wait(2 * 60 * SECOND);
  assert.equal(api.count('login'), 2, 'the coinciding pair is tried');
  assert.ok(api.count('arrivals') >= 1);
});

test('after a restart, a pair is tried unless both 8-bit prints coincide (1 in 65,536)', async (t) => {
  const salt = 'e'.repeat(32);
  const oneOnly = colliding(salt, PASS_KEY, false);
  const refuser = new BusApp({ gladys: {}, store: createMemoryStore() });
  refuser.persisted.salt = salt;
  const cred = `${CLIENT_ID}\u0000${PASS_KEY}`;
  const refused = { a: refuser.credPrint('a', cred), b: refuser.credPrint('b', cred) };
  const store = createMemoryStore({ salt, refused });
  const s = await setup({ store, config: { ...HOME, pass_key: oneOnly } });
  t.after(() => s.app.stop());
  await s.begin();
  assert.equal(s.api.count('login'), 1, 'print a alone coincides: tried');
  const store2 = createMemoryStore({ salt, refused });
  const s2 = await setup({ store: store2 });
  t.after(() => s2.app.stop());
  await s2.begin();
  assert.equal(s2.api.calls.length, 0, 'the same pair: still refused');
});
