-- Migration 037: when a session's current refresh token was first proven received
-- (docs/wiki/sessions.md, "The previous token is answered until the current one is proven received").
--
-- A rotation replaces the refresh token, and its answer can be lost: an iPhone suspended with the
-- request in flight comes back hours later with the token it sent. The previous token used to be
-- accepted for 60 s after the rotation and read as a replay afterwards, which revoked the session -
-- nine such sign-outs in 48 h of production (seven native devices). The grace now ends on a FACT: the
-- first use of the access token minted beside the new refresh token (its `rti` claim), written here by
-- `/api/auth/verify`. Until then the previous token is answered with the current one; from then on it
-- is a replay, as before.
--
-- Nullable, and NO BACKFILL: no record says whether an existing row's current token was received. A
-- NULL row behaves as "not yet proven" - its previous token stays answerable - until its next rotation,
-- after which the access token carries `rti` and the first use records the fact. Within one access
-- token lifetime of the deploy every active session is back under the rule.
--
-- ADDITIVE ONLY: a release that predates it never reads the column, so a rollback is safe.
--
-- LOCK TIMEOUT: ADD COLUMN (nullable, no default: a catalog change, no rewrite) takes ACCESS EXCLUSIVE
-- on `auth_sessions`, which every request's verify reads. Waiting behind a long transaction would queue
-- every verify behind the lock request, so the migration gives up instead; the deploy then fails loudly
-- and a re-run is safe.
--
-- Idempotent: the deploy ledger replays a file whose successor failed.
SET lock_timeout = '5s';

ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS "tokenReceivedAt" TIMESTAMPTZ;
