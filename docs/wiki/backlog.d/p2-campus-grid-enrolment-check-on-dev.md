## P2 - Campus and formation sign-up lists: one scripted check on production

target: 1.12.6

WP-D1b is built and its tests run the three enrolment expressions under python against the real grid payload, and the
write policy and the daily drift job guard the copy MiConnect holds. The two held migrations are applied: core
`053_cursus_entry_campus` ran on production on 2026-12-27 and social `248_remove_nonexistent_couples` on 2026-12-28, at the
`1.12.4` deploy (production migration ledger, read-only), after the last account on a removed couple had been moved. What
no test here reaches is production authentik evaluating the three enrolment expressions, and dev signs in through
PRODUCTION MiConnect, so the reading is on production and can be taken now:

One scripted probe (a fresh test identity through the enrolment flow, then `infrastructure/authentik/campus-grid-drift.sh`
against the public grid): the campus choices are the settings' campuses, the formation choices only those attached to the
chosen campus, an unattached couple is refused, and the drift check prints `CAMPUS-GRID-OK`.

Delete this entry when the probe passed
([design](../spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24)).
