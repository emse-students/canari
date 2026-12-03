-- Migration 195: the moderation journal - every moderation act, visible to the actor's peers (owner,
-- 2026-11-15, decision 13: "Oui, visible des pairs"; docs/wiki/moderation-authority.md#the-journal-and-the-notice,
-- docs/wiki/backlog.d/p2-every-moderation-act-is-journaled-for-its-peers.md).
--
-- ONE ROW PER ACT, APPEND-ONLY. Written by ONE helper (`moderation/moderation-journal.ts`,
-- `journalModerationAct`) in the SAME transaction as the act wherever the act is a database write, so
-- an act that rolls back leaves no row and an act that commits always has one. Read by
-- `GET /api/moderation/journal`, filtered per place (`JOURNAL_VISIBLE_SQL`). Nothing else writes it:
-- the account erasure anonymises its account columns, the weekly cron deletes a row 90 days after the
-- act (the handled reports' window, `purgeModerationJournal`), and `moderation-journal.spec.ts` asserts
-- no third statement touches it.
--
-- - act: what was done (the CHECK below is the list; a new act widens it in its own migration).
-- - "actedAs": the authority the actor used - `platform` (a platform admin), `moderator` (a BDE's or
--   an institution's `MODERATE` member), `bureau` (a `POST_AS_ASSO` holder of the place's association,
--   acting as its owner), `author` (the author of a personal post or live, on their own place).
-- - "targetKind" / "targetId": what the act touched; "parentId" the post a comment sits under, or
--   the live a chat line belongs to.
-- - "placeAssociationId" / "placeAuthorId": the PLACE, captured at the act so a target deleted since
--   keeps its scope - the association the content is published in the name of, or (for a personal one)
--   its author; for an act on a person, the person. "publisherAssociationId": a comment's own name,
--   when it speaks for an association (a comment is judged by its post AND by its publisher).
-- - "actorId": who acted. reason: when the act carries one.
--
-- The moderation read (`moderation_read`) is journaled ONCE per (actor, target): the partial unique
-- index makes a repeat `ON CONFLICT DO NOTHING` - durable state, never a clock.
--
-- No foreign key: `users` is core-service's, and the place must outlive the content it scopes.
--
-- ADDITIVE: one new table and its indexes, no existing row read or changed.
--
-- ROLLBACK. An older image never reads the table:
--   DROP TABLE IF EXISTS moderation_journal;
--
-- LOCKS. CREATE TABLE of a new table with no foreign key takes no lock another table feels; the
-- migration gives up after 5 s all the same. IDEMPOTENT: IF NOT EXISTS.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS moderation_journal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  act varchar(40) NOT NULL,
  "actedAs" varchar(16) NOT NULL,
  "targetKind" varchar(16) NOT NULL,
  "targetId" varchar(255) NOT NULL,
  "parentId" varchar(255),
  "placeAssociationId" uuid,
  "placeAuthorId" varchar(255),
  "publisherAssociationId" uuid,
  "actorId" varchar(255) NOT NULL,
  reason text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "CHK_moderation_journal_act" CHECK (act IN (
    'report_reviewed', 'report_dismissed',
    'user_muted', 'user_unmuted',
    'post_hidden', 'post_unhidden', 'post_unmasked', 'post_deleted',
    'comment_removed', 'comment_hidden', 'comment_restored',
    'live_cut', 'live_ended', 'live_viewer_removed', 'live_chat_line_hidden',
    'broadcaster_withdrawn', 'broadcaster_reinstated',
    'game_score_removed', 'game_banned', 'game_unbanned',
    'nickname_cleared',
    'moderation_read'
  )),
  CONSTRAINT "CHK_moderation_journal_acted_as" CHECK ("actedAs" IN ('platform', 'moderator', 'bureau', 'author')),
  CONSTRAINT "CHK_moderation_journal_target_kind" CHECK ("targetKind" IN (
    'post', 'comment', 'live', 'live_chat', 'user', 'report', 'game_score'
  ))
);

-- The read pages newest first; the retention deletes by age.
CREATE INDEX IF NOT EXISTS "IDX_moderation_journal_created" ON moderation_journal ("createdAt" DESC, id DESC);
-- The erasure finds an account's rows by column.
CREATE INDEX IF NOT EXISTS "IDX_moderation_journal_actor" ON moderation_journal ("actorId");
CREATE INDEX IF NOT EXISTS "IDX_moderation_journal_place_author" ON moderation_journal ("placeAuthorId");
-- A moderation read is journaled once per actor and target.
CREATE UNIQUE INDEX IF NOT EXISTS "UQ_moderation_journal_read"
  ON moderation_journal ("actorId", "targetKind", "targetId") WHERE act = 'moderation_read';

COMMIT;
