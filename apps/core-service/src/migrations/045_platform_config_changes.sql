-- Migration 045: the durable journal of platform setting changes.
--
-- A change to `platform_config` (a kill switch, the minimum client version, a retention duration)
-- was audited only by a WARN log line, which disappears at a deploy. Each changed field now leaves
-- a row of who moved it, from what to what, and when, written in the same transaction as the
-- UPDATE (`PlatformService.updateConfig`). Visibility rather than walls (docs/wiki/moderation-authority.md).
--
-- No foreign keys: "actorId" is the OIDC subject (a varchar) and an account erasure blanks it to
-- '[deleted]', in code, like `admin_flag_changes` (migration 043).
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

CREATE TABLE IF NOT EXISTS platform_config_changes (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "actorId"  VARCHAR(255) NOT NULL,
    "field"    VARCHAR(64) NOT NULL,
    "oldValue" TEXT,
    "newValue" TEXT,
    "at"       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The journal is paged newest first on (at, id) (keyset), so the index carries the pair.
CREATE INDEX IF NOT EXISTS "IDX_platform_config_changes_at" ON platform_config_changes ("at" DESC, id DESC);
