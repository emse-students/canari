## P2 - after the stable that ships the two held campus migrations, read MiConnect's enrolment on production

target: 1.12.6

WP-D1b is built and its tests run the three enrolment expressions under python against the real grid payload, and the
write policy and the daily drift job guard the copy MiConnect holds. What no test here reaches is production authentik
evaluating them. The approval lines of social 248 and core 053 are merged and both ran on dev through the alphas; they
ship with the `1.12.5` stable and run on production at that stable's deploy. Dev signs in through PRODUCTION MiConnect,
so there is no dev reading of an enrolment:

1. **Before that production deploy**, the owner switches the one account still on ICM at Gardanne to ICM at Saint-Etienne
   (admin profile edit). 248 RAISES while any account holds a couple it removes, so a forgotten account stops it.
   Someone who enrols on a removed couple between that hand switch and the deploy makes 248 RAISE (the deploy stops,
   nothing is deleted): the remedy is to move that account's couple the same way (admin profile edit), then re-run the
   deploy; the message names the couple.
2. **Right after that deploy**, one scripted probe on production (a fresh test identity through the enrolment flow, then
   `infrastructure/authentik/campus-grid-drift.sh` against the public grid): the campus choices are the settings'
   campuses, the formation choices only those attached to the chosen campus, an unattached couple is refused, and the
   drift check prints `CAMPUS-GRID-OK`.

Delete this entry when the probe passed
([design](../spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24)).
