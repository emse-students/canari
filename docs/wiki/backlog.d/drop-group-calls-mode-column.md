## P3 - Delete the unused group-call switch column (held migration 060, needs its approval line)

target: 1.12.6

The switch was removed on 2026-12-27 ([admin-platform-redesign](../frontend/admin-platform-redesign.md)): production read it `mesh`
(set 2026-12-14, never changed), so a group call is always open on the mesh. Nothing reads or writes the column; the entity
unmapped it in stage one (`platform-config-group-calls-unmapped.spec.ts`), which shipped in `1.12.5`, now `prod-released`.
`GET /api/version` no longer publishes `calls.groupMode` at all (removed, [legacy-compatibility](../legacy-compatibility.md#entries-1124-retires-the-floor-raise-of-both-estates-2026-12-29)).

**Built:** core migration `060_drop_platform_config_group_calls_mode.sql` (HELD, `-- canari:hold-for-owner`): `DROP CONSTRAINT IF
EXISTS` then `DROP COLUMN IF EXISTS`, in one transaction under `lock_timeout 5s`; classified `skip` in
`migrations-local-replay.txt`; integration spec `group-calls-mode-drop-migration.integration.spec.ts` with its `ci.yml` step; the
CHECK predicate of `tools/dev-seed/seed.test.ts` removed. A drop run while an image older than `1.12.5` is live answers 500 on every
`platform_config` statement (it still maps the column): `migration-drop-column.test.mjs` guards that the mapping is gone.

**Approval line MERGED (2027-01-01, `infrastructure/migration-approvals.txt`, line 244):** `060` runs on dev with the `1.12.6` pre-release and on production with its stable. **Left (delete this entry once it is done):** read the column gone on both estates after each deploy.

**Dev read 2027-01-02:** no group-call mode column left (`060` ran with `1.12.6-alpha.2`). Production is read after the `1.12.6` stable, then this entry is deleted.

**COUNT BEFORE, done:** the lead read `mesh` on both estates on 2027-01-01.

**Decided 2026-12-31 (taken by the lead during the owner's absence, reversible):** this drop and
[the answer-unlock and checkpoint-skip drop](drop-answer-unlock-checkpoint-skip-columns.md) stay TWO separate held
migrations, not one: their unmapping stages ship in different stables, so one migration would wait on the later and
widen the rollback floor of the earlier.
