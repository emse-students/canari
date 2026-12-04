-- Migration 037: a sign-in on a passing computer ("ordinateur de passage", owner decision of 2026-12-03).
--
-- `auth_sessions.visitor`: the person ticked the box at sign-in, so this login's device is not a
-- durable member of the account. The session lives a short idle window (`VISITOR_SESSION_TTL_SECONDS`)
-- instead of seven days, and EVERY ending of it - the sign-out, a revocation, a replay, the idle expiry
-- swept by the hourly sweep - also ends the device it was bound to (docs/wiki/visitor-sign-in.md).
--
-- `session_push_endings."retireDevice"`: the outbox row a session's ending already writes in the same
-- transaction (migration 016) carries, for a visitor session that named a device, the order to retire
-- that device on chat-delivery-service (ban `retired` + purge of its memberships, key packages and
-- queued rows). One outbox for everything an ended session owes chat-delivery, never a second worker.
--
-- ADDITIVE ONLY: two columns with a constant default; a release that predates them never reads them,
-- so a rollback is safe (its sessions are simply all non-visitor).
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS visitor BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE session_push_endings ADD COLUMN IF NOT EXISTS "retireDevice" BOOLEAN NOT NULL DEFAULT false;
