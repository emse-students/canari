-- Migration 204: the media delete outbox (owner decision 2026-12-09, docs/wiki/decisions/
-- owner-decisions-of-2026-12-09.md items 7 and 8).
--
-- Every delete of a stored image or vault document that used to be a best-effort HTTP call (logos,
-- event images, product and partner icons, form banners, community images, vault documents) now
-- writes ONE ROW here, in the same transaction as the change that made the object useless. A drain
-- retries each row until media-service confirms the delete, after re-checking that no table still
-- cites the id. The row is the durable state; nothing about it is a clock.
--
-- The table is named `media_delete_outbox` on purpose: the reference scan (`UnclassifiedMediaPass.
-- findReferences`) skips every `media_*` table, so a queued id is never read as "still cited".
--
-- ADDITIVE and plain (not held): one new table, no existing row read or changed. An older image never
-- reads it. Idempotent for CD.
--
-- ROLLBACK. Nothing but this migration's code reads or writes the table:
--   DROP TABLE IF EXISTS media_delete_outbox;

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS media_delete_outbox (
  "mediaId" UUID PRIMARY KEY,
  -- Why the object became useless, for the log line and the report (never a user's text).
  reason TEXT NOT NULL,
  -- True for a vault document: the media-service allowlist then admits class `association` too.
  vault BOOLEAN NOT NULL DEFAULT FALSE,
  attempts INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "lastAttemptAt" TIMESTAMPTZ
);
