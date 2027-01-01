-- canari:hold-for-owner - DROPs: `spaces."openedAt"`.
--
-- Migration 272: stage two of the `openedAt` drop (backlog `social-spaces-audience-and-communities`,
-- docs/wiki/spaces-and-audiences-reform.md, WP-R5).
--
-- `spaces."openedAt"` (migration 071) stamped when a formation x campus pair was first opened. Since D17 was
-- relaxed every one of the ten pairs exists from the seed, so the stamp carries no information. Stage one
-- (1.12.5) unmapped it: the entity, the view and the wire no longer name it, and `prod-released` (`v1.12.5`)
-- maps it nowhere, so no statement of the serving image names the column.
-- WHAT IS DESTROYED: ten identical-in-meaning timestamps (the moment the seed ran); nothing reads them.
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
