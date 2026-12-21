-- Migration 050: the commit gate's refusal switch (admission fix-forward, slice 5).
--
-- `count` (the default): chat-delivery-service accepts an external commit by a user holding no leaf
-- and counts it in `uninvited_entries` (`gate-no-leaf`), as since slice 4. `refuse`: it refuses
-- that commit `403 EXTERNAL_ENTRY_NOT_ADMITTED` before the epoch moves. Read per commit by
-- chat-delivery-service, never cached; flipped by the lead once the production reading passes
-- (docs/wiki/protocols/admission-fix-forward.md).
--
-- A mode rather than a boolean, as `calls_mode`, `group_calls_mode` and the others.
--
-- ADDITIVE ONLY: a column with a default, and a CHECK so a value no service understands cannot be
-- written by hand. A release that predates it never reads it, so a rollback is safe.
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

ALTER TABLE platform_config
  ADD COLUMN IF NOT EXISTS admission_gate_mode VARCHAR(8) NOT NULL DEFAULT 'count';

ALTER TABLE platform_config DROP CONSTRAINT IF EXISTS "CHK_platform_config_admission_gate_mode";
ALTER TABLE platform_config
  ADD CONSTRAINT "CHK_platform_config_admission_gate_mode"
  CHECK (admission_gate_mode IN ('count', 'refuse'));
