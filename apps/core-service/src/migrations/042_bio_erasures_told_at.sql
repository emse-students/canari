-- Migration 042: whether the person whose bio a moderator erased has been TOLD (owner decision 16,
-- 2026-11-15: "the person is told (decision 14)"; docs/wiki/moderation-and-blocking.md, "A moderator
-- erases a bio" and "The notice of a moderation act").
--
-- The notice lives in social-service, a different database, so it cannot join the erasure's
-- transaction. core-service asks social-service for it AFTER it commits the erasure, and this column is
-- the DURABLE STATE that makes the asking retryable: NULL = owed, a timestamp = social-service answered
-- (`told`, `already` or `skipped`). `BioErasureNoticeService` asks right after the erasure and sweeps
-- the NULL rows hourly. The question itself is idempotent on the row id, so a lost answer asked again
-- writes nothing twice.
--
-- BACKFILL: an erasure made before the notice existed is never told weeks later - it is marked told at
-- its own date. The cutoff is a literal instant, not "every NULL row", so a replay of this file cannot
-- mark an erasure that is genuinely owed as told.
--
-- ADDITIVE ONLY: a nullable column and a partial index. A release that predates them never reads
-- them, so a rollback is safe.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

SET lock_timeout = '5s';

ALTER TABLE bio_erasures ADD COLUMN IF NOT EXISTS "toldAt" TIMESTAMPTZ;

UPDATE bio_erasures
   SET "toldAt" = "erasedAt"
 WHERE "toldAt" IS NULL AND "erasedAt" < TIMESTAMPTZ '2026-12-06 00:00:00+00';

CREATE INDEX IF NOT EXISTS "IDX_bio_erasures_untold"
  ON bio_erasures ("erasedAt")
  WHERE "toldAt" IS NULL;
