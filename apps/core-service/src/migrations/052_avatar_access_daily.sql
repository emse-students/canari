-- Migration 052: a durable per-UTC-day count of avatar requests by who asked (the gate of phase 2 of
-- the signed avatar URL, docs/wiki/backlog.d/avatars-and-media-credentials.md).
--
-- WHY A TABLE. The gate reads "7 consecutive UTC days with under 1 % of [AVATAR] requests arriving
-- `access=unsigned via=nginx`". It was measured by grepping the core-service container log, which is
-- reset at every deploy (several a week), so seven days could never be read. Each process counts in
-- memory and adds its tally here on a bounded cadence and at shutdown
-- (`apps/core-service/src/users/avatar-access-daily.service.ts`): ADDITIVE rows, so two replicas and
-- successive processes simply sum. A flush lost to a crash loses at most one interval, and the
-- reader (`tools/read-only-sql/avatar-unsigned-streak.sql`) says so.
--
-- `access` is internal | signed | unsigned | refused. `via` (nginx | direct) and `origin`
-- (native | web | none) are set for an UNSIGNED request only and are '-' otherwise (the key columns
-- are never NULL). NO USER ID is stored: counts only, so the account erasure has nothing to remove.
--
-- ADDITIVE ONLY: a new table, nothing existing touched. A release that predates it never reads it,
-- so a rollback is safe. Idempotent: the deploy ledger replays a file whose predecessor failed.

SET lock_timeout = '5s';

BEGIN;

CREATE TABLE IF NOT EXISTS avatar_access_daily (
    day     DATE         NOT NULL,
    access  VARCHAR(16)  NOT NULL,
    via     VARCHAR(16)  NOT NULL DEFAULT '-',
    origin  VARCHAR(16)  NOT NULL DEFAULT '-',
    count   BIGINT       NOT NULL DEFAULT '0',
    CONSTRAINT "PK_526e892459c509f40bbc26136c3" PRIMARY KEY (day, access, via, origin)
);

COMMIT;
