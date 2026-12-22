-- Migration 241: the plaintext revisions and the erased-minter stamp of the sealed community state
-- (sealed-names, slice E1b; docs/wiki/protocols/sealed-names-slice-e1-design.md, B9).
--
-- ADDITIVE ONLY: four nullable-or-defaulted columns, nothing read, rewritten or dropped. (The
-- `erased` status the sweep below writes is allowed by migration 242, its own file: a CHECK cannot
-- be added idempotently, so the local replay skips that one and still replays this.)
--
-- ONE REVISION PER RECORD KIND. A plaintext write bumps the revision of the kind it touches, so a
-- record's clear `basedOnPlainRev` can be compared with it without opening anything:
--   channel_workspaces."plainRevState"  the community's name and slug (kind `community`)
--   channel_workspaces."plainRevRoles"  the roles' display labels (kind `roles`)
--   channels."plainRev"                 a salon's name (kind `salon`)
--
-- sealed_state_records."minterErasedAt" is stamped by the account erasure on every record its
-- erased minter wrote (`minterUserId` stays: it is the copy of what the sealed header binds). A
-- daily sweep turns a record into an `erased` TOMBSTONE 30 days after the stamp unless a present
-- holder re-sealed it (the new row carries no stamp): the counter is kept, as the record's FLOOR (a
-- restart from 1 would make every device that noted a higher counter refuse the new record), and the
-- session, minter and ciphertext are blanked. A tombstone is never served. The plaintext keeps
-- serving until E3, so the erasure costs nothing before then.
--
-- Idempotent: IF NOT EXISTS throughout, so a replay changes nothing.
--
-- ROLLBACK. An older image never reads the columns:
--   ALTER TABLE channel_workspaces DROP COLUMN IF EXISTS "plainRevState", DROP COLUMN IF EXISTS "plainRevRoles";
--   ALTER TABLE channels DROP COLUMN IF EXISTS "plainRev";
--   ALTER TABLE sealed_state_records DROP COLUMN IF EXISTS "minterErasedAt";

SET lock_timeout = '5s';

ALTER TABLE channel_workspaces ADD COLUMN IF NOT EXISTS "plainRevState" bigint NOT NULL DEFAULT '0';
ALTER TABLE channel_workspaces ADD COLUMN IF NOT EXISTS "plainRevRoles" bigint NOT NULL DEFAULT '0';
ALTER TABLE channels ADD COLUMN IF NOT EXISTS "plainRev" bigint NOT NULL DEFAULT '0';
ALTER TABLE sealed_state_records ADD COLUMN IF NOT EXISTS "minterErasedAt" timestamp;
