-- Migration 234 : the VSS referents' notes, slice 3b (docs/wiki/protocols/vss-notes.md).
--
-- `vss_dossier_notes`: a dossier's SECOND log, the referents' private notes, signed and encrypted, one row
-- per entry, in order. Never sealed to the depositor and never served on their routes. It goes with its
-- dossier (ON DELETE CASCADE): retention and erasure are the dossier's.
--
-- NO TIME AND NO SERIAL ID, as for the dossier's own entries (migration 222): a timestamp beside a note
-- would date the referents' work on a report.
--
-- ADDITIVE and plain (not held): one new table, no existing row read or changed. The routes stay closed
-- (404) behind `VSS_ENABLED`. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the table:
--   DROP TABLE IF EXISTS vss_dossier_notes;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS vss_dossier_notes (
  "dossierId" bytea NOT NULL REFERENCES vss_dossiers ("id") ON DELETE CASCADE,
  "seq" integer NOT NULL,
  "entry" bytea NOT NULL,
  PRIMARY KEY ("dossierId", "seq")
);

COMMIT;
