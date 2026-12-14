-- Migration 049: the largest file an upload may carry, a platform setting (owner, 2026-12-14;
-- docs/wiki/decisions/owner-decisions-of-2026-12-14.md).
--
-- The ceiling lived in three places: a constant in media-service capping an env var
-- (`MEDIA_MAX_SIZE_MB`, 50 on both estates), and the client reading the result. It is now ONE
-- number, here, moved at `/admin/platform` by a global admin and journaled in
-- `platform_config_changes` like every other setting. media-service reads it per request through
-- social-service's internal relay (`GET /api/internal/media-limit`); the env var is deleted.
--
-- A CEILING, NOT A TARGET: the default is 200 MB, measured on the CIPHERTEXT (plaintext plus the
-- 16-byte GCM tag). The client compresses long before it, so reaching it is the exception.
--
-- The bounds are a typo guard held here AND by core's DTO (a value outside them is a 400, never a 500).
--
-- ADDITIVE ONLY: a column with a default, and a CHECK. A release that predates the column never
-- reads it, so a rollback is safe. Idempotent: the deploy ledger replays a file whose predecessor
-- failed mid-run.

ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS media_max_mb INTEGER NOT NULL DEFAULT 200;

ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_media_max_mb";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_media_max_mb"
  CHECK (media_max_mb BETWEEN 10 AND 1000);
