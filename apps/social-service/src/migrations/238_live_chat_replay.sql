-- Migration 238: the chat of a live is kept WITH its replay (owner, 2026-12-17, "Garder comme la video";
-- docs/wiki/live-replays.md, "The chat is kept with the replay").
--
-- `live_chat_messages."replayPostId"`: the replay post a kept line hangs on, `ON DELETE CASCADE`: the
-- database itself deletes the line in the statement that deletes the post, whatever deletes the post
-- (the hourly expiry, the organiser's switch, a moderation removal, the broadcaster's account
-- erasure) - the line can never outlive its replay. NULL for every line of a live in progress and
-- for every line of a live that keeps no replay (those go with the live row, as before).
-- `live_chat_messages."atMs"`: where the line sits on the replay's time line, in ms from its first
-- segment, written once at publication. Both are NULL together or set together (the CHECK).
--
-- `live_chat_messages."replayConsent"`: CONSENT PER LINE, written at the send (the switch was on AND the
-- sending client drew the notice); only such a line is kept at publication. NOT NULL DEFAULT false is a
-- catalogue-only change (a constant default, no table rewrite).
--
-- ADDITIVE: three columns (two nullable, one with a constant default) (a catalogue change, no rewrite), a foreign key and a check added NOT
-- VALID then validated (no existing row has a value, so neither can fail; the scan takes a lock that
-- blocks neither reads nor writes), one index. No row is read or written. Idempotent for CD.
--
-- ROLLBACK. An older image ignores both columns and still deletes the chat at publication:
--   ALTER TABLE live_chat_messages DROP CONSTRAINT IF EXISTS live_chat_messages_replay_fk;
--   ALTER TABLE live_chat_messages DROP CONSTRAINT IF EXISTS live_chat_messages_replay_shape;
--   DROP INDEX IF EXISTS live_chat_messages_replay_idx;
--   ALTER TABLE live_chat_messages DROP COLUMN IF EXISTS "replayConsent";
--   ALTER TABLE live_chat_messages DROP COLUMN IF EXISTS "atMs";
--   ALTER TABLE live_chat_messages DROP COLUMN IF EXISTS "replayPostId";
-- (lines kept by this release would then be deleted by the older image's publication, never kept longer.)

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE live_chat_messages ADD COLUMN IF NOT EXISTS "replayPostId" uuid NULL;
ALTER TABLE live_chat_messages ADD COLUMN IF NOT EXISTS "atMs" integer NULL;
ALTER TABLE live_chat_messages ADD COLUMN IF NOT EXISTS "replayConsent" boolean NOT NULL DEFAULT false;

ALTER TABLE live_chat_messages DROP CONSTRAINT IF EXISTS live_chat_messages_replay_fk;
ALTER TABLE live_chat_messages ADD CONSTRAINT live_chat_messages_replay_fk
  FOREIGN KEY ("replayPostId") REFERENCES posts (id) ON DELETE CASCADE NOT VALID;
ALTER TABLE live_chat_messages VALIDATE CONSTRAINT live_chat_messages_replay_fk;

ALTER TABLE live_chat_messages DROP CONSTRAINT IF EXISTS live_chat_messages_replay_shape;
ALTER TABLE live_chat_messages ADD CONSTRAINT live_chat_messages_replay_shape
  CHECK (("replayPostId" IS NULL) = ("atMs" IS NULL) AND ("atMs" IS NULL OR "atMs" >= 0)) NOT VALID;
ALTER TABLE live_chat_messages VALIDATE CONSTRAINT live_chat_messages_replay_shape;

CREATE INDEX IF NOT EXISTS live_chat_messages_replay_idx
  ON live_chat_messages ("replayPostId", seq) WHERE "replayPostId" IS NOT NULL;

COMMIT;
