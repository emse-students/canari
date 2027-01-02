-- Migration 061: a fresh database holds the checks and index orders of the live estates, not the duplicate
-- indexes `synchronize` built from entity decorators, and no default on `platform_config.id`.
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
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.profile_correction_requests'::regclass AND conname = 'CHK_profile_correction_status') THEN
    ALTER TABLE public.profile_correction_requests
      ADD CONSTRAINT "CHK_profile_correction_status" CHECK (status IN ('pending', 'applying', 'applied', 'refused'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.user_blocks'::regclass AND conname = 'CHK_user_blocks_not_self') THEN
    ALTER TABLE public.user_blocks
      ADD CONSTRAINT "CHK_user_blocks_not_self" CHECK ("blockerId" <> "blockedId");
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'platform_config' AND column_name = 'id'
                AND column_default IS NOT NULL) THEN
    ALTER TABLE public.platform_config ALTER COLUMN id DROP DEFAULT;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'IDX_admin_flag_changes_at' AND indexdef NOT LIKE '%at DESC%') THEN
    DROP INDEX "IDX_admin_flag_changes_at";
  END IF;
  IF to_regclass('public."IDX_admin_flag_changes_at"') IS NULL THEN
    CREATE INDEX "IDX_admin_flag_changes_at" ON public.admin_flag_changes (at DESC, id DESC);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'IDX_platform_config_changes_at' AND indexdef NOT LIKE '%at DESC%') THEN
    DROP INDEX "IDX_platform_config_changes_at";
  END IF;
  IF to_regclass('public."IDX_platform_config_changes_at"') IS NULL THEN
    CREATE INDEX "IDX_platform_config_changes_at" ON public.platform_config_changes (at DESC, id DESC);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'IDX_bio_erasures_untold' AND indexdef NOT LIKE '%NULLS FIRST%') THEN
    DROP INDEX "IDX_bio_erasures_untold";
  END IF;
  IF to_regclass('public."IDX_bio_erasures_untold"') IS NULL THEN
    CREATE INDEX "IDX_bio_erasures_untold" ON public.bio_erasures ("lastTriedAt" NULLS FIRST, "erasedAt") WHERE ("toldAt" IS NULL);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.user_blocks'::regclass AND conname = 'UQ_fc74151c76df192714f76b2a2e1') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_index d
                     JOIN pg_index t ON t.indrelid = d.indrelid AND t.indexrelid <> d.indexrelid
                                    AND t.indkey::text = d.indkey::text
                                    AND t.indisunique AND t.indisvalid AND t.indpred IS NULL
                                    AND t.indnkeyatts = d.indnkeyatts AND t.indclass::text = d.indclass::text
                                    AND t.indcollation::text = d.indcollation::text
                                    AND t.indnullsnotdistinct = d.indnullsnotdistinct
                                    AND t.indimmediate AND t.indexprs IS NULL
                    WHERE d.indexrelid = (SELECT conindid FROM pg_constraint WHERE conrelid = 'public.user_blocks'::regclass AND conname = 'UQ_fc74151c76df192714f76b2a2e1')) THEN
      RAISE EXCEPTION 'UQ_fc74151c76df192714f76b2a2e1 would be the last unique index on its columns of user_blocks: refused';
    END IF;
    ALTER TABLE public.user_blocks DROP CONSTRAINT "UQ_fc74151c76df192714f76b2a2e1";
  END IF;

  IF to_regclass('public."IDX_161bee0efc04f51beef29a6b45"') IS NOT NULL THEN
    DROP INDEX "IDX_161bee0efc04f51beef29a6b45";
  END IF;

  IF to_regclass('public."IDX_18d34df8212648b698828f244f"') IS NOT NULL THEN
    DROP INDEX "IDX_18d34df8212648b698828f244f";
  END IF;

  IF to_regclass('public."IDX_3967bde6eed75a8f8309971fa7"') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_index d
                     JOIN pg_index t ON t.indrelid = d.indrelid AND t.indexrelid <> d.indexrelid
                                    AND t.indkey::text = d.indkey::text
                                    AND t.indisunique AND t.indisvalid AND t.indpred IS NULL
                                    AND t.indnkeyatts = d.indnkeyatts AND t.indclass::text = d.indclass::text
                                    AND t.indcollation::text = d.indcollation::text
                                    AND t.indnullsnotdistinct = d.indnullsnotdistinct
                                    AND t.indimmediate AND t.indexprs IS NULL
                    WHERE d.indexrelid = 'public."IDX_3967bde6eed75a8f8309971fa7"'::regclass) THEN
      RAISE EXCEPTION 'IDX_3967bde6eed75a8f8309971fa7 would be the last unique index on its columns of restore_credentials: refused';
    END IF;
    DROP INDEX "IDX_3967bde6eed75a8f8309971fa7";
  END IF;

  IF to_regclass('public."IDX_4d5b325649caf1628a6e2e2be1"') IS NOT NULL THEN
    DROP INDEX "IDX_4d5b325649caf1628a6e2e2be1";
  END IF;

  IF to_regclass('public."IDX_7cd4500034da1a5f8faca4f01f"') IS NOT NULL THEN
    DROP INDEX "IDX_7cd4500034da1a5f8faca4f01f";
  END IF;

  IF to_regclass('public."IDX_925b24d7fc2f9324ce972aee02"') IS NOT NULL THEN
    DROP INDEX "IDX_925b24d7fc2f9324ce972aee02";
  END IF;

  IF to_regclass('public."IDX_eae09d4f95afa5ae30c2838460"') IS NOT NULL THEN
    DROP INDEX "IDX_eae09d4f95afa5ae30c2838460";
  END IF;

  IF to_regclass('public."IDX_ed9c576ec1e8f3dbbdb2690c11"') IS NOT NULL THEN
    DROP INDEX "IDX_ed9c576ec1e8f3dbbdb2690c11";
  END IF;
END $$;
