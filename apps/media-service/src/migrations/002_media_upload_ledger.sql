-- Migration 002 (media-service): the upload ledger moves out of the process into Postgres (owner,
-- 2026-12-05; docs/wiki/services/media-service.md, "Moving the state to Postgres", slice 2).
--
-- `media_upload_ledger`: one row per reservation a replica granted and has not handed over yet - the
-- bytes of an upload that passed the member's daily bound (`member-upload`) or the daily `chat-reel`
-- budget (`chat-reel`) and are not registered - and one per upload running now (`upload-in-flight`,
-- with the mint time of its credential: what keeps an erased owner's record while it runs). Each is
-- written in the SAME section as the check that granted it, under the index's advisory lock, so two
-- replicas can never both pass one budget. `owner_key` is the owner's keyed pseudonym (the
-- erased-owner record's HMAC), never the account id. `kind` carries no CHECK, as the marks' `name`
-- does not: a later kind needs no constraint rewrite.
--
-- `boot_id` names the replica boot that wrote the row: each replica takes one from
-- `media_replica_boot_seq` and holds a session-level advisory lock on it for its whole life. A row
-- whose boot's lock nobody holds was written by a process that no longer runs, and every section
-- deletes it - a FACT, never a clock. Rows are deleted for real (never NULL-marked like the index's
-- removals): every section reads the whole ledger, which only ever holds what is in flight.
-- `written_at` is evidence for a reader of the table, never read by the code.
--
-- ADDITIVE ONLY: one new table, its index and one sequence; nothing existing is touched. The previous
-- release never reads them (it keeps its reservations in its process, as it always did).
--
-- LOCKS: none on any existing table. `lock_timeout` bounds the catalogue lock anyway.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run, and the local estate
-- replays it at every start (infrastructure/local/migrations-local-replay.txt).

SET lock_timeout = '5s';

CREATE SEQUENCE IF NOT EXISTS media_replica_boot_seq AS integer NO CYCLE;

CREATE TABLE IF NOT EXISTS media_upload_ledger (
  id uuid PRIMARY KEY,
  boot_id integer NOT NULL,
  kind text NOT NULL,
  owner_key text NOT NULL,
  bytes bigint NOT NULL DEFAULT 0,
  issued_at bigint,
  written_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS media_upload_ledger_boot ON media_upload_ledger (boot_id);
