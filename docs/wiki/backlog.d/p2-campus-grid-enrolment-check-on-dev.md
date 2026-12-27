## P2 - approve the two held campus migrations right after review, then read MiConnect's enrolment on production

target: 1.12.4

WP-D1b is built and its tests run the three enrolment expressions under python against the real grid payload, and the
write policy and the daily drift job guard the copy MiConnect holds. What no test here reaches is production authentik
evaluating them. Release plan, because of two facts: a HELD migration on `main` blocks every pre-release (gate 6) so
it must not sit there, and dev signs in through PRODUCTION MiConnect, so there is no dev reading of an enrolment:

1. Before approving social 248, the owner switches the one account still on ICM at Gardanne to ICM at Saint-Etienne
   (admin profile edit). 248 RAISES while any account holds a couple it removes, so a forgotten account stops it.
   Someone who enrols on a removed couple between that hand switch and the stable makes 248 RAISE at deploy (the
   deploy stops, nothing is deleted): the remedy is to move that account's couple the same way (admin profile edit),
   then re-run the deploy; the message names the couple.
2. The approval lines of 248 and core 053 are merged right after the review (by the owner, or by the lead under the
   2026-11-03 delegation), not left to wait.
3. Right after the stable that ships them, one scripted probe on production (a fresh test identity through the
   enrolment flow, then `infrastructure/authentik/campus-grid-drift.sh` against the public grid): the campus choices
   are the settings' campuses, the formation choices only those attached to the chosen campus, an unattached couple
   is refused, and the drift check prints `CAMPUS-GRID-OK`.

Delete this entry when the probe passed
([design](../spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24)).
