// -----------------------------------------------------------------------------
// The integration: reads the next buses at each watched stop of Madrid
// through the MobilityLabs API, publishes what each stop sees, and tells in
// the status exactly where each stands.
//
// Credentials and token:
//   - the "protected" login of MobilityLabs: the X-ClientId and passKey of an
//     application registered by the user (the portal e-mail and password are
//     never asked); the access token it gives lives in memory only, renewed
//     30 s before the lifetime MobilityLabs gave it (extended by each call);
//   - a token the arrivals refuse (401 / code 80) is renewed once in the
//     round; refused again on a token of this round: a pause, never a loop;
//   - refused credentials (login code 84) are never sent again until they
//     change or the button's retry succeeds: two salted 8-bit prints in
//     /data (never the credentials), and the exact pair in memory, so that
//     new credentials are always tried within the process.
//
// Pace and courtesy toward MobilityLabs:
//   - one request at a time, 1 s at least between the starts of two; one
//     request per stop and round, one login at most per round;
//   - a daily budget (10,000 requests by default; MobilityLabs grants 250,000
//     to a registered application): the requests of the day are counted per
//     Madrid date and the count reaches /data before each request, so a
//     restart keeps it; the interval is stretched when the planned rounds
//     would not fit 90 % of the budget; the daily counter MobilityLabs gives
//     at login (`apiCounter`) reached pauses until the next Madrid day;
//   - the period is measured from the start of a round, never shorter than
//     the interval: neither a restart (the time of the last attempt is in
//     /data, written before the round), nor a reconnection, a saved but
//     unchanged configuration, Discovery or the button reads sooner;
//   - a 429, a 5xx or an unexpected answer pauses every request (bounded,
//     doubled, `Retry-After` kept, kept in /data).
//
// Never a value without proof: an arrival is counted against the time of the
// answer that carries it; a failed or unreadable read publishes nothing
// (never 0), and the status says since when.
//
// Clocks: the decisions (gap, pause, period, token) use the monotonic clock,
// read once per decision; the wall clock serves /data (restart), the Madrid
// date of the daily quota and the times shown.
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import {
  API_BASE,
  BUDGET_MAX,
  BUDGET_SHARE,
  CLOCK_SKEW,
  CONFIG_RETRY_FIRST,
  CONFIG_RETRY_MAX,
  DAY,
  FEATURES,
  LOGIN_PATH,
  MINUTE,
  PAUSE_429_FIRST,
  PAUSE_5XX_FIRST,
  PAUSE_MAX,
  PAUSE_MIN,
  QUOTA_PAUSE_MIN,
  QUOTA_RESET_MARGIN,
  REFRESH_MIN,
  REQUEST_GAP,
  SECOND,
  STAMP_SKEW,
  STOP_RETRY,
  TOKEN_MARGIN,
  arrivalsPath,
} from './constants.js';
import { normalizeConfig, watchKey } from './config.js';
import { arrivalsBody, readArrivals, readLogin, request } from './api.js';
import { buildDevices, isWatchDevice, watchIds } from './devices.js';
import { M, configErrors, failure, formatTime, watchLabel } from './i18n.js';
import { createFileStore } from './store.js';
import { madridDay, nextMadridMidnight } from './time.js';
import { countWithin, departureText, departures, horizon, summary } from './stop.js';

const SAVE_BOUND = 2 * SECOND;
/** An unreadable /data is read again this often. */
const RELOAD_DELAY = 10 * SECOND;
const GLADYS_BOUND = 10 * SECOND;
const STATUS_MAX = 1500;
const LANGS = ['en', 'fr'];
/** A persisted pause longer than this is not believed (a quota pause lasts a day at most). */
const PAUSE_BELIEVED = DAY + 2 * PAUSE_MAX;
const PAUSE_KINDS = ['rate', 'server', 'http', 'api_error', 'format', 'token', 'quota'];
/** The button retries a refused login this long after the previous login at least. */
const PROBE_GAP = REFRESH_MIN * SECOND;

const isTime = (value) => Number.isFinite(value) && value > 0;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const PRINT = /^[0-9a-f]{2}$/;

