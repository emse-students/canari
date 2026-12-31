-- Migration 266: the table of sealed community nickname records (sealed-names, the nicknames' step
-- N2; docs/wiki/protocols/sealed-nicknames.md, "The writers as built").
--
-- ADDITIVE ONLY: one new table and its indexes. Nothing is read, rewritten or dropped, and nothing
-- writes it until the switch SEALED_NICKNAME_WRITER_ENABLED is on and a device writes (N2's device
-- half): the plaintext column stays the authority until N3 and N4.
--
-- One record per member row, in a table of its OWN: sealed_state_records keys its unique indexes on
-- ("workspaceId", "kind", "status") WHERE "channelId" IS NULL, which a per-member record would
-- collide with, and the running image's ON CONFLICT ... WHERE could not infer a changed index during
-- a rolling deploy. "memberId" references channel_members(id) ON DELETE CASCADE, so a departure, an
-- erasure of the target and a community deletion remove the record with no new deletion path.
--
-- "isReset" is a CLEAR column: the writer states whether the record resets the nickname, so the
-- server can apply the plaintext write's rule (a member may only clear their own) without reading
-- the text; every reader refuses a record whose sealed null and "isReset" differ.
--
-- AT MOST ONE current AND ONE pending ROW PER MEMBER (the unique index includes "status").
-- "minterUserId" is anonymised by the account erasure, never deleted: the record is about its target.
--
-- Idempotent: IF NOT EXISTS throughout, so a replay changes nothing.
--
-- ROLLBACK. Nothing else references the table: DROP TABLE IF EXISTS sealed_nickname_records;

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS sealed_nickname_records (
  "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
  "workspaceId" uuid NOT NULL,
  "memberId" uuid NOT NULL,
  "counter" bigint NOT NULL,
  "sessionId" varchar(64) NOT NULL,
  "minterUserId" varchar(255) NOT NULL,
  "basedOnPlainRev" bigint NOT NULL DEFAULT '0',
  "isReset" boolean NOT NULL,
  "nonce" bytea NOT NULL,
  "ciphertext" bytea NOT NULL,
  "signature" bytea NOT NULL,
  "status" varchar(16) NOT NULL DEFAULT 'current',
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "PK_2cbb1c2ede3dd2765fcf602bb34" PRIMARY KEY ("id"),
  CONSTRAINT "FK_sealed_nickname_member" FOREIGN KEY ("memberId")
    REFERENCES channel_members ("id") ON DELETE CASCADE,
  CONSTRAINT "CK_sealed_nickname_status" CHECK ("status" IN ('current', 'pending')),
  CONSTRAINT "CK_sealed_nickname_counter" CHECK ("counter" BETWEEN 1 AND 4294967295),
  CONSTRAINT "CK_sealed_nickname_rev" CHECK ("basedOnPlainRev" >= 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "UQ_sealed_nickname_member_status"
  ON sealed_nickname_records ("memberId", "status");

CREATE INDEX IF NOT EXISTS "IDX_sealed_nickname_workspace"
  ON sealed_nickname_records ("workspaceId");
CREATE INDEX IF NOT EXISTS "IDX_sealed_nickname_session"
  ON sealed_nickname_records ("sessionId");
