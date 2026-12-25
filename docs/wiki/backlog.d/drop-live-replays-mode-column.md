## P3 - drop `platform_config.live_replays_mode` and its CHECK

target: 1.12.5

The live replays switch was removed on 2026-12-24 ([live-replays](../live-replays.md#the-platform-switch-is-removed-2026-12-24)):
nothing reads or writes the column. Stage one, the entity field, is unmapped (`1.12.4`). The column and its CHECK stay in the
database until the held migration below, because `v1.12.3` (the current `prod-released`) still MAPS the column and a drop
would make it answer 500 on every `platform_config` statement (`migration-drop-column.test.mjs` refuses it).

**Condition:** the stable carrying the unmapping (`1.12.4`) is out and is the oldest rollback target; the held approval line is
merged BEFORE the release that carries the drop, which must not be `1.12.4`. Left:

1. A core migration `055_drop_platform_config_live_replays_mode.sql`: `DROP CONSTRAINT IF EXISTS
   "CHK_platform_config_live_replays_mode"` then `DROP COLUMN IF EXISTS live_replays_mode`, headed `-- canari:hold-for-owner`,
   with its integration spec; classified with `bun infrastructure/local/migration-class.mjs --write`. Its approval line in
   `infrastructure/migration-approvals.txt` is the owner's or the lead's, merged by hand.
2. COUNT BEFORE, read-only, on EACH estate: `SELECT live_replays_mode FROM platform_config WHERE id = 1;` must answer `on` (read
   on both estates on 2026-12-24).
3. In the same pull request as the migration: the dev seed's `live_replays_mode` value and its CHECK predicate in
   `tools/dev-seed` (regenerate `infrastructure/dev/seed.sql`), the legacy-compatibility sentence, and this entry.
