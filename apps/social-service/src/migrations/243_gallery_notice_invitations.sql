-- Migration 243: the ONE-TIME invitation to turn on the MiGallery new-photos notice
-- (docs/wiki/migallery-notices.md, "The invitation"; charter principles 1 and 3).
--
-- `gallery_notice_invitations`: ONE row per account that a MiGallery notice batch NAMED while the account had the
-- `gallery` category off. The row is the whole fact - "this account has photos waiting on MiGallery and was not
-- told" - and it holds no count, no album, no photo, no batch key. `answeredAt` is set once the person answered
-- (accepted or dismissed): from then on the invitation is never shown again, and a later batch never reopens it
-- (INSERT ... ON CONFLICT DO NOTHING). Idempotence is the primary key, never a clock; `answeredAt` is the
-- answer's own date, not a timer.
--
-- Erased with the account (`gallery_notice_invitations.userId` is classified `delete` in account-erasure.ts).
--
-- ADDITIVE and plain (not held): one new table, no existing row read or changed. Idempotent for CD.
--
-- ROLLBACK. An older image never reads the table:
--   DROP TABLE IF EXISTS gallery_notice_invitations;

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS gallery_notice_invitations (
  "userId" varchar(255) PRIMARY KEY,
  "answeredAt" timestamptz
);

COMMIT;
