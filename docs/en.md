# Madrid Bus Departures

Unofficial integration, not affiliated with EMT Madrid. **Powered by EMT de Madrid** (data source: EMT Madrid
MobilityLabs, https://mobilitylabs.emtmadrid.es/; EMT Madrid: https://www.emtmadrid.es/).

It shows the next buses at up to four Madrid bus stops, read through the official MobilityLabs API: the next and
the following bus with their time, the number of buses expected within 30 minutes (MobilityLabs estimates at most the next two buses of each line, so
the count never goes beyond two per line), and a summary per line.

This integration was **never tested with real credentials**: the answers of MobilityLabs were simulated from its
official documentation (apidocs.emtmadrid.es) and from the answers the live API gives without an account.

## What you need

1. A free account on the MobilityLabs portal (https://mobilitylabs.emtmadrid.es/).
2. An application registered in that account (free): the portal gives its **client id** (`X-ClientId`) and its
   **passKey**. The integration logs in with these two values only (the "protected" login of MobilityLabs): the
   e-mail and the password of your account are not asked and not used.

Read the MobilityLabs terms of use (https://mobilitylabs.emtmadrid.es/sip/terms-of-use): the identifier is
personal, and EMT may block it on abusive use.

## Configuration

- **Client id** and **passKey**: the two values of your application. The passKey is kept by Gladys in its database,
  not shown again and sent only to MobilityLabs. Neither value is written in the logs, the status or `/data`.
- **Language**: of the device names and texts (stop names and destinations stay in Spanish, as the API gives them).
- **Read interval**: 30 to 600 seconds (60 by default). MobilityLabs publishes no update rate for its estimates;
  30 seconds is the shortest interval allowed.
- **Daily budget**: 500 to 100,000 requests per Madrid day (10,000 by default). MobilityLabs grants 250,000 hits a
  day to a registered application. Each stop costs one request per read; a login costs one more. When the stops and
  the interval would not fit 90 % of the budget, the interval is stretched, and the status says so.
- **Bus stops 1 to 4**: the stop number shown on the stop pole (e.g. 62), an optional name, and optionally the
  lines to keep (e.g. `27, N26`).

## Devices

One device per stop, read-only, named after the stop (or the name you typed):

- **Next bus** and **Following bus** (texts): "27 → PLAZA CASTILLA in 4 min (21:51)". A bus beyond the horizon of
  the estimates reads "in more than 45 min" (90 for the night lines, whose labels start with N).
- **Buses expected (30 min)** (counter): for the scenes.
- **Arrivals** (text): the read time, then the minutes per line and destination.

Add the devices from the **Discover** tab of the integration.

## How it reads

- One request at a time, 1 s at least apart; one request per stop and read.
- The access token given by the login lives in memory only. It is renewed 30 s before the end MobilityLabs gave it
  (each call extends it). A token refused (HTTP 401, code 80) is renewed once in the read; a token of the same
  read refused again pauses the reads (it is not a refusal of your credentials).
- Refused credentials (the login answered code 84 when it was seen live with an unknown client id; the official
  documentation lists no error code for the login) are not sent again until you change them, or until the button
  **Show the last read / retry the login** succeeds (one login, 30 s at least after the previous one). After a
  restart, the refusal is recognised by two salted 8-bit prints kept in `/data`, not by the credentials themselves.
  Any other error code of the login is not a refusal: it pauses the reads, with pauses that double (up to 6 hours).
- A token that the arrivals keep refusing even when fresh pauses the reads, and the pauses double; only a successful
  read of arrivals starts them again at the shortest. A login alone never does.
- HTTP 429: a pause of 2 minutes, doubled on each new 429, up to 6 hours, longer when `Retry-After` asks for more.
  Server errors and unexpected answers: 1 minute, doubled, up to 6 hours. The pause is kept in `/data`.
- When the daily counter MobilityLabs gives at login is reached, the reads stop until 00:05 Madrid time (one hour at
  least).
- A restart, a reconnection or saving an unchanged configuration does not read sooner than the interval.
- An answer is used only when its `Date` is within 5 minutes of the clock of your Gladys machine and its own time
  within 3 minutes of its `Date`; otherwise nothing is published and the status says why.
- An empty stop is published as "no bus expected" only once MobilityLabs has named the stop (a mistyped number
  publishes nothing). A stop answered with an error code is asked again after 30 minutes (two stops answered with an error code on
  the same token drop that token, and the next read logs in again).
- An answer with an arrival that cannot be read publishes nothing new (the status says it): a bus that may be the
  next one would be missing.

## Status and button

The status of the integration says, per stop, the last read and any failure, the requests of the day, the pause in
progress and the next read. The button shows the same, and retries refused credentials once.

EMT Madrid and its logo are trademarks of Empresa Municipal de Transportes de Madrid, S.A. This integration is unofficial and is not affiliated with, endorsed or sponsored by Empresa Municipal de Transportes de Madrid, S.A.
