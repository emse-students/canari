## P3 - Delete two unused database columns (call answer and checkpoint switches) in a held migration

target: 1.12.7

The two switches were removed on 2026-12-26 ([admin-platform-redesign](../frontend/admin-platform-redesign.md)): the lead read
both `on` in production (set 2026-12-14, never changed, four stables since), so a phone always answers a call under the
keypad and a native phone always defers its MLS checkpoint. Nothing reads or writes either column. They stay in the database
and MAPPED in the entity as documented dead columns, because `v1.12.3` (the current `prod-released`) maps them and a drop
would make it answer 500 on every `platform_config` statement (`migration-drop-column.test.mjs`). `GET /api/version` keeps
publishing the two fields as the constant `on` ([legacy-compatibility](../legacy-compatibility.md#entries-1124-retires-the-floor-raise-of-both-estates-2026-12-29)).

**Condition:** stage one (unmap both fields from the entity, as for `live_replays_mode`) ships in a stable first; the held
approval line is merged BEFORE the release that carries the drop, which must not be the stable that unmaps. Left:

1. Stage one, a core pull request: delete `checkpointSkipMode` and `callAnswerUnlockMode` from `platform-config.entity.ts`, with a
   spec that the entity no longer maps them (the model is `platform-config-live-replays-unmapped.spec.ts`), and stop seeding them
   in `tools/dev-seed` (regenerate `infrastructure/dev/seed.sql`).
2. A core migration `NNN_drop_platform_config_answer_unlock_checkpoint_skip.sql`: `DROP CONSTRAINT IF EXISTS` for
   `"CHK_platform_config_checkpoint_skip_mode"` and `"CHK_platform_config_call_answer_unlock_mode"`, then `DROP COLUMN IF EXISTS` on
   both, headed `-- canari:hold-for-owner`, with its integration spec; classified with
   `bun infrastructure/local/migration-class.mjs --write`. The `live_replays_mode` drop is its own migration (core `055`). Its approval line in
   `infrastructure/migration-approvals.txt` is the owner's or the lead's, merged by hand.
3. COUNT BEFORE, read-only, on EACH estate: `SELECT checkpoint_skip_mode, call_answer_unlock_mode FROM platform_config WHERE id = 1;`
   must answer `on`, `on` (production read 2026-12-26).
4. In the migration's pull request: the dev seed's two values and CHECK predicates, and this entry deleted.

**Decided 2026-12-31 (taken by the lead during the owner's absence, reversible):** this drop and
[the `group_calls_mode` drop](drop-group-calls-mode-column.md) stay TWO separate held migrations, not one: their
unmapping stages ship in different stables, so one migration would wait on the later and widen the rollback floor of
the earlier.
