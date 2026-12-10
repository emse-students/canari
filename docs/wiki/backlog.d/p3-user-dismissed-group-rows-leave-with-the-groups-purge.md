## P3 - `user_dismissed_group` rows are never deleted: they should go with the group's purge

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Decided by the owner, 2026-12-06** ([open-questions](../open-questions.md#user_dismissed_group-grows-one-row-per-manual-delete-for-ever---decided-owner-2026-12-06)): the rows go with the group's purge. The table grows one row per manual delete and nothing ever removes one (876 rows for one account, 2026-08-27).

Build: `cleanupSoftDeletedGroups` deletes the dismissal rows of a group in the same statement or transaction that purges the group, so a row can only go once no device of that user can still hold the group. Logs the count at the branch; a test seeds a dismissed group, runs the purge and asserts the rows are gone (and that a dismissal of a group still held stays).
