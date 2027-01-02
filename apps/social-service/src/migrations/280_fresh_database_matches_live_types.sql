-- canari:hold-for-owner - column TYPE changes, guarded to a fresh database (no-op on production and dev)
--
-- Migration 280: a fresh database types the columns of social tables as the live estates do
-- (timestamptz, varchar lengths, `post_notifications."associationId"` a uuid, its logo URL text).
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
              WHERE table_schema = 'public' AND table_name = 'association_role_history' AND column_name = 'created_at'
                AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE public.association_role_history
      ALTER COLUMN created_at TYPE timestamptz
      USING created_at AT TIME ZONE 'UTC';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'document_reviewer_grants' AND column_name = 'createdAt'
                AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE public.document_reviewer_grants
      ALTER COLUMN "createdAt" TYPE timestamptz
      USING "createdAt" AT TIME ZONE 'UTC';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'legacy_cotisations' AND column_name = 'createdAt'
                AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE public.legacy_cotisations
      ALTER COLUMN "createdAt" TYPE timestamptz
      USING "createdAt" AT TIME ZONE 'UTC';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'partnership_cards' AND column_name = 'createdAt'
                AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE public.partnership_cards
      ALTER COLUMN "createdAt" TYPE timestamptz
      USING "createdAt" AT TIME ZONE 'UTC';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'partnership_cards' AND column_name = 'updatedAt'
                AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE public.partnership_cards
      ALTER COLUMN "updatedAt" TYPE timestamptz
      USING "updatedAt" AT TIME ZONE 'UTC';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'partnership_codes' AND column_name = 'createdAt'
                AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE public.partnership_codes
      ALTER COLUMN "createdAt" TYPE timestamptz
      USING "createdAt" AT TIME ZONE 'UTC';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'poster_projects' AND column_name = 'createdAt'
                AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE public.poster_projects
      ALTER COLUMN "createdAt" TYPE timestamptz
      USING "createdAt" AT TIME ZONE 'UTC';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'poster_projects' AND column_name = 'updatedAt'
                AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE public.poster_projects
      ALTER COLUMN "updatedAt" TYPE timestamptz
      USING "updatedAt" AT TIME ZONE 'UTC';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'workspace_invites' AND column_name = 'createdAt'
                AND data_type = 'timestamp without time zone') THEN
    ALTER TABLE public.workspace_invites
      ALTER COLUMN "createdAt" TYPE timestamptz
      USING "createdAt" AT TIME ZONE 'UTC';
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'association_products' AND column_name = 'iconUrl'
                AND data_type = 'character varying' AND character_maximum_length IS NULL) THEN
    ALTER TABLE public.association_products
      ALTER COLUMN "iconUrl" TYPE character varying(500);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'channels' AND column_name = 'writePolicy'
                AND data_type = 'character varying' AND character_maximum_length IS NULL) THEN
    ALTER TABLE public.channels
      ALTER COLUMN "writePolicy" TYPE character varying(32);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'partnership_cards' AND column_name = 'iconUrl'
                AND data_type = 'character varying' AND character_maximum_length IS NULL) THEN
    ALTER TABLE public.partnership_cards
      ALTER COLUMN "iconUrl" TYPE character varying(500);
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'post_notifications' AND column_name = 'associationId'
                AND data_type = 'character varying') THEN
    ALTER TABLE public.post_notifications
      ALTER COLUMN "associationId" TYPE uuid
      USING "associationId"::uuid;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'post_notifications' AND column_name = 'associationLogoUrl'
                AND data_type = 'character varying') THEN
    ALTER TABLE public.post_notifications
      ALTER COLUMN "associationLogoUrl" TYPE text;
  END IF;
END $$;
