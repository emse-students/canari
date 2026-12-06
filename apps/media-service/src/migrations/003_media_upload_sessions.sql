-- Migration 003 (media-service): the resumable upload sessions move out of the replica into Postgres
-- (owner, 2026-12-05; docs/wiki/services/media-service.md, "Moving the state to Postgres", slice 3).
--
-- `media_upload_sessions`: one row per session (WP-S1, docs/wiki/services/media-streaming-upload.md),
-- what the per-session sidecar file on the `media_upload_sessions` volume held: the opener, the
-- declared size, part size and public header, the two windows' clocks, the media id a `complete`
-- intends and, once it ran, the memo that answers a repeated `complete` with the same id.
-- `completing_boot` is the replica boot (`media_replica_boot_seq`, migration 002) running a `complete`
-- now: a part or a second `complete` is refused while that boot's liveness lock is held, and taken
-- over once it is free - the process that claimed it is gone. A FACT, never a clock.
--
-- `media_upload_session_parts`: one row per part RECEIVED, naming the object-store key its bytes were
-- written to (`upload-staging/<session>/<index>-<attempt>`, one key per attempt, so a re-sent part
-- switches its row to a whole new object instead of rewriting bytes in place) and, for part 0, the
-- first 20 bytes the `complete` compares with the declared header. Deleted with its session.
--
-- `media_upload_ledger.session_id`: a reservation granted to a SESSION (its daily budget, reserved
-- once at init) belongs to the session, not to the boot that wrote it: it lives while the session is
-- open, whichever replica serves it, and every ledger section deletes it once that session is gone or
-- completed - the same kind of fact as a free liveness lock.
--
-- ADDITIVE ONLY: two new tables, their index, one new NULLABLE column on a table of migration 002 (a
-- catalogue change, no rewrite: no default) and `media_upload_sessions.budget_pending` (a boolean with a
-- constant default, also a catalogue change). The previous release never reads any of it.
--
-- LOCKS: `ADD COLUMN` takes media_upload_ledger's ACCESS EXCLUSIVE lock for a catalogue write; the
-- table only holds what is in flight. `lock_timeout` bounds the wait for it.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run, and the local estate
-- replays it at every start (infrastructure/local/migrations-local-replay.txt).

SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS media_upload_sessions (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  retention_class text,
  total_bytes bigint NOT NULL,
  part_bytes integer NOT NULL,
  header_hex text,
  encoding text,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL,
  touched boolean NOT NULL DEFAULT false,
  intended_media_id uuid,
  completed_media_id uuid,
  completed_at bigint,
  completing_boot integer,
  written_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS media_upload_sessions_owner ON media_upload_sessions (owner_id);

CREATE TABLE IF NOT EXISTS media_upload_session_parts (
  session_id uuid NOT NULL REFERENCES media_upload_sessions (id) ON DELETE CASCADE,
  part_index integer NOT NULL,
  object_key text NOT NULL,
  head_hex text,
  written_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, part_index)
);

ALTER TABLE media_upload_ledger ADD COLUMN IF NOT EXISTS session_id uuid;

-- `budget_pending`: true from the insert until the daily budget is reserved (an `init` inserts the row
-- FIRST, because the reservation is the session's and a ledger section deletes one whose session has
-- no row). Such a row weighs on its opener's caps only, so a budget that is then refused never costs
-- another member any staging room. Its own statement, so a local estate that already replayed an
-- earlier form of this file gets the column too.
ALTER TABLE media_upload_sessions ADD COLUMN IF NOT EXISTS budget_pending boolean NOT NULL DEFAULT false;
