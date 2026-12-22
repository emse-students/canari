-- Migration 233 : the VSS reporting scheme, attachments (docs/wiki/protocols/vss-attachments.md).
--
-- `vss_dossier_blobs`: one encrypted chunk of a file attached to a report. `blobId` is 16 random bytes
-- the depositor's app drew; the key and the name are inside the sealed report, never here. Every chunk
-- is the same size, and a file is padded to a size class, so a row says no more than "a dossier holds
-- a file of about this size". Written with the follow-up code only; read by that code and by the
-- dossier's readers. Gone with the dossier (`ON DELETE CASCADE`).
--
-- NO TIME FINER THAN A WEEK AND NO SERIAL ID, as for the entries (migration 222).
--
-- ADDITIVE and plain (not held): a new table, no existing row read or changed. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the table:
--   DROP TABLE IF EXISTS vss_dossier_blobs;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS vss_dossier_blobs (
  "dossierId" bytea NOT NULL REFERENCES vss_dossiers ("id") ON DELETE CASCADE,
  "blobId" bytea NOT NULL,
  "count" integer NOT NULL,
  "index" integer NOT NULL,
  "data" bytea NOT NULL,
  "week" date NOT NULL,
  PRIMARY KEY ("dossierId", "blobId", "index")
);

COMMIT;
