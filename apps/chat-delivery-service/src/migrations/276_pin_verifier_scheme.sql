-- Migration 276: which form a `pin_verifier` row holds (2027-01-01).
--
-- A row holds either the client's PIN verifier as received (`raw`, every existing row) or Argon2id
-- of it under a server-side pepper (`argon2id-v1`). With PIN_VERIFIER_WRITE_HASHED=1 the service
-- upgrades a raw row on its next successful check; nothing is rewritten by this file.
--
-- Additive: one column with a default. Idempotent: IF NOT EXISTS. The previous build keeps working
-- against it (it does not name the column, and its inserts take the default), but it reads an
-- already upgraded row as a wrong PIN
-- (docs/wiki/services/chat-delivery-security-and-link-preview.md).
SET lock_timeout = '5s';

BEGIN;

ALTER TABLE pin_verifier ADD COLUMN IF NOT EXISTS "verifierScheme" varchar(16) NOT NULL DEFAULT 'raw';

COMMIT;
