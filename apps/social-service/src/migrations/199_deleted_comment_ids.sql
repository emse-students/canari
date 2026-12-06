-- Migration 199 : a deleted comment's id is never created again (2026-12-06).
--
-- docs/wiki/services/social-service.md, "A queued comment or edit is the same write twice". The app's
-- publish queue mints a comment's id on the device (a comment carrying a picture is sent after the
-- picture is uploaded) and sends it again until an answer arrives, so a resend of a comment the
-- member deleted meanwhile - or withdrew from the queue - would bring it back. `addComment` refuses
-- an id written here (410).
--
-- A comment lives inside its post's jsonb array, so no row delete can leave a tombstone: the author's
-- delete and the queue's withdrawal write the id themselves, in the transaction that removes the
-- comment. The table holds an id and a date: no author, no content, no account.
--
-- ADDITIVE: a new table, nothing read or changed. Idempotent for CD: IF NOT EXISTS.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS deleted_comment_ids (
  id          uuid        PRIMARY KEY,
  "deletedAt" timestamptz NOT NULL DEFAULT now()
);

COMMIT;
