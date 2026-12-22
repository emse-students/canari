-- Migration 051: a platform admin's SUSPENSION of an account, in Canari only, and its journal.
--
-- Owner decision of 2026-11-19 (docs/wiki/decisions/owner-decisions-of-2026-11-19.md); the design is
-- docs/wiki/decisions/2026-12-17/account-suspension-design.md and the built form is
-- docs/wiki/services/account-suspension.md. Charter principles 1 and 2: nothing of the person's
-- messages or devices is touched, and the act is journaled and reversible.
--
-- `users."suspendedAt"` is the ONE durable fact every refusal reads (`/api/auth/verify`, refresh,
-- sign-in, restore): NULL is a live account, a timestamp is a suspended one. `suspensionReason` is the
-- text the person is shown (the admin writes it for them). Both are cleared together by a lift.
-- `account_suspensions` is the journal, written in the SAME transaction as the column (like
-- `admin_flag_changes`, migration 043): a row exists exactly when the column changed.
--
-- No foreign key: `users.id` is the OIDC subject (a varchar), and an account erasure removes the rows
-- about the erased person and blanks the erased admin's id on the others, in code
-- (`CORE_ERASURE_STATEMENTS`).
--
-- ADDITIVE ONLY: nullable columns and a new table, so a release that predates it never reads them
-- and a rollback is safe. Idempotent: the deploy ledger replays a file whose predecessor failed
-- mid-run.

SET lock_timeout = '5s';

BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMPTZ NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS "suspensionReason" TEXT NULL;

CREATE TABLE IF NOT EXISTS account_suspensions (
    id         UUID NOT NULL DEFAULT gen_random_uuid(),
    "actorId"  VARCHAR(255) NOT NULL,
    "targetId" VARCHAR(255) NOT NULL,
    "action"   VARCHAR(16) NOT NULL,
    "reason"   TEXT NULL,
    "at"       TIMESTAMPTZ NOT NULL DEFAULT now(),
    -- TypeORM's own name for the entity's key (and the index below without DESC, as the entity
    -- declares it; a backward scan serves the journal's newest-first read): a table created after the
    -- baseline cut must match the entity exactly, or the baseline equivalence test sees two schemas.
    CONSTRAINT "PK_7d3610fe9d54e8d75688f7ae618" PRIMARY KEY (id)
);

ALTER TABLE account_suspensions DROP CONSTRAINT IF EXISTS "CHK_account_suspensions_action";
ALTER TABLE account_suspensions
  ADD CONSTRAINT "CHK_account_suspensions_action" CHECK ("action" IN ('suspended', 'lifted'));

CREATE INDEX IF NOT EXISTS "IDX_account_suspensions_target" ON account_suspensions ("targetId");
CREATE INDEX IF NOT EXISTS "IDX_account_suspensions_at" ON account_suspensions ("at", id);

COMMIT;
