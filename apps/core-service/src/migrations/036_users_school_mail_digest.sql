-- Migration 036: a KEYED DIGEST of a user's school address, so the Mail tab can draw a sender's
-- Canari face (docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30).
--
-- HMAC-SHA-256 under SCHOOL_MAIL_DIGEST_KEY of the address MiConnect's `school_mail` claim carries
-- (CAS-created accounts only), written by the same sign-ins that write "mailClass" (migration 032)
-- and never the address itself (charter principle 1). NULL is "no verified school address known",
-- which is every account until it signs in again on a release that writes it.
--
-- NOT UNIQUE, BY DECISION: a sign-in must never fail on it. Two rows holding one digest (an account
-- re-created, a merge mid-way) make that address match NOBODY at lookup (`mailSendersOf`), said at
-- warn - an ambiguity is never resolved by picking one.
--
-- LOCKS. ADD COLUMN of a nullable column with no default is a catalogue change; the index builds
-- over ~1k rows in milliseconds. Both under ACCESS EXCLUSIVE / SHARE on `users`, which is read on
-- every request, so the migration gives up after 5 s rather than queue every login behind a long
-- transaction. The re-run is safe.
--
-- IDEMPOTENT: the deploy ledger replays a file whose predecessor failed mid-run. ADDITIVE: every
-- older image ignores the column, so a rollback is safe.

SET lock_timeout = '5s';

ALTER TABLE users ADD COLUMN IF NOT EXISTS "schoolMailDigest" VARCHAR(64);

CREATE INDEX IF NOT EXISTS "IDX_users_school_mail_digest"
  ON users ("schoolMailDigest")
  WHERE "schoolMailDigest" IS NOT NULL;
