-- Migration 212 : a Le Cercle top-up delivery remembers that its payer's account was erased.
--
-- docs/wiki/account-erasure.md, "The owed Le Cercle top-ups of an erased account". An erasure delivers
-- the owed top-ups first; a row that could not be sent keeps its payer's id (the payload names the person
-- Le Cercle credits) until a send settles it. `erasedAt` is the DURABLE fact that tells the settlement to
-- anonymise the row the moment it is final (`delivered`, or a failure no automatic retry will take), so
-- no later erasure pass is needed and no row keeps an erased id for ever.
--
-- ADDITIVE and plain (not held): one nullable column, no row read or changed, no backfill (NULL means
-- "the account is not erased"). Idempotent for CD.
--
-- ROLLBACK. An older image never reads the column:
--   ALTER TABLE webhook_deliveries DROP COLUMN IF EXISTS "erasedAt";

SET lock_timeout = '5s';

ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS "erasedAt" timestamptz NULL;
