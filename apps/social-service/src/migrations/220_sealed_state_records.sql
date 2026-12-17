-- Migration 220: the table of sealed community state records (sealed-names, slice E1a; owner,
-- 2026-12-07: the community's name, slug and role labels, and each salon's name, sealed so the
-- server cannot read them; docs/wiki/protocols/sealed-names.md, "Slice E1 - the design").
--
-- ADDITIVE ONLY: one new table and its indexes. Nothing is read, rewritten or dropped, and nothing
-- writes it yet (E1b): the plaintext columns stay the authority until E2 moves the readers and E3
-- stops serving them.
--
-- A record is ciphertext (`nonce`, `ciphertext`, `signature`) plus the CLEAR columns a decision is
-- taken on. No endorsement column: the minter's endorsement travels with the seed frame and could
-- not be verified from a row. `counter` is bigint 1..2^32-1 (the index of the record's one message).
--
-- AT MOST ONE `current` AND ONE `pending` ROW PER RECORD. A `channelId` NULL (community, roles)
-- defeats a plain unique index, so the key is two PARTIAL unique indexes, both including `status`.
-- The CHECK `("kind" = 'salon') = ("channelId" IS NOT NULL)` ties a salon record to its salon.
--
-- Idempotent: IF NOT EXISTS throughout, so a replay changes nothing.

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS sealed_state_records (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "kind" varchar(16) NOT NULL,
  "workspaceId" uuid NOT NULL,
  "channelId" uuid,
  "counter" bigint NOT NULL,
  "sessionId" varchar(64) NOT NULL,
  "minterUserId" varchar(255) NOT NULL,
  "basedOnPlainRev" bigint NOT NULL DEFAULT '0',
  "originHint" varchar(16) NOT NULL,
  "nonce" bytea NOT NULL,
  "ciphertext" bytea NOT NULL,
  "signature" bytea NOT NULL,
  "status" varchar(16) NOT NULL DEFAULT 'current',
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "PK_fa5177ee56532f5c44abe5938ce" PRIMARY KEY ("id"),
  CONSTRAINT "CK_sealed_state_kind" CHECK ("kind" IN ('community', 'salon', 'roles')),
  CONSTRAINT "CK_sealed_state_status" CHECK ("status" IN ('current', 'pending')),
  CONSTRAINT "CK_sealed_state_origin" CHECK ("originHint" IN ('authored', 'mirrored')),
  CONSTRAINT "CK_sealed_state_counter" CHECK ("counter" BETWEEN 1 AND 4294967295),
  CONSTRAINT "CK_sealed_state_rev" CHECK ("basedOnPlainRev" >= 0),
  CONSTRAINT "CK_sealed_state_scope" CHECK (("kind" = 'salon') = ("channelId" IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_sealed_state_record_community"
  ON sealed_state_records ("workspaceId", "kind", "status")
  WHERE "channelId" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_sealed_state_record_salon"
  ON sealed_state_records ("channelId", "status")
  WHERE "kind" = 'salon';

-- A reader asks "which of these sessions is a current record's", and the list reads one community.
CREATE INDEX IF NOT EXISTS "IDX_sealed_state_record_session"
  ON sealed_state_records ("sessionId");
CREATE INDEX IF NOT EXISTS "IDX_sealed_state_record_workspace"
  ON sealed_state_records ("workspaceId");
