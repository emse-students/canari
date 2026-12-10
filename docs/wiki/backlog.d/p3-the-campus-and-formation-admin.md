## P3 - the campus and formation admin (G5, WP-D1b) is not built

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

Split out of the audience audit of 2026-11-14 ([the record](../decisions/audience-audit-2026-11-14.md)) on 2026-11-30: a schema change with an unsettled design question, so not for `1.8.4`. The design question is DECIDED (owner, 2026-12-06, [open-questions](../open-questions.md#what-does-a-formation-spanning-two-campuses-mean-for-its-spaces---decided-owner-2026-12-06)): one space per campus with a BDE each, today's model, no schema change for it. So the admin only adds rows to the lists a space is made of.

Adding a formation or a campus means changing together `SPACE_FORMATIONS` / `SPACE_CAMPUSES`, the CHECK constraints of migrations 071 and 078, `FORMATIONS` / `CAMPUSES` in core-service and the frontend, the enrolment blueprint, the audience grid and the agenda filter. The admin turns those lists into rows that the CHECKs and the clients read ([WP-D1b](../spaces-and-audiences-reform.md)). A held migration: the owner's approval line is needed. The owner called it *"peu utile mais on sait jamais"*.
