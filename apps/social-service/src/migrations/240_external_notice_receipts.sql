-- Migration 240 : the receipts of the notices an external site sends to Canari (docs/wiki/migallery-notices.md).
--
-- `external_notice_receipts`: ONE row per (source, idempotency key) the receiver accepted, written by a single
-- `INSERT ... ON CONFLICT DO NOTHING` BEFORE any push leaves: a conflict means "already seen" (answered 200, nothing
-- sent), a row is the licence to send. It carries no person, no count per person, no photo: only the source name, the
-- caller's batch key and how many recipients the batch held. Retention: 90 days (the purge in
-- GalleryNoticesService), three times MiGallery's 30-day horizon for a parked batch.
--
-- ADDITIVE and plain (not held): one new table, no existing row read or changed. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the table:
--   DROP TABLE IF EXISTS external_notice_receipts;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS external_notice_receipts (
  source varchar(32) NOT NULL,
  "idempotencyKey" varchar(36) NOT NULL,
  "recipientCount" integer NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, "idempotencyKey")
);

CREATE INDEX IF NOT EXISTS external_notice_receipts_created_idx
  ON external_notice_receipts ("createdAt");

COMMIT;
