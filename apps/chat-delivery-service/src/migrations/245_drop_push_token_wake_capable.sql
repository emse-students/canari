-- canari:hold-for-owner - a DROP COLUMN: `push_token."wakeCapable"`, the legacy wake boolean.
--
-- Migration 245: the retired `wakeCapable` column of the push registrations goes (WP-W3c, last step).
--
-- WHAT IS DESTROYED. The column held a boolean written by migration 045 for the first content-free wake
-- (`wake: true` in the registration body). Since migration 046 the one capability is `wakeVersion`
-- (an integer), and every sender reads it alone since 1.12.2 (step 1, no reader). Nothing reads the
-- boolean and, since 1.12.4, nothing writes it (step 2, #5358: the entity no longer maps it). On
-- 2026-12-22 a read-only count on production found no row with `wakeVersion >= 1` and `wakeCapable`
-- false, so the boolean never carried a fact `wakeVersion` lacks.
--
-- COUNT BEFORE (read-only, on the estate about to run it; it must be 0, else stop). SETTLED: the
-- lead's production reading of 2026-12-28 was 0, and dev's was 0, so this step is done:
--   SELECT count(*) FROM push_token WHERE "wakeVersion" >= 1 AND "wakeCapable" = false;
--
-- WHY IT IS SAFE NOW. Step 2 (#5358) is an ancestor of `prod-released` (`v1.12.4`), and dev serves
-- it (dev floor: `v1.12.4-alpha.1`). Migrations apply BEFORE the rolling replacement; the image
-- before the unmapping (1.12.3) still WRITES the column on every registration, so the drop waited for
-- the release AFTER the one carrying step 2. `migration-drop-column.test.mjs` fails a drop of a
-- column `prod-released` still maps.
--
-- ROLLBACK FLOOR, FOR GOOD. No image older than `v1.12.4` (on dev, older than `v1.12.4-alpha.1`) may
-- serve after this has run: an older image upserts the column on every registration and fails it. The
-- shape comes back with
--   ALTER TABLE push_token ADD COLUMN IF NOT EXISTS "wakeCapable" boolean NOT NULL DEFAULT false;
-- and the deploy takes a backup right before a held migration.
--
-- LOCKS. ACCESS EXCLUSIVE on `push_token` for a catalogue change alone (a dropped column is only
-- marked dropped - no scan, no rewrite), released at COMMIT. Every send reads this table to find its
-- destinations, so a request holding a lock makes the migration give up after 5 s rather than queue
-- them all behind it; the re-run is safe.
--
-- IDEMPOTENT: `DROP COLUMN IF EXISTS`. No CASCADE: no index, view or constraint names the column,
-- and one that did should stop this file loudly rather than go with it.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE push_token DROP COLUMN IF EXISTS "wakeCapable";

COMMIT;
