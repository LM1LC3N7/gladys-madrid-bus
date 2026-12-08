# Third-party notices

## MobilityLabs data (EMT Madrid)

Powered by EMT de Madrid. Data source: EMT Madrid MobilityLabs. The integration reads, at run time, the MobilityLabs
API (`openapi.emtmadrid.es`: login `v1/mobilitylabs/user/login/`, bus arrivals
`v2/transport/busemtmad/stops/<stop>/arrives/`) with the credentials of each user, from their own Gladys. The use of
the data is governed by the general conditions of the MobilityLabs developer portal
(https://mobilitylabs.emtmadrid.es/sip/terms-of-use, read on 2026-12-04): reuse allowed for commercial and
non-commercial purposes; the credit "Powered by EMT de Madrid" where the publication allows it (the login answer
also asks to "mention EMT Madrid MobilityLabs as data source"); the identifier is personal and its holder answers
for its custody; no manipulation of the information; the data is given without warranty. EMT keeps its marks and
logos: the integration uses none (its name, "Madrid Bus Departures", holds no EMT mark; the cover has no EMT logo).
This data is not covered by the Apache License of this repository, and no MobilityLabs data is shipped in this
repository or the image (the test answers are synthetic, built after the examples of the documentation).

No code of EMT is used: the client is written from the API documentation (https://apidocs.emtmadrid.es/) and from
the answers of the live API without an account.

## gladys-testkit

`test/kit/clock.mjs` is copied from gladys-testkit (Apache-2.0, same author as this repository).

## npm dependencies

The only runtime dependency is `@gladysassistant/integration-sdk` (Apache-2.0); its license ships in
`node_modules/@gladysassistant/integration-sdk/LICENSE` of the image.

EMT Madrid and its logo are trademarks of Empresa Municipal de Transportes de Madrid, S.A. This integration is unofficial and is not affiliated with, endorsed or sponsored by Empresa Municipal de Transportes de Madrid, S.A.
