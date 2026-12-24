## P2 - check MiConnect's enrolment against the campus grid on dev, then merge the two held migrations

target: 1.12.4

WP-D1b is built: the parity test runs the blueprint's three expressions under python against a stubbed grid, and the
dev flow test (`infrastructure/authentik/test-enrollment-flow.py`) drives the real enrolment against a stub of the
public grid. What no test here reaches is authentik itself on dev evaluating them with the live public route. On dev
(a fresh test identity): the campus choices are the platform settings' campuses, the formation choices are only those
attached to the chosen campus, and a posted couple that is not attached is refused with a message. An empty choice
list means the fetch failed closed (the worker log says `campus grid unreadable`).

Then the owner merges the two HELD migrations by hand: social 247 (removes ISMIN at Saint-Etienne and ICM, FISA, PDIS
at Gardanne, with their exact-couple audience rules) and core 053 (writes each cursus entry's campus). Delete this
entry when both are merged and the dev check passed
([design](../spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24)).
