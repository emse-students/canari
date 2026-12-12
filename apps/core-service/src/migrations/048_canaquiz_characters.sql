-- Migration 048: a member's CanaQuiz character (owner, 2026-12-10;
-- docs/wiki/frontend/modules/canaquiz.md, "Characters").
--
-- The character is a cosmetic choice (seven indices into the drawing's catalogue: skin, hair, hair
-- colour, hat, outfit, outfit colour, accessory) BOUND TO THE ACCOUNT, so it is the same on every device
-- and survives a reinstall. It is validated against the catalogue sizes by the service, not by this
-- table, so growing a list never needs a migration.
--
--   a row   the member chose a character.
--   no row  the member never chose one.
--
-- ADDITIVE ONLY: a new table nothing else reads; a release that predates it ignores it, so a rollback
-- is safe. Erased with the account (account-erasure/erasure-policy.ts).
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

BEGIN;

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS canaquiz_characters (
  "userId" VARCHAR(255) PRIMARY KEY,
  "spec" JSONB NOT NULL,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "CHK_canaquiz_characters_spec_object" CHECK (jsonb_typeof("spec") = 'object')
);

COMMIT;
