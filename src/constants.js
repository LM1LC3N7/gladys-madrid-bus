// -----------------------------------------------------------------------------
// The fixed values of the integration: the MobilityLabs API of the Madrid
// buses (login and arrivals), its pace and daily quota, the bounds of what is
// read, and the keys shared with the manifest.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

/** The version of the package (the release bumps it): the User-Agent follows. */
export const VERSION = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;

/** The MobilityLabs API (apidocs.emtmadrid.es). */
export const API_BASE = 'https://openapi.emtmadrid.es';
/** Login, "protected" way: the X-ClientId and passKey of a registered application. */
export const LOGIN_PATH = '/v1/mobilitylabs/user/login/';
/** The arrivals at one stop (POST, the token in the `accessToken` header). */
export const arrivalsPath = (stop) => `/v2/transport/busemtmad/stops/${stop}/arrives/`;

/** An honest User-Agent naming the integration, never a browser's. */
export const USER_AGENT = `gladys-madrid-bus/${VERSION} (+https://github.com/LM1LC3N7/gladys-madrid-bus)`;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** One request at a time, 1 s at least between the starts of two. */
export const REQUEST_GAP = SECOND;
/** One request never lasts longer (connection, answer and body). */
export const REQUEST_TIMEOUT = 15 * SECOND;
/** A body larger than this is cut before it is read in full (memory bound). */
export const MAX_BODY_BYTES = 512 * 1024;
/** Items read per answer at most; a longer list is refused (never cut). */
export const MAX_ITEMS = 300;

/** The read interval of the arrivals, in seconds (config `refresh_seconds`). */
export const REFRESH_DEFAULT = 60;
export const REFRESH_MIN = 30;
export const REFRESH_MAX = 600;

/**
 * The daily budget of the credentials, in requests (config `daily_budget`).
 * MobilityLabs grants 250,000 hits a day to a registered application (login
 * documentation, read on 2026-12-04: "Advanced ... up to 250k/day",
 * "Protected: same functionality as Advanced"); the integration keeps far
 * under it, so that the same application can serve something else.
 */
export const BUDGET_DEFAULT = 10000;
export const BUDGET_MIN = 500;
export const BUDGET_MAX = 100000;
/** The planned rounds use at most this share of the budget (logins, the button). */
export const BUDGET_SHARE = 0.9;

/** A token is renewed this long before the end MobilityLabs gave it. */
export const TOKEN_MARGIN = 30 * SECOND;
/** A token lifetime outside these bounds is not believed (seconds). */
export const TOKEN_TTL_MIN = 60;
export const TOKEN_TTL_MAX = 7 * 86400;
/** A stop the API answers with an error code is asked again after this. */
export const STOP_RETRY = 30 * MINUTE;

/** Pauses after a 429 and a server error, doubled each time, bounded. */
export const PAUSE_429_FIRST = 2 * MINUTE;
export const PAUSE_5XX_FIRST = MINUTE;
export const PAUSE_MIN = MINUTE;
export const PAUSE_MAX = 6 * HOUR;
/** The daily limit is reached: at least this pause. */
export const QUOTA_PAUSE_MIN = HOUR;
/** After the local midnight of Madrid, the new day of the quota starts this late. */
export const QUOTA_RESET_MARGIN = 5 * MINUTE;

/** `getConfig()` failing on a connection: retried forever, spaced out. */
export const CONFIG_RETRY_FIRST = 5 * SECOND;
export const CONFIG_RETRY_MAX = 5 * MINUTE;

/**
 * A server `Date` further than this from the local clock is not believed: the
 * local clock is wrong, or the answer is an old copy. Nothing is published.
 */
export const CLOCK_SKEW = 5 * MINUTE;
/** The time stamp inside an answer must be this close to its `Date`. */
export const STAMP_SKEW = 3 * MINUTE;
/** Arrivals counted on the counter: within this window. */
export const WINDOW_MINUTES = 30;
/** `estimateArrive` 999999: "more than 45 minutes (90 for the night lines)". */
export const FAR_SECONDS = 999999;
/** An estimate further than this (seconds) is beyond the horizon too. */
export const HORIZON_SECONDS = 3 * 3600;

/** Watched stops (one Gladys device each). */
export const STOP_SLOTS = [1, 2, 3, 4];
export const LINES_MAX = 8;
export const NAME_MAX = 60;
/** A stop number of the Madrid buses (shown on the stop pole). */
export const STOP_ID = /^\d{1,5}$/;
/** A line label ("27", "N26", "C1", "SE"). */
export const LINE_LABEL = /^[A-Za-z0-9]{1,6}$/;
/** The X-ClientId of a registered application (a UUID; never logged nor shown). */
export const CLIENT_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
/** The passKey of the application (never echoed, never logged). */
export const PASS_KEY_PATTERN = /^[A-Za-z0-9._~+/=-]{8,512}$/;
/** An access token given by the login (a UUID; memory only, never logged). */
export const TOKEN_PATTERN = /^[A-Za-z0-9-]{8,128}$/;

/** Counters are bounded. */
export const COUNT_MAX = MAX_ITEMS;
/** The texts published on the device, in characters. */
export const SUMMARY_MAX = 600;

export const FEATURES = Object.freeze({
  NEXT: 'next',
  SECOND: 'second',
  DEPARTURES: 'departures',
  SUMMARY: 'summary',
});

export const ACTIONS = Object.freeze({ TEST: 'test' });

/** The time zone of the buses: the API gives local times without offset. */
export const TIME_ZONE = 'Europe/Madrid';

export const STATE_FILE = '/data/madrid-bus-state.json';
