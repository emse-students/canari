-- Migration 043: a member's own choice of their Canari profile photo (owner, 2026-12-06;
-- docs/wiki/services/core-service.md, "The avatar choice").
--
-- Until now the photo was MiGallery's automatic pick, and a member with one unflattering match could
-- not change it. A row here is the member's CHOICE, and it is a REFERENCE, never a copy:
--
--   mode 'photo'  a MiGallery photo (assetId) and a square cut of it (cropX, cropY, cropSize, integers
--                 per-mille of the preview: left = x/1000 of the width, top = y/1000 of the height,
--                 side = s/1000 of the shorter side). Canari's server asks MiGallery for that cut at
--                 each fetch, and MiGallery refuses it when the member is no longer matched in that photo.
--                 Nothing a member uploads ever reaches Canari, so nothing new needs moderating.
--   mode 'none'   "no photo": initials are drawn and the automatic pick never comes back for this member.
--   no row        the member chose nothing: the automatic pick stays, so nobody's photo changes overnight.
--
--   lapsedAt      set ONCE, when MiGallery first answers that the chosen photo is gone (deleted, hidden,
--                 face consent withdrawn); the avatar is then the initials and no other photo is ever
--                 picked. Cleared if the photo is served again.
--
-- ADDITIVE ONLY: a new table nothing else reads; a release that predates it ignores it, so a rollback
-- is safe. Erased with the account (account-erasure/erasure-policy.ts).
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

BEGIN;

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS avatar_choices (
  "userId" VARCHAR(255) PRIMARY KEY,
  "mode" VARCHAR(8) NOT NULL,
  "assetId" VARCHAR(64),
  "cropX" SMALLINT,
  "cropY" SMALLINT,
  "cropSize" SMALLINT,
  "lapsedAt" TIMESTAMPTZ,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "CHK_avatar_choices_mode" CHECK ("mode" IN ('photo', 'none')),
  CONSTRAINT "CHK_avatar_choices_shape" CHECK (
    ("mode" = 'photo' AND "assetId" IS NOT NULL AND "cropX" IS NOT NULL
       AND "cropY" IS NOT NULL AND "cropSize" IS NOT NULL)
    OR ("mode" = 'none' AND "assetId" IS NULL AND "cropX" IS NULL
       AND "cropY" IS NULL AND "cropSize" IS NULL AND "lapsedAt" IS NULL)
  )
);

COMMIT;
