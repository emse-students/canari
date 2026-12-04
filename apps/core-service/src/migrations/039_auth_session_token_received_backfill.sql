-- canari:hold-for-owner - a data backfill of every session row; the owner's yes (or the lead's under
-- the 2026-11-03 delegation) after a pass on dev.
--
-- Migration 039: the backfill of 038, so the deploy changes nothing for a rotation made before it
-- (docs/wiki/sessions.md, "The previous token is answered until the current one is proven received").
--
-- Without it every session's previous token would become answerable again the moment 038 added the
-- column (NULL reads as "not yet proven") - for a session idle up to its 7-day expiry, a spent token
-- brought back to life by a deploy. So a row whose last rotation is more than 60 s old is marked
-- received NOW: its previous token stays exactly what it was under the 60 s clock, a replay. A rotation
-- younger than that keeps NULL, and its previous token is answered until the access token minted
-- beside the current one is used - recorded by `/api/auth/verify` and by every session route
-- (`requireAccessToken`): within one request of the deploy for an active session, at its next
-- rotation for an idle one.
--
-- ACCEPTED COST: a phone already stranded before the deploy (its rotation answer lost more than 60 s
-- earlier) is signed out once, as it would have been without the fix.
--
-- One statement, no batching: production held 552 rows, 494 of them matching, on 2026-12-02
-- (read-only count). It runs before the new release's containers start (`deploy-environment.sh`
-- applies migrations first), while the old release - which never reads the column - still serves.
--
-- THE TWO CLOCKS: `now()` here is the DATABASE's clock, `rotatedAt` was written by core-service's.
-- Both run on the same host, and a skew of a few milliseconds moves only a rotation made in the 60 s
-- edge. A rotation the OLD release makes after this statement leaves the receipt older than itself,
-- which the new code reads as no receipt (`isCurrentTokenReceived`, an order of events).
--
-- Idempotent: it touches only NULL rows. The ledger records the file once applied, so it is re-run
-- only when a later file of the same deploy failed, which is before the new code starts.
--
-- LOCK TIMEOUT: the UPDATE takes row locks on `auth_sessions`, which every refresh rotates; it gives
-- up rather than queue behind a long transaction, and a re-run is safe.
SET lock_timeout = '5s';

UPDATE auth_sessions
   SET "tokenReceivedAt" = now()
 WHERE "previousTokenId" IS NOT NULL
   AND "rotatedAt" < now() - interval '60 seconds'
   AND "tokenReceivedAt" IS NULL;
