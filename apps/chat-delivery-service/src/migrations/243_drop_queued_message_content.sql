-- Migration 243: drop the retired `queued_message.content` column (2026-12-24).
--
-- `content` was written only by the pre-MLS send path, removed long ago; the readers fell back to
-- it only on a row with no `proto`. Measured on production 2026-12-24 (read-only): 0 rows with
-- `content IS NOT NULL` out of 75070, and no `LEGACY_CONTENT_ROW` line in the delivery log since
-- its container started. The entity no longer maps it (an image that still named it in an INSERT
-- would fail, so the deploy replaces every replica after this runs: no image of this release reads
-- or writes it).
--
-- DESTRUCTIVE BY KIND, EMPTY BY MEASUREMENT. Idempotent: DROP COLUMN IF EXISTS. The column holds
-- nothing, so there is no DOWN that loses data; to restore the shape: ALTER TABLE queued_message
-- ADD COLUMN IF NOT EXISTS "content" varchar;
SET lock_timeout = '5s';

ALTER TABLE queued_message DROP COLUMN IF EXISTS "content";
