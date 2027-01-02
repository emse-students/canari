-- Migration 279: a fresh database holds the foreign keys, checks and indexes of the live estates, and not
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
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.association_audiences'::regclass AND conname = 'association_audiences_associationId_fkey') THEN
    ALTER TABLE public.association_audiences
      ADD CONSTRAINT "association_audiences_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES public.associations (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.association_role_history'::regclass AND conname = 'association_role_history_association_id_fkey') THEN
    ALTER TABLE public.association_role_history
      ADD CONSTRAINT association_role_history_association_id_fkey FOREIGN KEY (association_id) REFERENCES public.associations (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.channel_message_fanout'::regclass AND conname = 'channel_message_fanout_messageId_fkey') THEN
    ALTER TABLE public.channel_message_fanout
      ADD CONSTRAINT "channel_message_fanout_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES public.channel_messages (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.form_respondents'::regclass AND conname = 'form_respondents_formId_fkey') THEN
    ALTER TABLE public.form_respondents
      ADD CONSTRAINT "form_respondents_formId_fkey" FOREIGN KEY ("formId") REFERENCES public.forms (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.form_seat_holds'::regclass AND conname = 'form_seat_holds_formId_fkey') THEN
    ALTER TABLE public.form_seat_holds
      ADD CONSTRAINT "form_seat_holds_formId_fkey" FOREIGN KEY ("formId") REFERENCES public.forms (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.member_repost_notices'::regclass AND conname = 'member_repost_notices_postId_fkey') THEN
    ALTER TABLE public.member_repost_notices
      ADD CONSTRAINT "member_repost_notices_postId_fkey" FOREIGN KEY ("postId") REFERENCES public.posts (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.member_reposts'::regclass AND conname = 'member_reposts_postId_fkey') THEN
    ALTER TABLE public.member_reposts
      ADD CONSTRAINT "member_reposts_postId_fkey" FOREIGN KEY ("postId") REFERENCES public.posts (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.minesweeper_replays'::regclass AND conname = 'minesweeper_replays_scoreId_fkey') THEN
    ALTER TABLE public.minesweeper_replays
      ADD CONSTRAINT "minesweeper_replays_scoreId_fkey" FOREIGN KEY ("scoreId") REFERENCES public.minesweeper_scores (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.partnership_codes'::regclass AND conname = 'partnership_codes_cardId_fkey') THEN
    ALTER TABLE public.partnership_codes
      ADD CONSTRAINT "partnership_codes_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES public.partnership_cards (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.post_republications'::regclass AND conname = 'post_republications_associationId_fkey') THEN
    ALTER TABLE public.post_republications
      ADD CONSTRAINT "post_republications_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES public.associations (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.post_republications'::regclass AND conname = 'post_republications_postId_fkey') THEN
    ALTER TABLE public.post_republications
      ADD CONSTRAINT "post_republications_postId_fkey" FOREIGN KEY ("postId") REFERENCES public.posts (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.post_told'::regclass AND conname = 'post_told_postId_fkey') THEN
    ALTER TABLE public.post_told
      ADD CONSTRAINT "post_told_postId_fkey" FOREIGN KEY ("postId") REFERENCES public.posts (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.poster_entries'::regclass AND conname = 'poster_entries_associationId_fkey') THEN
    ALTER TABLE public.poster_entries
      ADD CONSTRAINT "poster_entries_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES public.associations (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.poster_entries'::regclass AND conname = 'poster_entries_posterProjectId_fkey') THEN
    ALTER TABLE public.poster_entries
      ADD CONSTRAINT "poster_entries_posterProjectId_fkey" FOREIGN KEY ("posterProjectId") REFERENCES public.poster_projects (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.poster_entries'::regclass AND conname = 'poster_entries_zoneId_fkey') THEN
    ALTER TABLE public.poster_entries
      ADD CONSTRAINT "poster_entries_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES public.poster_zones (id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.poster_zones'::regclass AND conname = 'poster_zones_posterProjectId_fkey') THEN
    ALTER TABLE public.poster_zones
      ADD CONSTRAINT "poster_zones_posterProjectId_fkey" FOREIGN KEY ("posterProjectId") REFERENCES public.poster_projects (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.proposals'::regclass AND conname = 'proposals_fromAssociationId_fkey') THEN
    ALTER TABLE public.proposals
      ADD CONSTRAINT "proposals_fromAssociationId_fkey" FOREIGN KEY ("fromAssociationId") REFERENCES public.associations (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.proposals'::regclass AND conname = 'proposals_toAssociationId_fkey') THEN
    ALTER TABLE public.proposals
      ADD CONSTRAINT "proposals_toAssociationId_fkey" FOREIGN KEY ("toAssociationId") REFERENCES public.associations (id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.spaces'::regclass AND conname = 'spaces_bdeAssociationId_fkey') THEN
    ALTER TABLE public.spaces
      ADD CONSTRAINT "spaces_bdeAssociationId_fkey" FOREIGN KEY ("bdeAssociationId") REFERENCES public.associations (id) ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.distribution_departures'::regclass AND conname = 'distribution_departures_outcome_check') THEN
    ALTER TABLE public.distribution_departures
      ADD CONSTRAINT distribution_departures_outcome_check CHECK (outcome IN ('departed', 'cancelled'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.lydia_refunds'::regclass AND conname = 'lydia_refunds_amountCents_check') THEN
    ALTER TABLE public.lydia_refunds
      ADD CONSTRAINT "lydia_refunds_amountCents_check" CHECK ("amountCents" > 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.lydia_refunds'::regclass AND conname = 'lydia_refunds_kind_check') THEN
    ALTER TABLE public.lydia_refunds
      ADD CONSTRAINT lydia_refunds_kind_check CHECK (kind IN ('total', 'partial'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.lydia_refunds'::regclass AND conname = 'lydia_refunds_status_check') THEN
    ALTER TABLE public.lydia_refunds
      ADD CONSTRAINT lydia_refunds_status_check CHECK (status IN ('pending', 'confirmed', 'refused'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.post_told'::regclass AND conname = 'post_told_via_check') THEN
    ALTER TABLE public.post_told
      ADD CONSTRAINT post_told_via_check CHECK (via IN ('announce', 'repost', 'backfill'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.proposals'::regclass AND conname = 'CHK_proposals_decided') THEN
    ALTER TABLE public.proposals
      ADD CONSTRAINT "CHK_proposals_decided" CHECK ((status = 'pending') = ("decidedAt" IS NULL AND "decidedBy" IS NULL));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.proposals'::regclass AND conname = 'CHK_proposals_not_to_self') THEN
    ALTER TABLE public.proposals
      ADD CONSTRAINT "CHK_proposals_not_to_self" CHECK ("fromAssociationId" <> "toAssociationId");
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.proposals'::regclass AND conname = 'CHK_proposals_status') THEN
    ALTER TABLE public.proposals
      ADD CONSTRAINT "CHK_proposals_status" CHECK (status IN ('pending', 'accepted', 'refused', 'withdrawn'));
  END IF;

  IF to_regclass('public."IDX_purchase_records_userId"') IS NULL THEN
    CREATE INDEX "IDX_purchase_records_userId" ON public.purchase_records ("userId");
  END IF;

  IF to_regclass('public."IDX_user_tags_userId"') IS NULL THEN
    CREATE INDEX "IDX_user_tags_userId" ON public.user_tags ("userId");
  END IF;

  IF to_regclass('public."IDX_webhook_deliveries_productId"') IS NULL THEN
    CREATE INDEX "IDX_webhook_deliveries_productId" ON public.webhook_deliveries ("productId");
  END IF;

  IF EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'IDX_post_notifications_recipient_created' AND indexdef NOT LIKE '%DESC%') THEN
    DROP INDEX "IDX_post_notifications_recipient_created";
  END IF;
  IF to_regclass('public."IDX_post_notifications_recipient_created"') IS NULL THEN
    CREATE INDEX "IDX_post_notifications_recipient_created" ON public.post_notifications ("recipientId", "createdAt" DESC);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.workspace_invites'::regclass AND conname = 'UQ_52c6f7f77e04ee30c5ff3f0012f') THEN
    IF NOT EXISTS (SELECT 1 FROM pg_index d
                     JOIN pg_index t ON t.indrelid = d.indrelid AND t.indexrelid <> d.indexrelid
                                    AND t.indkey::text = d.indkey::text
                                    AND t.indisunique AND t.indisvalid AND t.indpred IS NULL
                                    AND t.indnkeyatts = d.indnkeyatts AND t.indclass::text = d.indclass::text
                                    AND t.indcollation::text = d.indcollation::text
                                    AND t.indnullsnotdistinct = d.indnullsnotdistinct
                                    AND t.indimmediate AND t.indexprs IS NULL
                    WHERE d.indexrelid = (SELECT conindid FROM pg_constraint WHERE conrelid = 'public.workspace_invites'::regclass AND conname = 'UQ_52c6f7f77e04ee30c5ff3f0012f')) THEN
      RAISE EXCEPTION 'UQ_52c6f7f77e04ee30c5ff3f0012f would be the last unique index on its columns of workspace_invites: refused';
    END IF;
    ALTER TABLE public.workspace_invites DROP CONSTRAINT "UQ_52c6f7f77e04ee30c5ff3f0012f";
  END IF;

  IF to_regclass('public."IDX_0bd9af4df903d0e764bd829be1"') IS NOT NULL THEN
    DROP INDEX "IDX_0bd9af4df903d0e764bd829be1";
  END IF;

  IF to_regclass('public."IDX_0f68f49c3a6d3edd423e3d1649"') IS NOT NULL THEN
    DROP INDEX "IDX_0f68f49c3a6d3edd423e3d1649";
  END IF;

  IF to_regclass('public."IDX_15fbf04707ec6ecaad8667fbc2"') IS NOT NULL THEN
    DROP INDEX "IDX_15fbf04707ec6ecaad8667fbc2";
  END IF;

  IF to_regclass('public."IDX_17d42e80098df1b42a46db5d5f"') IS NOT NULL THEN
    DROP INDEX "IDX_17d42e80098df1b42a46db5d5f";
  END IF;

  IF to_regclass('public."IDX_4a5c921b75fb3874e7c818a76c"') IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM pg_index d
                     JOIN pg_index t ON t.indrelid = d.indrelid AND t.indexrelid <> d.indexrelid
                                    AND t.indkey::text = d.indkey::text
                                    AND t.indisunique AND t.indisvalid AND t.indpred IS NULL
                                    AND t.indnkeyatts = d.indnkeyatts AND t.indclass::text = d.indclass::text
                                    AND t.indcollation::text = d.indcollation::text
                                    AND t.indnullsnotdistinct = d.indnullsnotdistinct
                                    AND t.indimmediate AND t.indexprs IS NULL
                    WHERE d.indexrelid = 'public."IDX_4a5c921b75fb3874e7c818a76c"'::regclass) THEN
      RAISE EXCEPTION 'IDX_4a5c921b75fb3874e7c818a76c would be the last unique index on its columns of minesweeper_scores: refused';
    END IF;
    DROP INDEX "IDX_4a5c921b75fb3874e7c818a76c";
  END IF;

  IF to_regclass('public."IDX_52c6f7f77e04ee30c5ff3f0012"') IS NOT NULL THEN
    DROP INDEX "IDX_52c6f7f77e04ee30c5ff3f0012";
  END IF;

  IF to_regclass('public."IDX_7ab9dc2ee4cb5ea61935dec86e"') IS NOT NULL THEN
    DROP INDEX "IDX_7ab9dc2ee4cb5ea61935dec86e";
  END IF;

  IF to_regclass('public."IDX_81bb7df4cd2effcd6b045def5d"') IS NOT NULL THEN
    DROP INDEX "IDX_81bb7df4cd2effcd6b045def5d";
  END IF;

  IF to_regclass('public."IDX_9c74f71091cd8ef4f8c25dcdfa"') IS NOT NULL THEN
    DROP INDEX "IDX_9c74f71091cd8ef4f8c25dcdfa";
  END IF;

  IF to_regclass('public."IDX_a42e106f664367ddca4b68bc71"') IS NOT NULL THEN
    DROP INDEX "IDX_a42e106f664367ddca4b68bc71";
  END IF;

  IF to_regclass('public."IDX_aa3398f5d90dc21a9e532b7190"') IS NOT NULL THEN
    DROP INDEX "IDX_aa3398f5d90dc21a9e532b7190";
  END IF;

  IF to_regclass('public."IDX_b2d1abb7b5b91a9f544213aa33"') IS NOT NULL THEN
    DROP INDEX "IDX_b2d1abb7b5b91a9f544213aa33";
  END IF;

  IF to_regclass('public."IDX_b4be7880c2fe68a192166db5e5"') IS NOT NULL THEN
    DROP INDEX "IDX_b4be7880c2fe68a192166db5e5";
  END IF;

  IF to_regclass('public."IDX_b984a394b98037a64b5e56f3f8"') IS NOT NULL THEN
    DROP INDEX "IDX_b984a394b98037a64b5e56f3f8";
  END IF;

  IF to_regclass('public."IDX_c13822a1a0d15996f93f3f9bcd"') IS NOT NULL THEN
    DROP INDEX "IDX_c13822a1a0d15996f93f3f9bcd";
  END IF;

  IF to_regclass('public."IDX_c255b2094fbd74522d75a3d4c5"') IS NOT NULL THEN
    DROP INDEX "IDX_c255b2094fbd74522d75a3d4c5";
  END IF;

  IF to_regclass('public."IDX_cc06a14ba016ef94672e9b6ab6"') IS NOT NULL THEN
    DROP INDEX "IDX_cc06a14ba016ef94672e9b6ab6";
  END IF;

  IF to_regclass('public."IDX_ceb67d2818b1707cd204159260"') IS NOT NULL THEN
    DROP INDEX "IDX_ceb67d2818b1707cd204159260";
  END IF;

  IF to_regclass('public."IDX_e48e6f585046ad5b293d012e0a"') IS NOT NULL THEN
    DROP INDEX "IDX_e48e6f585046ad5b293d012e0a";
  END IF;

  IF to_regclass('public."IDX_ea9b0d56a5263c892d14c441da"') IS NOT NULL THEN
    DROP INDEX "IDX_ea9b0d56a5263c892d14c441da";
  END IF;

  IF to_regclass('public."IDX_fa76723a889a031937d2438030"') IS NOT NULL THEN
    DROP INDEX "IDX_fa76723a889a031937d2438030";
  END IF;

  IF to_regclass('public."IDX_fc7a3e79d0f55107cd456edbc8"') IS NOT NULL THEN
    DROP INDEX "IDX_fc7a3e79d0f55107cd456edbc8";
  END IF;
END $$;