export class BusApp {
  constructor({
    gladys,
    logger = console,
    now = () => Date.now(),
    monotonic = () => performance.now(),
    timers = globalThis,
    store = createFileStore(),
    fetchImpl = (...args) => fetch(...args),
    urls = {},
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.store = store;
    this.fetchImpl = fetchImpl;
    this.base = urls.base ?? API_BASE;

    /** Bumped by every start and stop: an older round goes quiet. */
    this.gen = 0;
    /** Bumped by every connection and disconnection (config retry loop). */
    this.connGen = 0;
    this.config = null;
    this.interval = null;
    this.cycleTimer = null;
    this.reloadTimer = null;
    this.sleeps = new Set();
    this.pendingStart = undefined;
    this.starting = null;
    this.closed = false;

    this.lastRequestMono = -Infinity;
    this.inflight = null;
    this.inflightAbort = null;
    /** The monotonic end of the pause, or null. */
    this.pauseUntilMono = null;

    /** The access token: `{ value, ttl, expiresMono, round }`, memory only. */
    this.token = null;
    /** The round counter (a token of this round is never renewed again in it). */
    this.roundSeq = 0;
    /** Why the login of this round failed (one login per round at most). */
    this.loginFailure = null;
    this.loginRound = null;
    this.lastLoginMono = null;
    /** The exact credentials refused / accepted in this process (memory only). */
    this.refusedCred = null;
    this.acceptedCred = null;
    this.lastCred = undefined;
    /** The button's retry of refused credentials is under way. */
    this.probing = false;
    /** The daily counter MobilityLabs gave at the last login. */
    this.counter = null;

    this.nextDueMono = null;
    this.lastStatus = null;
    this.lastFingerprints = null;
    this.publishedNames = null;
    /** Whether a round (or the button's retry) runs. */
    this.inRound = false;

    /** Per watch: `{ fingerprint, name }`, the stop name the API gave. */
    this.learnt = new Map();
    /** Per watch: `{ fingerprint, mono }`, a stop the API answered with an error. */
    this.stopErrors = new Map();
    /** Per watch: `{ fingerprint, ... }`, what the status tells. */
    this.results = new Map();

    this.loaded = false;
    this.storeStatus = 'absent';
    this.persisted = this.emptyState();

    /** The start of the process, and the last round started in it. */
    this.startMono = this.monotonic();
    this.lastAttemptMono = null;
    /** Whether /data tells the last attempt (null: not known yet). */
    this.dataTells = null;
    /** A save to /data failed (the status says so); a slow one is only late. */
    this.saveFailed = false;
    /** Whether the last `persist()` failed, not only came late. */
    this.lastSaveFailed = false;
  }

  emptyState() {
    return {
      salt: randomBytes(16).toString('hex'),
      lastAttemptAt: null,
      quota: null,
      refused: null,
      pause: null,
      confirmed: {},
    };
  }

  // --- Lifecycle -------------------------------------------------------------

  /**
   * A connection to Gladys: read the configuration, then start. A failing
   * `getConfig()` is retried forever, spaced out (5 s doubled up to 5 min),
   * with the status saying so.
   */
  async connected() {
    const conn = ++this.connGen;
    this.closed = false;
    // A new connection: Gladys gets the status again, even unchanged.
    this.lastStatus = null;
    let delay = CONFIG_RETRY_FIRST;
    for (;;) {
      let raw;
      try {
        raw = await this.bounded(() => this.gladys.getConfig());
      } catch (err) {
        if (conn !== this.connGen) return;
        this.logger.warn(
          `Configuration not read (${err?.name ?? 'Error'}); retry in ${delay / SECOND} s`,
        );
        await this.setStatus(
          false,
          M.configRetry({ seconds: Math.round(delay / SECOND) }),
          this.gen,
        );
        await this.sleep(delay);
        if (conn !== this.connGen) return;
        delay = Math.min(delay * 2, CONFIG_RETRY_MAX);
        continue;
      }
      if (conn !== this.connGen) return;
      await this.start(raw);
      return;
    }
  }

  async disconnected() {
    this.connGen += 1;
    await this.stop();
  }

  /**
   * Apply a configuration. Configurations saved in a row apply one after the
   * other, the last one winning.
   */
  start(raw) {
    this.closed = false;
    this.pendingStart = { raw };
    if (!this.starting) {
      this.starting = (async () => {
        try {
          while (this.pendingStart) {
            const { raw: next } = this.pendingStart;
            this.pendingStart = undefined;
            await this.applyConfig(next);
          }
        } finally {
          this.starting = null;
        }
      })();
    }
    return this.starting;
  }

  /** Stops every timer at once; the save of /data is bounded (2 s). */
  async stop() {
    this.gen += 1;
    this.closed = true;
    this.pendingStart = undefined;
    this.cancelTimers();
    // The request in flight is cut: nothing of this process runs after the stop.
    this.inflightAbort?.abort();
    await this.persist();
  }

  /** Waits for the start in progress and the request in flight (tests). */
  async idle() {
    while (this.starting || this.inflight) {
      await this.starting;
      await this.inflight;
    }
  }

  cancelTimers() {
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = null;
    if (this.reloadTimer) this.timers.clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
    for (const sleep of this.sleeps) {
      this.timers.clearTimeout(sleep.timer);
      sleep.resolve();
    }
    this.sleeps.clear();
  }

  /** A wait on the injected timers, released at once by a stop. */
  sleep(ms) {
    return new Promise((resolve) => {
      const entry = { resolve };
      entry.timer = this.timers.setTimeout(
        () => {
          this.sleeps.delete(entry);
          resolve();
        },
        Math.max(0, ms),
      );
      this.sleeps.add(entry);
    });
  }

  /**
   * The interval of the rounds, in ms: the one configured, stretched when the
   * planned requests would not fit 90 % of the daily budget.
   */
  plannedInterval(config) {
    const perRound = config.watches.length;
    if (perRound === 0 || !config.credentials) return config.refreshSeconds * SECOND;
    const needed = Math.ceil((86400 * perRound) / (config.dailyBudget * BUDGET_SHARE));
    return Math.max(config.refreshSeconds, needed) * SECOND;
  }

  /** The credentials as one string (memory only), or null. */
  credString(config = this.config) {
    const c = config?.credentials;
    return c ? `${c.clientId}\u0000${c.passKey}` : null;
  }

  async applyConfig(raw) {
    this.gen += 1;
    const gen = this.gen;
    this.cancelTimers();
    const config = normalizeConfig(raw);
    this.config = config;
    this.interval = this.plannedInterval(config);
    this.load();
    this.scheduleReload(gen);
    for (const error of config.errors) {
      this.logger.warn(`Configuration: field ${error.field} refused (${error.code})`);
    }
    // Other credentials: a refusal of the old ones never holds the new ones,
    // and the token of the old ones is dropped. A 429 or server pause stays.
    const cred = this.credString(config);
    if (this.lastCred !== undefined && this.lastCred !== cred) {
      this.refusedCred = null;
      this.persisted.refused = null;
      this.token = null;
      this.counter = null;
      if (this.persisted.pause?.kind === 'quota') {
        this.persisted.pause = null;
        this.pauseUntilMono = null;
      }
    }
    this.lastCred = cred;
    await this.publishDevices();
    if (gen !== this.gen) return;
    if (config.watches.length === 0) {
      const errors = configErrors(config.errors);
      await this.setStatus(
        false,
        { en: `${M.noWatch.en} ${errors.en}`.trim(), fr: `${M.noWatch.fr} ${errors.fr}`.trim() },
        gen,
      );
      return;
    }
    // Forget what the changed stops saw; keep what the others saw.
    const fingerprints = new Map(
      config.watches.map((watch) => [watchKey(watch), this.fingerprint(watch)]),
    );
    for (const map of [this.results, this.learnt, this.stopErrors]) {
      for (const [key, entry] of [...map]) {
        if (entry.fingerprint !== fingerprints.get(key)) map.delete(key);
      }
    }
    if (this.dataTells === null) await this.checkData();
    if (gen !== this.gen) return;
    const changed =
      this.lastFingerprints !== null &&
      JSON.stringify([...fingerprints]) !== JSON.stringify([...this.lastFingerprints]);
    this.lastFingerprints = fingerprints;

    // When is the first round due? One clock read for the decision.
    const wall = this.now();
    const mono = this.monotonic();
    let wait = 0;
    const last = this.persisted.lastAttemptAt;
    if (!changed) {
      if (this.lastAttemptMono !== null) {
        // A round already ran in this process: its monotonic time decides.
        wait = Math.max(0, this.lastAttemptMono + this.interval - mono);
      } else if (!this.dataTells) {
        // /data cannot tell the last attempt: a restart never reads at once.
        wait = Math.max(0, this.startMono + REFRESH_MIN * SECOND - mono);
      } else if (isTime(last)) {
        wait = Math.max(0, last + this.interval - wall);
      }
    } else if (this.lastAttemptMono !== null) {
      // Another stop: read soon, but never two rounds closer than the minimum.
      wait = Math.max(0, this.lastAttemptMono + REFRESH_MIN * SECOND - mono);
    } else if (this.dataTells && isTime(last)) {
      // Edited soon after a restart: the minimum counts from the last attempt of /data.
      wait = Math.max(0, last + REFRESH_MIN * SECOND - wall);
    } else {
      wait = Math.max(0, this.startMono + REFRESH_MIN * SECOND - mono);
    }
    const pause = this.persisted.pause;
    if (
      pause &&
      isTime(pause.until) &&
      pause.until > wall &&
      pause.until - wall <= PAUSE_BELIEVED
    ) {
      const until = mono + (pause.until - wall);
      if (this.pauseUntilMono === null || this.pauseUntilMono < until) this.pauseUntilMono = until;
    }
    this.nextDueMono = mono + wait;
    await this.updateStatus(gen);
    if (gen !== this.gen) return;
    this.scheduleCycle(Math.min(wait, this.interval), gen);
  }

  /**
   * Whether /data tells when the API was last read: readable, with no date in
   * the future, and writable (checked by writing it back before any read).
   */
  async checkData() {
    const last = this.persisted.lastAttemptAt;
    if (this.storeStatus === 'unreadable') this.dataTells = false;
    else if (isTime(last) && last > this.now()) {
      this.logger.warn('The last attempt in /data is in the future: not believed');
      this.dataTells = false;
    } else {
      // Readable is not enough: a /data that cannot be written would keep an
      // old attempt time and let every restart read. A slow save does not
      // tell either (the safe side), but only a failure is said as one.
      this.dataTells = await this.persist();
      if (this.lastSaveFailed) this.saveFailed = true;
    }
  }

  scheduleCycle(delay, gen) {
    if (gen !== this.gen || this.closed) return;
    if (this.cycleTimer) this.timers.clearTimeout(this.cycleTimer);
    this.cycleTimer = this.timers.setTimeout(
      () => {
        this.cycleTimer = null;
        this.runCycle(gen).catch((err) => {
          this.logger.error(`Read failed (${err?.name ?? 'Error'})`);
          // Never left without a next round: armed again at the interval.
          if (gen === this.gen && this.config) {
            this.nextDueMono = this.monotonic() + this.interval;
            this.scheduleCycle(this.interval, gen);
          }
        });
      },
      Math.max(0, delay),
    );
  }

  load() {
    if (this.loaded) return;
    this.loaded = true;
    const { status, persisted } = this.readStore();
    this.storeStatus = status;
    if (status === 'unreadable') {
      this.logger.warn(
        'The state file of /data is unreadable: left untouched, running from memory',
      );
    }
    this.persisted = persisted;
  }

  /** One read of /data, checked field by field: `{ status, persisted }`. */
  readStore() {
    let result;
    try {
      result = this.store.load();
    } catch {
      result = { status: 'unreadable', data: {} };
    }
    const data = result.status === 'unreadable' ? {} : (result.data ?? {});
    const persisted = this.emptyState();
    const object = (value) =>
      value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    if (typeof data.salt === 'string' && /^[0-9a-f]{32}$/.test(data.salt)) {
      persisted.salt = data.salt;
    }
    if (isTime(data.lastAttemptAt)) persisted.lastAttemptAt = data.lastAttemptAt;
    const today = madridDay(this.now());
    const tomorrow = madridDay(this.now() + DAY);
    const q = object(data.quota);
    if (
      typeof q.day === 'string' &&
      DAY_PATTERN.test(q.day) &&
      // A day after tomorrow is not believed (a wrong clock wrote it).
      q.day <= tomorrow &&
      Number.isInteger(q.count) &&
      q.count >= 0 &&
      q.count <= 2 * BUDGET_MAX &&
      typeof q.cred === 'string' &&
      PRINT.test(q.cred)
    ) {
      persisted.quota = q.day < today ? { ...q, day: today, count: 0 } : { ...q };
    }
    const r = object(data.refused);
    if (typeof r.a === 'string' && PRINT.test(r.a) && typeof r.b === 'string' && PRINT.test(r.b)) {
      persisted.refused = { a: r.a, b: r.b };
    }
    const p = object(data.pause);
    if (isTime(p.until)) {
      const level = (n) => (Number.isInteger(n) && n >= 0 && n <= 30 ? n : 0);
      persisted.pause = {
        until: p.until,
        kind: PAUSE_KINDS.includes(p.kind) ? p.kind : 'rate',
        status: Number.isInteger(p.status) && p.status >= 100 && p.status <= 599 ? p.status : null,
        level429: level(p.level429),
        level5xx: level(p.level5xx),
      };
    }
    for (const [key, print] of Object.entries(object(data.confirmed))) {
      if (/^stop[1-4]$/.test(key) && typeof print === 'string' && /^[0-9a-f]{32}$/.test(print)) {
        persisted.confirmed[key] = print;
      }
    }
    return { status: result.status, persisted };
  }

  /**
   * An unreadable /data is read again every 10 s, one read at a time, on its
   * own timer (never on the path of a read or of the button). Once readable,
   * its state and the memory's are merged on the safe side.
   */
  scheduleReload(gen) {
    if (this.storeStatus !== 'unreadable' || this.reloadTimer || gen !== this.gen) return;
    this.reloadTimer = this.timers.setTimeout(() => {
      this.reloadTimer = null;
      if (gen !== this.gen) return;
      const { status, persisted } = this.readStore();
      if (status === 'unreadable') {
        this.scheduleReload(gen);
        return;
      }
      this.adopt(persisted);
      this.storeStatus = status;
      this.logger.info('The state file of /data is readable again: merged');
      this.persist().catch(() => {});
    }, RELOAD_DELAY);
  }

  /**
   * Takes the state read from /data (and its salt), keeping what memory
   * learnt meanwhile: the larger count of the day, the later pause, a refusal
   * seen in memory, a refusal of the file lifted by a success in memory.
   */
  adopt(file) {
    const mem = this.persisted;
    const config = this.config;
    const today = madridDay(this.now());
    const memPrint = this.credPrint('a');
    const memFingerprints = new Map(
      (config?.watches ?? []).map((w) => [watchKey(w), this.fingerprint(w)]),
    );
    this.persisted = file;
    const cred = this.credString();
    const print = this.credPrint('a');
    const count = (q, p) => (q && q.cred === p && q.day === today ? q.count : 0);
    const most = Math.max(count(mem.quota, memPrint), count(file.quota, print));
    if (cred) file.quota = { day: today, count: most, cred: print };
    if (cred && this.refusedCred === cred) {
      file.refused = { a: this.credPrint('a'), b: this.credPrint('b') };
    } else if (cred && this.acceptedCred === cred) {
      // MobilityLabs accepted the current credentials in this process.
      file.refused = null;
    }
    const m = mem.pause;
    if (m && isTime(m.until) && (!file.pause || file.pause.until < m.until)) file.pause = m;
    if (isTime(mem.lastAttemptAt) && !(file.lastAttemptAt >= mem.lastAttemptAt)) {
      file.lastAttemptAt = mem.lastAttemptAt;
    }
    // The maps of memory follow the salt of the file.
    for (const watch of config?.watches ?? []) {
      const key = watchKey(watch);
      const next = this.fingerprint(watch);
      for (const map of [this.results, this.learnt, this.stopErrors]) {
        const entry = map.get(key);
        if (entry && entry.fingerprint === memFingerprints.get(key)) entry.fingerprint = next;
      }
      if (mem.confirmed[key] === memFingerprints.get(key)) file.confirmed[key] = next;
      this.lastFingerprints?.set(key, next);
    }
  }

  /** A salted fingerprint of a stop: never its number in clear in /data. */
  fingerprint(watch) {
    return createHash('sha256')
      .update(JSON.stringify([this.persisted.salt, 'stop', watch.id]))
      .digest('hex')
      .slice(0, 32);
  }

  /**
   * A salted 8-bit print of the credentials, under a label ('a' or 'b'):
   * enough, two of them, to tell "other credentials" after a restart; far
   * too short to find them back (256 values each).
   */
  credPrint(label, cred = this.credString()) {
    if (!cred) return null;
    return createHash('sha256')
      .update(`${this.persisted.salt}\u0000${label}\u0000${cred}`)
      .digest('hex')
      .slice(0, 2);
  }

  /**
   * A call to Gladys, never waited for more than 10 s: a Gladys that does
   * not answer never holds a round. Rejects when late, as a failed call.
   */
  async bounded(fn) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = this.timers.setTimeout(
        () => reject(new Error('Gladys did not answer')),
        GLADYS_BOUND,
      );
    });
    try {
      return await Promise.race([Promise.resolve().then(fn), late]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /**
   * Saves /data without ever waiting more than SAVE_BOUND for it: true once
   * written. `lastSaveFailed` tells a failure from a save that is only late
   * (or not attempted: /data unreadable, left untouched); a late save that
   * fails afterwards is a failure, said when it does.
   */
  async persist() {
    this.lastSaveFailed = false;
    if (!this.loaded || this.storeStatus === 'unreadable') return false;
    let timer;
    const bound = new Promise((resolve) => {
      timer = this.timers.setTimeout(() => resolve('late'), SAVE_BOUND);
    });
    const failed = (err) =>
      this.logger.warn(`Saving /data failed (${err?.code ?? err?.name ?? 'Error'})`);
    try {
      const saving = Promise.resolve().then(() => this.store.save(this.persisted));
      const outcome = await Promise.race([saving.then(() => 'saved'), bound]);
      if (outcome === 'saved') return true;
      this.logger.warn('Saving /data is slow: going on without waiting');
      saving.catch((err) => {
        failed(err);
        this.saveFailed = true;
      });
      return false;
    } catch (err) {
      failed(err);
      this.lastSaveFailed = true;
      return false;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  // --- Discovery, button -----------------------------------------------------

  /** The stop names the API gave so far. */
  names() {
    const names = new Map();
    for (const [key, info] of this.learnt) if (info.name) names.set(key, info.name);
    return names;
  }

  async publishDevices() {
    const config = this.config ?? normalizeConfig(this.gladys.config);
    try {
      const names = this.names();
      this.publishedNames = JSON.stringify([...names]);
      await this.bounded(() =>
        this.gladys.publishDiscoveredDevices(buildDevices(this.gladys, config, names)),
      );
    } catch (err) {
      this.logger.warn(`Discovery not published (${err?.name ?? 'Error'})`);
    }
  }

  /** Discovery: the stops of the configuration, never a read. */
  scan() {
    return this.publishDevices();
  }

  /**
   * The button: what the last read of each stop gave. When MobilityLabs
   * refused the credentials, it sends one login with them (counted in the
   * budget, 30 s at least after the previous login, never during a pause):
   * a success lifts the refusal. It never reads the arrivals.
   */
  async testConnection() {
    const config = this.config;
    if (!config) return M.starting;
    if (!config.credentials || !this.isRefused() || config.watches.length === 0) {
      return this.composeStatus().message;
    }
    if (this.inRound) return M.busy;
    if (this.lastLoginMono !== null && this.monotonic() - this.lastLoginMono < PROBE_GAP) {
      return M.tooSoon;
    }
    const gen = this.gen;
    this.inRound = true;
    this.probing = true;
    this.roundSeq += 1;
    this.loginFailure = null;
    try {
      await this.ensureToken(gen);
    } finally {
      this.probing = false;
      this.inRound = false;
    }
    await this.persist();
    await this.updateStatus(gen);
    return this.composeStatus().message;
  }

  // --- The read round --------------------------------------------------------

  async runCycle(gen) {
    if (gen !== this.gen) return;
    const mono0 = this.monotonic();
    const left = (this.nextDueMono ?? mono0) - mono0;
    if (left > 0) {
      this.scheduleCycle(Math.min(left + 5, this.interval), gen);
      await this.updateStatus(gen);
      return;
    }
    // The button's retry still running: this round comes right after it.
    if (this.inRound) {
      this.scheduleCycle(SECOND, gen);
      return;
    }
    this.inRound = true;
    try {
      await this.round(gen);
    } finally {
      this.inRound = false;
    }
  }

  /** One round: every stop, one request each (and one login when needed). */
  async round(gen) {
    const start = this.monotonic();
    this.lastAttemptMono = start;
    this.nextDueMono = start + this.interval;
    this.roundSeq += 1;
    this.loginFailure = null;
    // The time of the attempt is in /data before the first request.
    this.persisted.lastAttemptAt = this.now();
    // The next round is armed first: neither a slow /data nor a Gladys that
    // does not answer a publication holds it back.
    this.scheduleCycle(this.interval, gen);
    // Only a failure is said: neither a slow save (late, not lost) nor an
    // unreadable /data (left untouched, said on its own).
    await this.persist();
    this.saveFailed = this.lastSaveFailed;
    if (gen !== this.gen) return;
    for (const watch of this.config.watches) {
      await this.readStop(watch, gen);
      if (gen !== this.gen) return;
    }
    await this.persist();
    if (this.lastSaveFailed) this.saveFailed = true;
    if (gen !== this.gen) return;
    if (this.publishedNames !== JSON.stringify([...this.names()])) {
      await this.publishDevices();
      if (gen !== this.gen) return;
    }
    await this.updateStatus(gen);
  }

  /** The pause left, in ms (0 when none). */
  pausedFor(mono = this.monotonic()) {
    return this.pauseUntilMono === null ? 0 : Math.max(0, this.pauseUntilMono - mono);
  }

  /**
   * Whether the current credentials are refused: within the process, the
   * exact pair refused (new credentials are always tried); after a restart,
   * both salted prints of /data must match.
   */
  isRefused() {
    const cred = this.credString();
    if (!cred) return false;
    if (this.refusedCred !== null) return this.refusedCred === cred;
    if (this.acceptedCred === cred) return false;
    const r = this.persisted.refused;
    return !!r && r.a === this.credPrint('a') && r.b === this.credPrint('b');
  }

  /** Today's count, reset on a new Madrid day or other credentials. */
  quotaFor(wall = this.now()) {
    const day = madridDay(wall);
    const print = this.credPrint('a');
    let q = this.persisted.quota;
    // A date before today starts a new day; a later one (the clock went back)
    // keeps counting on it, the safe side.
    if (!q || q.cred !== print || q.day < day) {
      q = { day, count: 0, cred: print };
      this.persisted.quota = q;
    }
    return q;
  }

  /**
   * A request with the credentials or the token: refused when the budget of
   * the day is spent; else counted, and the count saved to /data, before it
   * leaves. `null` when stopped meanwhile.
   */
  async countedCall(spec, gen) {
    const q = this.quotaFor();
    if (q.count >= this.config.dailyBudget) return { status: 0, kind: 'budget' };
    q.count += 1;
    // Not written (the status says so): a restart may count the day from less.
    // A slow save (more than 2 s) is only late: not a failure.
    await this.persist();
    if (this.lastSaveFailed) this.saveFailed = true;
    if (gen !== this.gen) return null;
    return this.call(spec, gen);
  }

  /**
   * One request, when its turn comes: after the one in flight, 1 s after the
   * start of the previous one. `null` when stopped meanwhile. A pause started
   * meanwhile holds it.
   */
  async call(spec, gen) {
    for (;;) {
      if (gen !== this.gen) return null;
      if (this.inflight) {
        await this.inflight;
        continue;
      }
      const wait = this.lastRequestMono + REQUEST_GAP - this.monotonic();
      if (wait > 0) {
        await this.sleep(wait);
        continue;
      }
      break;
    }
    if (this.pausedFor() > 0) return { status: 0, kind: 'paused' };
    const sentMono = this.monotonic();
    this.lastRequestMono = sentMono;
    const abort = new AbortController();
    this.inflightAbort = abort;
    const job = request(spec.url, {
      method: spec.method,
      headers: spec.headers,
      body: spec.body,
      signal: abort.signal,
      fetchImpl: this.fetchImpl,
      timers: this.timers,
    });
    this.inflight = job.then(
      () => {},
      () => {},
    );
    let result;
    try {
      result = await job;
    } finally {
      this.inflight = null;
      if (this.inflightAbort === abort) this.inflightAbort = null;
    }
    return { ...result, sentMono };
  }

  /**
   * A token that is valid now, or why there is none: `{ token }` or
   * `{ kind }`; `null` when stopped meanwhile. One login per round at most.
   */
  async ensureToken(gen) {
    const mono = this.monotonic();
    if (this.token && mono < this.token.expiresMono - TOKEN_MARGIN) return { token: this.token };
    this.token = null;
    if (!this.config.credentials) return { kind: 'no_credentials' };
    if (this.isRefused() && !this.probing) return { kind: 'refused' };
    if (this.pausedFor(mono) > 0) return { kind: 'paused' };
    if (this.loginFailure) return { kind: this.loginFailure };
    // One login per round, even when the token it gave is already too short.
    if (this.loginRound === this.roundSeq) return { kind: 'token' };
    this.loginRound = this.roundSeq;
    const cred = this.credString();
    const { clientId, passKey } = this.config.credentials;
    this.lastLoginMono = mono;
    const answer = await this.countedCall(
      {
        url: `${this.base}${LOGIN_PATH}`,
        method: 'GET',
        headers: { 'X-ClientId': clientId, passKey },
      },
      gen,
    );
    if (answer === null || gen !== this.gen) return null;
    if (answer.status === 0) {
      this.loginFailure = answer.kind;
      this.logger.warn(`Login not done (${answer.kind})`);
      return { kind: answer.kind };
    }
    const read = readLogin(answer);
    if (!read.ok) {
      this.loginFailure = read.kind;
      if (read.kind === 'refused') {
        if (cred === this.credString()) this.markRefused(cred);
      } else {
        this.logger.warn(`Login not done (${read.kind})`);
        this.startPause({ kind: read.kind, status: answer.status, retryAfter: answer.retryAfter });
      }
      return { kind: read.kind, status: answer.status };
    }
    this.accepted(cred);
    this.token = {
      value: read.token,
      ttl: read.ttl,
      expiresMono: answer.sentMono + read.ttl * SECOND,
      round: this.roundSeq,
    };
    this.counter = read.counter ? { ...read.counter, at: this.now() } : null;
    // The levels of the pauses are NOT reset by a login: only a successful
    // read of arrivals does (a token the arrivals always refuse would
    // otherwise log in again at every second round).
    if (read.counter && read.counter.current >= read.counter.daily) {
      this.logger.warn('MobilityLabs says the daily limit of the application is reached');
      this.startPause({ kind: 'quota' });
      return { kind: 'quota' };
    }
    return { token: this.token };
  }

  markRefused(cred) {
    this.refusedCred = cred;
    this.acceptedCred = null;
    this.token = null;
    this.persisted.refused = { a: this.credPrint('a', cred), b: this.credPrint('b', cred) };
    this.logger.warn('MobilityLabs refused the credentials: not sent again until they change');
  }

  accepted(cred) {
    if (this.refusedCred !== null || this.persisted.refused) {
      this.logger.info('The credentials were accepted again');
    }
    this.acceptedCred = cred;
    this.refusedCred = null;
    this.persisted.refused = null;
  }

  clearPause() {
    this.pauseUntilMono = null;
    this.persisted.pause = null;
  }

  /** Whether the `Date` of an answer is believable: `{ at }` or `{ kind }`. */
  freshness(answer) {
    const at = answer.serverDate;
    if (at === null || at === undefined) return { kind: 'no_date' };
    const skew = at - this.now();
    if (Math.abs(skew) > CLOCK_SKEW) {
      this.logger.warn('The Date of the answer differs from the local clock: not used');
      return { kind: 'clock', detail: Math.round(skew / MINUTE) };
    }
    return { at };
  }

  /** Whether the stop got an error code less than 30 min ago. */
  hasStopError(watch, mono) {
    const entry = this.stopErrors.get(watchKey(watch));
    return !!entry && mono - entry.mono < STOP_RETRY;
  }

  confirm(watch) {
    this.persisted.confirmed[watchKey(watch)] = this.fingerprint(watch);
  }

  isConfirmed(watch) {
    return this.persisted.confirmed[watchKey(watch)] === this.fingerprint(watch);
  }

  /** The arrivals of one stop: one request (and a token renewed once at most). */
  async readStop(watch, gen) {
    const key = watchKey(watch);
    if (this.hasStopError(watch, this.monotonic())) {
      this.recordFailure(watch, { kind: 'stop_error' });
      return;
    }
    // Paused: nothing counted, nothing sent.
    if (this.pausedFor() > 0) {
      this.recordFailure(watch, { kind: 'paused' });
      return;
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const got = await this.ensureToken(gen);
      if (got === null || gen !== this.gen) return;
      if (got.kind) {
        this.recordFailure(watch, got);
        return;
      }
      const token = got.token;
      const answer = await this.countedCall(
        {
          url: `${this.base}${arrivalsPath(watch.id)}`,
          method: 'POST',
          headers: { accessToken: token.value, 'Content-Type': 'application/json' },
          body: arrivalsBody(madridDay(this.now())),
        },
        gen,
      );
      if (answer === null || gen !== this.gen) return;
      if (answer.status === 0) {
        this.logger.warn(`Stop ${key}: not read (${answer.kind})`);
        this.recordFailure(watch, answer);
        return;
      }
      const read = readArrivals(answer, watch.id);
      if (!read.ok && read.kind === 'token') {
        if (this.token === token) this.token = null;
        // A token of this round refused at once: never a renewal loop.
        if (token.round === this.roundSeq || attempt > 0) {
          this.logger.warn(`Stop ${key}: a fresh token was not accepted`);
          this.startPause({ kind: 'token', status: answer.status });
          this.recordFailure(watch, { kind: 'token' });
          return;
        }
        continue;
      }
      if (!read.ok) {
        this.logger.warn(`Stop ${key}: not read (${read.kind})`);
        if (['rate', 'server', 'http'].includes(read.kind)) {
          this.startPause({
            kind: read.kind,
            status: answer.status,
            retryAfter: answer.retryAfter,
          });
          this.recordFailure(watch, { kind: read.kind, status: answer.status });
        } else if (read.kind === 'api_error') {
          // Two stops answered with an error code on the same token: the token
          // may be the cause (an unknown code of expiry). Dropped; the next
          // read, 30 min later, logs in again (one login per round).
          if (this.token === token) {
            token.errorStops ??= new Set();
            token.errorStops.add(key);
            if (token.errorStops.size >= 2) {
              this.logger.warn('Two stops got an error code with this token: it is dropped');
              this.token = null;
            }
          }
          this.stopErrors.set(key, {
            fingerprint: this.fingerprint(watch),
            mono: this.monotonic(),
          });
          this.recordFailure(watch, { kind: 'stop_error' });
        } else {
          this.recordFailure(watch, read);
        }
        return;
      }
      // Each call extends the token (MobilityLabs: "auto-extend each time the
      // API is invoked"), counted from the moment the call left.
      if (this.token === token) token.expiresMono = answer.sentMono + token.ttl * SECOND;
      this.clearPause();
      const fresh = this.freshness(answer);
      if (fresh.kind) {
        this.recordFailure(watch, fresh);
        return;
      }
      // The time stamp of the answer must agree with its Date (both are the server's).
      if (Math.abs(read.at - fresh.at) > STAMP_SKEW) {
        this.recordFailure(watch, { kind: 'stale' });
        return;
      }
      if (read.stopSeen) this.confirm(watch);
      this.learn(watch, read.stopName);
      const list = departures(watch, read, fresh.at);
      // "No bus" is only told for a stop the API has named: a mistyped
      // number would read as an empty stop.
      if (list.length === 0 && !this.isConfirmed(watch)) {
        this.recordFailure(watch, { kind: 'stop_unchecked' });
        return;
      }
      await this.onDepartures(watch, list, fresh.at, gen);
      return;
    }
  }

  learn(watch, name) {
    if (!name) return;
    this.learnt.set(watchKey(watch), { fingerprint: this.fingerprint(watch), name });
  }

  async onDepartures(watch, list, at, gen) {
    const count = countWithin(list);
    const language = this.config.language;
    this.setResult(watch, {
      ok: true,
      readAt: at,
      readMono: this.monotonic(),
      count,
      next: list[0] ?? null,
    });
    const ids = watchIds(this.gladys, watch);
    if (!this.isCreated(ids) || gen !== this.gen) return;
    // Every value at every read: a bus gone is replaced by its text
    // "no bus", never left behind.
    const states = [
      {
        device_feature_external_id: ids.feature(FEATURES.NEXT),
        text: departureText(list[0], at, language, 'next'),
      },
      {
        device_feature_external_id: ids.feature(FEATURES.SECOND),
        text: departureText(list[1], at, language, 'second'),
      },
      { device_feature_external_id: ids.feature(FEATURES.DEPARTURES), state: count },
      {
        device_feature_external_id: ids.feature(FEATURES.SUMMARY),
        text: summary(list, at, language),
      },
    ];
    try {
      await this.bounded(() => this.gladys.publishStates(states));
    } catch (err) {
      this.logger.warn(`Stop ${watchKey(watch)}: not published (${err?.name ?? 'Error'})`);
    }
  }

  isCreated(ids) {
    return !!this.gladys.devices?.some((device) => device.external_id === ids.device);
  }

  setResult(watch, value) {
    this.results.set(watchKey(watch), { fingerprint: this.fingerprint(watch), ...value });
  }

  recordFailure(watch, result) {
    const before = this.results.get(watchKey(watch));
    const kept = before && before.fingerprint === this.fingerprint(watch) ? before : null;
    this.setResult(watch, {
      ok: false,
      failure: { kind: result.kind, status: result.status, detail: result.detail },
      // The last success, for the status: data from then.
      lastOkAt: kept?.ok ? kept.readAt : (kept?.lastOkAt ?? null),
      lastOkMono: kept?.ok ? kept.readMono : (kept?.lastOkMono ?? null),
    });
  }

  startPause(result) {
    const pause = this.persisted.pause ?? {
      until: null,
      kind: null,
      status: null,
      level429: 0,
      level5xx: 0,
    };
    const wall = this.now();
    let duration;
    if (result.kind === 'quota') {
      // The day of the application ends at the next Madrid midnight (an hour at least).
      duration = Math.max(nextMadridMidnight(wall) + QUOTA_RESET_MARGIN - wall, QUOTA_PAUSE_MIN);
    } else {
      if (result.kind === 'rate') {
        pause.level429 = Math.min(pause.level429 + 1, 30);
        duration = PAUSE_429_FIRST * 2 ** (pause.level429 - 1);
      } else {
        pause.level5xx = Math.min(pause.level5xx + 1, 30);
        duration = PAUSE_5XX_FIRST * 2 ** (pause.level5xx - 1);
      }
      if (Number.isFinite(result.retryAfter) && result.retryAfter > duration) {
        duration = result.retryAfter;
      }
      duration = Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, duration));
    }
    pause.kind = PAUSE_KINDS.includes(result.kind) ? result.kind : 'http';
    pause.status = Number.isInteger(result.status) && result.status > 0 ? result.status : null;
    const mono = this.monotonic();
    // A shorter pause never replaces a longer one.
    this.pauseUntilMono = Math.max(this.pauseUntilMono ?? 0, mono + duration);
    pause.until = wall + (this.pauseUntilMono - mono);
    this.persisted.pause = pause;
  }

  // --- Status ----------------------------------------------------------------

  /** Arrivals older than this are said stale: 3 intervals, 5 minutes at least. */
  staleAfter() {
    return Math.max(3 * this.interval, 5 * MINUTE);
  }

  composeStatus() {
    const config = this.config;
    if (!config) return { connected: false, message: M.starting };
    const lines = { en: [], fr: [] };
    const push = (en, fr) => {
      lines.en.push(en);
      lines.fr.push(fr);
    };
    const mono = this.monotonic();
    const wall = this.now();
    const toWall = (m) => wall + (m - mono);
    const staleAfter = this.staleAfter();
    let anyOk = false;
    const paused = this.pausedFor(mono);
    if (paused > 0) {
      const kind = this.persisted.pause?.kind ?? 'rate';
      const status = this.persisted.pause?.status ?? null;
      push(
        `${failure(kind, status, 'en')}; paused until ${formatTime(wall + paused, 'en')}.`,
        `${failure(kind, status, 'fr')} ; en pause jusqu'à ${formatTime(wall + paused, 'fr')}.`,
      );
    }
    if (!config.credentials) {
      push(
        `${failure('no_credentials', null, 'en')}.`,
        `${failure('no_credentials', null, 'fr')}.`,
      );
    } else {
      if (this.isRefused()) {
        push(`${failure('refused', null, 'en')}.`, `${failure('refused', null, 'fr')}.`);
      }
      const q = this.persisted.quota;
      const used = q && q.day === madridDay(wall) && q.cred === this.credPrint('a') ? q.count : 0;
      push(
        `${used} of ${config.dailyBudget} requests today (Madrid date).`,
        `${used} requêtes sur ${config.dailyBudget} aujourd'hui (date de Madrid).`,
      );
      if (this.counter && madridDay(this.counter.at) === madridDay(wall)) {
        push(
          `MobilityLabs counter at the last login: ${this.counter.current} of ${this.counter.daily}.`,
          `Compteur MobilityLabs à la dernière connexion : ${this.counter.current} sur ${this.counter.daily}.`,
        );
      }
    }
    const why = (f) => {
      const text = { en: failure(f.kind, f.status, 'en'), fr: failure(f.kind, f.status, 'fr') };
      if (f.kind === 'clock' && Number.isFinite(f.detail)) {
        text.en += ` (${f.detail > 0 ? '+' : ''}${f.detail} min)`;
        text.fr += ` (${f.detail > 0 ? '+' : ''}${f.detail} min)`;
      }
      return text;
    };
    const names = this.names();
    for (const watch of config.watches) {
      const key = watchKey(watch);
      const name = {
        en: watchLabel(watch, 'en', names.get(key)),
        fr: watchLabel(watch, 'fr', names.get(key)),
      };
      const r = this.results.get(key);
      let text;
      if (!r) text = { en: 'not read yet', fr: 'pas encore lu' };
      else if (r.ok) {
        const stale = mono - r.readMono > staleAfter;
        if (!stale) anyOk = true;
        const next = !r.next
          ? { en: 'no bus expected', fr: 'aucun bus attendu' }
          : r.next.far
            ? {
                en: `next ${r.next.label} in more than ${horizon(r.next)} min`,
                fr: `prochain ${r.next.label} dans plus de ${horizon(r.next)} min`,
              }
            : {
                en: `next ${r.next.label} in ${r.next.minutes} min`,
                fr: `prochain ${r.next.label} dans ${r.next.minutes} min`,
              };
        text = {
          en: `${next.en}, ${r.count} bus(es) within 30 min, read ${formatTime(r.readAt, 'en')}${stale ? ' (stale)' : ''}`,
          fr: `${next.fr}, ${r.count} bus dans les 30 min, lu ${formatTime(r.readAt, 'fr')}${stale ? ' (périmé)' : ''}`,
        };
      } else {
        const w = why(r.failure);
        const s =
          r.lastOkAt !== null
            ? {
                en: `; last data ${formatTime(r.lastOkAt, 'en')}${mono - r.lastOkMono > staleAfter ? ', stale' : ''}, nothing published since`,
                fr: ` ; dernières données ${formatTime(r.lastOkAt, 'fr')}${mono - r.lastOkMono > staleAfter ? ', périmées' : ''}, rien publié depuis`,
              }
            : { en: '; no data yet', fr: ' ; pas encore de données' };
        text = { en: `${w.en}${s.en}`, fr: `${w.fr}${s.fr}` };
      }
      push(`${name.en}: ${text.en}.`, `${name.fr} : ${text.fr}.`);
    }
    // Devices of stops no longer watched: never updated again.
    const current = new Set(config.watches.map((w) => watchIds(this.gladys, w).device));
    const old = (this.gladys.devices ?? []).filter(
      (d) => isWatchDevice(this.gladys, d?.external_id) && !current.has(d.external_id),
    );
    if (old.length > 0) {
      const list = old.map((d) => d.name).join(', ');
      push(
        `Not updated any more (no longer in the configuration), delete in Gladys: ${list}.`,
        `Plus mis à jour (retiré de la configuration), à supprimer dans Gladys : ${list}.`,
      );
    }
    if (this.interval > config.refreshSeconds * SECOND) {
      const seconds = Math.round(this.interval / SECOND);
      push(
        `Reads every ${seconds} s (not ${config.refreshSeconds} s) to fit the daily budget.`,
        `Lectures toutes les ${seconds} s (pas ${config.refreshSeconds} s) pour tenir le budget quotidien.`,
      );
    }
    if (this.nextDueMono !== null) {
      push(
        `Next read ${formatTime(toWall(this.nextDueMono), 'en')}.`,
        `Prochaine lecture ${formatTime(toWall(this.nextDueMono), 'fr')}.`,
      );
    }
    if (config.errors.length > 0) {
      const errors = configErrors(config.errors);
      push(`Configuration: ${errors.en}.`, `Configuration : ${errors.fr}.`);
    }
    if (this.dataTells === false && this.lastAttemptMono === null) {
      push(
        '/data does not tell when MobilityLabs was last read: the first read waits 30 s after the start.',
        '/data ne dit pas quand MobilityLabs a été lu : la première lecture attend 30 s après le démarrage.',
      );
    }
    if (this.saveFailed) {
      push(
        'The state could not be written in /data: a restart may read sooner than the interval and count the requests of the day from 0.',
        "L'état n'a pas pu être écrit dans /data : un redémarrage peut lire plus tôt que l'intervalle et recompter les requêtes du jour depuis 0.",
      );
    }
    if (this.storeStatus === 'unreadable') {
      push(
        'The state file of /data is unreadable: left untouched, the integration runs from memory (requests of the day counted from 0).',
        "Le fichier d'état de /data est illisible : laissé tel quel, l'intégration tourne en mémoire (requêtes du jour comptées depuis 0).",
      );
    }
    const message = {};
    for (const lang of LANGS) {
      message[lang] = [...lines[lang].join(' ')].slice(0, STATUS_MAX).join('');
    }
    return { connected: anyOk, message };
  }

  async updateStatus(gen) {
    const { connected, message } = this.composeStatus();
    await this.setStatus(connected, message, gen);
  }

  async setStatus(connected, message, gen) {
    if (gen !== this.gen) return;
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus) return;
    try {
      await this.bounded(() => this.gladys.setConnectionStatus(connected, message));
      this.lastStatus = key;
    } catch (err) {
      this.logger.warn(`Status not published (${err?.name ?? 'Error'})`);
    }
  }
}
