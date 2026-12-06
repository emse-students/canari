-- Migration 043: the durable journal of platform-admin grants and removals.
--
-- Owner decision 3 of 2026-12-06 (docs/wiki/decisions/owner-decisions-of-2026-12-06-admin-people.md):
-- granting or removing the global admin flag leaves a row of who did it, to whom, and when, written
-- in the same transaction as the `users.admin` update. Visibility rather than walls
-- (docs/wiki/moderation-authority.md).
--
-- No foreign keys: `users.id` is the OIDC subject (a varchar) and an account erasure removes the
-- rows about the erased person and blanks the erased admin's id on the others, in code.
--
-- Idempotent: the deploy ledger replays a file whose predecessor failed mid-run.

CREATE TABLE IF NOT EXISTS admin_flag_changes (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "actorId"  VARCHAR(255) NOT NULL,
    "targetId" VARCHAR(255) NOT NULL,
    "action"   VARCHAR(16) NOT NULL,
    "at"       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "IDX_admin_flag_changes_target" ON admin_flag_changes ("targetId");
-- The journal is paged newest first on (at, id) (keyset), so the index carries the pair.
CREATE INDEX IF NOT EXISTS "IDX_admin_flag_changes_at" ON admin_flag_changes ("at" DESC, id DESC);
