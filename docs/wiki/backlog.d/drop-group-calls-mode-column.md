## P3 - drop `platform_config.group_calls_mode` and its CHECK

target: 1.12.6

The switch was removed on 2026-12-27 ([admin-platform-redesign](../frontend/admin-platform-redesign.md)): the lead read it `mesh`
in production (set 2026-12-14, never changed, four stables since), so a group call is always open on the mesh. Nothing reads or
writes the column. It stays in the database and MAPPED in the entity as a documented dead column, because `v1.12.3` (the
current `prod-released`) maps it and a drop would make it answer 500 on every `platform_config` statement
(`migration-drop-column.test.mjs`). `GET /api/version` keeps publishing `calls.groupMode` as the constant `mesh`
([legacy-compatibility](../legacy-compatibility.md#the-group-calls-field-of-apiversion-published-as-a-constant-2026-12-27)).

**Condition:** stage one (unmap the field from the entity, as for `live_replays_mode`) ships in a stable first; the held approval
line is merged BEFORE the release that carries the drop, which must not be the stable that unmaps. Left:

1. Stage one, a core pull request: delete `groupCallsMode` from `platform-config.entity.ts` (and the `DEFAULT_ROW` value in
   `platform.service.ts`), with a spec that the entity no longer maps it (the model is
   `platform-config-live-replays-unmapped.spec.ts`), and stop seeding it in `tools/dev-seed` (regenerate `infrastructure/dev/seed.sql`).
2. A core migration `NNN_drop_platform_config_group_calls_mode.sql`: `DROP CONSTRAINT IF EXISTS`
   `"CHK_platform_config_group_calls_mode"`, then `DROP COLUMN IF EXISTS`, headed `-- canari:hold-for-owner`, with its integration
   spec; classified with `bun infrastructure/local/migration-class.mjs --write`. It may share one file with the other column
   drops ([live replays](drop-live-replays-mode-column.md), [answer unlock and checkpoint skip](drop-answer-unlock-checkpoint-skip-columns.md))
   if they land in the same release. Its approval line in `infrastructure/migration-approvals.txt` is the owner's or the
   lead's, merged by hand.
3. COUNT BEFORE, read-only, on EACH estate: `SELECT group_calls_mode FROM platform_config WHERE id = 1;` must answer `mesh`
   (production read 2026-12-27).
4. In the migration's pull request: the dev seed value and CHECK predicate in `tools/dev-seed/seed.test.ts`, and this entry deleted.
