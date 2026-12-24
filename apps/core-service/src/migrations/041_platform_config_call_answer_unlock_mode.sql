-- Migration 041: whether a phone may join a call answered on its native ring before the app lock is
-- passed - the switch of the owner's decision of 2026-12-05 (docs/wiki/decisions/owner-decisions-of-2026-12-05.md;
-- docs/wiki/frontend/modules/calls-answer-without-app-lock.md, "Answering without the app lock").
--
--   off  an answer on the native ring waits for the PIN or the fingerprint before the session, the
--        socket and the join start, as it always has. The default, so every existing row -
--        production's and dev's - keeps today's behaviour until a global admin moves it at
--        `/admin/platform`, after the readings on both phones.
--   on   an answer on the native ring opens the session with the hardware key read unattended, joins
--        the call, and holds the keypad over everything else: the messages and the feed are drawn
--        only once the PIN or the fingerprint is passed. The phone's own lock still comes first.
--
-- Read by no service: it is published to clients by `GET /api/version` (`callAnswerUnlock.mode`),
-- and a client that cannot read it - an older server, no answer yet - stays `off`.
--
-- A mode rather than a boolean, as `calls_mode`, `lives_mode`, `push_mode` and `checkpoint_skip_mode`.
--
-- ADDITIVE ONLY: a column with a default, and a CHECK so a value no client understands cannot be
-- written by hand. A release that predates this column never reads it, so a rollback is safe.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS call_answer_unlock_mode VARCHAR(16) NOT NULL DEFAULT 'off';

ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_call_answer_unlock_mode";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_call_answer_unlock_mode"
  CHECK (call_answer_unlock_mode IN ('off', 'on'));
