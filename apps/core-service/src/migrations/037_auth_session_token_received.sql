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
-- Nullable. Its BACKFILL is migration 038, kept apart so this file stays schema-only (the local
-- estate replays it) and the data step is judged on its own.
--
-- ADDITIVE ONLY: a release that predates it never reads the column. It does ROTATE rows without
-- clearing it - the old core-service still serving between the deploy's migrations and its `up -d`,
-- or after a rollback - which would leave a receipt that speaks for a replaced token. The new code
-- therefore counts a receipt only when it is not older than the last rotation
-- (`isCurrentTokenReceived`), so a rollback and the deploy's own overlap stay safe.
--
-- LOCK TIMEOUT: ADD COLUMN (nullable, no default: a catalog change, no rewrite) takes ACCESS EXCLUSIVE
-- on `auth_sessions`, which every request's verify and every session route (`requireAccessToken`)
-- reads. Waiting behind a long transaction would queue
-- every verify behind the lock request, so the migration gives up instead; the deploy then fails loudly
-- and a re-run is safe.
--
-- Idempotent: the deploy ledger replays a file whose successor failed.
SET lock_timeout = '5s';

ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS "tokenReceivedAt" TIMESTAMPTZ;
