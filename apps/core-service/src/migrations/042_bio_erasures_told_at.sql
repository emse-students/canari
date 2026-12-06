-- Migration 042: whether the person whose bio a moderator erased has been TOLD (owner decision 16,
-- 2026-11-15: "the person is told (decision 14)"; docs/wiki/moderation-and-blocking.md, "A moderator
-- erases a bio" and "The person is told of an erased bio").
--
-- The notice lives in social-service, a different database, so it cannot join the erasure's
-- transaction. core-service asks social-service for it AFTER it commits the erasure, and these columns
-- are the DURABLE STATE that makes the asking retryable:
--
--   toldAt        NULL = owed; a timestamp = social-service answered (`told`, `already` or `skipped`),
--                 or the erasure was the person's own (nothing to tell). `BioErasureNoticeService`
--                 asks right after the erasure and sweeps the NULL rows hourly. The question is
--                 idempotent on the row id (a unique key of the bell row), so a lost answer asked
--                 again writes nothing twice.
--   placeKind,    the PLACE the moderator acted from, read when the authority was proven (the scope
--   placeName     answer of social-service; the platform for a platform admin) and kept with the act,
--                 so the notice - possibly retried days later - never re-resolves a membership that
--                 may have changed. What acted, never who: no actor id travels to the notice.
--   reasonShown   whether the erasing moderator was TOLD, by the dialog, that the person reads the
--                 reason (the client sends `reasonShown: true` from the build that says so). FALSE for an
--                 older build and for any row written by a core that predates this column (the deploy
--                 window): the notice then carries NO reason - the person is still told which place
--                 acted, but never reads words their author wrote believing they were kept on record.
--   attempts,     how many times the telling failed and when it was last tried: the sweep takes the
--   lastTriedAt   least recently tried first, so a row that can never succeed cannot starve newer
--                 ones, and escalates to an ERROR after a few attempts.
--
-- BACKFILL: EVERY ROW EXISTING WHEN THIS MIGRATION APPLIES IS MARKED TOLD. Those erasures were made
-- under a dialog that said the reason was only kept on record; their authors never agreed to the
-- person reading it, so nobody is told retroactively. The migration runs once per estate (the ledger),
-- so "every row now" is deterministic; the rows written afterwards start with NULL.
--
-- ADDITIVE ONLY: nullable columns, a counter with a default, and a partial index. A release that
-- predates them never reads them, so a rollback is safe.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

BEGIN;

SET lock_timeout = '5s';

ALTER TABLE bio_erasures
  ADD COLUMN IF NOT EXISTS "toldAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "placeKind" VARCHAR(16),
  ADD COLUMN IF NOT EXISTS "placeName" TEXT,
  ADD COLUMN IF NOT EXISTS "reasonShown" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lastTriedAt" TIMESTAMPTZ;

UPDATE bio_erasures SET "toldAt" = "erasedAt" WHERE "toldAt" IS NULL;

CREATE INDEX IF NOT EXISTS "IDX_bio_erasures_untold"
  ON bio_erasures ("lastTriedAt" NULLS FIRST, "erasedAt")
  WHERE "toldAt" IS NULL;

COMMIT;
