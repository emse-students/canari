-- Migration 203: who a salon message names, kept ONLY until they have read it (owner report 2026-12-08:
-- a salon set to "Mentions" still rang, raised the community dot and showed a "1" for a message that
-- did not name the member).
--
-- docs/wiki/services/chat-delivery.md, "A conversation's notification level". The unread count of a
-- salon at `mentions` must keep a row only if it names the caller, and the server learns who a row
-- names from the sender's cleartext `mentionedUserIds` - the same list the push filter reads and then
-- forgets. A salon is encrypted, so "who mentioned whom" must not become a permanent column of every
-- message (charter principle 1, data minimisation). One row per (message, named member) instead:
--
--   * written in the send's transaction, only for a member who can read the salon;
--   * DELETED when the member's read mark or private "cleared" mark passes it (durable state, no
--     clock), with the message (cascade), with the salon (cascade), when the member leaves, and at
--     account erasure (`account-erasure.ts`);
--   * a vouched `@tous` is NOT here: it names nobody and stays the per-message flag
--     `metadata.mentionsEveryone`. A row written after this migration carries `metadata.mentionsTracked`
--     so a row that names nobody is told apart from one written before (which is counted, as ever).
--
-- ADDITIVE and plain (not held): one new table, no existing row read or changed, no backfill. An older
-- image never reads it. Idempotent for CD.
--
-- ROLLBACK. Nothing but this migration's code reads or writes the table:
--   DROP TABLE IF EXISTS channel_unread_mentions;

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS channel_unread_mentions (
  "messageId" UUID NOT NULL REFERENCES channel_messages (id) ON DELETE CASCADE,
  "userId" VARCHAR(255) NOT NULL,
  "channelId" UUID NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
  -- The message's own createdAt, so the read-mark sweep compares without joining the messages.
  "createdAt" TIMESTAMPTZ NOT NULL,
  PRIMARY KEY ("messageId", "userId")
);

-- The sweep deletes one member's rows per salon up to their mark, and the departure delete reads the
-- same keys. (The count itself probes the primary key: one message, one member.)
CREATE INDEX IF NOT EXISTS "IDX_channel_unread_mentions_user_channel_created"
  ON channel_unread_mentions ("userId", "channelId", "createdAt");

-- A salon or community delete cascades into this table by "channelId"; without an index each cascade
-- would scan the whole table.
CREATE INDEX IF NOT EXISTS "IDX_channel_unread_mentions_channel"
  ON channel_unread_mentions ("channelId");
