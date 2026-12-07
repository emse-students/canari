-- Migration 201 : a ranked Minesweeper win keeps whether the client saw the board drawn on by something else
-- (owner, 2026-12-07: an overlay of the safe cells, a recoloured cell).
--
-- docs/wiki/frontend/modules/minesweeper.md, "The review list". The client audits its own board and sends one
-- boolean with the win; it is an EVIDENCE for the moderator's list (`dom_tampered`), never a reason to refuse,
-- because browser extensions touch pages too.
--
-- ADDITIVE and plain (not held): one nullable column, no existing row read or changed, no backfill (NULL means
-- "the build did not say", and a score that predates it is never accused by it). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the column:
--   ALTER TABLE minesweeper_scores DROP COLUMN IF EXISTS "domTampered";

SET lock_timeout = '5s';

ALTER TABLE minesweeper_scores ADD COLUMN IF NOT EXISTS "domTampered" boolean NULL;
