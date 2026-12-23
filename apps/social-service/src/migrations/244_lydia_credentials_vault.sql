-- The platform's Lydia credentials, managed by the platform admins (owner, 2026-12-23).
--
-- `lydia_platform_credentials`: the Provider pair (public and private token), sealed exactly like
-- an association's Business key (common/secret-box.ts, LYDIA_KEY_ENCRYPTION_SECRET, additional data
-- `platform:<kind>`). One row per kind; the database is the ONE source, the env lines only seed an
-- empty row once. `lastCheck*` is the result of the last check against Lydia ('ok' or 'refused';
-- NULL = never checked, or not checkable: the Provider private token).
--
-- `lydia_business_key_status`: who changed a Business key and the last check against Lydia, keyed
-- by the Business's public vendor token (the key itself stays in `associations` / the bridge).
-- ADDITIVE and plain (not held): three new tables, nothing dropped or rewritten, idempotent for CD.
-- `changedBy` is an admin id or the word `seed`: an admin account holds no personal data here beyond
-- its id, and the rows are platform records, not the account's.
--
-- ROLLBACK. An older image never reads them:
--   DROP TABLE IF EXISTS lydia_platform_credentials, lydia_business_key_status, lydia_account_events;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS lydia_platform_credentials (
  kind varchar(24) PRIMARY KEY CHECK (kind IN ('provider_public', 'provider_private')),
  ciphertext text NOT NULL,
  "changedAt" timestamptz NOT NULL DEFAULT now(),
  "changedBy" varchar(64) NOT NULL,
  "lastCheckAt" timestamptz NULL,
  "lastCheckResult" varchar(16) NULL CHECK ("lastCheckResult" IN ('ok', 'refused'))
);

CREATE TABLE IF NOT EXISTS lydia_business_key_status (
  "vendorToken" varchar PRIMARY KEY,
  "changedAt" timestamptz NULL,
  "changedBy" varchar(64) NULL,
  "lastCheckAt" timestamptz NULL,
  "lastCheckResult" varchar(16) NULL CHECK ("lastCheckResult" IN ('ok', 'refused'))
);

-- The JOURNAL of each Lydia account (holder or bridge standby): append-only, the evidence a platform
-- admin needs when Lydia says "validated" and payments are refused. One row per fact: a business
-- webhook received (unsigned), a readiness change or refusal (Lydia code and its sentence), a manual
-- validation (actor), a credential check (result), a key change (actor, last four characters).
-- NEVER a secret value. Rows are only ever INSERTed.
CREATE TABLE IF NOT EXISTS lydia_account_events (
  id bigserial PRIMARY KEY,
  "vendorToken" varchar NOT NULL,
  "associationId" varchar(64) NULL,
  at timestamptz NOT NULL DEFAULT now(),
  kind varchar(24) NOT NULL,
  result varchar(40) NULL,
  code varchar(16) NULL,
  sentence text NULL,
  actor varchar(64) NULL,
  last4 varchar(4) NULL
);
CREATE INDEX IF NOT EXISTS lydia_account_events_token_at ON lydia_account_events ("vendorToken", at DESC);

COMMIT;
