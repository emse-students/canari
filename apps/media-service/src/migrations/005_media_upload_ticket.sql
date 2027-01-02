-- Migration 005 (media-service): the upload ticket a phone sends a session's parts with once the app
-- is left (owner, 2027-01-01; docs/wiki/services/media-streaming-upload.md).
--
-- The SHA-256 of a random secret minted with the session, on the session's own row: the ticket dies
-- with the row. NULL for every session that asked for none, which is all of them before this file.
--
-- ADDITIVE ONLY: one nullable column. The previous release never reads it. A ticketed request it
-- receives during a rolling deploy is a 404, which the phone's worker takes as the end of that upload
-- (`partVerdict`: DROP); the page sends what the server does not hold when the app returns.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run, and the local estate
-- replays it at every start (infrastructure/local/migrations-local-replay.txt).

SET lock_timeout = '5s';

ALTER TABLE media_upload_sessions ADD COLUMN IF NOT EXISTS ticket_hash text;
