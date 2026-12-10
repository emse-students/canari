-- Migration 209 : a ranked Minesweeper win keeps what it was played with (owner, 2026-12-10, after an attacker and
-- defender review).
--
-- docs/wiki/frontend/modules/minesweeper.md, "What a win was played with". The client sends the pointer that made
-- the game's trusted presses ("pointerType": mouse, touch, pen or mixed) and the kind of device ("deviceClass":
-- android-app, ios-app, desktop-app, web-mobile or web-desktop). A global admin reads them on the game's profile page
-- as context that EXCUSES (a thumb on a phone is not a mouse); nothing refuses or marks a win by them.
--
-- ADDITIVE and plain (not held): two nullable columns, no existing row read or changed, no backfill (NULL means "the
-- build did not say"). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the columns:
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "pointerType", DROP COLUMN IF EXISTS "deviceClass";

SET lock_timeout = '5s';

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "pointerType" varchar(16) NULL;
ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "deviceClass" varchar(16) NULL;
