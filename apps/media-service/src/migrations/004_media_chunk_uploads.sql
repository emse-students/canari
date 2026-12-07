-- Migration 004 (media-service): the LEGACY chunk route's staged parts move out of the replica's disk
-- (owner, 2026-12-05; docs/wiki/services/media-service.md, "Moving the state to Postgres", slice 3b).
--
-- A legacy chunk upload (`POST upload/chunk/init`, `upload/chunk/:id`, `.../complete`) is now a ROW of
-- `media_upload_sessions` (migration 003) with `part_bytes = 0` - no resumable session declares less
-- than 1024 - so its opener, its window, its memo and its erasure are the session's. Each chunk it
-- receives is an object of the store under `upload-staging/<session>/c-<attempt>` (the prefix the
-- staging sweep already reads), and one row here names it: the order the chunks ARRIVED in (the
-- client sends them one after the other and the route has no index), and the size the member's
-- daily budget and the 100 MB ceiling are judged on.
--
-- ADDITIVE ONLY: one new table. The previous release never reads it, and a chunk session it opened
-- before this one is simply not found by the new code (its client gets the 404 it already handles,
-- `sessionLost`, and opens a new upload).
--
-- Rows go with their session (ON DELETE CASCADE) or, for a completed one that keeps its memo, with
-- the completion's own statement.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run, and the local estate
-- replays it at every start (infrastructure/local/migrations-local-replay.txt).

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS media_chunk_upload_parts (
  session_id uuid NOT NULL REFERENCES media_upload_sessions (id) ON DELETE CASCADE,
  part_index integer NOT NULL,
  object_key text NOT NULL,
  size_bytes bigint NOT NULL,
  written_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, part_index)
);
