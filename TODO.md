# TODO

## Before announcing

- [ ] Try it with real credentials (a MobilityLabs account and a registered application): the login and the
      arrivals with a token were only simulated from the official documentation (apidocs.emtmadrid.es, read on
      2026-12-04). Without an account, checked live that day: the login answers 200 code 99 without credentials and
      HTTP 405 code 84 with an unknown client id and passKey; the arrivals answer HTTP 401 code 80 to an unknown
      token (POST; a GET answers 405).
- [ ] Install it on a real Gladys 5.3+ and add a stop: device creation, texts, the counter in a scene.
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Store metadata kept out of the manifest (no `keywords`): Madrid, bus, EMT, MobilityLabs, arrivals, transit.

## To confirm with real credentials

- [ ] Code 84 means refused credentials (seen with an unknown client id and passKey only). A known client id with a
      wrong passKey may answer another code: it is then read as an error code (a pause, never a refusal).
- [ ] The answer to an unknown stop number (assumed: code 00 without StopInfo, or an error code). Until StopInfo
      names the stop, an empty stop publishes nothing; an error code holds that stop 30 min.
- [ ] `estimateArrive` and `stop` sent as numbers (the docs example) or strings: both read.
- [ ] Whether the daily counter (`apiCounter`) resets at midnight Madrid time (assumed: a reached counter pauses
      until 00:05 Madrid time, one hour at least), and whether the arrivals answer a quota error by a code.
- [ ] Whether the login counts as a hit (counted here, the safe side).
- [ ] Which error codes the arrivals give for an expired token besides 80 (assumed: none). Two stops answered with
      an error code on the same token drop it; a single configured stop cannot tell a wrong number from a token,
      and keeps its token (asked again every 30 min).

## Decisions

- **Version 0.1.0** set by hand in package.json, package-lock.json, the manifest and its `docker_image`
  (`ghcr.io/lm1lc3n7/gladys-madrid-bus:0.1.0`). The User-Agent reads the version from package.json.
- **SDK `^0.16.1`**, the latest published (npm registry `dist-tags.latest`, 2026-12-04): no change needed for a
  read-only device integration. `gladys_version >=5.3.0` for `countries: ["ES"]`; category `transport`.
- **Login method**: the "protected" one of the documentation (`X-ClientId` + `passKey`), the safest: the portal
  e-mail and password are never asked nor sent ("allows to protect your portal credentials"), and it gives the
  quota of a registered application (250,000 hits a day). The basic (e-mail and password, 25,000 a day) and the
  advanced (both, with the deprecated `X-ApiKey`) ways are not offered.
- **Token**: memory only (never /data, logs, status); `tokenSecExpiration` read (60 s to 7 days, else unreadable),
  renewed 30 s before its end, the end moved by each successful call (counted from the moment the call left). One
  login per round at most. A 401 / code 80 on a token of an earlier round: one new login and the stop read again;
  on a token of this round: a pause (doubled, as a server error), never a renewal loop. 401/403 are never a
  refusal of the credentials; a 403 on the arrivals is an unexpected answer (pause).
- **Refused credentials**: two salted 8-bit prints ('a' and 'b' labels) in /data, never the credentials; in the
  process, the exact pair refused kept in memory only (other credentials are always tried, even when both prints
  coincide); after a restart, both prints must match (1 chance in 65,536 that other credentials are held, lifted
  by the button). Cleared by a successful login and by any change of the credentials. The button sends one login,
  30 s at least after the previous one, never during a pause, never reads the arrivals.
- **Client id** is a plain text field (an application identifier, needed to edit the configuration), the passKey
  a secret field; both refused with a control character, a space or a CR/LF (they travel in headers). A passKey
  without client id (or the reverse) is no credential, said by field.
- **Quota**: own daily budget, 10,000 by default (500 to 100,000), counted per Madrid date and per credential
  print, written to /data before each request (login included); a later date in /data keeps counting on it, a
  date after tomorrow is not believed. The interval is stretched so that the planned rounds use 90 % of the budget
  at most. The `apiCounter` of the login (`current >= dailyUse`) pauses until the next Madrid midnight + 5 min.
- **Pace**: one request at a time, 1 s gap; 30 s minimum interval, 60 s by default: MobilityLabs publishes no
  update rate for its estimates (they are recomputed from the bus positions); a stop answered with an error code
  is asked again after 30 min.
- **Times**: the answer's `Date` within 5 min of the local clock, its `datetime` (Madrid local time without
  offset, read with the Europe/Madrid rules) within 3 min of the `Date`; minutes counted from the `Date`, rounded
  down. `estimateArrive` 999999 (or over 3 h) = beyond the horizon: a text "more than 45 min" (90 for the N lines),
  never counted.
- **Texts, not numbers** for the next and the following bus (as gladys-chicago-transit): Gladys cannot clear a
  number. Counter "buses expected within 30 minutes".
- **Name** "Madrid Bus Departures" (21 characters), no EMT mark; credit "Powered by EMT de Madrid" (terms, clause
  5.2) and "EMT Madrid MobilityLabs as data source" (the `licenceUse` of the login answer) in the docs and the
  manifest description. No EMT logo on the cover.
- **Not done in 0.1.0**: the incidents of the lines (`Text_IncidencesRequired_YN` asked "N"), a scene trigger,
  BiciMAD and the other MobilityLabs data.
- **Mutation** (milestone 1): 44 mutants of the guards in `scripts/mutants.json`, run one at a time with
  `scripts/mutants.mjs` (copy of the repository, node_modules copied, baseline first): all killed. Twelve survived
  the first run and got a test (Madrid midnight, a day after tomorrow, pause on each path, 5xx doubled twice, a
  change of credentials, one login per round, clock skew alone, a passKey with CR/LF). Dropped as equivalent, the
  guards kept: "two requests in flight" and "pause not checked in `call()`" (one flow at a time: the button refuses
  while a round runs, and the pause is checked by `readStop` and the login first), "in-process exact comparison
  dropped" (a change of credentials already clears the refusal in memory and in /data).

## Next patch

- Review r2 (`_lots/lot28/reviews/madrid-bus-r2.md`): a stop skipped by the `loginRound` guard shows "did not accept a token it had just given" although no request left (tokens of 60 to 90 s only): show "skipped this round" instead.
- 2026-12-08 — Logo: permitted; header logo of https://www.emtmadrid.es (CSS .logo: /App_Themes/EMTMadrid/images/logo_emtmadrid_m.png); https://www.emtmadrid.es/Servicios/AvisoLegal has only a general clause (all site content needs prior written authorization for reproduction/communication, logos not named): TO REVIEW; holder read there: Empresa Municipal de Transportes de Madrid, S.A.
