// -----------------------------------------------------------------------------
// The app on the REAL moving clock (performance.now, Date.now, setTimeout)
// sped up 20 times, against a real local HTTP server playing MobilityLabs:
// the rounds really start at the interval (measured on the method that
// decides), two requests are 1 s apart, one login for all, the timers stay
// bounded. Cleanup in `t.after`: a failing test never leaves a process running.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { BusApp } from '../src/app.js';
import { REQUEST_GAP } from '../src/constants.js';
import { createMemoryStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';
import { HOME, arrival, arrivalsDoc, loginDoc, tokenOf } from './helpers/setup.js';

const SPEED = 20;
const REFRESH = 30;

test('real clock x20: one round per interval, requests 1 s apart, bounded timers', async (t) => {
  const clock = realClock({ speed: SPEED });
  const requests = [];
  const sent = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      requests.push({ url: req.url, method: req.method, headers: req.headers, body });
      // The app's clock runs 20 times faster: its answers are dated by it.
      const now = clock.now();
      const doc = req.url.includes('/login/')
        ? loginDoc(now, { token: tokenOf(1) })
        : arrivalsDoc(now, [arrival(300)]);
      res.writeHead(200, {
        'content-type': 'application/json',
        date: new Date(now).toUTCString(),
      });
      res.end(JSON.stringify(doc));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const config = { ...HOME, stop2_stop: '72', refresh_seconds: REFRESH };
  const gladys = createFakeGladys({ selector: 'madrid-bus', config });
  await gladys.connect();
  const quiet = () => {};
  const app = new BusApp({
    gladys,
    logger: { info: quiet, warn: quiet, error: quiet, debug: quiet },
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
    store: createMemoryStore(),
    urls: { base },
    fetchImpl: (url, init) => {
      sent.push(clock.monotonic());
      return fetch(url, {
        ...init,
        signal: AbortSignal.any([init.signal, AbortSignal.timeout(5000)]),
      });
    },
  });
  const spy = spyOn(app, 'round', clock);
  t.after(async () => {
    await app.stop();
    clock.close();
    spy.restore();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  await app.start(config);
  const gaps = await measurePeriod(spy, { count: 3, period: REFRESH * 1000 });
  assert.equal(gaps.length, 2);
  // Round 1: login and two stops; round 2: two stops; round 3 starts then.
  assert.ok(requests.length >= 5, `${requests.length} requests`);
  assert.equal(requests.filter((r) => r.url.includes('/login/')).length, 1);
  for (let i = 1; i < sent.length; i += 1) {
    const gap = sent[i] - sent[i - 1];
    assert.ok(gap >= 0.9 * REQUEST_GAP, `gap ${Math.round(gap)} ms`);
  }
  assert.match(requests[0].headers['user-agent'], /^gladys-madrid-bus\//);
  assert.equal(requests[1].method, 'POST');
  assert.equal(requests[1].headers.accesstoken, tokenOf(1));
  assert.ok(clock.timersSet < 80, `${clock.timersSet} timers`);
  assert.equal(
    gladys.fake.connectionStatus.connected,
    true,
    gladys.fake.connectionStatus.message?.en,
  );
});
