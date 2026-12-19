-- Migration 236 : the player's choice of medals (docs/wiki/frontend/modules/minesweeper.md, "The medals").
--
-- `minesweeper_medal_prefs`: ONE row per player who ever touched the choice - the five medals of the profile strip
-- (`strip`, NULL = the default, the five rarest they hold) and the medals they hide from the other members (`masked`).
-- Stored on the server so that another member's view can answer from it. Nothing is derived from a loss. The row goes
-- with its player (account erasure).
--
-- ADDITIVE and plain (not held): one new table, no existing row read or changed. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the table:
--   DROP TABLE IF EXISTS minesweeper_medal_prefs;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS minesweeper_medal_prefs (
  "userId" varchar(255) PRIMARY KEY,
  "strip" text[],
  "masked" text[] NOT NULL DEFAULT '{}',
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

COMMIT;
