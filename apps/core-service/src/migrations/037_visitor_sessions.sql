-- Migration 037: a sign-in on a passing computer ("ordinateur de passage", owner decision of 2026-12-03).
--
-- `auth_sessions.visitor`: the person ticked the box at sign-in, so this login's device is not a
-- durable member of the account. The session lives a short ABSOLUTE lifetime from its sign-in
-- (`VISITOR_SESSION_TTL_SECONDS`) instead of seven idle days, and EVERY ending of it - the sign-out, a
-- revocation, a replay, the expiry swept by the hourly sweep - also ends the device it was bound to (docs/wiki/visitor-sign-in.md).
--
-- `session_push_endings."retireDevice"`: the outbox row a session's ending already writes in the same
-- transaction (migration 016) carries, for a visitor session that named a device, the order to retire
-- that device on chat-delivery-service (ban `retired` + purge of its memberships, key packages and
-- queued rows). One outbox for everything an ended session owes chat-delivery, never a second worker.
--
-- ADDITIVE ONLY: two columns with a constant default (a catalogue change, no table rewrite). What a
-- ROLLING deploy or a rollback risks is not the schema but the OLD CODE beside it: a replica of the
-- previous release still running reads no `visitor` and signs no `vis`, so a passing session it
-- refreshes, or one it ends, is treated as an ordinary one - the refresh restores the 7-day idle
-- window and the cookie's Max-Age, and the ending queues no retirement. The window is the overlap of
-- the two releases (minutes), and nothing is lost: the session stays on the account's list and its
-- device is the ordinary orphan it would have been without this file. A rollback past this release
-- turns every live passing session into an ordinary one the same way.
--
-- LOCKS: two brief ACCESS EXCLUSIVE locks (one per table) for the catalogue change, bounded by
-- lock_timeout so a contended deploy fails loudly rather than queue behind a long transaction.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

SET lock_timeout = '5s';

ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS visitor BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE session_push_endings ADD COLUMN IF NOT EXISTS "retireDevice" BOOLEAN NOT NULL DEFAULT false;
