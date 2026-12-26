## P3 - drop `platform_config.call_answer_unlock_mode` and `checkpoint_skip_mode` and their CHECKs

target: 1.12.7

The two switches were removed on 2026-12-26 ([admin-platform-redesign](../frontend/admin-platform-redesign.md)): the lead read
both `on` in production (set 2026-12-14, never changed, four stables since), so a phone always answers a call under the
keypad and a native phone always defers its MLS checkpoint. Nothing reads or writes either column. They stay in the database
and MAPPED in the entity as documented dead columns, because `v1.12.3` (the current `prod-released`) maps them and a drop
would make it answer 500 on every `platform_config` statement (`migration-drop-column.test.mjs`). `GET /api/version` keeps
publishing the two fields as the constant `on` ([legacy-compatibility](../legacy-compatibility.md#the-call-answer-and-checkpoint-skip-fields-of-apiversion-published-as-constants-2026-12-26)).

**Condition:** stage one (unmap both fields from the entity, as for `live_replays_mode`) ships in a stable first; the held
approval line is merged BEFORE the release that carries the drop, which must not be the stable that unmaps. Left:

1. Stage one, a core pull request: delete `checkpointSkipMode` and `callAnswerUnlockMode` from `platform-config.entity.ts`, with a
   spec that the entity no longer maps them (the model is `platform-config-live-replays-unmapped.spec.ts`), and stop seeding them
   in `tools/dev-seed` (regenerate `infrastructure/dev/seed.sql`).
2. A core migration `NNN_drop_platform_config_answer_unlock_checkpoint_skip.sql`: `DROP CONSTRAINT IF EXISTS` for
   `"CHK_platform_config_checkpoint_skip_mode"` and `"CHK_platform_config_call_answer_unlock_mode"`, then `DROP COLUMN IF EXISTS` on
   both, headed `-- canari:hold-for-owner`, with its integration spec; classified with
   `bun infrastructure/local/migration-class.mjs --write`. It may share one file with the `live_replays_mode` drop
   ([entry](drop-live-replays-mode-column.md)) if both land in the same release. Its approval line in
   `infrastructure/migration-approvals.txt` is the owner's or the lead's, merged by hand.
3. COUNT BEFORE, read-only, on EACH estate: `SELECT checkpoint_skip_mode, call_answer_unlock_mode FROM platform_config WHERE id = 1;`
   must answer `on`, `on` (production read 2026-12-26).
4. In the migration's pull request: the dev seed's two values and CHECK predicates, and this entry deleted.
