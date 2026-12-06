-- Migration 043: a member's "no profile photo" (owner, 2026-12-06;
-- docs/wiki/services/core-service.md, "The avatar choice").
--
-- A member picks their photo at MiGallery, whose own picker (face-matched photos, a crop around the
-- face) only the member can open; MiGallery serves that choice through the avatar route Canari proxies,
-- so Canari stores nothing about a photo. What MiGallery cannot say is "show none": it always looks for
-- a default again. That is the only thing recorded here:
--
--   a row   the member chose NO photo: initials, and Canari never asks the gallery for them.
--   no row  the member chose nothing here: the gallery's choice or automatic pick is served, as before.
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
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "CHK_avatar_choices_mode" CHECK ("mode" IN ('none'))
);

COMMIT;
