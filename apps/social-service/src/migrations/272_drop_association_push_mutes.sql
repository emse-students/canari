-- canari:hold-for-owner - DROPs: the table `association_push_mutes` and the function `canari_push_mute_to_bell()`.
--
-- Migration 272: stage two of the legacy per-association mute (migration 080). Migration 143 folded every
-- row into `account_bells` (a mute is level `none`) and installed a mirror trigger for images older than
-- it; since stage one (1.12.5) NO code names the table (`AccountBellsService.setLevel`, a new follow's
-- reset, the account erasure and the export stopped), and `prod-released` (`v1.12.5`) is that image, so no
-- statement of the serving image names it any more.
--
-- WHAT IS DESTROYED. The rows of `association_push_mutes`: an account id and an association id, no
-- content. Every one was copied into `account_bells` by 143 (or mirrored by the trigger), which is the
-- store read today. READ FIRST if it matters:
--   SELECT count(*) FROM association_push_mutes;
-- Rows of accounts erased between stage one and this drop go with the table, which closes the erasure
-- window the owner accepted on 2026-12-29 (docs/wiki/compliance/register-of-processing.md).
--
-- COUNT BEFORE, read-only on 2027-01-01 (lead): production held 4 rows, ALL with a matching `account_bells`
-- row at level `none` (the LEFT JOIN for a bell IS DISTINCT FROM `none` returned 0 rows, trigger
-- `canari_push_mute_to_bell` present), so the drop loses no user choice; dev held 0 rows.
--
-- ROLLBACK FLOOR, FOR GOOD. No image older than stage one (`v1.12.5` is the floor) may serve after this
-- has run: the older `setLevel` deletes from the table and would fail every bell write. ROLLBACK NOTE, the
-- shape comes back with migration 080's CREATE TABLE (the rows do not: `account_bells` holds them) and
-- migration 143's function and trigger; the deploy takes a backup right before a held migration.
--
-- LOCKS. `DROP TRIGGER` and `DROP TABLE` take ACCESS EXCLUSIVE on a table nothing reads or writes; the
-- migration gives up after 5 s rather than queue behind a long transaction. Dropping the table removes
-- its trigger but NOT the trigger function, so the function is dropped explicitly, after the trigger.
-- IDEMPOTENT: `IF EXISTS` on every statement (`DROP TRIGGER ... ON` needs the table, so a guard tests
-- it). No CASCADE: a view or dependent that appeared should stop this file loudly.

SET lock_timeout = '5s';

BEGIN;

DO $$
BEGIN
    IF to_regclass('association_push_mutes') IS NOT NULL THEN
        DROP TRIGGER IF EXISTS canari_push_mute_to_bell ON association_push_mutes;
    END IF;
END
$$;

DROP FUNCTION IF EXISTS canari_push_mute_to_bell();

DROP TABLE IF EXISTS association_push_mutes;

COMMIT;
