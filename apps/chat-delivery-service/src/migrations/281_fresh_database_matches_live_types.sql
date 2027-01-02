-- canari:hold-for-owner - a column TYPE change, guarded to a fresh database (no-op on production and dev)
--
-- Migration 281: a fresh database types `group_invites."createdAt"` as the live estates do (timestamptz).
--
-- A NO-OP ON PRODUCTION AND DEV: every statement is guarded on the catalog and both estates already hold
-- the target (schema dumps of 2027-01-02; docs/wiki/infrastructure/migration-baseline.md). It changes a FRESH database only,
-- whose tables are empty, so no guarded statement scans or rewrites a row there.
--
-- LOCKS: none on an estate that holds the target (a catalog read only); `lock_timeout` bounds the rest.
-- ROLLBACK floor: none. No image names what this adds or removes.

SET lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'group_invites' AND column_name = 'createdAt'
                AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE public.group_invites
      ALTER COLUMN "createdAt" TYPE timestamptz
      USING "createdAt" AT TIME ZONE 'UTC';
  END IF;
END $$;
