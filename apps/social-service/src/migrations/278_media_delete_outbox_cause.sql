-- Migration 278: why a delete is owed, as a code (the drain's dry-run report groups by it).
--
-- WHY. `reason` is a sentence for the log and can carry an id (an association's), so a report grouped
-- by it gave one bucket per association and no split by cause. The code is written where the delete is
-- queued; `reason` stays as the detail.
--
-- ADDITIVE and plain (not held): one column with a constant default, no table rewrite, no row read.
-- An older image never names it: its inserts take the default. Idempotent for CD.
--
-- ROLLBACK: nothing but this release reads it:
--   ALTER TABLE media_delete_outbox DROP COLUMN IF EXISTS cause;

SET lock_timeout = '5s';

ALTER TABLE media_delete_outbox ADD COLUMN IF NOT EXISTS cause VARCHAR(16) NOT NULL DEFAULT 'unrecorded';
