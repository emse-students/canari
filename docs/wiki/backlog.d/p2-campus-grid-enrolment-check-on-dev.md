## P2 - Campus and formation sign-up lists: read production MiConnect's own answer

target: 1.12.6

The grid MiConnect holds and the released enrolment expressions were checked read-only on 2027-01-02, with no mismatch
([design](../spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24)). `campus-grid-drift.sh` now has production
MiConnect evaluate the three stored expressions itself.

What remains is its first run on production, which needs the change on `main`: the `drift` job of `scheduled.yml` (daily,
or dispatched with `job=drift`) must print `CAMPUS-GRID-OK` and
`Enrolment expressions answer the grid: 2 campus choice(s), 6 couple(s) accepted, 4 refused`. Delete this entry then.
