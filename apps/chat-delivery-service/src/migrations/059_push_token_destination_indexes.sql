-- Migration 059: indexes for the push destination's one-owner rule (2026-11-29).
--
-- Registering a token (`POST /mls/push/register`, `POST /mls/push/refresh-token`) deletes OTHER
-- accounts' rows naming the same `token` or PushKit `voipToken` (`evictOtherOwners` in
-- `push.controller.ts`; docs/wiki/sessions.md). The table's only index is the unique
-- ("userId", "deviceId"), which cannot serve a predicate on `token` or `voipToken`, so that delete
-- was a sequential scan of every registration at every registration. `voipToken` is set on iOS rows
-- only, so its index is partial.
--
-- Additive: no column, no rewrite. Idempotent: IF NOT EXISTS. Not CONCURRENTLY, as migration 031:
-- one row per device, and the build holds a SHARE lock (writes wait, reads do not) for one pass.
-- lock_timeout: give up after five seconds rather than queue behind a long transaction; the deploy
-- then fails loudly and a re-run is safe.
SET lock_timeout = '5s';

BEGIN;

CREATE INDEX IF NOT EXISTS "IDX_push_token_token"
  ON push_token (token);

CREATE INDEX IF NOT EXISTS "IDX_push_token_voip_token"
  ON push_token ("voipToken")
  WHERE "voipToken" IS NOT NULL;

COMMIT;
