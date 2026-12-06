-- Migration 199 : the ids a queued comment or edit is sent under (2026-12-06).
--
-- docs/wiki/services/social-service.md, "A queued comment or edit is the same write twice". The app's
-- publish queue mints a comment's id (a comment carrying a picture is sent after the picture is
-- uploaded) and an edit's id on the device and sends them again until an answer arrives, so a resend
-- of something the member deleted or withdrew meanwhile - or that moderation removed - would bring it
-- back.
--
-- 1. `comment_client_ids`: ONE ROW PER CLIENT-MINTED COMMENT ID, ACROSS EVERY POST. A comment lives
--    inside its post's jsonb array, so nothing else makes its id unique beyond that post - and
--    moderation looks a comment up by id alone, so two posts holding one id would let a report or a
--    delete reach the other writer's comment. The row is the claim: written under the post's lock,
--    it names the post and the writer, so a replay needs the same writer AND the same post and
--    anything else is a 409. `deletedAt` is set when the comment goes (the writer's delete, a
--    withdrawal, a moderator's removal, a prune): a create under such an id is a 410.
-- 2. `queued_edit_ids`: the same for an EDIT's id. `appliedAt` is set in the transaction that saved
--    the edit, `retiredAt` by the withdrawal of a deleted queued edit; the two never both hold, and
--    the row lock the edit takes decides, deterministically, which of the two came first.
--
-- 3. EVERY comment is claimed, the server-minted ones included, and the comments written before the
--    table are claimed by the backfill below: so "does another post hold this id" is the primary
--    key's answer, never a scan of every post's jsonb array under the post's lock.
-- 4. A CLAIM LIVES AS LONG AS ITS POST: a trigger AFTER DELETE ON posts deletes the rows naming it,
--    so EVERY hard delete path (the service's delete, the account erasure, the reel retention, a
--    cascade, any path added later) forgets them with nothing for a writer to remember. It is a
--    trigger and not a foreign key on purpose: a key makes each claim insert take `FOR KEY SHARE` on
--    the post row, and two edits of one post would each hold it while asking for `FOR UPDATE` - a
--    deadlock PostgreSQL resolves by killing one of them.
--
-- No content, no text: an id, the post it names, who wrote it and when. `userId` is emptied by the
-- erasure of the account (the row stays while the post does, so an id stays unique and retired). The
-- backfill below claims the comments of ERASED writers too: their stored `userId` is the
-- deleted-account sentinel, which the backfill writes as NULL, as the erasure does on a claim.
--
-- canari:hold-for-owner: a trigger body that DELETEs, and a write lock on `posts` held for the whole
-- backfill (see LOCKS). Held until the cost is measured on dev, on the prod copy, before any stable.
--
-- ADDITIVE IN WHAT IT CHANGES, NOT IN WHAT IT COSTS: two new tables, their indexes, a function and a
-- trigger; the backfill only READS `posts` and writes the new table. Idempotent for CD: IF NOT EXISTS,
-- CREATE OR REPLACE, DROP TRIGGER IF EXISTS before CREATE TRIGGER, and the backfill is
-- `ON CONFLICT DO NOTHING`. The trigger body DELETEs claim rows (only ever the ones naming the deleted
-- post), which is why the hold library judges the file non-additive.
-- LOCKS, STATED PLAINLY: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on `posts` (reads go on, EVERY write
-- to `posts` waits) and it is released only at COMMIT. The trigger is created BEFORE the backfill, in
-- the same transaction, on purpose: a post deleted between the two would otherwise leave a claim
-- nobody removes. So the lock is held through the WHOLE backfill - one pass over every post's
-- comments - and posts are not writable until it ends. The cost is proportional to the size of
-- `posts.comments` and is to be MEASURED on dev (the prod copy) before any stable. The migration gives
-- up after 5 s rather than queue behind a long transaction (`lock_timeout`).

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS comment_client_ids (
  id          uuid        PRIMARY KEY,
  "postId"    uuid        NOT NULL,
  "userId"    varchar,
  "deletedAt" timestamptz
);

CREATE TABLE IF NOT EXISTS queued_edit_ids (
  id          uuid        PRIMARY KEY,
  "postId"    uuid        NOT NULL,
  "userId"    varchar,
  "appliedAt" timestamptz,
  "retiredAt" timestamptz
);

-- The erasure of an account finds its rows by `userId`, a post's delete by `postId`.
CREATE INDEX IF NOT EXISTS comment_client_ids_user_idx ON comment_client_ids ("userId");
CREATE INDEX IF NOT EXISTS comment_client_ids_post_idx ON comment_client_ids ("postId");
CREATE INDEX IF NOT EXISTS queued_edit_ids_user_idx ON queued_edit_ids ("userId");
CREATE INDEX IF NOT EXISTS queued_edit_ids_post_idx ON queued_edit_ids ("postId");

CREATE OR REPLACE FUNCTION forget_queued_write_ids() RETURNS trigger AS $$
BEGIN
  DELETE FROM comment_client_ids WHERE "postId" = OLD.id;
  DELETE FROM queued_edit_ids WHERE "postId" = OLD.id;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS posts_forget_queued_write_ids ON posts;
CREATE TRIGGER posts_forget_queued_write_ids
  AFTER DELETE ON posts
  FOR EACH ROW EXECUTE FUNCTION forget_queued_write_ids();

-- The comments that exist now: one claim each, live, naming the post and its writer. A legacy id
-- that is not a uuid cannot collide with a claim (the column is a uuid), so it is skipped.
-- An erased writer's comment stores the deleted-account sentinel as its userId while the erasure
-- writes NULL on a claim, so the sentinel (`[deleted]`, or `[deleted]:<row id>`) is claimed as NULL.
INSERT INTO comment_client_ids (id, "postId", "userId")
SELECT (c->>'id')::uuid, p.id,
       CASE WHEN c->>'userId' = '[deleted]' OR c->>'userId' LIKE '[deleted]:%'
            THEN NULL ELSE c->>'userId' END
  FROM posts p
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(p.comments) = 'array' THEN p.comments ELSE '[]'::jsonb END
  ) AS c
 WHERE c->>'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
ON CONFLICT (id) DO NOTHING;

COMMIT;
