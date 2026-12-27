-- Migration 258: the clear revision of a community nickname, and the text a nickname report carries
-- (sealed-names, the nicknames' step; docs/wiki/protocols/sealed-nicknames.md).
--
-- ADDITIVE ONLY: two defaulted or nullable columns, nothing read, rewritten or dropped, no index.
--
--   channel_members."nicknameRev"  bigint NOT NULL DEFAULT 0. Bumped in the SAME statement as every
--      plaintext nickname write (`CommunityNicknamesService.writeNickname`), so the server's order of
--      a member's nickname lives in a CLEAR column a sealed record can be compared with without being
--      opened (a record's `basedOnPlainRev`, as the names' `plainRev` columns of migration 241). The
--      existing `nicknameSetAt` keeps dating a version (it is what a report names); the revision is
--      the counter a writer seals against, and it never repeats where two writes share a millisecond.
--
--   content_reports."carriedText"  varchar(400), NULL. The nickname text the REPORTER'S device read
--      and sends with its report (a nickname report only), so a moderator can still read what was
--      reported once the server holds no plaintext to look it up in. It is the reporter's WORD, never
--      the server's: a moderator's own device, which holds the community's key, can open the sealed
--      record and compare. Kept only while the report is pending: every statement that closes a
--      nickname report clears it, so it does not outlive the handling; a handled report is purged by
--      the weekly sweep as every report is. Read by nothing before the plaintext is gone.
--
-- ROLLING DEPLOY. Between the migration and the new image, the running image never names either
-- column: its nickname writes leave "nicknameRev" at its old value (a write by the OLD image is a
-- version change the new image only sees by "nicknameSetAt", which is why that column keeps dating
-- a version) and its reports carry no text. Nothing reads the revision before the writers' step.
--
-- Idempotent: IF NOT EXISTS throughout, so a replay changes nothing.
--
-- ROLLBACK. An older image never reads the columns:
--   ALTER TABLE channel_members DROP COLUMN IF EXISTS "nicknameRev";
--   ALTER TABLE content_reports DROP COLUMN IF EXISTS "carriedText";

SET lock_timeout = '5s';

ALTER TABLE channel_members ADD COLUMN IF NOT EXISTS "nicknameRev" bigint NOT NULL DEFAULT '0';
ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS "carriedText" varchar(400);
