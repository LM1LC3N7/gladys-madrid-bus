# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.2] - 2026-12-08

### Changed

- Cover: the official logo of EMT Madrid (with its trademark notice)

## [0.1.1] - 2026-12-04

### Added

- The next buses at up to four Madrid bus stops, read through the MobilityLabs API (Powered by EMT de Madrid):
  next and following bus, buses expected within 30 minutes, a summary per line and destination; an optional line
  filter per stop.
- The "protected" MobilityLabs login (client id and passKey of a registered application), the token kept in
  memory only and renewed before its end; refused credentials not sent again until they change or the button's
  retry succeeds.
- A daily budget of requests counted per Madrid day in `/data`, pauses on 429 and server errors, the daily counter
  of MobilityLabs respected; never a read sooner than the interval, even after a restart.

### Fixed

- A token that the arrivals always refuse (401, code 80) no longer causes a login every other round: a login does
  not reset the doubling pauses any more, only a successful read of arrivals does.
- An arrival that cannot be read, among readable ones, no longer publishes a partial read (a wrong count and a wrong
  next bus): nothing new is published and the status says so.
- An edit of the configuration just after a restart no longer reads at once: the minimum interval is kept.
- One login per round at most, even with a short token; two stops answered with an error code on the same token
  drop it, so the stops are not held for hours.
- The docs: the login code 84 is observed, not documented; the count covers at most two buses per line; the link to
  EMT Madrid asked by clause 5.2 of its terms.

### Security

- `ws` 8.23.1 in the lock (GHSA-37g9-w4hg-h9qr, memory exhaustion from unbounded pong replies; dependency of
  the integration SDK).

[Unreleased]: https://github.com/LM1LC3N7/gladys-madrid-bus/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-madrid-bus/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-madrid-bus/releases/tag/v0.1.1
