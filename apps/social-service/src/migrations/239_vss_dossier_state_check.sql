-- Migration 239 : the four states of a VSS dossier and no other (follows 237, docs/wiki/vss-reporting.md).
--
-- A CHECK constraint on "state", added only when absent so a second run is a no-op. It is its own
-- migration because a DO block cannot be replayed by the local migration runner (it is classified
-- `skip`), and 237's columns and tables must be.
--
-- ADDITIVE: no row is read or changed; every existing value is one of the four (the column was added by
-- 237 with the default 'received', and only the service writes it).
--
-- ROLLBACK. An older image never reads it:
--   ALTER TABLE vss_dossiers DROP CONSTRAINT IF EXISTS vss_dossiers_state_check;

SET lock_timeout = '5s';

BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'vss_dossiers_state_check' AND conrelid = 'vss_dossiers'::regclass
  ) THEN
    ALTER TABLE vss_dossiers ADD CONSTRAINT vss_dossiers_state_check
      CHECK ("state" IN ('received', 'taken', 'closed', 'withdrawn'));
  END IF;
END
$$;

COMMIT;
