-- Migration 196: post_told - the durable "have I already told them about this post" of an ENTITY
-- post, for the repost audience (owner, 2026-12-03, amending D38; docs/wiki/profiles-and-access.md,
-- "The repost audience").
--
-- An association's repost tells the republisher's readers whom nothing has told about the post, and
-- tells each of them AT MOST ONCE per post, across the announcement and every repost. That needs a
-- fact no existing table holds reliably: `post_notifications` rows are purged after 90 days and
-- deleted by other paths (a comment's removal, a republication withdrawn, an erasure), and
-- `member_repost_notices` answers a narrower question (told through a MEMBER repost, and left
-- unrecorded for a reader who sees the post first-hand). This table is modelled on the latter, and
-- answers exactly one question.
--
-- One row per (post, recipient). `via` says who wrote it:
--   'announce' - the announcement sweep, in the SAME statement that reads its recipients
--                (`ANNOUNCE_ENTITY_RECIPIENTS_RECORDING_REPOSTS_SQL`), so the ledger is complete at
--                the instant `feedNotifiedAt` commits: no repost can read "announced, no rows";
--   'repost'   - an association's repost, `INSERT ... SELECT <audience> ON CONFLICT DO NOTHING
--                RETURNING`, so two reposts at once are ordered by the primary key;
--   'backfill' - this migration, from the bell rows of the last 90 days (see below).
-- A post that has NO 'announce' row was announced before this migration (or reached nobody): the
-- repost then tells only the readers it newly reaches, as before, never a reader the announcement
-- may have told and the bell has since forgotten.
--
-- The post's foreign key cascades, so a deleted post takes its ledger; the recipient's account
-- erasure deletes their rows (`account-erasure.ts`). `recipientId` has no foreign key: `users` is
-- core-service's table.
--
-- BACKFILL, additive and BOUNDED: every bell row of an announcing kind (association_post,
-- association_repost, member_repost, followed_post, campus_trend) about an ENTITY post becomes a
-- 'backfill' pair - at most the 90 days of rows the purge keeps (about 24,000 on production when
-- measured, 2026-11-03). It deletes and updates nothing; a replay finds every pair present and
-- writes nothing.
--
-- ROLLBACK: an image older than this migration never reads the table; a row written meanwhile is
-- inert. Forward-only by intent.
--
-- Idempotent for CD: IF NOT EXISTS, and ON CONFLICT DO NOTHING for the backfill.
--
-- LOCKS: the foreign key takes a SHARE ROW EXCLUSIVE lock on `posts` until COMMIT, so for the length
-- of this transaction - the backfill's scan of `post_notifications` included - every WRITE to
-- `posts` waits; reads are not blocked. If a long transaction holds `posts`, the migration gives up
-- after five seconds rather than queue every write behind its request; a re-run is safe.
SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS post_told (
    "postId"       uuid NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
    "recipientId"  varchar(255) NOT NULL,
    via            varchar(16) NOT NULL CHECK (via IN ('announce', 'repost', 'backfill')),
    "createdAt"    timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT "PK_post_told" PRIMARY KEY ("postId", "recipientId")
);
-- The erasure deletes by recipient; the primary key serves the repost.
CREATE INDEX IF NOT EXISTS "IDX_post_told_recipient" ON post_told ("recipientId");

INSERT INTO post_told ("postId", "recipientId", via)
SELECT DISTINCT n."postId"::uuid, n."recipientId", 'backfill'
  FROM post_notifications n
  JOIN posts p ON p.id::text = n."postId"
 WHERE n.type IN ('association_post', 'association_repost', 'member_repost', 'followed_post', 'campus_trend')
   AND p."associationId" IS NOT NULL
ON CONFLICT DO NOTHING;

COMMIT;
