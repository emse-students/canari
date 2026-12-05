-- Migration 060: the fate of each "forgot PIN" reset attempt (2026-12-02).
--
-- A client that lost the answer to `POST /mls/security/pin-reset` decided from the account's salt
-- alone whether the server had reset the PIN. The salt cannot say whether the request is still in
-- flight (and may land after the client rolled its state back), nor whether a changed salt came from
-- this attempt or another device's. Each attempt is now named by the client, and its fate is one row:
-- `applied` in the transaction that deletes the verifier, `fenced` when a settle closes an attempt
-- that had not applied (`PinResetAttempt`, docs/wiki/frontend/modules/auth.md).
--
-- Additive: a new table, nothing else touched. Idempotent: IF NOT EXISTS. Reversible:
-- `DROP TABLE pin_reset_attempt` (clients then settle by the salt, as before).
SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS pin_reset_attempt (
  "userId" varchar(255) NOT NULL,
  attempt char(64) NOT NULL,
  state varchar(8) NOT NULL CHECK (state IN ('applied', 'fenced')),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("userId", attempt)
);

COMMIT;
