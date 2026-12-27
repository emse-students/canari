-- Migration 257: THE COMMUNITY MODERATION JOURNAL (owner, 2026-12-06: a community's own moderation is
-- journaled for its co-moderators; owner, 2026-12-25 and 2026-12-26: only the community's CURRENT
-- moderators read it, a former moderator loses it even for his own lines, lines are kept 90 days by the
-- same weekly purge as every journal row; docs/wiki/decisions/2026-12-25/community-moderation-journal-readers-and-retention.md).
--
-- A community moderator's act (a member's nickname cleared, a member's message removed) is ONE more row
-- of `moderation_journal`, written by the same helper in the act's own transaction, with
-- "actedAs" = 'community' and "placeCommunityId" = the community. It is NEVER served by
-- `GET /api/moderation/journal` (no actor, no platform admin reads it there): its only door is the
-- community's own route, which asks the community's moderator grant at the read.
--
-- WHAT IT STORES: ids and kinds only. The server holds no community name in clear (sealed state) and
-- the journal adds none; a message's text is never copied (the row is dropped outright, the content is a
-- ciphertext anyway). "targetKind" 'community_msg' names the removed message, "parentId" its salon.
--
-- ADDITIVE: one nullable column, one partial index, three CHECKs widened (a list gains one value each,
-- every existing row still passes) and one CHECK that holds on every existing row ('community' is a new
-- value). No existing row is read or changed. Idempotent for CD.
--
-- ROLLING DEPLOY. Migrations run before the services are replaced, so for a short window the OLD image
-- still serves `GET /api/moderation/journal` without the new `actedAs <> 'community'` filter: a community
-- row (ids and kinds only, no name, no text) could briefly show in the global journal to whoever that
-- read already served. Accepted (lead, 2026-12-27): nothing writes a community row until the new image runs.
--
-- ROLLBACK. An older image never reads the column; the widened CHECKs only matter to a row it never writes:
--   DELETE FROM moderation_journal WHERE "actedAs" = 'community';
--   ALTER TABLE moderation_journal DROP CONSTRAINT IF EXISTS "CHK_moderation_journal_community_place";
--   DROP INDEX IF EXISTS "IDX_moderation_journal_community";
--   ALTER TABLE moderation_journal DROP COLUMN IF EXISTS "placeCommunityId";
--   (then re-add the three CHECKs of migration 195 without their new value)
--
-- LOCKS. ALTER TABLE takes ACCESS EXCLUSIVE for the ADD COLUMN (metadata only) and the CHECK re-validation
-- scans the table, which holds at most 90 days of acts; the migration gives up after 5 s all the same.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE moderation_journal ADD COLUMN IF NOT EXISTS "placeCommunityId" uuid;

ALTER TABLE moderation_journal DROP CONSTRAINT IF EXISTS "CHK_moderation_journal_act";
ALTER TABLE moderation_journal ADD CONSTRAINT "CHK_moderation_journal_act" CHECK (act IN (
  'report_reviewed', 'report_dismissed',
  'user_muted', 'user_unmuted',
  'post_hidden', 'post_unhidden', 'post_unmasked', 'post_deleted',
  'comment_removed', 'comment_hidden', 'comment_restored',
  'live_cut', 'live_ended', 'live_viewer_removed', 'live_chat_line_hidden',
  'broadcaster_withdrawn', 'broadcaster_reinstated',
  'game_score_removed', 'game_banned', 'game_unbanned',
  'nickname_cleared',
  'moderation_read',
  'community_message_removed'
));

ALTER TABLE moderation_journal DROP CONSTRAINT IF EXISTS "CHK_moderation_journal_acted_as";
ALTER TABLE moderation_journal ADD CONSTRAINT "CHK_moderation_journal_acted_as"
  CHECK ("actedAs" IN ('platform', 'moderator', 'bureau', 'author', 'community'));

-- ('community_msg' fits the varchar(16) column of 195: no ALTER TYPE, so the file stays schema-only.)

ALTER TABLE moderation_journal DROP CONSTRAINT IF EXISTS "CHK_moderation_journal_target_kind";
ALTER TABLE moderation_journal ADD CONSTRAINT "CHK_moderation_journal_target_kind" CHECK ("targetKind" IN (
  'post', 'comment', 'live', 'live_chat', 'user', 'report', 'game_score', 'community_msg'
));

-- A community row always names its community: a row with none could be read by nobody.
ALTER TABLE moderation_journal DROP CONSTRAINT IF EXISTS "CHK_moderation_journal_community_place";
ALTER TABLE moderation_journal ADD CONSTRAINT "CHK_moderation_journal_community_place"
  CHECK ("actedAs" <> 'community' OR "placeCommunityId" IS NOT NULL);

-- The community's read pages newest first.
CREATE INDEX IF NOT EXISTS "IDX_moderation_journal_community"
  ON moderation_journal ("placeCommunityId", "createdAt" DESC, id DESC) WHERE "placeCommunityId" IS NOT NULL;

COMMIT;
