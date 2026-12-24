-- canari:hold-for-owner - a DROP COLUMN: `platform_config.live_replays_mode`, the live replays switch.
--
-- Migration 053: the live replays switch goes (owner, 2026-12-23, docs/wiki/decisions/2026-12-23/
-- admin-platform-redesign.md: a rollout switch is removed one release after its value has been final
-- for a full stable). It was turned `on` in production on 2026-11-19 and has been `on` through
-- several stables since; replays are always on, and the organiser's own "Rediffusion" switch stays.
--
-- WHY IT IS DEAD. social-service read it at a live's start (`lives/live-replays-mode.ts`, deleted) and
-- core-service published it as `liveReplays.mode` on `GET /api/version`. Neither reads the column any
-- more: the start keeps a replay when the organiser asks for one, and `/api/version` publishes the
-- constant `on` for the clients that still gate on it (docs/wiki/legacy-compatibility.md).
--
-- COUNT BEFORE (read-only, on the estate about to run it; it must answer `on`):
--   SELECT live_replays_mode FROM platform_config WHERE id = 1;
--
-- ROLLBACK. The deploy takes a backup right before a held migration. The shape comes back with
--   ALTER TABLE platform_config ADD COLUMN IF NOT EXISTS live_replays_mode VARCHAR(16) NOT NULL DEFAULT 'on';
-- An image older than this change reads the column at every live start and answers 500 without it:
-- that is the rollback floor this sets.
--
-- LOCKS. ACCESS EXCLUSIVE on `platform_config` (one row) for a catalogue change alone, released at
-- COMMIT; the 5 s lock_timeout makes a blocked run give up rather than queue readers behind it.
--
-- IDEMPOTENT: both statements are `IF EXISTS`, so a replay does nothing. The CHECK is dropped by name first
-- so the seed's constraint reader (`tools/dev-seed`) sees it gone, as it would with the column.
-- No CASCADE: nothing else names the column, and one that did should stop this file loudly.

SET lock_timeout = '5s';

BEGIN;
ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_live_replays_mode";
ALTER TABLE platform_config DROP COLUMN IF EXISTS live_replays_mode;
COMMIT;
