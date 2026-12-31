-- Migration 271: the schema keeps membership tier keys unique (backlog entry held-migrations-and-dead-schema).
--
-- A tier key (`association_products."variantKey"`) is kept unique per association by the application:
-- an advisory lock around the sibling read and the insert for a derived key, and a read-then-insert
-- check (`assertVariantKeyFree`) for a key typed by an older client, which holds no lock. Two partial
-- UNIQUE indexes make the schema say it too, so a race between two typed creates can no longer leave
-- two tiers sharing a key (their derived tags would be the same name):
--   UQ_association_products_membership_tier_key   ("associationId", "variantKey") for a NAMED tier;
--   UQ_association_products_membership_base_tier  ("associationId") for the base tier (NULL key).
-- Two indexes, not one, because NULLs are distinct in a unique index: the second is what refuses a
-- second base tier. The scope is the application's: every membership product, active or not.
--
-- COUNT BEFORE: tools/read-only-sql/membership-tier-key-duplicates.sql, run read-only on dev and on
-- production on 2026-12-31: 0 duplicated keys on both (both queries), so the build cannot fail on data.
-- If it ever does (a duplicate created since), the unique index build aborts and the deploy stops
-- before this file is recorded: settle the duplicates, then re-run.
--
-- canari:hold-for-owner: a unique index build can refuse existing rows and holds a SHARE lock while it runs, so the
-- author marks it for review. Held until the owner or the lead under the 2026-11-03 delegation merges its approval line.
--
-- Migration-only: TypeORM's `@Index` is not declared for these (a WHERE clause the entity does not
-- carry, as `UQ_post_notifications_erasure`), and `synchronize` never drops them.
--
-- LOCKS: CREATE UNIQUE INDEX takes SHARE on `association_products` (reads go on, writes wait) while it
-- builds; the table holds one row per product (hundreds), so the wait is milliseconds. Not
-- CONCURRENTLY: the CD migration step runs each file inside a transaction. The migration gives up
-- after 5 s (`lock_timeout`) rather than queue behind a long transaction. Idempotent: IF NOT EXISTS.
--
-- ROLLBACK floor: none needed. An older image never names either index and its application check
-- still holds; dropping them is free:
--   DROP INDEX IF EXISTS "UQ_association_products_membership_tier_key";
--   DROP INDEX IF EXISTS "UQ_association_products_membership_base_tier";

BEGIN;

SET lock_timeout = '5s';

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_association_products_membership_tier_key"
  ON association_products ("associationId", "variantKey")
  WHERE type = 'membership';

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_association_products_membership_base_tier"
  ON association_products ("associationId")
  WHERE type = 'membership' AND "variantKey" IS NULL;

COMMIT;
