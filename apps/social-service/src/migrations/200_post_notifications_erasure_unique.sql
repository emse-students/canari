-- Migration 200: one bell notice per erased bio, from the schema (decision 16, 2026-12-06).
--
-- `noticeBioErased` (moderation/moderation-notice.ts) writes a `moderation_notice` row whose
-- `meta.erasureId` is the id of the core-service `bio_erasures` row it tells. core-service asks again
-- until it has an answer, so the question is asked twice by design; this partial UNIQUE index is what
-- makes the second ask write nothing - `INSERT ... ON CONFLICT DO NOTHING` - however the two
-- transactions interleave. No application lock, no read-then-write.
--
-- The index covers ONLY rows that carry an `erasureId`, which no existing row does (every other
-- `moderation_notice` row is written from a journal row and has none), so it cannot fail on existing
-- data. docs/wiki/moderation-and-blocking.md, "The person is told of an erased bio".
--
-- Migration-only, like `UQ_moderation_journal_read`: TypeORM's `@Index` cannot express an expression
-- key with a WHERE clause, so the entity does not declare it (and `synchronize` never drops it).
--
-- Additive: an index, no column, no data rewrite. Idempotent: IF NOT EXISTS. Not CONCURRENTLY - the CD
-- migration step runs each file inside a transaction (as 126). ROLLBACK: an older image never names the
-- index; dropping it is free.

BEGIN;

SET lock_timeout = '5s';

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_post_notifications_erasure"
  ON post_notifications ((meta->>'erasureId'))
  WHERE type = 'moderation_notice' AND meta->>'erasureId' IS NOT NULL;

COMMIT;
