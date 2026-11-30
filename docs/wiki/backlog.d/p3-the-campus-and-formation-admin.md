## P3 - the campus and formation admin (G5, WP-D1b) is not built

target: 1.10.0

Split out of the audience audit of 2026-11-14 ([the record](../decisions/audience-audit-2026-11-14.md)) on 2026-11-30: a schema change with an unsettled design question, so not for `1.8.4`. The design question is parked in [open-questions](../open-questions.md#what-does-a-formation-spanning-two-campuses-mean-for-its-spaces-parked-2026-11-30); it is settled first.

Adding a formation or a campus means changing together `SPACE_FORMATIONS` / `SPACE_CAMPUSES`, the CHECK constraints of migrations 071 and 078, `FORMATIONS` / `CAMPUSES` in core-service and the frontend, the enrolment blueprint, the audience grid and the agenda filter. The admin turns those lists into rows that the CHECKs and the clients read ([WP-D1b](../spaces-and-audiences-reform.md)). A held migration: the owner's approval line is needed. The owner called it *"peu utile mais on sait jamais"*.
