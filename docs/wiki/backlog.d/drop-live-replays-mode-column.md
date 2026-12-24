## P3 - drop `platform_config.live_replays_mode` and its CHECK

target: 1.12.5

The live replays switch was removed on 2026-12-24 ([live-replays](../live-replays.md#the-platform-switch-is-removed-2026-12-24)):
nothing reads or writes the column, the entity maps it as a documented dead column. It stays only because an image older
than that change reads it at every live start (a `DROP COLUMN` would make that image answer 500) and because the drop is a
HELD migration, which would block a stable.

**Condition:** `1.12.4` (the stable that stops reading the column) is out and is the oldest rollback target, so no image that reads the column can be rolled back to; the held approval line is merged BEFORE the release that carries the drop, which must not be `1.12.4`. Left:

1. A core migration `ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_live_replays_mode"` then
   `DROP COLUMN IF EXISTS live_replays_mode`, in `BEGIN`/`COMMIT` under `SET lock_timeout = '5s'`, headed
   `-- canari:hold-for-owner` like `027_drop_users_stripe_customer_id.sql`, with its ROLLBACK and LOCKS paragraphs. Classify it
   with `bun infrastructure/local/migration-class.mjs --write`; its approval line in `infrastructure/migration-approvals.txt`
   is the owner's or the lead's, merged by hand.
2. COUNT BEFORE, read-only, on EACH estate: `SELECT live_replays_mode FROM platform_config WHERE id = 1;` must answer `on` (read on both production and dev on 2026-12-24, before the switch stopped being read).
3. Delete the entity field, the dev seed's `live_replays_mode` value and its `CHK_platform_config_live_replays_mode` predicate
   in `tools/dev-seed` (regenerate `infrastructure/dev/seed.sql`), the legacy-compatibility shim row if its floor condition is
   met, and this entry.
