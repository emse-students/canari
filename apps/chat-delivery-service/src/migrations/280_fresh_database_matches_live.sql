-- Migration 280: a fresh database holds the foreign keys, checks and indexes of the live estates, and not
-- the duplicates `synchronize` built from entity decorators (the baseline carries them).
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
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.dm_group_last_message'::regclass AND conname = 'dm_group_last_message_groupId_fkey') THEN
    ALTER TABLE public.dm_group_last_message
      ADD CONSTRAINT "dm_group_last_message_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES public.dm_groups (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.push_envelope'::regclass AND conname = 'FK_push_envelope_push_token') THEN
    ALTER TABLE public.push_envelope
      ADD CONSTRAINT "FK_push_envelope_push_token" FOREIGN KEY ("userId", "deviceId") REFERENCES public.push_token ("userId", "deviceId") ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.pin_reset_attempt'::regclass AND conname = 'pin_reset_attempt_state_check') THEN
    ALTER TABLE public.pin_reset_attempt
      ADD CONSTRAINT pin_reset_attempt_state_check CHECK (state IN ('applied', 'fenced'));
  END IF;

  IF to_regclass('public."IDX_dm_user_dismissed_groups_user"') IS NULL THEN
    CREATE INDEX "IDX_dm_user_dismissed_groups_user" ON public.dm_user_dismissed_groups ("userId");
  END IF;

  IF to_regclass('public."IDX_revoked_device_user"') IS NULL THEN
    CREATE INDEX "IDX_revoked_device_user" ON public.revoked_device ("userId");
  END IF;

  -- The uniqueness stays: the index of the same name and columns is created just below, in this one
  -- atomic block, and a failure to create it undoes the removal.
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.device_signature_key'::regclass AND conname = 'UQ_device_signature_key') THEN
    ALTER TABLE public.device_signature_key DROP CONSTRAINT "UQ_device_signature_key";
  END IF;

  IF to_regclass('public."UQ_device_signature_key"') IS NULL THEN
    CREATE UNIQUE INDEX "UQ_device_signature_key" ON public.device_signature_key ("userId", "deviceId", "signatureKey");
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.group_invites'::regclass AND conname = 'UQ_10d879ff6ab405de7a646a53e00') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_index d
                     JOIN pg_index t ON t.indrelid = d.indrelid AND t.indexrelid <> d.indexrelid
                                    AND t.indkey::text = d.indkey::text
                                    AND t.indisunique AND t.indisvalid AND t.indpred IS NULL
                                    AND t.indnkeyatts = d.indnkeyatts AND t.indclass::text = d.indclass::text
                                    AND t.indcollation::text = d.indcollation::text
                                    AND t.indnullsnotdistinct = d.indnullsnotdistinct
                                    AND t.indimmediate AND t.indexprs IS NULL
                    WHERE d.indexrelid = (SELECT conindid FROM pg_constraint WHERE conrelid = 'public.group_invites'::regclass AND conname = 'UQ_10d879ff6ab405de7a646a53e00')) THEN
      RAISE EXCEPTION 'UQ_10d879ff6ab405de7a646a53e00 would be the last unique index on its columns of group_invites: refused';
    END IF;
    ALTER TABLE public.group_invites DROP CONSTRAINT "UQ_10d879ff6ab405de7a646a53e00";
  END IF;

  IF to_regclass('public."IDX_10d879ff6ab405de7a646a53e0"') IS NOT NULL THEN
    DROP INDEX "IDX_10d879ff6ab405de7a646a53e0";
  END IF;

  IF to_regclass('public."IDX_354c637bb0d652be8a51aed42c"') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_index d
                     JOIN pg_index t ON t.indrelid = d.indrelid AND t.indexrelid <> d.indexrelid
                                    AND t.indkey::text = d.indkey::text
                                    AND t.indisunique AND t.indisvalid AND t.indpred IS NULL
                                    AND t.indnkeyatts = d.indnkeyatts AND t.indclass::text = d.indclass::text
                                    AND t.indcollation::text = d.indcollation::text
                                    AND t.indnullsnotdistinct = d.indnullsnotdistinct
                                    AND t.indimmediate AND t.indexprs IS NULL
                    WHERE d.indexrelid = 'public."IDX_354c637bb0d652be8a51aed42c"'::regclass) THEN
      RAISE EXCEPTION 'IDX_354c637bb0d652be8a51aed42c would be the last unique index on its columns of mls_commit_log: refused';
    END IF;
    DROP INDEX "IDX_354c637bb0d652be8a51aed42c";
  END IF;

  IF to_regclass('public."IDX_5a7cb0d45e5a0c4bd70d829adf"') IS NOT NULL THEN
    DROP INDEX "IDX_5a7cb0d45e5a0c4bd70d829adf";
  END IF;

  IF to_regclass('public."IDX_74e73a6fa26a71033acf05c7de"') IS NOT NULL THEN
    DROP INDEX "IDX_74e73a6fa26a71033acf05c7de";
  END IF;

  IF to_regclass('public."IDX_a19036d19bd85c157b035d78c8"') IS NOT NULL THEN
    DROP INDEX "IDX_a19036d19bd85c157b035d78c8";
  END IF;
END $$;
