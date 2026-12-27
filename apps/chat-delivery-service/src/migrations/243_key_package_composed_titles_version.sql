-- Migration 243: the "composed titles" capability a device states (sealed names E2c, PR 2).
--
-- A build that composes a channel push title ON THE DEVICE (from its own copy of the community and
-- salon names) states `composedTitlesVersion >= 1` on every `register-device`; the server then sends
-- it a content-free title and no names (`utils/device-composed-titles.ts`, behind the
-- `PUSH_DEVICE_COMPOSED_TITLES` switch, off). The device's own statement decides, never a guess from
-- its version string (the precedent is `selfConversationVersion`, migration 056).
--
-- EVERY EXISTING ROW READS 0 (the default): it states nothing, so it keeps the names. Safe direction.
--
-- ADDITIVE ONLY: a column with a default. A release that predates it never reads it, so a rollback is
-- safe. Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

-- `key_package` is read by every invitation and every send: give up rather than queue behind a long
-- transaction (an ALTER takes ACCESS EXCLUSIVE), and fail the deploy loudly. Safe to re-run.
SET lock_timeout = '5s';

ALTER TABLE "key_package"
    ADD COLUMN IF NOT EXISTS "composedTitlesVersion" SMALLINT NOT NULL DEFAULT '0';
