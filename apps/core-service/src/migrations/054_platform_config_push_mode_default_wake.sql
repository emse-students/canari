-- Migration 054: a new estate is born in `wake` mode (owner, 2026-12-24: every push in wake mode,
-- salons and social included, so Google and Apple carry no content;
-- docs/wiki/decisions/2026-12-24/hardening-decisions-of-2026-12-24.md, item f).
--
-- Only the DEFAULT of the column moves. The existing row (production's, dev's) keeps the value a
-- global admin set at `/admin/platform`; a row created later (a fresh estate, a rebuilt test
-- database) starts on `wake`. A device whose binary cannot fetch a wake (`wakeVersion` below 2) is
-- still sent the full push whatever the mode says, so the default costs no notification.
--
-- ADDITIVE ONLY and idempotent: SET DEFAULT can be replayed. A release that predates it never
-- reads the column's default, so a rollback is safe.

ALTER TABLE platform_config ALTER COLUMN push_mode SET DEFAULT 'wake';
