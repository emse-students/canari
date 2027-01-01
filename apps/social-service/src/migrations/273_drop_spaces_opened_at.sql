-- canari:hold-for-owner - DROPs: `spaces."openedAt"`.
--
-- Migration 273: stage two of the `openedAt` drop (backlog `social-spaces-audience-and-communities`,
-- docs/wiki/spaces-and-audiences-reform.md, WP-R5).
--
-- `spaces."openedAt"` (migration 071) is a `timestamptz NOT NULL DEFAULT now()`: the database stamped the moment
-- a space row was INSERTed. No code ever set it. Stage one (1.12.5, #5495) unmapped it: the entity, the view and
-- the wire no longer name it, and `prod-released` (`v1.12.5`) maps it nowhere, so no statement of the serving
-- image names the column.
-- WHAT IS DESTROYED, MEASURED READ-ONLY ON 2027-01-01: production `spaces` holds 6 rows and `openedAt` has ONE value
-- on all of them (min = max = 2026-10-07 00:17:01Z, one seed instant); dev holds 6 rows, also one instant
-- (2026-11-01 21:13Z). The values therefore carry NO information: they date a seed run, distinguish no space, and
-- nothing reads them. No other column or table carries them (stage one added no copy). To re-read before the run:
--   SELECT formation, campus, "openedAt" FROM spaces ORDER BY "openedAt";
--
-- ROLLBACK FLOOR. No image older than 1.12.5 may serve after this has run: it maps `openedAt` in its
-- INSERTs and SELECTs of `spaces`. ROLLBACK NOTE: the shape comes back with
--   ALTER TABLE spaces ADD COLUMN "openedAt" timestamptz NOT NULL DEFAULT now();
-- (the old values do not; every row would read the moment of the re-add). The deploy takes a backup right
-- before a held migration.
--
-- LOCKS. ACCESS EXCLUSIVE on `spaces` for a catalogue change alone (a dropped column is only marked dropped -
-- no scan, no rewrite), released at COMMIT; the migration gives up after 5 s rather than queue every space
-- read behind it. IDEMPOTENT: `IF EXISTS`. No CASCADE: a view or dependent that appeared should stop this
-- file loudly.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE spaces DROP COLUMN IF EXISTS "openedAt";

COMMIT;
