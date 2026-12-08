# gladys-madrid-bus

Unofficial [Gladys Assistant](https://gladysassistant.com) integration: the next buses at your Madrid stops, read
through the official MobilityLabs API. Not affiliated with EMT Madrid. **Powered by EMT de Madrid** (data source:
EMT Madrid MobilityLabs; https://www.emtmadrid.es/).

- Up to four stops, one read-only device each: next bus, following bus, buses expected within 30 minutes (at most the next two buses
  of each line, as MobilityLabs estimates no more), summary.
- The "protected" MobilityLabs login: the client id and passKey of an application you register (free) on
  https://mobilitylabs.emtmadrid.es/; the account e-mail and password are not used. The access token stays in memory.
- A daily budget of requests (10,000 by default, MobilityLabs grants 250,000 to a registered application), counted
  per Madrid day in `/data` before each request; pauses on 429 and server errors; refused credentials not sent again
  until they change.

The integration was **never tested with real credentials**: the answers were simulated from the official
documentation (https://apidocs.emtmadrid.es/) and from the answers of the live API without an account.

User documentation: [English](docs/en.md), [français](docs/fr.md).

## Development

```bash
npm install
npm test               # node --test, fake Gladys of the SDK, virtual clock
npm run lint
npm run format:check
npm run cover          # regenerates cover.png
node scripts/mutants.mjs   # mutation check of the guards (one at a time)
```

See [CLAUDE.md](CLAUDE.md) for the architecture and the rules, [TODO.md](TODO.md) for the decisions and what is left
to confirm with real credentials.

## License

Apache-2.0 (see [LICENSE](LICENSE)). The data of MobilityLabs is governed by its own terms of use, see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

EMT Madrid and its logo are trademarks of Empresa Municipal de Transportes de Madrid, S.A. This integration is unofficial and is not affiliated with, endorsed or sponsored by Empresa Municipal de Transportes de Madrid, S.A.
