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
-- No content, no text: an id, the post it names, who wrote it and when. `userId` is emptied by the
-- erasure of the account (the row stays, so an id stays unique and stays retired).
--
-- ADDITIVE: two new tables, nothing read or changed. Idempotent for CD: IF NOT EXISTS.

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

COMMIT;
