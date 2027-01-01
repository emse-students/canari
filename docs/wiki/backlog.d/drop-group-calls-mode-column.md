## P3 - drop `platform_config.group_calls_mode` and its CHECK

target: 1.12.6

The switch was removed on 2026-12-27 ([admin-platform-redesign](../frontend/admin-platform-redesign.md)): the lead read it `mesh`
in production (set 2026-12-14, never changed, four stables since), so a group call is always open on the mesh. Nothing reads or
writes the column. It stays in the database, UNMAPPED by the entity since stage one (`platform-config-group-calls-unmapped.spec.ts`, no longer seeded): a drop
shipped while an image still maps it would answer 500 on every `platform_config` statement (`migration-drop-column.test.mjs`). `GET /api/version` keeps publishing `calls.groupMode` as the constant `mesh`
([legacy-compatibility](../legacy-compatibility.md#entries-1124-retires-the-floor-raise-of-both-estates-2026-12-29)).

**Condition:** stage one (the unmapping, BUILT 2026-12-28) ships in a stable first: `v1.12.4` still maps the column, so the next stable
carries it. The drop is built only once that stable is `prod-released` (`migration-drop-column.test.mjs` is red before), and its held
approval line is merged BEFORE the release that carries the drop, which must not be the stable that unmaps. Left:

1. (done, stage one: entity, `DEFAULT_ROW` and dev seed no longer carry the column.)
2. A core migration `NNN_drop_platform_config_group_calls_mode.sql`: `DROP CONSTRAINT IF EXISTS`
   `"CHK_platform_config_group_calls_mode"`, then `DROP COLUMN IF EXISTS`, headed `-- canari:hold-for-owner`, with its integration
   spec; classified with `bun infrastructure/local/migration-class.mjs --write`. It may share one file with the other column
   drops ([answer unlock and checkpoint skip](drop-answer-unlock-checkpoint-skip-columns.md))
   if they land in the same release. Its approval line in `infrastructure/migration-approvals.txt` is the owner's or the
   lead's, merged by hand.
3. COUNT BEFORE, read-only, on EACH estate: `SELECT group_calls_mode FROM platform_config WHERE id = 1;` must answer `mesh`
   (production read 2026-12-27).
4. In the migration's pull request: the CHECK predicate of `tools/dev-seed/seed.test.ts` removed, an integration step in `ci.yml` (model:
   `live-replays-mode-drop-migration.integration.spec.ts`), and this entry deleted.

**Re-checked 2026-12-29:** `prod-released` is still `v1.12.4`, which maps the column (`platform-config.entity.ts`), so
`migration-drop-column.test.mjs` would fail a drop today. Nothing here is buildable before the stable carrying stage one.

**Decided 2026-12-31 (taken by the lead during the owner's absence, reversible):** this drop and
[the answer-unlock and checkpoint-skip drop](drop-answer-unlock-checkpoint-skip-columns.md) stay TWO separate held
migrations, not one: their unmapping stages ship in different stables, so one migration would wait on the later and
widen the rollback floor of the earlier.
