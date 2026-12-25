## P2 - The held-departure seam is built; read the `departure in progress` refusal on dev once an alpha carries it

target: 1.12.5

_2026-12-24: the seam is BUILT (social-service `src/dev-fault/dev-fault-hold-departure.ts`, harness `archive/salon.mjs --row RM-5 --order held-departure`, [fault table](../../../tools/cross-client-harness/README.md)); what is left is a reading, which needs a dev deploy carrying it. **Convert this entry to a `Reading owed - ` one (bucket C) in the pull request that follows an alpha carrying the seam onto dev**, not before: a reading targeting 1.12.3 would make gate 9 refuse that stable while the seam is not deployed. Split on 2026-12-23 from the reading "a key-group grant racing a kick", closed with criteria (1) to (4) PASSED (`kick-first` and `between`, five cycles each, see [the protocol](../protocols/mls-protocol.md#an-add-enrols-its-people-with-the-accepted-commit-2026-10-25))._

**Why a seam and not a database fixture.** The kick is ONE client request answered after the whole departure, so no client-visible request sits between the begin and the roster write. A spec fixture against a real database would only re-prove what `seat-lock.integration.spec.ts` and `messaging.commit-log.spec.ts` already pin; the reading is about the REAL client logging the refusal, which needs a live departure held open. The seam is a request parameter, honoured only by a middleware registered on dev.

**Procedure (the lead, on dev, once a build carrying the seam is deployed; PASS is every assertion green in all five cycles).**

1. Check the deploy: social-service's boot log on dev says `[DEV_FAULT] hold-departure seam ON`.
2. `bun tools/cross-client-harness/archive/salon.mjs --row RM-5 --order held-departure` (five cycles).
3. Expect per cycle: the departure seen owed before the grant; the Add built and held, then submitted inside the window; the granter's console says ONCE, at LOG, `[GRAINE] ADMIT <B> into <scope>: the gate refused to admit them (admit_refused, ...)` with cause `departure in progress`, no `console.warn`, no `NOT admitted`; the server logs `REJECT admit_refused` and no accepted commit for that Add; the kick answers 2xx after the hold; the subject ends whole (not member, not allowed, not seated).
4. The closing uncontested grant must still re-add the person with one leaf per server seat.
5. **The known gap to look for:** when the refusal was `departure_in_progress` and the departure is then CANCELLED, nothing re-offers the Add. The seam only completes departures; to read a cancelled one, make the kick fail after its begin (not covered here). If a person is found stranded outside the group after a cancelled departure, open that entry.

Delete this entry when the reading passes (record the result in `CHANGELOG.md` only if it found a defect).
