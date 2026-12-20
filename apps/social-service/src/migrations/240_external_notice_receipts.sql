-- Migration 240 : the receipts and the outbox of the notices an external site sends to Canari
-- (docs/wiki/migallery-notices.md).
--
-- `external_notice_receipts`: ONE row per (source, idempotency key) the receiver accepted. It is written in the SAME
-- transaction as the outbox rows below, by `INSERT ... ON CONFLICT DO NOTHING`: a conflict means "already seen"
-- (answered 200, nothing queued), a row is the licence to queue. It carries no person and no count per person: only
-- the source, the caller's batch key and how many recipients the batch held. Retention: 90 days (the purge in
-- GalleryNoticesService), three times MiGallery's 30-day horizon for a parked batch.
--
-- `external_notice_outbox`: one row per person TO NOTIFY, inserted with the receipt, deleted once chat-delivery
-- answered for it. A claim takes a LEASE (`claimedUntil`) and counts an attempt before the push; a failed row waits
-- for its lease (one retry a minute at most). A row is given up (`exhaustedAt`, accused in the log) only when it is
-- older than one hour AND attempted at least 3 times - by AGE, so a restart or a short outage never kills it - and
-- is then kept until the 90-day purge. The userId is a Canari account id, kept only while a push is owed.
--
-- ADDITIVE and plain (not held): two new tables, no existing row read or changed. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the tables:
--   DROP TABLE IF EXISTS external_notice_outbox;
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

CREATE TABLE IF NOT EXISTS external_notice_outbox (
  source varchar(32) NOT NULL,
  "idempotencyKey" varchar(36) NOT NULL,
  "userId" varchar(255) NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  "claimedUntil" timestamptz,
  "exhaustedAt" timestamptz,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, "idempotencyKey", "userId")
);

CREATE INDEX IF NOT EXISTS external_notice_outbox_pending_idx
  ON external_notice_outbox ("createdAt") WHERE "exhaustedAt" IS NULL;

COMMIT;
