-- Migration 066: the endings feed (docs/wiki/backlog.d/conversations-ended-groups-feed-for-banners.md,
-- docs/wiki/frontend/notifications.md "A conversation that ended while the app was closed").
--
-- `dm_group_endings`: one row per (person, conversation) ending - a deletion while they were a
-- member, or the removal of their seat - written by the writer that ends it, in its transaction.
-- `id` is a sequence: the consumers' cursor, never a clock.
-- `dm_ended_feed_cursors`: per device, the highest ending id it consumed; moved only by an explicit
-- acknowledgement.
--
-- No account content: a person id, a conversation id, a reason. Deleted with the account.
-- ADDITIVE ONLY: two new tables, no backfill (a past ending cannot be reconstructed: the rows that
-- said who was a member are gone). A release that predates it reads nothing of it, so a rollback is
-- safe. DOWN (manual, loses only undelivered banner takedowns):
--   DROP TABLE IF EXISTS "dm_ended_feed_cursors"; DROP TABLE IF EXISTS "dm_group_endings";
SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "dm_group_endings" (
    "id"        bigserial NOT NULL,
    "userId"    varchar(255) NOT NULL,
    "groupId"   varchar(255) NOT NULL,
    "reason"    varchar(16) NOT NULL,
    "createdAt" timestamp NOT NULL DEFAULT now(),
    CONSTRAINT "PK_dm_group_endings" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "IDX_dm_group_endings_user" ON "dm_group_endings" ("userId", "id");

CREATE TABLE IF NOT EXISTS "dm_ended_feed_cursors" (
    "userId"       varchar(255) NOT NULL,
    "deviceId"     varchar(255) NOT NULL,
    "ackedThrough" bigint NOT NULL DEFAULT '0',
    "updatedAt"    timestamp NOT NULL DEFAULT now(),
    CONSTRAINT "PK_dm_ended_feed_cursors" PRIMARY KEY ("userId", "deviceId")
);
