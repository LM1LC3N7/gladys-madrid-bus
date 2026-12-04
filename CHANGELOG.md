# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- The next buses at up to four Madrid bus stops, read through the MobilityLabs API (Powered by EMT de Madrid):
  next and following bus, buses expected within 30 minutes, a summary per line and destination; an optional line
  filter per stop.
- The "protected" MobilityLabs login (client id and passKey of a registered application), the token kept in
  memory only and renewed before its end; refused credentials not sent again until they change or the button's
  retry succeeds.
- A daily budget of requests counted per Madrid day in `/data`, pauses on 429 and server errors, the daily counter
  of MobilityLabs respected; never a read sooner than the interval, even after a restart.

### Security

- `ws` 8.23.1 in the lock (GHSA-37g9-w4hg-h9qr, memory exhaustion from unbounded pong replies; dependency of
  the integration SDK).

[Unreleased]: https://github.com/LM1LC3N7/gladys-madrid-bus/commits/main
