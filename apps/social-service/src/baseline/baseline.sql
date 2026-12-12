-- canari:baseline social-service
-- canari:cut v1.9.2
-- canari:cut-commit 995757af6ed3f9156b309603af6c7fb390d3588a
-- canari:replaces apps/social-service/src/migrations/001_permissions_bitmask.sql
-- canari:replaces apps/social-service/src/migrations/002_form_closed_at.sql
-- canari:replaces apps/social-service/src/migrations/003_channels_missing_columns.sql
-- canari:replaces apps/social-service/src/migrations/004_manage_stripe_connect.sql
-- canari:replaces apps/social-service/src/migrations/005_allow_multiple_submissions.sql
-- canari:replaces apps/social-service/src/migrations/006_association_role_history.sql
-- canari:replaces apps/social-service/src/migrations/007_channel_message_pinned.sql
-- canari:replaces apps/social-service/src/migrations/008_associations_lists_and_fields.sql
-- canari:replaces apps/social-service/src/migrations/009_content_report_reviewed_at.sql
-- canari:replaces apps/social-service/src/migrations/010_workspace_invites.sql
-- canari:replaces apps/social-service/src/migrations/011_association_notes.sql
-- canari:replaces apps/social-service/src/migrations/012_drop_associations_legacy_snake_columns.sql
-- canari:replaces apps/social-service/src/migrations/013_channel_notification_levels.sql
-- canari:replaces apps/social-service/src/migrations/014_calendar_event_kind.sql
-- canari:replaces apps/social-service/src/migrations/015_list_second_theme.sql
-- canari:replaces apps/social-service/src/migrations/016_cotisations.sql
-- canari:replaces apps/social-service/src/migrations/017_payment_delegation.sql
-- canari:replaces apps/social-service/src/migrations/018_minesweeper_leaderboard.sql
-- canari:replaces apps/social-service/src/migrations/019_association_document_visibility.sql
-- canari:replaces apps/social-service/src/migrations/020_document_reviewer_grants.sql
-- canari:replaces apps/social-service/src/migrations/021_association_categories.sql
-- canari:replaces apps/social-service/src/migrations/022_poster_projects.sql
-- canari:replaces apps/social-service/src/migrations/024_channel_member_sort_order.sql
-- canari:replaces apps/social-service/src/migrations/025_association_products_cotisations.sql
-- canari:replaces apps/social-service/src/migrations/030_update_legacy_channel_permissions.sql
-- canari:replaces apps/social-service/src/migrations/031_channel_write_policy.sql
-- canari:replaces apps/social-service/src/migrations/032_drop_channel_permission_overrides.sql
-- canari:replaces apps/social-service/src/migrations/033_workspace_archived.sql
-- canari:replaces apps/social-service/src/migrations/034_channel_message_reactions.sql
-- canari:replaces apps/social-service/src/migrations/035_poster_publication.sql
-- canari:replaces apps/social-service/src/migrations/036_webhook_delivery_auto_retry.sql
-- canari:replaces apps/social-service/src/migrations/037_lydia_connect_columns.sql
-- canari:replaces apps/social-service/src/migrations/037_workspace_distribution_group.sql
-- canari:replaces apps/social-service/src/migrations/038_channel_message_graine.sql
-- canari:replaces apps/social-service/src/migrations/039_workspace_history_visibility.sql
-- canari:replaces apps/social-service/src/migrations/040_channel_message_silent.sql
-- canari:replaces apps/social-service/src/migrations/041_drop_server_channel_keys.sql
-- canari:replaces apps/social-service/src/migrations/042_the_cut_communities.sql
-- canari:replaces apps/social-service/src/migrations/043_channel_message_retention.sql
-- canari:replaces apps/social-service/src/migrations/044_drop_unenforced_channel_permissions.sql
-- canari:replaces apps/social-service/src/migrations/045_channel_distribution_group.sql
-- canari:replaces apps/social-service/src/migrations/046_channels_are_deleted_not_archived.sql
-- canari:replaces apps/social-service/src/migrations/047_partnerships.sql
-- canari:replaces apps/social-service/src/migrations/048_card_icons.sql
-- canari:replaces apps/social-service/src/migrations/049_card_badges.sql
-- canari:replaces apps/social-service/src/migrations/050_forms_cotisation_by_reference.sql
-- canari:replaces apps/social-service/src/migrations/051_form_price_matrix.sql
-- canari:replaces apps/social-service/src/migrations/052_drop_form_submit_label.sql
-- canari:replaces apps/social-service/src/migrations/053_drop_form_co_owners.sql
-- canari:replaces apps/social-service/src/migrations/054_drop_post_payment_association.sql
-- canari:replaces apps/social-service/src/migrations/055_drop_post_reports_column.sql
-- canari:replaces apps/social-service/src/migrations/056_partnership_claimant_is_not_a_uuid.sql
-- canari:replaces apps/social-service/src/migrations/057_product_price_matrix_and_withheld_activation.sql
-- canari:replaces apps/social-service/src/migrations/058_posts_are_announced.sql
-- canari:replaces apps/social-service/src/migrations/059_legacy_cotisations_staging.sql
-- canari:replaces apps/social-service/src/migrations/060_events_are_never_auto_validated.sql
-- canari:replaces apps/social-service/src/migrations/061_post_notifications_association_identity.sql
-- canari:replaces apps/social-service/src/migrations/062_posts_anonymous_flag.sql
-- canari:replaces apps/social-service/src/migrations/063_lydia_dashboard_url.sql
-- canari:replaces apps/social-service/src/migrations/064_poster_publication_fingerprint.sql
-- canari:replaces apps/social-service/src/migrations/065_channel_message_signature.sql
-- canari:replaces apps/social-service/src/migrations/066_channel_read_marks.sql
-- canari:replaces apps/social-service/src/migrations/067_forms_anonymous.sql
-- canari:replaces apps/social-service/src/migrations/068_forms_public.sql
-- canari:replaces apps/social-service/src/migrations/069_posts_reels.sql
-- canari:replaces apps/social-service/src/migrations/070_minesweeper_bans.sql
-- canari:replaces apps/social-service/src/migrations/071_spaces.sql
-- canari:replaces apps/social-service/src/migrations/072_drop_is_bde.sql
-- canari:replaces apps/social-service/src/migrations/073_republications.sql
-- canari:replaces apps/social-service/src/migrations/074_coorganise.sql
-- canari:replaces apps/social-service/src/migrations/075_institution_type.sql
-- canari:replaces apps/social-service/src/migrations/076_channel_sort_order.sql
-- canari:replaces apps/social-service/src/migrations/077_posts_published_at.sql
-- canari:replaces apps/social-service/src/migrations/078_read_grants.sql
-- canari:replaces apps/social-service/src/migrations/079_channel_messages_unread_index.sql
-- canari:replaces apps/social-service/src/migrations/080_association_push_mutes.sql
-- canari:replaces apps/social-service/src/migrations/081_forms_soft_delete_submissions_fk.sql
-- canari:replaces apps/social-service/src/migrations/082_channel_cleared_marks.sql
-- canari:replaces apps/social-service/src/migrations/083_manage_bookings.sql
-- canari:replaces apps/social-service/src/migrations/084_submissions_payment_request_and_fulfilment.sql
-- canari:replaces apps/social-service/src/migrations/085_form_files.sql
-- canari:replaces apps/social-service/src/migrations/087_bookings.sql
-- canari:replaces apps/social-service/src/migrations/088_booking_participant_withdraw_delay.sql
-- canari:replaces apps/social-service/src/migrations/089_channel_members_user_index.sql
-- canari:replaces apps/social-service/src/migrations/090_channel_message_client_id.sql
-- canari:replaces apps/social-service/src/migrations/091_lives.sql
-- canari:replaces apps/social-service/src/migrations/092_booking_files_and_poster.sql
-- canari:replaces apps/social-service/src/migrations/093_channel_message_fanout.sql
-- canari:replaces apps/social-service/src/migrations/094_live_announced_at.sql
-- canari:replaces apps/social-service/src/migrations/096_personal_republication_requests.sql
-- canari:replaces apps/social-service/src/migrations/097_live_moderation.sql
-- canari:replaces apps/social-service/src/migrations/098_live_chat.sql
-- canari:replaces apps/social-service/src/migrations/099_live_strikes_and_reported_chat_lines.sql
-- canari:replaces apps/social-service/src/migrations/100_association_lydia_business_key.sql
-- canari:replaces apps/social-service/src/migrations/101_product_checkouts.sql
-- canari:replaces apps/social-service/src/migrations/102_submissions_organiser_notified.sql
-- canari:replaces apps/social-service/src/migrations/103_purchase_records_guest_buyer.sql
-- canari:replaces apps/social-service/src/migrations/104_submissions_guest_receipt.sql
-- canari:replaces apps/social-service/src/migrations/105_submissions_guest_visitor.sql
-- canari:replaces apps/social-service/src/migrations/106_association_logo_url_allowlist.sql
-- canari:replaces apps/social-service/src/migrations/107_channel_member_admission_voucher.sql
-- canari:replaces apps/social-service/src/migrations/108_distribution_departures.sql
-- canari:replaces apps/social-service/src/migrations/110_live_key_at_rest.sql
-- canari:replaces apps/social-service/src/migrations/111_channel_access_revision.sql
-- canari:replaces apps/social-service/src/migrations/112_product_checkouts_held_tier.sql
-- canari:replaces apps/social-service/src/migrations/113_purchase_record_closings.sql
-- canari:replaces apps/social-service/src/migrations/114_user_follow_status.sql
-- canari:replaces apps/social-service/src/migrations/115_booking_notifications.sql
-- canari:replaces apps/social-service/src/migrations/116_booking_space_slot_minutes.sql
-- canari:replaces apps/social-service/src/migrations/117_post_notifications_meta.sql
-- canari:replaces apps/social-service/src/migrations/118_lydia_cashiers_and_readiness.sql
-- canari:replaces apps/social-service/src/migrations/119_lydia_cashiers_lot3.sql
-- canari:replaces apps/social-service/src/migrations/120_lydia_refunds.sql
-- canari:replaces apps/social-service/src/migrations/121_member_reposts.sql
-- canari:replaces apps/social-service/src/migrations/122_channel_message_reel_media_id.sql
-- canari:replaces apps/social-service/src/migrations/123_member_repost_notices.sql
-- canari:replaces apps/social-service/src/migrations/124_edit_profile.sql
-- canari:replaces apps/social-service/src/migrations/125_payment_delegation_acceptances.sql
-- canari:replaces apps/social-service/src/migrations/126_post_notifications_recipient_created.sql
-- canari:replaces apps/social-service/src/migrations/127_post_space_pins.sql
-- canari:replaces apps/social-service/src/migrations/128_move_global_pin_to_spaces.sql
-- canari:replaces apps/social-service/src/migrations/129_dependencies_schema.sql
-- canari:replaces apps/social-service/src/migrations/130_dependency_parents.sql
-- canari:replaces apps/social-service/src/migrations/131_dependency_triggers.sql
-- canari:replaces apps/social-service/src/migrations/132_read_grant_readers.sql
-- canari:replaces apps/social-service/src/migrations/133_post_students_only.sql
-- canari:replaces apps/social-service/src/migrations/134_drop_posts_pinned.sql
-- canari:replaces apps/social-service/src/migrations/135_deleted_post_ids.sql
-- canari:replaces apps/social-service/src/migrations/136_form_item_images.sql
-- canari:replaces apps/social-service/src/migrations/137_submissions_lines.sql
-- canari:replaces apps/social-service/src/migrations/138_forms_guest_identity.sql
-- canari:replaces apps/social-service/src/migrations/139_association_last_live_announced_at.sql
-- canari:replaces apps/social-service/src/migrations/140_live_title_and_poster.sql
-- canari:replaces apps/social-service/src/migrations/141_live_poster_previous.sql
-- canari:replaces apps/social-service/src/migrations/142_account_bells.sql
-- canari:replaces apps/social-service/src/migrations/143_account_bells_copy_push_mutes.sql
-- canari:replaces apps/social-service/src/migrations/144_calendar_event_presentation.sql
-- canari:replaces apps/social-service/src/migrations/145_forms_status.sql
-- canari:replaces apps/social-service/src/migrations/146_form_drafts.sql
-- canari:replaces apps/social-service/src/migrations/147_poster_spaces_and_zones.sql
-- canari:replaces apps/social-service/src/migrations/148_profile_birthdays.sql
-- canari:replaces apps/social-service/src/migrations/149_community_nicknames.sql
-- canari:replaces apps/social-service/src/migrations/150_channel_roles_display_label.sql
-- canari:replaces apps/social-service/src/migrations/151_opening_reminders.sql
-- canari:replaces apps/social-service/src/migrations/152_opening_reminders_copy_form_reminders.sql
-- canari:replaces apps/social-service/src/migrations/153_booking_space_max_steps_unbounded.sql
-- canari:replaces apps/social-service/src/migrations/154_live_chat_mentions.sql
-- canari:replaces apps/social-service/src/migrations/155_follow_suggestion_dismissals.sql
-- canari:replaces apps/social-service/src/migrations/156_live_replays.sql
-- canari:replaces apps/social-service/src/migrations/157_engagement_push_days.sql
-- canari:replaces apps/social-service/src/migrations/158_reels_live_one_year.sql
-- canari:replaces apps/social-service/src/migrations/159_friend_activity.sql
-- canari:replaces apps/social-service/src/migrations/160_post_trend_announced_at.sql
-- canari:replaces apps/social-service/src/migrations/161_campus_trend_calm.sql
-- canari:replaces apps/social-service/src/migrations/162_institution_post_reach.sql
-- canari:replaces apps/social-service/src/migrations/163_campus_trend_weeks.sql
-- canari:replaces apps/social-service/src/migrations/164_product_grid_required_off.sql
-- canari:replaces apps/social-service/src/migrations/165_institution_event_reach.sql
-- canari:replaces apps/social-service/src/migrations/166_form_answer_edit.sql
-- canari:replaces apps/social-service/src/migrations/167_lydia_account_bridge.sql
-- canari:replaces apps/social-service/src/migrations/168_lydia_enrolled_businesses.sql
-- canari:replaces apps/social-service/src/migrations/169_purchase_record_vendor_token.sql
-- canari:replaces apps/social-service/src/migrations/170_minesweeper_challenge_generator_version.sql
-- canari:replaces apps/social-service/src/migrations/171_bde_neutral_event_colour.sql
-- canari:replaces apps/social-service/src/migrations/173_agenda_subscriptions.sql
-- canari:replaces apps/social-service/src/migrations/174_form_respondent_fields.sql
-- canari:replaces apps/social-service/src/migrations/175_minesweeper_replays.sql
-- canari:replaces apps/social-service/src/migrations/176_gallery_videos_become_reels.sql
-- canari:replaces apps/social-service/src/migrations/177_drop_stripe_leftovers.sql
-- canari:replaces apps/social-service/src/migrations/178_form_answers_held.sql
-- canari:replaces apps/social-service/src/migrations/179_cash_hold_reminder.sql
-- canari:replaces apps/social-service/src/migrations/180_form_stale_open_notice.sql
-- canari:replaces apps/social-service/src/migrations/181_anonymous_answers_keep_the_week.sql
-- canari:replaces apps/social-service/src/migrations/182_usage_figures.sql
-- canari:replaces apps/social-service/src/migrations/183_form_waiting_list.sql
-- canari:replaces apps/social-service/src/migrations/184_cash_switch_claim.sql
-- canari:replaces apps/social-service/src/migrations/185_form_fingerprint_stale_stamps.sql
-- canari:replaces apps/social-service/src/migrations/186_form_seat_holds.sql
-- canari:replaces apps/social-service/src/migrations/187_formation_fsss_is_fisa.sql
-- canari:replaces apps/social-service/src/migrations/188_alumni_duplicate_announcements.sql
-- canari:replaces apps/social-service/src/migrations/189_profile_correction_rows_system_actor.sql
-- canari:replaces apps/social-service/src/migrations/190_calendar_month_projects.sql
-- canari:replaces apps/social-service/src/migrations/191_payment_queue_notices.sql
-- canari:replaces apps/social-service/src/migrations/192_admin_queue_seen.sql
-- canari:replaces apps/social-service/src/migrations/193_admin_queue_seen_triggers.sql
-- canari:replaces apps/social-service/src/migrations/194_live_ended_by_its_association.sql
-- canari:replaces apps/social-service/src/migrations/195_moderation_journal.sql
-- canari:replaces apps/social-service/src/migrations/196_post_told.sql
-- canari:replaces apps/social-service/src/migrations/197_minesweeper_witnessed_start.sql
-- canari:replaces apps/social-service/src/migrations/198_minesweeper_honest_odds.sql
-- canari:replaces apps/social-service/src/migrations/199_queued_write_ids.sql
-- canari:replaces apps/social-service/src/migrations/200_post_notifications_erasure_unique.sql
-- canari:replaces apps/social-service/src/migrations/201_minesweeper_dom_tampered.sql
-- canari:replaces apps/social-service/src/migrations/202_minesweeper_travel_rho.sql
-- canari:replaces apps/social-service/src/migrations/203_channel_unread_mentions.sql
-- canari:seeded spaces
-- GENERATED by `bun tools/migration-baseline/cli.mjs generate` from the entities and the migration chain; never hand-edited.
-- Design, safety argument and the runner: docs/wiki/infrastructure/migration-baseline.md

SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET client_min_messages = warning;

--
-- Name: admin_queue_seen_forget(); Type: FUNCTION
--

CREATE FUNCTION public.admin_queue_seen_forget() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM admin_queue_seen WHERE queue = TG_ARGV[0] AND "itemId" = OLD.id;
  RETURN NULL;
END;
$$;

--
-- Name: canari_associations_dependency_check(); Type: FUNCTION
--

CREATE FUNCTION public.canari_associations_dependency_check() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_code text;
BEGIN
  IF NEW."parentAssociationId" IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('canari_dependency'));
    v_code := canari_dependency_refusal(NEW.id, NEW.type, NEW."parentAssociationId");
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'dependency refused: %', v_code
        USING ERRCODE = 'check_violation', CONSTRAINT = v_code;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.type IS DISTINCT FROM OLD.type AND NEW.type <> 'association' THEN
    PERFORM pg_advisory_xact_lock(hashtext('canari_dependency'));
    IF EXISTS (SELECT 1 FROM associations c WHERE c."parentAssociationId" = NEW.id) THEN
      RAISE EXCEPTION 'dependency refused: %', 'DEPENDENCY_PARENT_NOT_A_BDE'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'DEPENDENCY_PARENT_NOT_A_BDE';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

--
-- Name: canari_dependency_refusal(uuid, text, uuid); Type: FUNCTION
--

CREATE FUNCTION public.canari_dependency_refusal(p_child uuid, p_child_type text, p_parent uuid) RETURNS text
    LANGUAGE sql STABLE
    AS $$
  SELECT CASE
    WHEN p_parent IS NULL THEN NULL
    WHEN p_child_type = 'institution' THEN 'DEPENDENCY_INSTITUTION'
    WHEN EXISTS (SELECT 1 FROM spaces s WHERE s."bdeAssociationId" = p_child) THEN 'DEPENDENCY_CHILD_IS_A_BDE'
    WHEN NOT EXISTS (SELECT 1 FROM associations p WHERE p.id = p_parent AND p.type = 'association'
                     AND EXISTS (SELECT 1 FROM spaces s WHERE s."bdeAssociationId" = p.id))
      THEN 'DEPENDENCY_PARENT_NOT_A_BDE'
  END
$$;

--
-- Name: canari_form_reminder_to_opening(); Type: FUNCTION
--

CREATE FUNCTION public.canari_form_reminder_to_opening() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  claims_heads_up boolean;
  claims_opening boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM opening_reminders
     WHERE kind = 'form' AND "targetId" = OLD."formId" AND "userId" = OLD."userId";
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    claims_heads_up := NOT OLD."notified5min" AND NEW."notified5min";
    claims_opening := NOT OLD."notifiedOnOpen" AND NEW."notifiedOnOpen";
    IF claims_heads_up OR claims_opening THEN
      UPDATE opening_reminders
         SET "notified5min" = "notified5min" OR claims_heads_up,
             "notifiedOnOpen" = "notifiedOnOpen" OR claims_opening
       WHERE kind = 'form' AND "targetId" = NEW."formId" AND "userId" = NEW."userId"
         AND (NOT claims_heads_up OR (NOT "notified5min" AND NOT "notifiedOnOpen"
              AND "opensAt" >= now() AND "opensAt" <= now() + interval '5 minutes'))
         AND (NOT claims_opening OR (NOT "notifiedOnOpen" AND "opensAt" <= now()));
      IF NOT FOUND THEN
        RETURN NULL;
      END IF;
      RETURN NEW;
    END IF;
  END IF;
  INSERT INTO opening_reminders AS o (kind, "targetId", "userId", "opensAt", origin)
  VALUES ('form', NEW."formId", NEW."userId", NEW."opensAt", 'asked')
  ON CONFLICT (kind, "targetId", "userId") DO UPDATE
    SET origin = 'asked',
        "opensAt" = EXCLUDED."opensAt",
        "notified5min" = CASE WHEN EXCLUDED."opensAt" > now() THEN false ELSE o."notified5min" END,
        "notifiedOnOpen" = CASE WHEN EXCLUDED."opensAt" > now() THEN false ELSE o."notifiedOnOpen" END;
  RETURN NEW;
END
$$;

--
-- Name: canari_push_mute_to_bell(); Type: FUNCTION
--

CREATE FUNCTION public.canari_push_mute_to_bell() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    INSERT INTO account_bells ("userId", "targetKind", "targetId", level)
    VALUES (NEW."userId", 'association', NEW."associationId"::text, 'none')
    ON CONFLICT ("userId", "targetKind", "targetId")
      DO UPDATE SET level = 'none', "updatedAt" = now();
    RETURN NEW;
  END IF;
  DELETE FROM account_bells
   WHERE "userId" = OLD."userId" AND "targetKind" = 'association'
     AND "targetId" = OLD."associationId"::text;
  RETURN OLD;
END
$$;

--
-- Name: canari_spaces_dependency_check(); Type: FUNCTION
--

CREATE FUNCTION public.canari_spaces_dependency_check() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW."bdeAssociationId" IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('canari_dependency'));
    IF EXISTS (SELECT 1 FROM associations a WHERE a.id = NEW."bdeAssociationId"
               AND a."parentAssociationId" IS NOT NULL) THEN
      RAISE EXCEPTION 'dependency refused: %', 'DEPENDENCY_CHILD_IS_A_BDE'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'DEPENDENCY_CHILD_IS_A_BDE';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

--
-- Name: forget_queued_write_ids(); Type: FUNCTION
--

CREATE FUNCTION public.forget_queued_write_ids() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM comment_client_ids WHERE "postId" = OLD.id;
  DELETE FROM queued_edit_ids WHERE "postId" = OLD.id;
  RETURN OLD;
END;
$$;

--
-- Name: proposals_drop_deleted_event(); Type: FUNCTION
--

CREATE FUNCTION public.proposals_drop_deleted_event() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    DELETE FROM proposals WHERE kind = 'coorganise' AND "subjectId" = OLD.id;
    DELETE FROM association_calendar_event_co_owners WHERE event_id = OLD.id;
    RETURN OLD;
END;
$$;

--
-- Name: proposals_drop_deleted_post(); Type: FUNCTION
--

CREATE FUNCTION public.proposals_drop_deleted_post() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    DELETE FROM proposals WHERE kind IN ('repost', 'repost-personal') AND "subjectId" = OLD.id;
    RETURN OLD;
END;
$$;

--
-- Name: remember_deleted_post_id(); Type: FUNCTION
--

CREATE FUNCTION public.remember_deleted_post_id() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO deleted_post_ids (id) VALUES (OLD.id) ON CONFLICT (id) DO NOTHING;
  RETURN OLD;
END;
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: account_bells; Type: TABLE
--

CREATE TABLE public.account_bells (
    "userId" character varying(255) NOT NULL,
    "targetKind" character varying(16) NOT NULL,
    "targetId" character varying(255) NOT NULL,
    level character varying(8) NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "CHK_51f3c8317d996c7c20cebc0ce3" CHECK ((("targetKind")::text = ANY ((ARRAY['user'::character varying, 'association'::character varying])::text[]))),
    CONSTRAINT "CHK_797db0f6372226a65d26bb9d3e" CHECK (((level)::text = ANY ((ARRAY['lives'::character varying, 'none'::character varying])::text[])))
);

--
-- Name: admin_queue_seen; Type: TABLE
--

CREATE TABLE public.admin_queue_seen (
    "userId" character varying(255) NOT NULL,
    queue character varying(16) NOT NULL,
    "itemId" uuid NOT NULL,
    "seenAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT admin_queue_seen_queue_check CHECK (((queue)::text = ANY ((ARRAY['agenda'::character varying, 'moderation'::character varying])::text[])))
);

--
-- Name: agenda_subscriptions; Type: TABLE
--

CREATE TABLE public.agenda_subscriptions (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    campus character varying(32),
    formation character varying(16),
    "associationId" uuid,
    "selectionKey" character varying(96) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: alumni_duplicate_announcements; Type: TABLE
--

CREATE TABLE public.alumni_duplicate_announcements (
    "duplicateUuid" uuid NOT NULL,
    "flaggedAt" timestamp with time zone NOT NULL,
    "announcedAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

--
-- Name: association_audiences; Type: TABLE
--

CREATE TABLE public.association_audiences (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "associationId" uuid NOT NULL,
    formation character varying(16),
    campus character varying(32),
    CONSTRAINT "CHK_association_audiences_formation" CHECK (((formation IS NULL) OR ((formation)::text = ANY ((ARRAY['ICM'::character varying, 'ISMIN'::character varying, 'FISA'::character varying, 'PDIS'::character varying, 'Autre'::character varying])::text[]))))
);

--
-- Name: association_calendar_event_co_owners; Type: TABLE
--

CREATE TABLE public.association_calendar_event_co_owners (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    event_id uuid NOT NULL,
    association_id uuid NOT NULL
);

--
-- Name: association_calendar_events; Type: TABLE
--

CREATE TABLE public.association_calendar_events (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "associationId" uuid NOT NULL,
    title character varying(200) NOT NULL,
    description text,
    "startsAt" timestamp with time zone NOT NULL,
    "endsAt" timestamp with time zone,
    "createdBy" character varying(255) NOT NULL,
    presentation character varying(16) DEFAULT 'association'::character varying NOT NULL,
    "reachPublic" character varying(16),
    "reachSpaces" jsonb,
    kind character varying(16) DEFAULT 'event'::character varying NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    "validatedAt" timestamp with time zone,
    "validatedBy" character varying(255),
    "rejectedAt" timestamp with time zone,
    "rejectedBy" character varying(255),
    "rejectionReason" text,
    "linkedFormId" uuid,
    "imageUrl" character varying(500),
    "imageMediaId" character varying(255),
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    CONSTRAINT "CHK_calendar_events_reach_public" CHECK ((("reachPublic" IS NULL) OR (("reachPublic")::text = ANY ((ARRAY['all'::character varying, 'students'::character varying, 'staff'::character varying])::text[])))),
    CONSTRAINT "CHK_calendar_events_reach_spaces_shape" CHECK ((("reachSpaces" IS NULL) OR
CASE
    WHEN (jsonb_typeof("reachSpaces") = 'array'::text) THEN (jsonb_array_length("reachSpaces") > 0)
    ELSE false
END)),
    CONSTRAINT "CHK_calendar_events_reach_together" CHECK ((("reachPublic" IS NULL) = ("reachSpaces" IS NULL))),
    CONSTRAINT association_calendar_events_neutral_no_form_check CHECK ((((presentation)::text <> 'neutral'::text) OR ("linkedFormId" IS NULL))),
    CONSTRAINT association_calendar_events_presentation_check CHECK (((presentation)::text = ANY ((ARRAY['association'::character varying, 'neutral'::character varying])::text[])))
);

--
-- Name: association_categories; Type: TABLE
--

CREATE TABLE public.association_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    label character varying(100) NOT NULL,
    slug character varying(60) NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: association_documents; Type: TABLE
--

CREATE TABLE public.association_documents (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "associationId" uuid NOT NULL,
    name character varying(200) NOT NULL,
    description text,
    visibility character varying(16) DEFAULT 'private'::character varying NOT NULL,
    "originalFilename" character varying(255),
    "mediaId" uuid NOT NULL,
    "mimeType" character varying(255) NOT NULL,
    size bigint NOT NULL,
    "uploadedBy" character varying NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: association_follows; Type: TABLE
--

CREATE TABLE public.association_follows (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "followerUserId" character varying(255) NOT NULL,
    "associationId" uuid NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: association_logo_url_rewrites; Type: TABLE
--

CREATE TABLE public.association_logo_url_rewrites (
    id bigint NOT NULL,
    "associationId" uuid NOT NULL,
    "oldLogoUrl" text NOT NULL,
    "newLogoUrl" text,
    "associationUpdatedAt" timestamp with time zone,
    "rewrittenAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: association_logo_url_rewrites_id_seq; Type: SEQUENCE
--

CREATE SEQUENCE public.association_logo_url_rewrites_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: association_logo_url_rewrites_id_seq; Type: SEQUENCE OWNED BY
--

ALTER SEQUENCE public.association_logo_url_rewrites_id_seq OWNED BY public.association_logo_url_rewrites.id;

--
-- Name: association_members; Type: TABLE
--

CREATE TABLE public.association_members (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "associationId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    role character varying DEFAULT 'Membre'::character varying NOT NULL,
    permissions integer DEFAULT 0 NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: association_products; Type: TABLE
--

CREATE TABLE public.association_products (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "associationId" uuid NOT NULL,
    name character varying(200) NOT NULL,
    description text,
    "amountCents" integer,
    currency character varying DEFAULT 'eur'::character varying NOT NULL,
    type character varying(50) NOT NULL,
    "grantedTagName" character varying(100),
    "tagExpiresAt" timestamp with time zone,
    "membersOnly" boolean DEFAULT false NOT NULL,
    "amountCentsMember" integer,
    "variantKey" character varying(100),
    "variantLevel" integer,
    "memberPriceTag" character varying(100),
    "requiredTags" text[],
    "allowCustomAmount" boolean DEFAULT false NOT NULL,
    "customAmountMinCents" integer,
    "customAmountMaxCents" integer,
    "webhookUrl" character varying(500),
    "webhookSecret" character varying(200),
    "priceMatrix" jsonb,
    "isActive" boolean DEFAULT true NOT NULL,
    "activationWithheld" boolean DEFAULT false NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "allowRepeatPurchase" boolean DEFAULT false NOT NULL,
    "maxPurchasesPerUser" integer,
    "maxPurchasesTotal" integer,
    "iconUrl" character varying,
    "iconMediaId" uuid,
    "badgeText" character varying(30),
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: association_push_mutes; Type: TABLE
--

CREATE TABLE public.association_push_mutes (
    "userId" character varying(255) NOT NULL,
    "associationId" uuid NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: association_role_history; Type: TABLE
--

CREATE TABLE public.association_role_history (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    user_id character varying(255) NOT NULL,
    association_id uuid NOT NULL,
    role_title character varying(120) NOT NULL,
    start_year integer,
    end_year integer,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: associations; Type: TABLE
--

CREATE TABLE public.associations (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    name character varying NOT NULL,
    slug character varying NOT NULL,
    description text,
    "bioMarkdown" text,
    "logoUrl" character varying,
    "logoMediaId" uuid,
    "lydiaAccountId" character varying,
    "lydiaOnboardingComplete" boolean DEFAULT false NOT NULL,
    "lydiaReadinessCause" character varying(32),
    "lydiaReadinessAt" timestamp with time zone,
    "lydiaEnrolmentStartedAt" timestamp with time zone,
    "lydiaResponsableStartedAt" timestamp with time zone,
    "lydiaCashierClaimToken" uuid,
    "lydiaEnrolmentVendorToken" character varying(256),
    "lydiaBusinessKeyCiphertext" text,
    "lydiaDashboardUrl" character varying,
    "paymentParentAssociationId" uuid,
    "paymentDelegationStatus" character varying(20),
    "paymentDelegationRequestedAt" timestamp with time zone,
    "documentVaultKey" character varying(64),
    "documentQuotaBytes" bigint DEFAULT '524288000'::bigint NOT NULL,
    "notesCiphertext" text,
    color character varying(7),
    "neutralEventColor" character varying(7),
    type character varying(20) DEFAULT 'association'::character varying NOT NULL,
    promo integer,
    "parentAssociationId" uuid,
    "displayParentAssociationId" uuid,
    name2 character varying(255),
    "logoMediaId2" uuid,
    archived boolean DEFAULT false NOT NULL,
    "lastLiveAnnouncedAt" timestamp with time zone,
    "contactEmail" character varying(255),
    "cotisationEnabled" boolean DEFAULT false NOT NULL,
    "cotisationMode" character varying(20),
    "cotisationExpiresAt" timestamp with time zone,
    "createdBy" character varying(255) NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "categoryId" uuid,
    CONSTRAINT "CHK_associations_type" CHECK (((type)::text = ANY ((ARRAY['association'::character varying, 'list'::character varying, 'institution'::character varying])::text[]))),
    CONSTRAINT associations_neutral_event_colour_check CHECK ((("neutralEventColor" IS NULL) OR (("neutralEventColor")::text ~ '^#[0-9A-Fa-f]{6}$'::text)))
);

--
-- Name: birthday_changes; Type: TABLE
--

CREATE TABLE public.birthday_changes (
    "userId" character varying(255) NOT NULL,
    "changedAt" timestamp with time zone,
    "noticeOpensOn" date
);

--
-- Name: booking_availability_exceptions; Type: TABLE
--

CREATE TABLE public.booking_availability_exceptions (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "resourceId" uuid NOT NULL,
    "fromDate" date NOT NULL,
    "toDate" date NOT NULL,
    CONSTRAINT booking_availability_exceptions_order CHECK (("fromDate" <= "toDate"))
);

--
-- Name: booking_availability_rules; Type: TABLE
--

CREATE TABLE public.booking_availability_rules (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "resourceId" uuid NOT NULL,
    weekday smallint,
    "onDate" date,
    "startTime" time without time zone NOT NULL,
    "endTime" time without time zone NOT NULL,
    CONSTRAINT booking_availability_rules_one_kind CHECK (((weekday IS NULL) <> ("onDate" IS NULL))),
    CONSTRAINT booking_availability_rules_order CHECK (("startTime" < "endTime")),
    CONSTRAINT booking_availability_rules_weekday CHECK (((weekday IS NULL) OR ((weekday >= 1) AND (weekday <= 7))))
);

--
-- Name: booking_blocks; Type: TABLE
--

CREATE TABLE public.booking_blocks (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "resourceId" uuid NOT NULL,
    "startsAt" timestamp with time zone NOT NULL,
    "endsAt" timestamp with time zone NOT NULL,
    reason text,
    "reasonVisible" boolean DEFAULT false NOT NULL,
    "createdById" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT booking_blocks_order CHECK (("startsAt" < "endsAt"))
);

--
-- Name: booking_files; Type: TABLE
--

CREATE TABLE public.booking_files (
    id uuid NOT NULL,
    "spaceId" uuid NOT NULL,
    "itemId" character varying(64) NOT NULL,
    "uploaderId" character varying(255) NOT NULL,
    "contentType" character varying(64) NOT NULL,
    "fileName" character varying(255) NOT NULL,
    "sizeBytes" integer NOT NULL,
    "bookingId" uuid,
    "purgedAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: booking_participants; Type: TABLE
--

CREATE TABLE public.booking_participants (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "bookingId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "userName" character varying(255) NOT NULL,
    "addedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "withdrawnAt" timestamp with time zone,
    "reminderMinutes" integer,
    "reminderSetAt" timestamp with time zone,
    "reminderSentAt" timestamp with time zone,
    CONSTRAINT booking_participants_reminder_range CHECK ((("reminderMinutes" IS NULL) OR (("reminderMinutes" >= 5) AND ("reminderMinutes" <= 10080))))
);

--
-- Name: booking_resources; Type: TABLE
--

CREATE TABLE public.booking_resources (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "spaceId" uuid NOT NULL,
    name character varying(255) NOT NULL,
    description text,
    "privateInfo" text,
    "linkedUserId" character varying(255),
    "position" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: booking_spaces; Type: TABLE
--

CREATE TABLE public.booking_spaces (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "ownerId" character varying(255) NOT NULL,
    "associationId" uuid,
    name character varying(255) NOT NULL,
    description text,
    "timeZone" character varying(64) DEFAULT 'Europe/Paris'::character varying NOT NULL,
    "slotMode" character varying(8) DEFAULT 'step'::character varying NOT NULL,
    "stepMinutes" integer,
    "maxSteps" integer,
    "slotMinutes" integer,
    "nameVisibility" character varying(8) DEFAULT 'occupied'::character varying NOT NULL,
    discoverability character varying(8) DEFAULT 'listed'::character varying NOT NULL,
    audience jsonb,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    "privateInfo" text,
    "opensAt" timestamp with time zone,
    "minNoticeMinutes" integer,
    "horizonDays" integer,
    "maxActiveBookings" integer,
    "maxMinutesPerPeriod" integer,
    "quotaPeriod" character varying(8),
    "participantWithdrawMinMinutes" integer DEFAULT 0 NOT NULL,
    "maxPeople" integer,
    "retentionDays" integer DEFAULT 7 NOT NULL,
    "reminderMinutes" integer DEFAULT 60,
    poster jsonb,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT booking_spaces_discoverability CHECK (((discoverability)::text = ANY ((ARRAY['listed'::character varying, 'link'::character varying])::text[]))),
    CONSTRAINT booking_spaces_max_people CHECK ((("maxPeople" IS NULL) OR ("maxPeople" >= 1))),
    CONSTRAINT booking_spaces_name_visibility CHECK ((("nameVisibility")::text = ANY ((ARRAY['names'::character varying, 'occupied'::character varying])::text[]))),
    CONSTRAINT booking_spaces_participant_withdraw_min CHECK (("participantWithdrawMinMinutes" >= 0)),
    CONSTRAINT booking_spaces_quotas CHECK (((("maxActiveBookings" IS NULL) OR ("maxActiveBookings" >= 1)) AND (("maxMinutesPerPeriod" IS NULL) = ("quotaPeriod" IS NULL)) AND (("maxMinutesPerPeriod" IS NULL) OR ("maxMinutesPerPeriod" >= 1)) AND (("quotaPeriod" IS NULL) OR (("quotaPeriod")::text = ANY ((ARRAY['day'::character varying, 'week'::character varying])::text[]))))),
    CONSTRAINT booking_spaces_reminder_range CHECK ((("reminderMinutes" IS NULL) OR (("reminderMinutes" >= 5) AND ("reminderMinutes" <= 10080)))),
    CONSTRAINT booking_spaces_retention_days CHECK ((("retentionDays" >= 1) AND ("retentionDays" <= 30))),
    CONSTRAINT booking_spaces_slot_minutes CHECK ((("slotMinutes" IS NULL) OR ((("slotMode")::text = 'slots'::text) AND (("slotMinutes" >= 15) AND ("slotMinutes" <= 120))))),
    CONSTRAINT booking_spaces_slot_mode CHECK ((("slotMode")::text = ANY ((ARRAY['step'::character varying, 'slots'::character varying])::text[]))),
    CONSTRAINT booking_spaces_step_shape CHECK ((((("slotMode")::text = 'step'::text) AND (COALESCE("stepMinutes", 0) > 0) AND (("maxSteps" IS NULL) OR ("maxSteps" >= 1))) OR ((("slotMode")::text = 'slots'::text) AND ("stepMinutes" IS NULL) AND ("maxSteps" IS NULL)))),
    CONSTRAINT booking_spaces_window CHECK (((("minNoticeMinutes" IS NULL) OR ("minNoticeMinutes" >= 0)) AND (("horizonDays" IS NULL) OR ("horizonDays" >= 1))))
);

--
-- Name: bookings; Type: TABLE
--

CREATE TABLE public.bookings (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "resourceId" uuid NOT NULL,
    "holderId" character varying(255) NOT NULL,
    "holderName" character varying(255) NOT NULL,
    "bookedById" character varying(255) NOT NULL,
    "startsAt" timestamp with time zone NOT NULL,
    "endsAt" timestamp with time zone NOT NULL,
    answers jsonb,
    "answersPurgedAt" timestamp with time zone,
    "cancelledAt" timestamp with time zone,
    "cancelledById" character varying(255),
    "reminderMinutes" integer,
    "reminderSetAt" timestamp with time zone,
    "reminderSentAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bookings_cancellation_pair CHECK ((("cancelledAt" IS NULL) = ("cancelledById" IS NULL))),
    CONSTRAINT bookings_order CHECK (("startsAt" < "endsAt")),
    CONSTRAINT bookings_reminder_range CHECK ((("reminderMinutes" IS NULL) OR (("reminderMinutes" >= 5) AND ("reminderMinutes" <= 10080))))
);

--
-- Name: calendar_month_projects; Type: TABLE
--

CREATE TABLE public.calendar_month_projects (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    "spaceId" uuid NOT NULL,
    month character(7) NOT NULL,
    settings jsonb NOT NULL,
    photo jsonb,
    "createdAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT calendar_month_projects_month_check CHECK ((month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'::text)),
    CONSTRAINT calendar_month_projects_photo_check CHECK (((photo IS NULL) OR (jsonb_typeof(photo) = 'object'::text)))
);

--
-- Name: calendar_month_publications; Type: TABLE
--

CREATE TABLE public.calendar_month_publications (
    "projectId" uuid NOT NULL,
    pdf jsonb NOT NULL,
    png jsonb NOT NULL,
    "settingsFingerprint" character(64) NOT NULL,
    "eventsFingerprint" character(64) NOT NULL,
    "publishedAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
    CONSTRAINT "calendar_month_publications_eventsFingerprint_check" CHECK (("eventsFingerprint" ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT calendar_month_publications_pdf_check CHECK ((jsonb_typeof(pdf) = 'object'::text)),
    CONSTRAINT calendar_month_publications_png_check CHECK ((jsonb_typeof(png) = 'object'::text)),
    CONSTRAINT "calendar_month_publications_settingsFingerprint_check" CHECK (("settingsFingerprint" ~ '^[0-9a-f]{64}$'::text))
);

--
-- Name: campus_trend_weeks; Type: TABLE
--

CREATE TABLE public.campus_trend_weeks (
    "userId" character varying(255) NOT NULL,
    week date NOT NULL,
    told integer NOT NULL,
    "lastDay" date NOT NULL,
    CONSTRAINT campus_trend_weeks_told_check CHECK ((told > 0))
);

--
-- Name: channel_members; Type: TABLE
--

CREATE TABLE public.channel_members (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "workspaceId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "roleIds" text DEFAULT ''::text NOT NULL,
    "notifLevels" jsonb DEFAULT '{}'::jsonb NOT NULL,
    "readMarks" jsonb DEFAULT '{}'::jsonb NOT NULL,
    "clearedMarks" jsonb DEFAULT '{}'::jsonb NOT NULL,
    "admissionVoucher" text,
    nickname character varying(100),
    "nicknameSetBy" character varying(255),
    "nicknameSetAt" timestamp with time zone,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: channel_message_client_tombstones; Type: TABLE
--

CREATE TABLE public.channel_message_client_tombstones (
    "authorId" character varying(255) NOT NULL,
    "channelId" uuid NOT NULL,
    "clientMessageId" character varying(36) NOT NULL,
    "deletedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: channel_message_fanout; Type: TABLE
--

CREATE TABLE public.channel_message_fanout (
    "messageId" uuid NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: channel_messages; Type: TABLE
--

CREATE TABLE public.channel_messages (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "workspaceId" uuid NOT NULL,
    "channelId" uuid NOT NULL,
    "authorId" character varying(255) NOT NULL,
    content text NOT NULL,
    nonce character varying,
    "senderSessionId" character varying(64),
    "messageIndex" integer,
    signature character varying(88),
    "clientMessageId" character varying(36),
    "reelMediaId" uuid,
    "replyTo" uuid,
    attachments jsonb DEFAULT '[]'::jsonb NOT NULL,
    silent boolean DEFAULT false NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    pinned boolean DEFAULT false NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: channel_roles; Type: TABLE
--

CREATE TABLE public.channel_roles (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "workspaceId" uuid NOT NULL,
    name character varying NOT NULL,
    "displayLabel" character varying(40),
    priority integer NOT NULL,
    permissions text DEFAULT ''::text NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: channel_unread_mentions; Type: TABLE
--

CREATE TABLE public.channel_unread_mentions (
    "messageId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "channelId" uuid NOT NULL,
    "createdAt" timestamp with time zone NOT NULL
);

--
-- Name: channel_workspaces; Type: TABLE
--

CREATE TABLE public.channel_workspaces (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    slug character varying NOT NULL,
    name character varying NOT NULL,
    "createdBy" character varying(255) NOT NULL,
    "imageMediaId" character varying,
    "distributionGroupId" uuid,
    "historyVisibility" character varying(16) DEFAULT 'shared'::character varying NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: channels; Type: TABLE
--

CREATE TABLE public.channels (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "workspaceId" uuid NOT NULL,
    name character varying NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL,
    "isPrivate" boolean DEFAULT false NOT NULL,
    "allowedUsers" text DEFAULT ''::text NOT NULL,
    "writePolicy" character varying DEFAULT 'everyone'::character varying NOT NULL,
    "accessRevision" integer DEFAULT 0 NOT NULL,
    "distributionGroupId" uuid,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: comment_client_ids; Type: TABLE
--

CREATE TABLE public.comment_client_ids (
    id uuid NOT NULL,
    "postId" uuid NOT NULL,
    "userId" character varying,
    "deletedAt" timestamp with time zone
);

--
-- Name: content_reports; Type: TABLE
--

CREATE TABLE public.content_reports (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "reporterId" character varying NOT NULL,
    "contentType" character varying(30) NOT NULL,
    "contentId" character varying NOT NULL,
    reason character varying(50) NOT NULL,
    details text,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    "reviewedBy" character varying,
    "reviewedAt" timestamp with time zone,
    "reportedUserId" character varying,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: deleted_post_ids; Type: TABLE
--

CREATE TABLE public.deleted_post_ids (
    id uuid NOT NULL,
    "deletedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: dependency_journal; Type: TABLE
--

CREATE TABLE public.dependency_journal (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    subject_kind character varying(8) NOT NULL,
    subject_id uuid NOT NULL,
    from_id uuid,
    to_id uuid,
    actor character varying(255),
    source character varying(32) DEFAULT 'admin'::character varying NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT dependency_journal_subject_kind_check CHECK (((subject_kind)::text = ANY ((ARRAY['entity'::character varying, 'space'::character varying, 'label'::character varying])::text[])))
);

--
-- Name: distribution_departures; Type: TABLE
--

CREATE TABLE public.distribution_departures (
    "groupId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    departure integer NOT NULL,
    outcome character varying(16) NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: document_reviewer_grants; Type: TABLE
--

CREATE TABLE public.document_reviewer_grants (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    "grantedBy" character varying(255) NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: engagement_push_days; Type: TABLE
--

CREATE TABLE public.engagement_push_days (
    "userId" character varying(255) NOT NULL,
    day date NOT NULL,
    pushed integer DEFAULT 0 NOT NULL,
    CONSTRAINT engagement_push_days_pushed_check CHECK ((pushed >= 0))
);

--
-- Name: follow_suggestion_dismissals; Type: TABLE
--

CREATE TABLE public.follow_suggestion_dismissals (
    "userId" character varying(255) NOT NULL,
    "targetKind" character varying(16) NOT NULL,
    "targetId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "follow_suggestion_dismissals_targetKind_check" CHECK ((("targetKind")::text = ANY ((ARRAY['user'::character varying, 'association'::character varying])::text[])))
);

--
-- Name: form_anonymous_tail_released; Type: TABLE
--

CREATE TABLE public.form_anonymous_tail_released (
    "formId" uuid NOT NULL
);

--
-- Name: form_answers_held; Type: TABLE
--

CREATE TABLE public.form_answers_held (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "formId" uuid NOT NULL,
    answers jsonb DEFAULT '{}'::jsonb NOT NULL,
    lines jsonb,
    "priceLockedItemIds" jsonb,
    "respondentIdentity" jsonb
)
WITH (autovacuum_vacuum_threshold='0', autovacuum_vacuum_scale_factor='0');

--
-- Name: form_drafts; Type: TABLE
--

CREATE TABLE public.form_drafts (
    "formId" uuid NOT NULL,
    revision integer NOT NULL,
    document jsonb,
    "savedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "saveId" uuid,
    "baseFingerprint" text,
    "recentSaveIds" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    CONSTRAINT form_drafts_revision_check CHECK ((revision >= 1))
);

--
-- Name: form_files; Type: TABLE
--

CREATE TABLE public.form_files (
    id uuid NOT NULL,
    "formId" uuid NOT NULL,
    "itemId" character varying(64) NOT NULL,
    "uploaderId" character varying(255) NOT NULL,
    "contentType" character varying(64) NOT NULL,
    "fileName" character varying(255) NOT NULL,
    "sizeBytes" integer NOT NULL,
    "submissionId" uuid,
    "attachedAt" timestamp with time zone,
    "purgedAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: form_item_images; Type: TABLE
--

CREATE TABLE public.form_item_images (
    "mediaId" uuid NOT NULL,
    "formId" uuid,
    "uploaderId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: form_reminders; Type: TABLE
--

CREATE TABLE public.form_reminders (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "formId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "opensAt" timestamp with time zone NOT NULL,
    notified5min boolean DEFAULT false NOT NULL,
    "notifiedOnOpen" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: form_respondents; Type: TABLE
--

CREATE TABLE public.form_respondents (
    "formId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL
);

--
-- Name: form_seat_holds; Type: TABLE
--

CREATE TABLE public.form_seat_holds (
    "formId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "heldAt" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

--
-- Name: forms; Type: TABLE
--

CREATE TABLE public.forms (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "ownerId" character varying(255) NOT NULL,
    title character varying NOT NULL,
    description character varying,
    "basePrice" integer DEFAULT 0 NOT NULL,
    currency character varying DEFAULT 'eur'::character varying NOT NULL,
    "maxSubmissions" integer,
    "waitlistEnabled" boolean DEFAULT false NOT NULL,
    "opensAt" timestamp with time zone,
    "closedAt" timestamp with time zone,
    "requiresPayment" boolean DEFAULT false NOT NULL,
    "paymentMethods" text DEFAULT 'card'::text NOT NULL,
    "associationId" uuid,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    "priceMatrix" jsonb,
    "submitCondition" jsonb,
    "grantsCotisation" boolean DEFAULT false NOT NULL,
    "cotisationVariantKey" character varying(100),
    anonymous boolean DEFAULT false NOT NULL,
    "isPublic" boolean DEFAULT false NOT NULL,
    "guestFields" jsonb,
    "respondentFields" jsonb DEFAULT '["lastName", "firstName"]'::jsonb NOT NULL,
    "allowMultipleSubmissions" boolean DEFAULT false NOT NULL,
    "allowAnswerEdit" boolean DEFAULT false NOT NULL,
    "allowCashPayment" boolean DEFAULT false NOT NULL,
    "allowOnlinePayment" boolean DEFAULT true NOT NULL,
    "cashPaymentExpiryDays" integer,
    "fileRetentionDays" integer DEFAULT 7 NOT NULL,
    "imageUrl" character varying(500),
    "clientCreateId" uuid,
    "imageMediaId" character varying(255),
    "deletedAt" timestamp with time zone,
    status character varying(16) DEFAULT 'published'::character varying NOT NULL,
    "staleAskedAt" timestamp with time zone,
    "staleKeptAt" timestamp with time zone,
    "cashPendingToldAt" timestamp with time zone,
    "cashPendingToldIds" uuid[],
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    CONSTRAINT forms_file_retention_days_range CHECK ((("fileRetentionDays" >= 1) AND ("fileRetentionDays" <= 30))),
    CONSTRAINT forms_status_check CHECK (((status)::text = ANY ((ARRAY['draft'::character varying, 'published'::character varying])::text[])))
);

--
-- Name: legacy_cotisations; Type: TABLE
--

CREATE TABLE public.legacy_cotisations (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "matchKey" character varying(200) NOT NULL,
    "sourceLabel" character varying(200) NOT NULL,
    "associationId" uuid NOT NULL,
    "variantKey" character varying(100),
    "sourceBatch" character varying(100) NOT NULL,
    "claimedByUserId" character varying(255),
    "claimedAt" timestamp with time zone,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: live_broadcast_withdrawals; Type: TABLE
--

CREATE TABLE public.live_broadcast_withdrawals (
    "userId" character varying(255) NOT NULL,
    "reviewerId" character varying(255) NOT NULL,
    reason character varying(32) NOT NULL,
    details text,
    "withdrawnAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT live_broadcast_withdrawals_reason CHECK (((reason)::text = ANY ((ARRAY['spam'::character varying, 'harassment'::character varying, 'inappropriate'::character varying, 'other'::character varying])::text[])))
);

--
-- Name: live_chat_messages; Type: TABLE
--

CREATE TABLE public.live_chat_messages (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "liveId" uuid NOT NULL,
    seq integer NOT NULL,
    "authorId" character varying(255) NOT NULL,
    "clientId" uuid NOT NULL,
    sealed bytea,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "hiddenAt" timestamp with time zone,
    "mentionedUserIds" text[] DEFAULT '{}'::text[] NOT NULL,
    CONSTRAINT live_chat_messages_hidden CHECK ((("hiddenAt" IS NULL) = (sealed IS NOT NULL)))
);

--
-- Name: live_chat_reported_lines; Type: TABLE
--

CREATE TABLE public.live_chat_reported_lines (
    "reportId" uuid NOT NULL,
    "liveId" uuid NOT NULL,
    "messageId" uuid NOT NULL,
    seq integer NOT NULL,
    "authorId" character varying(255) NOT NULL,
    "clientId" uuid NOT NULL,
    "sealedSha256" character varying(64) NOT NULL,
    text bytea NOT NULL,
    "messageCreatedAt" timestamp with time zone NOT NULL,
    "keptAt" timestamp with time zone DEFAULT now() NOT NULL,
    "keyId" character varying(16) NOT NULL,
    signature character varying(64) NOT NULL,
    "authorSignature" character varying(64) NOT NULL,
    "reporterSignature" character varying(64) NOT NULL,
    "liveAssociationId" uuid,
    "liveBroadcasterId" character varying(255)
);

--
-- Name: live_cuts; Type: TABLE
--

CREATE TABLE public.live_cuts (
    "liveId" uuid NOT NULL,
    "broadcasterId" character varying(255) NOT NULL,
    "associationId" uuid,
    "reviewerId" character varying(255) NOT NULL,
    reason character varying(32) NOT NULL,
    details text,
    "liveStartedAt" timestamp with time zone NOT NULL,
    "cutAt" timestamp with time zone DEFAULT now() NOT NULL,
    "liveEndedAt" timestamp with time zone NOT NULL,
    "liveEndReason" character varying(32) NOT NULL,
    strike smallint DEFAULT '1'::smallint NOT NULL,
    CONSTRAINT live_cuts_live_end_reason CHECK ((("liveEndReason")::text = ANY ((ARRAY['broadcaster'::character varying, 'association'::character varying, 'dropped'::character varying, 'max_duration'::character varying, 'cut'::character varying])::text[]))),
    CONSTRAINT live_cuts_reason CHECK (((reason)::text = ANY ((ARRAY['spam'::character varying, 'harassment'::character varying, 'inappropriate'::character varying, 'other'::character varying])::text[]))),
    CONSTRAINT live_cuts_strike CHECK ((strike >= 1))
);

--
-- Name: live_reaction_bursts; Type: TABLE
--

CREATE TABLE public.live_reaction_bursts (
    "liveId" uuid NOT NULL,
    seq integer NOT NULL,
    "userId" character varying(255) NOT NULL,
    "burstId" uuid NOT NULL,
    "window" integer NOT NULL,
    counts jsonb NOT NULL,
    taps integer NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT live_reaction_bursts_taps CHECK ((taps > 0))
);

--
-- Name: live_removed_viewers; Type: TABLE
--

CREATE TABLE public.live_removed_viewers (
    "liveId" uuid NOT NULL,
    "viewerId" character varying(255) NOT NULL,
    "removedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: live_replay_cap_evictions; Type: TABLE
--

CREATE TABLE public.live_replay_cap_evictions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    "liveId" uuid NOT NULL,
    bytes bigint NOT NULL,
    "totalBytes" bigint NOT NULL,
    "capBytes" bigint NOT NULL,
    "evictedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: live_rules_acceptances; Type: TABLE
--

CREATE TABLE public.live_rules_acceptances (
    "userId" character varying(255) NOT NULL,
    "rulesVersion" integer NOT NULL,
    "acceptedAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT live_rules_acceptances_version CHECK (("rulesVersion" >= 1))
);

--
-- Name: live_segments; Type: TABLE
--

CREATE TABLE public.live_segments (
    "liveId" uuid NOT NULL,
    index integer NOT NULL,
    name uuid NOT NULL,
    bytes integer NOT NULL,
    sha256 character(64) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT live_segments_bytes CHECK ((bytes > 0)),
    CONSTRAINT live_segments_index CHECK ((index >= 0))
);

--
-- Name: live_starts; Type: TABLE
--

CREATE TABLE public.live_starts (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "broadcasterId" character varying(255) NOT NULL,
    "startedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: lives; Type: TABLE
--

CREATE TABLE public.lives (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "broadcasterId" character varying(255) NOT NULL,
    "associationId" uuid,
    "liveKey" character varying(64),
    "liveKeyCiphertext" text,
    "liveKeyVersion" smallint,
    "startedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "lastSegmentAt" timestamp with time zone,
    "nextIndex" integer DEFAULT 0 NOT NULL,
    "endedAt" timestamp with time zone,
    "endReason" character varying(16),
    "storedBytes" bigint DEFAULT '0'::bigint NOT NULL,
    "keepsReplay" boolean DEFAULT false NOT NULL,
    "replayPostedAt" timestamp with time zone,
    "pendingName" uuid,
    "pendingSha256" character(64),
    "pendingAt" timestamp with time zone,
    "announcedAt" timestamp with time zone,
    "chatSeq" integer DEFAULT 0 NOT NULL,
    "reactionSeq" integer DEFAULT 0 NOT NULL,
    title character varying(80),
    "posterName" uuid,
    "posterAt" timestamp with time zone,
    "posterPreviousName" uuid,
    "posterPendingName" uuid,
    "posterPendingAt" timestamp with time zone,
    CONSTRAINT lives_chat_seq CHECK ((("chatSeq" >= 0) AND ("reactionSeq" >= 0))),
    CONSTRAINT lives_end_pair CHECK ((("endedAt" IS NULL) = ("endReason" IS NULL))),
    CONSTRAINT lives_end_reason CHECK ((("endReason" IS NULL) OR (("endReason")::text = ANY ((ARRAY['broadcaster'::character varying, 'association'::character varying, 'dropped'::character varying, 'max_duration'::character varying, 'erased'::character varying, 'cut'::character varying])::text[])))),
    CONSTRAINT lives_key_one_form CHECK ((("liveKey" IS NULL) <> ("liveKeyCiphertext" IS NULL))),
    CONSTRAINT lives_key_version CHECK ((("liveKeyCiphertext" IS NULL) = ("liveKeyVersion" IS NULL))),
    CONSTRAINT lives_next_index CHECK (("nextIndex" >= 0)),
    CONSTRAINT lives_pending_whole CHECK (((("pendingName" IS NULL) = ("pendingSha256" IS NULL)) AND (("pendingName" IS NULL) = ("pendingAt" IS NULL)))),
    CONSTRAINT lives_poster_pending_whole CHECK ((("posterPendingName" IS NULL) = ("posterPendingAt" IS NULL))),
    CONSTRAINT lives_poster_whole CHECK ((("posterName" IS NULL) = ("posterAt" IS NULL))),
    CONSTRAINT lives_stored_bytes CHECK (("storedBytes" >= 0)),
    CONSTRAINT lives_title_length CHECK (((title IS NULL) OR ((char_length((title)::text) >= 1) AND (char_length((title)::text) <= 80))))
);

--
-- Name: lydia_account_bridges; Type: TABLE
--

CREATE TABLE public.lydia_account_bridges (
    "associationId" uuid NOT NULL,
    "historicalVendorToken" character varying(256) NOT NULL,
    "enrolledVendorToken" character varying(256),
    state character varying(16) DEFAULT 'historical'::character varying NOT NULL,
    "standbyKeyCiphertext" text,
    "standbyDashboardUrl" text,
    "standbyReady" boolean DEFAULT false NOT NULL,
    "standbyReadinessCause" character varying(32),
    "standbyReadinessAt" timestamp with time zone,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "switchedAt" timestamp with time zone,
    "enrolledProvenAt" timestamp with time zone,
    "switchCount" integer DEFAULT 0 NOT NULL,
    "switchBackCount" integer DEFAULT 0 NOT NULL,
    "reissueCount" integer DEFAULT 0 NOT NULL,
    CONSTRAINT lydia_account_bridges_state_check CHECK (((state)::text = ANY ((ARRAY['historical'::character varying, 'switched'::character varying])::text[]))),
    CONSTRAINT lydia_account_bridges_switched_names_enrolled CHECK ((((state)::text = 'historical'::text) OR ("enrolledVendorToken" IS NOT NULL))),
    CONSTRAINT lydia_account_bridges_two_businesses CHECK ((("enrolledVendorToken" IS NULL) OR (("enrolledVendorToken")::text <> ("historicalVendorToken")::text)))
);

--
-- Name: lydia_cashiers; Type: TABLE
--

CREATE TABLE public.lydia_cashiers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    "associationId" uuid NOT NULL,
    "vendorToken" character varying(256) NOT NULL,
    "userId" character varying NOT NULL,
    "phoneSealed" text,
    "phoneEnd" character varying(2),
    role character varying(16) DEFAULT 'responsable'::character varying NOT NULL,
    "addedByUserId" character varying NOT NULL,
    "addedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "confirmedAt" timestamp with time zone,
    "removedAt" timestamp with time zone,
    "revokeUnconfirmedAt" timestamp with time zone,
    "previousPhoneSealed" text,
    "previousPhoneEnd" character varying(2),
    "previousRevokeUnconfirmedAt" timestamp with time zone,
    CONSTRAINT lydia_cashiers_role_check CHECK (((role)::text = ANY ((ARRAY['responsable'::character varying, 'tresorier'::character varying, 'vendeur'::character varying])::text[])))
);

--
-- Name: lydia_enrolled_businesses; Type: TABLE
--

CREATE TABLE public.lydia_enrolled_businesses (
    "vendorToken" character varying(256) NOT NULL,
    "associationId" uuid,
    "enrolledAt" timestamp with time zone DEFAULT now() NOT NULL,
    source character varying(16) DEFAULT 'enrolment'::character varying NOT NULL,
    CONSTRAINT lydia_enrolled_businesses_source_check CHECK (((source)::text = ANY ((ARRAY['enrolment'::character varying, 'backfill'::character varying])::text[])))
);

--
-- Name: lydia_refunds; Type: TABLE
--

CREATE TABLE public.lydia_refunds (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "purchaseRecordId" uuid NOT NULL,
    "associationId" uuid NOT NULL,
    "vendorToken" character varying(256) NOT NULL,
    "orderRef" character varying(128) NOT NULL,
    kind character varying(8) NOT NULL,
    "amountCents" integer NOT NULL,
    reason character varying(500) NOT NULL,
    "idempotencyKey" uuid NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    outcome character varying(64),
    "lateOutcome" character varying(64),
    "calledAt" timestamp with time zone,
    "sideEffect" character varying(64),
    "requestedByUserId" character varying(255) NOT NULL,
    "requestedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "answeredAt" timestamp with time zone,
    "resolvedByUserId" character varying(255),
    "resolvedAt" timestamp with time zone
);

--
-- Name: member_repost_notices; Type: TABLE
--

CREATE TABLE public.member_repost_notices (
    "postId" uuid NOT NULL,
    "recipientId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: member_reposts; Type: TABLE
--

CREATE TABLE public.member_reposts (
    "postId" uuid NOT NULL,
    "reposterId" character varying(255) NOT NULL,
    "repostedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: minesweeper_bans; Type: TABLE
--

CREATE TABLE public.minesweeper_bans (
    "userId" character varying(255) NOT NULL,
    reason character varying(500),
    "bannedBy" character varying(255) NOT NULL,
    "bannedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: minesweeper_challenges; Type: TABLE
--

CREATE TABLE public.minesweeper_challenges (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    seed character varying(64) NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    "mineCount" integer NOT NULL,
    "startedAt" timestamp with time zone NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    status character varying(16) DEFAULT 'open'::character varying NOT NULL,
    "generatorVersion" smallint DEFAULT '1'::smallint NOT NULL,
    "playedAt" timestamp with time zone
);

--
-- Name: minesweeper_replays; Type: TABLE
--

CREATE TABLE public.minesweeper_replays (
    "scoreId" uuid NOT NULL,
    moves jsonb NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: minesweeper_scores; Type: TABLE
--

CREATE TABLE public.minesweeper_scores (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "challengeId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "durationMs" integer NOT NULL,
    "moveCount" integer NOT NULL,
    "verifiedAt" timestamp with time zone NOT NULL,
    witnessed boolean,
    "honestOdds" double precision,
    "domTampered" boolean,
    "travelRho" double precision
);

--
-- Name: moderation_journal; Type: TABLE
--

CREATE TABLE public.moderation_journal (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    act character varying(40) NOT NULL,
    "actedAs" character varying(16) NOT NULL,
    "targetKind" character varying(16) NOT NULL,
    "targetId" character varying(255) NOT NULL,
    "parentId" character varying(255),
    "placeAssociationId" uuid,
    "placeAuthorId" character varying(255),
    "publisherAssociationId" uuid,
    "actorId" character varying(255) NOT NULL,
    reason text,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "CHK_moderation_journal_act" CHECK (((act)::text = ANY ((ARRAY['report_reviewed'::character varying, 'report_dismissed'::character varying, 'user_muted'::character varying, 'user_unmuted'::character varying, 'post_hidden'::character varying, 'post_unhidden'::character varying, 'post_unmasked'::character varying, 'post_deleted'::character varying, 'comment_removed'::character varying, 'comment_hidden'::character varying, 'comment_restored'::character varying, 'live_cut'::character varying, 'live_ended'::character varying, 'live_viewer_removed'::character varying, 'live_chat_line_hidden'::character varying, 'broadcaster_withdrawn'::character varying, 'broadcaster_reinstated'::character varying, 'game_score_removed'::character varying, 'game_banned'::character varying, 'game_unbanned'::character varying, 'nickname_cleared'::character varying, 'moderation_read'::character varying])::text[]))),
    CONSTRAINT "CHK_moderation_journal_acted_as" CHECK ((("actedAs")::text = ANY ((ARRAY['platform'::character varying, 'moderator'::character varying, 'bureau'::character varying, 'author'::character varying])::text[]))),
    CONSTRAINT "CHK_moderation_journal_target_kind" CHECK ((("targetKind")::text = ANY ((ARRAY['post'::character varying, 'comment'::character varying, 'live'::character varying, 'live_chat'::character varying, 'user'::character varying, 'report'::character varying, 'game_score'::character varying])::text[])))
);

--
-- Name: opening_reminders; Type: TABLE
--

CREATE TABLE public.opening_reminders (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    kind character varying(16) NOT NULL,
    "targetId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "opensAt" timestamp with time zone NOT NULL,
    origin character varying(16) NOT NULL,
    notified5min boolean DEFAULT false NOT NULL,
    "notifiedOnOpen" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "CHK_8eb26bf4ffee47d680c8a90668" CHECK (((kind)::text = ANY ((ARRAY['form'::character varying, 'booking'::character varying, 'event'::character varying])::text[]))),
    CONSTRAINT "CHK_c62948bf202fecda7e423766af" CHECK (((origin)::text = ANY ((ARRAY['asked'::character varying, 'followed'::character varying])::text[])))
);

--
-- Name: partnership_cards; Type: TABLE
--

CREATE TABLE public.partnership_cards (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "associationId" uuid NOT NULL,
    title character varying(200) NOT NULL,
    description text,
    link character varying(500),
    "claimMode" character varying(20) NOT NULL,
    "sharedCode" character varying(200),
    "staticText" character varying(500),
    "membersOnly" boolean DEFAULT false NOT NULL,
    "isActive" boolean DEFAULT true NOT NULL,
    "iconUrl" character varying,
    "iconMediaId" uuid,
    "badgeText" character varying(30),
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: partnership_codes; Type: TABLE
--

CREATE TABLE public.partnership_codes (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "cardId" uuid NOT NULL,
    code character varying(200) NOT NULL,
    "claimedByUserId" character varying(255),
    "claimedAt" timestamp with time zone,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: payment_delegation_acceptances; Type: TABLE
--

CREATE TABLE public.payment_delegation_acceptances (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    "childAssociationId" uuid NOT NULL,
    "parentAssociationId" uuid NOT NULL,
    "acceptedByUserId" character varying(255) NOT NULL,
    "acceptedAs" character varying(20) NOT NULL,
    "acceptedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "accepterGoverningSuperAdmin" boolean DEFAULT false CONSTRAINT "payment_delegation_acceptan_accepterGoverningSuperAdmi_not_null" NOT NULL,
    CONSTRAINT "payment_delegation_acceptances_acceptedAs_check" CHECK ((("acceptedAs")::text = ANY ((ARRAY['member'::character varying, 'platform-admin'::character varying])::text[])))
);

--
-- Name: post_engagement_notices; Type: TABLE
--

CREATE TABLE public.post_engagement_notices (
    "postId" uuid NOT NULL,
    "recipientId" character varying(255) NOT NULL,
    reason character varying(16) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "trendDay" date,
    CONSTRAINT post_engagement_notices_reason_check CHECK (((reason)::text = ANY ((ARRAY['friend'::character varying, 'trend'::character varying, 'suggested'::character varying])::text[])))
);

--
-- Name: post_notifications; Type: TABLE
--

CREATE TABLE public.post_notifications (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "recipientId" character varying NOT NULL,
    type character varying NOT NULL,
    "postId" character varying NOT NULL,
    "actorId" character varying NOT NULL,
    "actorName" character varying,
    "associationId" character varying,
    "associationLogoUrl" character varying,
    text character varying NOT NULL,
    meta jsonb,
    "commentId" character varying(255),
    read boolean DEFAULT false NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: post_republications; Type: TABLE
--

CREATE TABLE public.post_republications (
    "postId" uuid NOT NULL,
    "associationId" uuid NOT NULL,
    "republishedBy" character varying(255) NOT NULL,
    "republishedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: post_space_pins; Type: TABLE
--

CREATE TABLE public.post_space_pins (
    post_id uuid NOT NULL,
    space_id uuid NOT NULL,
    pinned_by character varying(255) NOT NULL,
    pinned_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: post_told; Type: TABLE
--

CREATE TABLE public.post_told (
    "postId" uuid NOT NULL,
    "recipientId" character varying(255) NOT NULL,
    via character varying(16) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: poster_entries; Type: TABLE
--

CREATE TABLE public.poster_entries (
    "posterProjectId" uuid NOT NULL,
    "associationId" uuid NOT NULL,
    enabled boolean NOT NULL,
    "zoneId" uuid
);

--
-- Name: poster_projects; Type: TABLE
--

CREATE TABLE public.poster_projects (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    name character varying(120) NOT NULL,
    layout jsonb DEFAULT '{}'::jsonb NOT NULL,
    publication jsonb,
    "publishedAt" timestamp with time zone,
    "publicationFingerprint" character varying(64),
    "spaceId" uuid,
    "createdBy" character varying(255) NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    CONSTRAINT poster_projects_live_has_space CHECK (((publication IS NULL) OR ("spaceId" IS NOT NULL)))
);

--
-- Name: poster_zones; Type: TABLE
--

CREATE TABLE public.poster_zones (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "posterProjectId" uuid NOT NULL,
    label character varying(120) NOT NULL,
    "sortOrder" integer DEFAULT 0 NOT NULL
);

--
-- Name: posts; Type: TABLE
--

CREATE TABLE public.posts (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "authorId" character varying(255) NOT NULL,
    markdown text NOT NULL,
    mentions text DEFAULT ''::text NOT NULL,
    links jsonb DEFAULT '[]'::jsonb NOT NULL,
    "attachedFormId" uuid,
    images jsonb DEFAULT '[]'::jsonb NOT NULL,
    polls jsonb DEFAULT '[]'::jsonb NOT NULL,
    forms jsonb DEFAULT '[]'::jsonb NOT NULL,
    "associationId" uuid,
    "linkedCalendarEventId" uuid,
    reactions jsonb DEFAULT '{}'::jsonb NOT NULL,
    comments jsonb DEFAULT '[]'::jsonb NOT NULL,
    "hiddenByModeration" boolean DEFAULT false NOT NULL,
    anonymous boolean DEFAULT false NOT NULL,
    "allowReposts" boolean,
    "studentsOnly" boolean DEFAULT false NOT NULL,
    "reachPublic" character varying(16),
    "reachSpaces" jsonb,
    "scheduledAt" timestamp with time zone,
    "feedNotifiedAt" timestamp with time zone,
    kind character varying(16) DEFAULT 'post'::character varying NOT NULL,
    "durationMs" integer,
    "expiresAt" timestamp with time zone,
    "liveId" uuid,
    "trendAnnouncedAt" timestamp with time zone,
    "trendEngagedSeen" integer DEFAULT 0,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "publishedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    CONSTRAINT "CHK_posts_reach_public" CHECK ((("reachPublic" IS NULL) OR (("reachPublic")::text = ANY ((ARRAY['all'::character varying, 'students'::character varying, 'staff'::character varying])::text[])))),
    CONSTRAINT "CHK_posts_reach_spaces_shape" CHECK ((("reachSpaces" IS NULL) OR
CASE
    WHEN (jsonb_typeof("reachSpaces") = 'array'::text) THEN (jsonb_array_length("reachSpaces") > 0)
    ELSE false
END)),
    CONSTRAINT "CHK_posts_reach_together" CHECK (((("reachPublic" IS NULL) = ("reachSpaces" IS NULL)) AND (("reachPublic" IS NULL) OR ("associationId" IS NOT NULL)))),
    CONSTRAINT "CHK_posts_students_only_entity" CHECK (((NOT "studentsOnly") OR ("associationId" IS NOT NULL))),
    CONSTRAINT posts_kind_shape CHECK (((((kind)::text = 'post'::text) AND ("durationMs" IS NULL) AND ("expiresAt" IS NULL) AND ("liveId" IS NULL)) OR (((kind)::text = 'reel'::text) AND (("durationMs" IS NULL) OR ("durationMs" > 0)) AND ("expiresAt" IS NOT NULL) AND ("liveId" IS NULL)) OR (((kind)::text = 'replay'::text) AND ("durationMs" IS NOT NULL) AND ("durationMs" > 0) AND ("expiresAt" IS NOT NULL) AND ("liveId" IS NOT NULL))))
);

--
-- Name: product_checkouts; Type: TABLE
--

CREATE TABLE public.product_checkouts (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "productId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "associationId" uuid NOT NULL,
    "paymentAssociationId" uuid NOT NULL,
    "vendorToken" character varying(255) NOT NULL,
    "amountCents" integer NOT NULL,
    currency character varying(3) DEFAULT 'eur'::character varying NOT NULL,
    "productName" character varying(200) NOT NULL,
    "requestUuid" character varying(64),
    "requestId" character varying(32),
    status character varying(16) DEFAULT 'open'::character varying NOT NULL,
    "expiresAt" timestamp with time zone NOT NULL,
    "settledAt" timestamp with time zone,
    "heldTierProductId" uuid,
    "purchaseRecordId" uuid,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT product_checkouts_amount CHECK (("amountCents" >= 0)),
    CONSTRAINT product_checkouts_status CHECK (((status)::text = ANY ((ARRAY['open'::character varying, 'paid'::character varying, 'declined'::character varying, 'expired'::character varying, 'cancelled'::character varying])::text[])))
);

--
-- Name: profile_birthdays; Type: TABLE
--

CREATE TABLE public.profile_birthdays (
    "userId" character varying(255) NOT NULL,
    month smallint NOT NULL,
    day smallint NOT NULL,
    visibility character varying(16) DEFAULT 'followers'::character varying NOT NULL,
    "dateSetAt" timestamp with time zone DEFAULT now() NOT NULL,
    "lastAnnouncedOn" date,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "CHK_39d27f6f44640bdecfbf7e85ca" CHECK (((visibility)::text = ANY ((ARRAY['school'::character varying, 'followers'::character varying, 'nobody'::character varying])::text[]))),
    CONSTRAINT "CHK_614bf7cf04bffc13cd0a51b291" CHECK (((month >= 1) AND (month <= 12))),
    CONSTRAINT "CHK_f86526f20f17b70c009c1b8175" CHECK (((day >= 1) AND (day <= 31))),
    CONSTRAINT "CHK_profile_birthdays_calendar" CHECK ((day <=
CASE
    WHEN (month = 2) THEN 29
    WHEN (month = ANY (ARRAY[4, 6, 9, 11])) THEN 30
    ELSE 31
END))
);

--
-- Name: proposals; Type: TABLE
--

CREATE TABLE public.proposals (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    kind character varying(32) NOT NULL,
    "subjectId" uuid NOT NULL,
    "fromAssociationId" uuid NOT NULL,
    "toAssociationId" uuid,
    "toUserId" character varying(255),
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    "proposedBy" character varying(255) NOT NULL,
    "decidedBy" character varying(255),
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "decidedAt" timestamp with time zone,
    CONSTRAINT "CHK_proposals_kind" CHECK (((kind)::text = ANY ((ARRAY['repost'::character varying, 'coorganise'::character varying, 'repost-personal'::character varying])::text[]))),
    CONSTRAINT "CHK_proposals_one_target" CHECK ((("toAssociationId" IS NULL) <> ("toUserId" IS NULL))),
    CONSTRAINT "CHK_proposals_user_target_kind" CHECK ((((kind)::text = 'repost-personal'::text) = ("toUserId" IS NOT NULL)))
);

--
-- Name: purchase_record_closings; Type: TABLE
--

CREATE TABLE public.purchase_record_closings (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "purchaseRecordId" uuid NOT NULL,
    outcome character varying(16) NOT NULL,
    "closedByUserId" character varying(255) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT purchase_record_closings_outcome CHECK (((outcome)::text = ANY ((ARRAY['refunded'::character varying, 'granted'::character varying])::text[])))
);

--
-- Name: purchase_records; Type: TABLE
--

CREATE TABLE public.purchase_records (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying,
    source character varying(30) NOT NULL,
    "formId" uuid,
    "productId" uuid,
    "submissionId" uuid,
    "amountCents" integer NOT NULL,
    "paymentMethod" character varying(30) NOT NULL,
    status character varying(30) NOT NULL,
    "stripePaymentIntentId" character varying,
    "associationId" uuid NOT NULL,
    "lydiaVendorToken" character varying(256),
    "productName" character varying(200) NOT NULL,
    "paidAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: queued_edit_ids; Type: TABLE
--

CREATE TABLE public.queued_edit_ids (
    id uuid NOT NULL,
    "postId" uuid NOT NULL,
    "userId" character varying,
    "appliedAt" timestamp with time zone,
    "retiredAt" timestamp with time zone
);

--
-- Name: read_grant_journal; Type: TABLE
--

CREATE TABLE public.read_grant_journal (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying(255) NOT NULL,
    campus character varying(32),
    formation character varying(16),
    action character varying(8) NOT NULL,
    actor character varying(255) NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT read_grant_journal_action_check CHECK (((action)::text = ANY ((ARRAY['grant'::character varying, 'revoke'::character varying, 'cmt_show'::character varying, 'cmt_hide'::character varying])::text[]))),
    CONSTRAINT read_grant_journal_campus_check CHECK ((((action)::text = ANY ((ARRAY['grant'::character varying, 'revoke'::character varying])::text[])) = (campus IS NOT NULL)))
);

--
-- Name: read_grant_readers; Type: TABLE
--

CREATE TABLE public.read_grant_readers (
    user_id character varying(255) NOT NULL,
    sees_comments boolean DEFAULT false NOT NULL,
    updated_by character varying(255) NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: read_grants; Type: TABLE
--

CREATE TABLE public.read_grants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id character varying(255) NOT NULL,
    campus character varying(32) NOT NULL,
    formation character varying(16),
    granted_by character varying(255) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT read_grants_campus_check CHECK (((campus)::text = ANY ((ARRAY['saint-etienne'::character varying, 'gardanne'::character varying])::text[]))),
    CONSTRAINT read_grants_formation_check CHECK (((formation IS NULL) OR ((formation)::text = ANY ((ARRAY['ICM'::character varying, 'ISMIN'::character varying, 'FISA'::character varying, 'PDIS'::character varying, 'Autre'::character varying])::text[]))))
);

--
-- Name: spaces; Type: TABLE
--

CREATE TABLE public.spaces (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    formation character varying(16) NOT NULL,
    campus character varying(32) NOT NULL,
    "openedAt" timestamp with time zone DEFAULT now() NOT NULL,
    "bdeAssociationId" uuid,
    CONSTRAINT "CHK_spaces_formation" CHECK (((formation)::text = ANY ((ARRAY['ICM'::character varying, 'ISMIN'::character varying, 'FISA'::character varying, 'PDIS'::character varying, 'Autre'::character varying])::text[])))
);

--
-- Name: submissions; Type: TABLE
--

CREATE TABLE public.submissions (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "formId" uuid NOT NULL,
    "userId" character varying(255),
    answers jsonb DEFAULT '{}'::jsonb NOT NULL,
    "totalPaid" integer DEFAULT 0 NOT NULL,
    lines jsonb,
    "paymentStatus" character varying DEFAULT 'free'::character varying NOT NULL,
    "paymentMethod" character varying,
    "stripeSessionId" character varying,
    "paymentRequestId" character varying(32),
    "paymentSettledBy" character varying(64),
    "paymentCancelOrigin" character varying(16),
    "lydiaOrderRef" character varying(64),
    "lydiaVendorToken" character varying(256),
    "cashExpiresAt" timestamp with time zone,
    "cashReminderDueAt" timestamp with time zone,
    "cashReminderNotifiedAt" timestamp with time zone,
    "cashSwitchClaimId" uuid,
    "paymentRequestedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "cotisationGrantedAt" timestamp with time zone,
    "purchaseRecordedAt" timestamp with time zone,
    "organiserNotifiedAt" timestamp with time zone,
    "guestReceiptHash" character varying(64),
    "guestVisitorKey" character varying(64),
    "guestLastName" character varying(100),
    "guestFirstName" character varying(100),
    "guestEmail" character varying(254),
    "respondentIdentity" jsonb,
    "editedAt" timestamp with time zone,
    "priceLockedItemIds" jsonb,
    "waitlistOrder" bigint,
    "promotedAt" timestamp with time zone,
    "promotionNotifiedAt" timestamp with time zone,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
)
WITH (autovacuum_vacuum_threshold='0', autovacuum_vacuum_scale_factor='0');

--
-- Name: usage_figures; Type: TABLE
--

CREATE TABLE public.usage_figures (
    period character varying(8) NOT NULL,
    start date NOT NULL,
    metric character varying(16) NOT NULL,
    dimension character varying(48) NOT NULL,
    value bigint NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT usage_figures_period CHECK (((period)::text = ANY ((ARRAY['day'::character varying, 'week'::character varying, 'month'::character varying])::text[]))),
    CONSTRAINT usage_figures_value CHECK ((value >= 0))
);

--
-- Name: user_activity_settings; Type: TABLE
--

CREATE TABLE public.user_activity_settings (
    "userId" character varying(255) NOT NULL,
    "shareActivity" boolean DEFAULT true NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: user_follow_notices; Type: TABLE
--

CREATE TABLE public.user_follow_notices (
    "followerUserId" character varying(255) NOT NULL,
    "followedUserId" character varying(255) NOT NULL,
    kind character varying(16) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "CHK_user_follow_notices_kind" CHECK (((kind)::text = ANY ((ARRAY['request'::character varying, 'accepted'::character varying])::text[])))
);

--
-- Name: user_follows; Type: TABLE
--

CREATE TABLE public.user_follows (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "followerUserId" character varying(255) NOT NULL,
    "followedUserId" character varying(255) NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "acceptedAt" timestamp with time zone,
    CONSTRAINT "CHK_user_follows_accepted_at" CHECK ((((status)::text <> 'accepted'::text) OR ("acceptedAt" IS NOT NULL))),
    CONSTRAINT "CHK_user_follows_status" CHECK (((status)::text = ANY ((ARRAY['pending'::character varying, 'accepted'::character varying])::text[])))
);

--
-- Name: user_moderation; Type: TABLE
--

CREATE TABLE public.user_moderation (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying NOT NULL,
    "isMuted" boolean DEFAULT false NOT NULL,
    "mutedBy" character varying,
    "mutedAt" timestamp with time zone,
    "mutedReason" text
);

--
-- Name: user_repost_settings; Type: TABLE
--

CREATE TABLE public.user_repost_settings (
    "userId" character varying(255) NOT NULL,
    "allowReposts" boolean DEFAULT true NOT NULL,
    "updatedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: user_tags; Type: TABLE
--

CREATE TABLE public.user_tags (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying NOT NULL,
    "tagName" character varying(100) NOT NULL,
    "issuingAssocId" uuid,
    "grantedBy" character varying NOT NULL,
    "expiresAt" timestamp with time zone,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: webhook_deliveries; Type: TABLE
--

CREATE TABLE public.webhook_deliveries (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "productId" uuid NOT NULL,
    "userId" character varying NOT NULL,
    "amountCents" integer NOT NULL,
    "paymentIntentId" character varying NOT NULL,
    status character varying(20) DEFAULT 'pending'::character varying NOT NULL,
    "attemptCount" integer DEFAULT 0 NOT NULL,
    "lastAttemptAt" timestamp with time zone,
    "lastError" text,
    "nextAttemptAt" timestamp with time zone,
    "autoRetryCount" integer DEFAULT 0 NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: workspace_invites; Type: TABLE
--

CREATE TABLE public.workspace_invites (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "workspaceId" uuid NOT NULL,
    token character varying NOT NULL,
    "createdBy" character varying(255) NOT NULL,
    "expiresAt" timestamp with time zone,
    "maxUses" integer,
    uses integer DEFAULT 0 NOT NULL,
    revoked boolean DEFAULT false NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: association_logo_url_rewrites id; Type: DEFAULT
--

ALTER TABLE ONLY public.association_logo_url_rewrites ALTER COLUMN id SET DEFAULT nextval('public.association_logo_url_rewrites_id_seq'::regclass);

--
-- Name: live_chat_messages PK_047ed9c3e891fec34b953bea1c3; Type: CONSTRAINT
--

ALTER TABLE ONLY public.live_chat_messages
    ADD CONSTRAINT "PK_047ed9c3e891fec34b953bea1c3" PRIMARY KEY (id);

--
-- Name: live_starts PK_0a5060bfcccc916e87bdcb699e7; Type: CONSTRAINT
--

ALTER TABLE ONLY public.live_starts
    ADD CONSTRAINT "PK_0a5060bfcccc916e87bdcb699e7" PRIMARY KEY (id);

--
-- Name: account_bells PK_0b43589ee7fc8c602a487b40aed; Type: CONSTRAINT
--

ALTER TABLE ONLY public.account_bells
    ADD CONSTRAINT "PK_0b43589ee7fc8c602a487b40aed" PRIMARY KEY ("userId", "targetKind", "targetId");

--
-- Name: association_calendar_event_co_owners PK_0b915601c0af83961f96618dc41; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_calendar_event_co_owners
    ADD CONSTRAINT "PK_0b915601c0af83961f96618dc41" PRIMARY KEY (id);

--
-- Name: submissions PK_10b3be95b8b2fb1e482e07d706b; Type: CONSTRAINT
--

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT "PK_10b3be95b8b2fb1e482e07d706b" PRIMARY KEY (id);

--
-- Name: form_seat_holds PK_140a2e4fdd2749b4e4500aeab42; Type: CONSTRAINT
--

ALTER TABLE ONLY public.form_seat_holds
    ADD CONSTRAINT "PK_140a2e4fdd2749b4e4500aeab42" PRIMARY KEY ("formId", "userId");

--
-- Name: form_reminders PK_1642d22f78991b5032760c6a8d3; Type: CONSTRAINT
--

ALTER TABLE ONLY public.form_reminders
    ADD CONSTRAINT "PK_1642d22f78991b5032760c6a8d3" PRIMARY KEY (id);

--
-- Name: post_republications PK_1b1f2461208d48cc96c4f01170e; Type: CONSTRAINT
--

ALTER TABLE ONLY public.post_republications
    ADD CONSTRAINT "PK_1b1f2461208d48cc96c4f01170e" PRIMARY KEY ("postId", "associationId");

--
-- Name: poster_zones PK_1c727f8d9f24c59b9c611d9581e; Type: CONSTRAINT
--

ALTER TABLE ONLY public.poster_zones
    ADD CONSTRAINT "PK_1c727f8d9f24c59b9c611d9581e" PRIMARY KEY (id);

--
-- Name: channel_workspaces PK_20362687fc61c6da3c25955f287; Type: CONSTRAINT
--

ALTER TABLE ONLY public.channel_workspaces
    ADD CONSTRAINT "PK_20362687fc61c6da3c25955f287" PRIMARY KEY (id);

--
-- Name: posts PK_2829ac61eff60fcec60d7274b9e; Type: CONSTRAINT
--

ALTER TABLE ONLY public.posts
    ADD CONSTRAINT "PK_2829ac61eff60fcec60d7274b9e" PRIMARY KEY (id);

--
-- Name: minesweeper_challenges PK_2d7a83450489c2128ba0b4fab39; Type: CONSTRAINT
--

ALTER TABLE ONLY public.minesweeper_challenges
    ADD CONSTRAINT "PK_2d7a83450489c2128ba0b4fab39" PRIMARY KEY (id);

--
-- Name: partnership_cards PK_34c3dbd006bb1b5e4f3b0bfed01; Type: CONSTRAINT
--

ALTER TABLE ONLY public.partnership_cards
    ADD CONSTRAINT "PK_34c3dbd006bb1b5e4f3b0bfed01" PRIMARY KEY (id);

--
-- Name: association_role_history PK_3ebd355b18d98201c8433898328; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_role_history
    ADD CONSTRAINT "PK_3ebd355b18d98201c8433898328" PRIMARY KEY (id);

--
-- Name: purchase_records PK_400ded2dbed2bc4ba1f60a202b8; Type: CONSTRAINT
--

ALTER TABLE ONLY public.purchase_records
    ADD CONSTRAINT "PK_400ded2dbed2bc4ba1f60a202b8" PRIMARY KEY (id);

--
-- Name: associations PK_409f7d0389b44b03f8b0767ce0c; Type: CONSTRAINT
--

ALTER TABLE ONLY public.associations
    ADD CONSTRAINT "PK_409f7d0389b44b03f8b0767ce0c" PRIMARY KEY (id);

--
-- Name: birthday_changes PK_42ec052b78b53563d6264416e3e; Type: CONSTRAINT
--

ALTER TABLE ONLY public.birthday_changes
    ADD CONSTRAINT "PK_42ec052b78b53563d6264416e3e" PRIMARY KEY ("userId");

--
-- Name: association_products PK_43de43f05b62dff81b183fd7d11; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_products
    ADD CONSTRAINT "PK_43de43f05b62dff81b183fd7d11" PRIMARY KEY (id);

--
-- Name: workspace_invites PK_43f7a0e0b0549fe2581e9cb57bc; Type: CONSTRAINT
--

ALTER TABLE ONLY public.workspace_invites
    ADD CONSTRAINT "PK_43f7a0e0b0549fe2581e9cb57bc" PRIMARY KEY (id);

--
-- Name: member_reposts PK_4477ee5db9a4315b8657a2e7984; Type: CONSTRAINT
--

ALTER TABLE ONLY public.member_reposts
    ADD CONSTRAINT "PK_4477ee5db9a4315b8657a2e7984" PRIMARY KEY ("postId", "reposterId");

--
-- Name: minesweeper_replays PK_45aee5c95db203302885c876bd7; Type: CONSTRAINT
--

ALTER TABLE ONLY public.minesweeper_replays
    ADD CONSTRAINT "PK_45aee5c95db203302885c876bd7" PRIMARY KEY ("scoreId");

--
-- Name: form_answers_held PK_47483d495405443801bd14500a1; Type: CONSTRAINT
--

ALTER TABLE ONLY public.form_answers_held
    ADD CONSTRAINT "PK_47483d495405443801bd14500a1" PRIMARY KEY (id);

--
-- Name: post_notifications PK_4ab5379f95226cf3e5573abe319; Type: CONSTRAINT
--

ALTER TABLE ONLY public.post_notifications
    ADD CONSTRAINT "PK_4ab5379f95226cf3e5573abe319" PRIMARY KEY (id);

--
-- Name: distribution_departures PK_4df33934823f85956ad1b33af3f; Type: CONSTRAINT
--

ALTER TABLE ONLY public.distribution_departures
    ADD CONSTRAINT "PK_4df33934823f85956ad1b33af3f" PRIMARY KEY ("groupId", "userId", departure);

--
-- Name: profile_birthdays PK_525f7d47b3f2e5cff4206318a6a; Type: CONSTRAINT
--

ALTER TABLE ONLY public.profile_birthdays
    ADD CONSTRAINT "PK_525f7d47b3f2e5cff4206318a6a" PRIMARY KEY ("userId");

--
-- Name: webhook_deliveries PK_535dd409947fb6d8fc6dfc0112a; Type: CONSTRAINT
--

ALTER TABLE ONLY public.webhook_deliveries
    ADD CONSTRAINT "PK_535dd409947fb6d8fc6dfc0112a" PRIMARY KEY (id);

--
-- Name: booking_files PK_58c091128949d30684f6989419d; Type: CONSTRAINT
--

ALTER TABLE ONLY public.booking_files
    ADD CONSTRAINT "PK_58c091128949d30684f6989419d" PRIMARY KEY (id);

--
-- Name: association_follows PK_5bbc740918aa188e820b82f77f7; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_follows
    ADD CONSTRAINT "PK_5bbc740918aa188e820b82f77f7" PRIMARY KEY (id);

--
-- Name: product_checkouts PK_5e4bfef87ce3973baf282335c29; Type: CONSTRAINT
--

ALTER TABLE ONLY public.product_checkouts
    ADD CONSTRAINT "PK_5e4bfef87ce3973baf282335c29" PRIMARY KEY (id);

--
-- Name: member_repost_notices PK_63a8f5eb626410ad55081fc28c4; Type: CONSTRAINT
--

ALTER TABLE ONLY public.member_repost_notices
    ADD CONSTRAINT "PK_63a8f5eb626410ad55081fc28c4" PRIMARY KEY ("postId", "recipientId");

--
-- Name: booking_availability_rules PK_66bb68034d229d731094f51dab6; Type: CONSTRAINT
--

ALTER TABLE ONLY public.booking_availability_rules
    ADD CONSTRAINT "PK_66bb68034d229d731094f51dab6" PRIMARY KEY (id);

--
-- Name: booking_spaces PK_66d2ba5043345ce5a9ed4f71f77; Type: CONSTRAINT
--

ALTER TABLE ONLY public.booking_spaces
    ADD CONSTRAINT "PK_66d2ba5043345ce5a9ed4f71f77" PRIMARY KEY (id);

--
-- Name: content_reports PK_6c59a68146cdde8de564ee649c1; Type: CONSTRAINT
--

ALTER TABLE ONLY public.content_reports
    ADD CONSTRAINT "PK_6c59a68146cdde8de564ee649c1" PRIMARY KEY (id);

--
-- Name: lives PK_6df2ea4a948eb58dd339544ee1a; Type: CONSTRAINT
--

ALTER TABLE ONLY public.lives
    ADD CONSTRAINT "PK_6df2ea4a948eb58dd339544ee1a" PRIMARY KEY (id);

--
-- Name: association_members PK_722b57caac582161586cab3d38f; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_members
    ADD CONSTRAINT "PK_722b57caac582161586cab3d38f" PRIMARY KEY (id);

--
-- Name: channel_messages PK_78c08df85633e14659b3bfcd3b7; Type: CONSTRAINT
--

ALTER TABLE ONLY public.channel_messages
    ADD CONSTRAINT "PK_78c08df85633e14659b3bfcd3b7" PRIMARY KEY (id);

--
-- Name: poster_entries PK_7a203a67e2559986129d51b7992; Type: CONSTRAINT
--

ALTER TABLE ONLY public.poster_entries
    ADD CONSTRAINT "PK_7a203a67e2559986129d51b7992" PRIMARY KEY ("posterProjectId", "associationId");

--
-- Name: association_audiences PK_7b7e7578f1edc5a6aab3886004c; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_audiences
    ADD CONSTRAINT "PK_7b7e7578f1edc5a6aab3886004c" PRIMARY KEY (id);

--
-- Name: association_calendar_events PK_7e2024067b39bae422fc8cdb015; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_calendar_events
    ADD CONSTRAINT "PK_7e2024067b39bae422fc8cdb015" PRIMARY KEY (id);

--
-- Name: booking_resources PK_82c13beafcc169e4c572894724a; Type: CONSTRAINT
--

ALTER TABLE ONLY public.booking_resources
    ADD CONSTRAINT "PK_82c13beafcc169e4c572894724a" PRIMARY KEY (id);

--
-- Name: form_respondents PK_833203d4a88d5e64fb8c816c358; Type: CONSTRAINT
--

ALTER TABLE ONLY public.form_respondents
    ADD CONSTRAINT "PK_833203d4a88d5e64fb8c816c358" PRIMARY KEY ("formId", "userId");

--
-- Name: agenda_subscriptions PK_8a55e155c0bf3d8028cd8a51bae; Type: CONSTRAINT
--

ALTER TABLE ONLY public.agenda_subscriptions
    ADD CONSTRAINT "PK_8a55e155c0bf3d8028cd8a51bae" PRIMARY KEY (id);

--
-- Name: booking_blocks PK_92da13c18a38185b8f3da663d14; Type: CONSTRAINT
--

ALTER TABLE ONLY public.booking_blocks
    ADD CONSTRAINT "PK_92da13c18a38185b8f3da663d14" PRIMARY KEY (id);

--
-- Name: user_follow_notices PK_94d1b5c4f2d359f44ddb2601eee; Type: CONSTRAINT
--

ALTER TABLE ONLY public.user_follow_notices
    ADD CONSTRAINT "PK_94d1b5c4f2d359f44ddb2601eee" PRIMARY KEY ("followerUserId", "followedUserId", kind);

--
-- Name: channel_members PK_95976b619edca48aed364c70c36; Type: CONSTRAINT
--

ALTER TABLE ONLY public.channel_members
    ADD CONSTRAINT "PK_95976b619edca48aed364c70c36" PRIMARY KEY (id);

--
-- Name: partnership_codes PK_95c0784050ef85b500a1548aaee; Type: CONSTRAINT
--

ALTER TABLE ONLY public.partnership_codes
    ADD CONSTRAINT "PK_95c0784050ef85b500a1548aaee" PRIMARY KEY (id);

--
-- Name: purchase_record_closings PK_96aea4c1b6e0a6b15a772072274; Type: CONSTRAINT
--

ALTER TABLE ONLY public.purchase_record_closings
    ADD CONSTRAINT "PK_96aea4c1b6e0a6b15a772072274" PRIMARY KEY (id);

--
-- Name: minesweeper_scores PK_9be8eb8894545c0d9a84a97a54e; Type: CONSTRAINT
--

ALTER TABLE ONLY public.minesweeper_scores
    ADD CONSTRAINT "PK_9be8eb8894545c0d9a84a97a54e" PRIMARY KEY (id);

--
-- Name: opening_reminders PK_9cbdc45f295bd58ccc2a4da153c; Type: CONSTRAINT
--

ALTER TABLE ONLY public.opening_reminders
    ADD CONSTRAINT "PK_9cbdc45f295bd58ccc2a4da153c" PRIMARY KEY (id);

--
-- Name: booking_participants PK_9cc32a61bd698b5831f4e5d66e8; Type: CONSTRAINT
--

ALTER TABLE ONLY public.booking_participants
    ADD CONSTRAINT "PK_9cc32a61bd698b5831f4e5d66e8" PRIMARY KEY (id);

--
-- Name: form_item_images PK_a2d8393b2ed09d78b18681cb2d7; Type: CONSTRAINT
--

ALTER TABLE ONLY public.form_item_images
    ADD CONSTRAINT "PK_a2d8393b2ed09d78b18681cb2d7" PRIMARY KEY ("mediaId");

--
-- Name: document_reviewer_grants PK_aca067bc996a91c8e100ea7215f; Type: CONSTRAINT
--

ALTER TABLE ONLY public.document_reviewer_grants
    ADD CONSTRAINT "PK_aca067bc996a91c8e100ea7215f" PRIMARY KEY (id);

--
-- Name: channel_message_fanout PK_b10be53936b09401bca53c608b9; Type: CONSTRAINT
--

ALTER TABLE ONLY public.channel_message_fanout
    ADD CONSTRAINT "PK_b10be53936b09401bca53c608b9" PRIMARY KEY ("messageId");

--
-- Name: lydia_refunds PK_b34838df669d3617d0166b213df; Type: CONSTRAINT
--

ALTER TABLE ONLY public.lydia_refunds
    ADD CONSTRAINT "PK_b34838df669d3617d0166b213df" PRIMARY KEY (id);

--
-- Name: booking_availability_exceptions PK_b4f1d460de03d1129708888df46; Type: CONSTRAINT
--

ALTER TABLE ONLY public.booking_availability_exceptions
    ADD CONSTRAINT "PK_b4f1d460de03d1129708888df46" PRIMARY KEY (id);

--
-- Name: forms PK_ba062fd30b06814a60756f233da; Type: CONSTRAINT
--

ALTER TABLE ONLY public.forms
    ADD CONSTRAINT "PK_ba062fd30b06814a60756f233da" PRIMARY KEY (id);

--
-- Name: legacy_cotisations PK_bad3041147114b4f9a0411d3123; Type: CONSTRAINT
--

ALTER TABLE ONLY public.legacy_cotisations
    ADD CONSTRAINT "PK_bad3041147114b4f9a0411d3123" PRIMARY KEY (id);

--
-- Name: poster_projects PK_bb542c688020143714020bc2e83; Type: CONSTRAINT
--

ALTER TABLE ONLY public.poster_projects
    ADD CONSTRAINT "PK_bb542c688020143714020bc2e83" PRIMARY KEY (id);

--
-- Name: channels PK_bc603823f3f741359c2339389f9; Type: CONSTRAINT
--

ALTER TABLE ONLY public.channels
    ADD CONSTRAINT "PK_bc603823f3f741359c2339389f9" PRIMARY KEY (id);

--
-- Name: bookings PK_bee6805982cc1e248e94ce94957; Type: CONSTRAINT
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT "PK_bee6805982cc1e248e94ce94957" PRIMARY KEY (id);

--
-- Name: channel_roles PK_bf32b6fa123e10407d27b75c4fa; Type: CONSTRAINT
--

ALTER TABLE ONLY public.channel_roles
    ADD CONSTRAINT "PK_bf32b6fa123e10407d27b75c4fa" PRIMARY KEY (id);

--
-- Name: association_documents PK_c2f98ef23a47f118bda9016ce6e; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_documents
    ADD CONSTRAINT "PK_c2f98ef23a47f118bda9016ce6e" PRIMARY KEY (id);

--
-- Name: user_repost_settings PK_c5d6bb3bf8b08f741b5b619fac2; Type: CONSTRAINT
--

ALTER TABLE ONLY public.user_repost_settings
    ADD CONSTRAINT "PK_c5d6bb3bf8b08f741b5b619fac2" PRIMARY KEY ("userId");

--
-- Name: user_moderation PK_cb777ec51aeed8b7e549565f1de; Type: CONSTRAINT
--

ALTER TABLE ONLY public.user_moderation
    ADD CONSTRAINT "PK_cb777ec51aeed8b7e549565f1de" PRIMARY KEY (id);

--
-- Name: user_follows PK_da8e8793113adf3015952880966; Type: CONSTRAINT
--

ALTER TABLE ONLY public.user_follows
    ADD CONSTRAINT "PK_da8e8793113adf3015952880966" PRIMARY KEY (id);

--
-- Name: proposals PK_db524c8db8e126a38a2f16d8cac; Type: CONSTRAINT
--

ALTER TABLE ONLY public.proposals
    ADD CONSTRAINT "PK_db524c8db8e126a38a2f16d8cac" PRIMARY KEY (id);

--
-- Name: spaces PK_dbe542974aca57afcb60709d4c8; Type: CONSTRAINT
--

ALTER TABLE ONLY public.spaces
    ADD CONSTRAINT "PK_dbe542974aca57afcb60709d4c8" PRIMARY KEY (id);

--
-- Name: user_tags PK_deef7519b4b9995a9ecc3f7e611; Type: CONSTRAINT
--

ALTER TABLE ONLY public.user_tags
    ADD CONSTRAINT "PK_deef7519b4b9995a9ecc3f7e611" PRIMARY KEY (id);

--
-- Name: post_told PK_e08829e22724e9215773207ca0d; Type: CONSTRAINT
--

ALTER TABLE ONLY public.post_told
    ADD CONSTRAINT "PK_e08829e22724e9215773207ca0d" PRIMARY KEY ("postId", "recipientId");

--
-- Name: minesweeper_bans PK_e8e89bac48e7814bb08bef2176d; Type: CONSTRAINT
--

ALTER TABLE ONLY public.minesweeper_bans
    ADD CONSTRAINT "PK_e8e89bac48e7814bb08bef2176d" PRIMARY KEY ("userId");

--
-- Name: form_anonymous_tail_released PK_f652a0c0472ed729e1dbb5a87a5; Type: CONSTRAINT
--

ALTER TABLE ONLY public.form_anonymous_tail_released
    ADD CONSTRAINT "PK_f652a0c0472ed729e1dbb5a87a5" PRIMARY KEY ("formId");

--
-- Name: form_files PK_feb58c4f0931ad19267f48f8bdd; Type: CONSTRAINT
--

ALTER TABLE ONLY public.form_files
    ADD CONSTRAINT "PK_feb58c4f0931ad19267f48f8bdd" PRIMARY KEY (id);

--
-- Name: minesweeper_scores REL_4a5c921b75fb3874e7c818a76c; Type: CONSTRAINT
--

ALTER TABLE ONLY public.minesweeper_scores
    ADD CONSTRAINT "REL_4a5c921b75fb3874e7c818a76c" UNIQUE ("challengeId");

--
-- Name: association_follows UQ_07692e0499dbda4a3e32f0bc8a8; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_follows
    ADD CONSTRAINT "UQ_07692e0499dbda4a3e32f0bc8a8" UNIQUE ("followerUserId", "associationId");

--
-- Name: document_reviewer_grants UQ_17d42e80098df1b42a46db5d5f7; Type: CONSTRAINT
--

ALTER TABLE ONLY public.document_reviewer_grants
    ADD CONSTRAINT "UQ_17d42e80098df1b42a46db5d5f7" UNIQUE ("userId");

--
-- Name: workspace_invites UQ_52c6f7f77e04ee30c5ff3f0012f; Type: CONSTRAINT
--

ALTER TABLE ONLY public.workspace_invites
    ADD CONSTRAINT "UQ_52c6f7f77e04ee30c5ff3f0012f" UNIQUE (token);

--
-- Name: association_members UQ_5c0f04f31d3279107370b3378e4; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_members
    ADD CONSTRAINT "UQ_5c0f04f31d3279107370b3378e4" UNIQUE ("associationId", "userId");

--
-- Name: user_follows UQ_7452a4553a608d81e9acdf89b14; Type: CONSTRAINT
--

ALTER TABLE ONLY public.user_follows
    ADD CONSTRAINT "UQ_7452a4553a608d81e9acdf89b14" UNIQUE ("followerUserId", "followedUserId");

--
-- Name: agenda_subscriptions UQ_agenda_subscriptions_selection; Type: CONSTRAINT
--

ALTER TABLE ONLY public.agenda_subscriptions
    ADD CONSTRAINT "UQ_agenda_subscriptions_selection" UNIQUE ("userId", "selectionKey");

--
-- Name: channel_workspaces UQ_c5ca0e59349fbad8b8c0f6b7bf2; Type: CONSTRAINT
--

ALTER TABLE ONLY public.channel_workspaces
    ADD CONSTRAINT "UQ_c5ca0e59349fbad8b8c0f6b7bf2" UNIQUE (slug);

--
-- Name: spaces UQ_cd24cb5593e528bc7c09c57aae8; Type: CONSTRAINT
--

ALTER TABLE ONLY public.spaces
    ADD CONSTRAINT "UQ_cd24cb5593e528bc7c09c57aae8" UNIQUE (formation, campus);

--
-- Name: associations UQ_e078b35aa307d7b052c8cfe3282; Type: CONSTRAINT
--

ALTER TABLE ONLY public.associations
    ADD CONSTRAINT "UQ_e078b35aa307d7b052c8cfe3282" UNIQUE (slug);

--
-- Name: user_tags UQ_ea0f4720a5045dd2edea9b5d588; Type: CONSTRAINT
--

ALTER TABLE ONLY public.user_tags
    ADD CONSTRAINT "UQ_ea0f4720a5045dd2edea9b5d588" UNIQUE ("userId", "tagName");

--
-- Name: opening_reminders UQ_opening_reminders_target_user; Type: CONSTRAINT
--

ALTER TABLE ONLY public.opening_reminders
    ADD CONSTRAINT "UQ_opening_reminders_target_user" UNIQUE (kind, "targetId", "userId");

--
-- Name: admin_queue_seen admin_queue_seen_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.admin_queue_seen
    ADD CONSTRAINT admin_queue_seen_pkey PRIMARY KEY ("userId", queue, "itemId");

--
-- Name: alumni_duplicate_announcements alumni_duplicate_announcements_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.alumni_duplicate_announcements
    ADD CONSTRAINT alumni_duplicate_announcements_pkey PRIMARY KEY ("duplicateUuid");

--
-- Name: association_categories association_categories_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_categories
    ADD CONSTRAINT association_categories_pkey PRIMARY KEY (id);

--
-- Name: association_categories association_categories_slug_key; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_categories
    ADD CONSTRAINT association_categories_slug_key UNIQUE (slug);

--
-- Name: association_logo_url_rewrites association_logo_url_rewrites_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_logo_url_rewrites
    ADD CONSTRAINT association_logo_url_rewrites_pkey PRIMARY KEY (id);

--
-- Name: association_push_mutes association_push_mutes_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.association_push_mutes
    ADD CONSTRAINT association_push_mutes_pkey PRIMARY KEY ("userId", "associationId");

--
-- Name: bookings bookings_live_no_overlap; Type: CONSTRAINT
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_live_no_overlap EXCLUDE USING gist ("resourceId" WITH =, tstzrange("startsAt", "endsAt", '[)'::text) WITH &&) WHERE (("cancelledAt" IS NULL));

--
-- Name: calendar_month_projects calendar_month_projects_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.calendar_month_projects
    ADD CONSTRAINT calendar_month_projects_pkey PRIMARY KEY (id);

--
-- Name: calendar_month_projects calendar_month_projects_space_month; Type: CONSTRAINT
--

ALTER TABLE ONLY public.calendar_month_projects
    ADD CONSTRAINT calendar_month_projects_space_month UNIQUE ("spaceId", month);

--
-- Name: calendar_month_publications calendar_month_publications_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.calendar_month_publications
    ADD CONSTRAINT calendar_month_publications_pkey PRIMARY KEY ("projectId");

--
-- Name: campus_trend_weeks campus_trend_weeks_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.campus_trend_weeks
    ADD CONSTRAINT campus_trend_weeks_pkey PRIMARY KEY ("userId", week);

--
-- Name: channel_message_client_tombstones channel_message_client_tombstones_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.channel_message_client_tombstones
    ADD CONSTRAINT channel_message_client_tombstones_pkey PRIMARY KEY ("authorId", "channelId", "clientMessageId");

--
-- Name: channel_unread_mentions channel_unread_mentions_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.channel_unread_mentions
    ADD CONSTRAINT channel_unread_mentions_pkey PRIMARY KEY ("messageId", "userId");

--
-- Name: comment_client_ids comment_client_ids_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.comment_client_ids
    ADD CONSTRAINT comment_client_ids_pkey PRIMARY KEY (id);

--
-- Name: deleted_post_ids deleted_post_ids_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.deleted_post_ids
    ADD CONSTRAINT deleted_post_ids_pkey PRIMARY KEY (id);

--
-- Name: dependency_journal dependency_journal_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dependency_journal
    ADD CONSTRAINT dependency_journal_pkey PRIMARY KEY (id);

--
-- Name: engagement_push_days engagement_push_days_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.engagement_push_days
    ADD CONSTRAINT engagement_push_days_pkey PRIMARY KEY ("userId", day);

--
-- Name: follow_suggestion_dismissals follow_suggestion_dismissals_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.follow_suggestion_dismissals
    ADD CONSTRAINT follow_suggestion_dismissals_pkey PRIMARY KEY ("userId", "targetKind", "targetId");

--
-- Name: form_drafts form_drafts_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.form_drafts
    ADD CONSTRAINT form_drafts_pkey PRIMARY KEY ("formId");

--
-- Name: live_broadcast_withdrawals live_broadcast_withdrawals_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.live_broadcast_withdrawals
    ADD CONSTRAINT live_broadcast_withdrawals_pkey PRIMARY KEY ("userId");

--
-- Name: live_chat_reported_lines live_chat_reported_lines_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.live_chat_reported_lines
    ADD CONSTRAINT live_chat_reported_lines_pkey PRIMARY KEY ("reportId");

--
-- Name: live_cuts live_cuts_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.live_cuts
    ADD CONSTRAINT live_cuts_pkey PRIMARY KEY ("liveId");

--
-- Name: live_reaction_bursts live_reaction_bursts_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.live_reaction_bursts
    ADD CONSTRAINT live_reaction_bursts_pkey PRIMARY KEY ("liveId", seq);

--
-- Name: live_removed_viewers live_removed_viewers_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.live_removed_viewers
    ADD CONSTRAINT live_removed_viewers_pkey PRIMARY KEY ("liveId", "viewerId");

--
-- Name: live_replay_cap_evictions live_replay_cap_evictions_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.live_replay_cap_evictions
    ADD CONSTRAINT live_replay_cap_evictions_pkey PRIMARY KEY (id);

--
-- Name: live_rules_acceptances live_rules_acceptances_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.live_rules_acceptances
    ADD CONSTRAINT live_rules_acceptances_pkey PRIMARY KEY ("userId");

--
-- Name: live_segments live_segments_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.live_segments
    ADD CONSTRAINT live_segments_pkey PRIMARY KEY ("liveId", index);

--
-- Name: lydia_account_bridges lydia_account_bridges_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.lydia_account_bridges
    ADD CONSTRAINT lydia_account_bridges_pkey PRIMARY KEY ("associationId");

--
-- Name: lydia_cashiers lydia_cashiers_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.lydia_cashiers
    ADD CONSTRAINT lydia_cashiers_pkey PRIMARY KEY (id);

--
-- Name: lydia_enrolled_businesses lydia_enrolled_businesses_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.lydia_enrolled_businesses
    ADD CONSTRAINT lydia_enrolled_businesses_pkey PRIMARY KEY ("vendorToken");

--
-- Name: moderation_journal moderation_journal_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.moderation_journal
    ADD CONSTRAINT moderation_journal_pkey PRIMARY KEY (id);

--
-- Name: payment_delegation_acceptances payment_delegation_acceptances_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.payment_delegation_acceptances
    ADD CONSTRAINT payment_delegation_acceptances_pkey PRIMARY KEY (id);

--
-- Name: post_engagement_notices post_engagement_notices_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.post_engagement_notices
    ADD CONSTRAINT post_engagement_notices_pkey PRIMARY KEY ("postId", "recipientId");

--
-- Name: post_space_pins post_space_pins_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.post_space_pins
    ADD CONSTRAINT post_space_pins_pkey PRIMARY KEY (post_id, space_id);

--
-- Name: queued_edit_ids queued_edit_ids_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.queued_edit_ids
    ADD CONSTRAINT queued_edit_ids_pkey PRIMARY KEY (id);

--
-- Name: read_grant_journal read_grant_journal_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.read_grant_journal
    ADD CONSTRAINT read_grant_journal_pkey PRIMARY KEY (id);

--
-- Name: read_grant_readers read_grant_readers_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.read_grant_readers
    ADD CONSTRAINT read_grant_readers_pkey PRIMARY KEY (user_id);

--
-- Name: read_grants read_grants_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.read_grants
    ADD CONSTRAINT read_grants_pkey PRIMARY KEY (id);

--
-- Name: usage_figures usage_figures_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.usage_figures
    ADD CONSTRAINT usage_figures_pkey PRIMARY KEY (period, start, metric, dimension);

--
-- Name: user_activity_settings user_activity_settings_pkey; Type: CONSTRAINT
--

ALTER TABLE ONLY public.user_activity_settings
    ADD CONSTRAINT user_activity_settings_pkey PRIMARY KEY ("userId");

--
-- Name: IDX_0bd9af4df903d0e764bd829be1; Type: INDEX
--

CREATE INDEX "IDX_0bd9af4df903d0e764bd829be1" ON public.partnership_cards USING btree ("associationId");

--
-- Name: IDX_0f68f49c3a6d3edd423e3d1649; Type: INDEX
--

CREATE INDEX "IDX_0f68f49c3a6d3edd423e3d1649" ON public.association_role_history USING btree (association_id);

--
-- Name: IDX_15fbf04707ec6ecaad8667fbc2; Type: INDEX
--

CREATE INDEX "IDX_15fbf04707ec6ecaad8667fbc2" ON public.workspace_invites USING btree ("workspaceId");

--
-- Name: IDX_17d42e80098df1b42a46db5d5f; Type: INDEX
--

CREATE INDEX "IDX_17d42e80098df1b42a46db5d5f" ON public.document_reviewer_grants USING btree ("userId");

--
-- Name: IDX_1ab9c2a1f3ce0444387dd71ff8; Type: INDEX
--

CREATE INDEX "IDX_1ab9c2a1f3ce0444387dd71ff8" ON public.user_tags USING btree ("userId");

--
-- Name: IDX_1cca2b3c509f5ec2b0176f198f; Type: INDEX
--

CREATE INDEX "IDX_1cca2b3c509f5ec2b0176f198f" ON public.association_calendar_events USING btree ("linkedFormId");

--
-- Name: IDX_1e007325762d086358bd43b3ce; Type: INDEX
--

CREATE INDEX "IDX_1e007325762d086358bd43b3ce" ON public.association_follows USING btree ("associationId");

--
-- Name: IDX_233c1fdba4259bd68a4d2a6132; Type: INDEX
--

CREATE INDEX "IDX_233c1fdba4259bd68a4d2a6132" ON public.association_calendar_events USING btree (status);

--
-- Name: IDX_337be192ce1f33a3768f31ec3d; Type: INDEX
--

CREATE INDEX "IDX_337be192ce1f33a3768f31ec3d" ON public.posts USING btree ("associationId");

--
-- Name: IDX_3c3b28fd3e25dee1559bb8dd2c; Type: INDEX
--

CREATE INDEX "IDX_3c3b28fd3e25dee1559bb8dd2c" ON public.submissions USING btree ("formId", "userId");

--
-- Name: IDX_3d76c24eff9881b6f0ecd49f74; Type: INDEX
--

CREATE INDEX "IDX_3d76c24eff9881b6f0ecd49f74" ON public.channel_messages USING btree ("channelId");

--
-- Name: IDX_40189675ab265373734104b7e1; Type: INDEX
--

CREATE INDEX "IDX_40189675ab265373734104b7e1" ON public.purchase_records USING btree ("userId");

--
-- Name: IDX_40c1efed5b6136f5ceef71fd64; Type: INDEX
--

CREATE INDEX "IDX_40c1efed5b6136f5ceef71fd64" ON public.association_members USING btree ("userId");

--
-- Name: IDX_444c5bb044a94131dacd64dcb4; Type: INDEX
--

CREATE INDEX "IDX_444c5bb044a94131dacd64dcb4" ON public.submissions USING btree ("formId");

--
-- Name: IDX_46bc204f43827b6f25e0133dbf; Type: INDEX
--

CREATE INDEX "IDX_46bc204f43827b6f25e0133dbf" ON public.posts USING btree ("createdAt");

--
-- Name: IDX_471f456ccb84dc6ea81dae26ce; Type: INDEX
--

CREATE INDEX "IDX_471f456ccb84dc6ea81dae26ce" ON public.association_calendar_events USING btree ("associationId");

--
-- Name: IDX_4a5c921b75fb3874e7c818a76c; Type: INDEX
--

CREATE UNIQUE INDEX "IDX_4a5c921b75fb3874e7c818a76c" ON public.minesweeper_scores USING btree ("challengeId");

--
-- Name: IDX_5076ecab1dd4a56caaaa15ab20; Type: INDEX
--

CREATE INDEX "IDX_5076ecab1dd4a56caaaa15ab20" ON public.association_calendar_event_co_owners USING btree (event_id);

--
-- Name: IDX_52c6f7f77e04ee30c5ff3f0012; Type: INDEX
--

CREATE INDEX "IDX_52c6f7f77e04ee30c5ff3f0012" ON public.workspace_invites USING btree (token);

--
-- Name: IDX_55f696c95f381523ada1e99b9f; Type: INDEX
--

CREATE UNIQUE INDEX "IDX_55f696c95f381523ada1e99b9f" ON public.channel_members USING btree ("workspaceId", "userId");

--
-- Name: IDX_5eb7fdbe49ba47242b49cd184b; Type: INDEX
--

CREATE INDEX "IDX_5eb7fdbe49ba47242b49cd184b" ON public.form_reminders USING btree ("userId");

--
-- Name: IDX_601bdc0f86ae13795fc03fa160; Type: INDEX
--

CREATE INDEX "IDX_601bdc0f86ae13795fc03fa160" ON public.posts USING btree ("linkedCalendarEventId");

--
-- Name: IDX_7502ca526b02d99e507de587b7; Type: INDEX
--

CREATE UNIQUE INDEX "IDX_7502ca526b02d99e507de587b7" ON public.channel_roles USING btree ("workspaceId", name);

--
-- Name: IDX_79782456f7ad0ce730435a950a; Type: INDEX
--

CREATE INDEX "IDX_79782456f7ad0ce730435a950a" ON public.content_reports USING btree ("contentId");

--
-- Name: IDX_7ab9dc2ee4cb5ea61935dec86e; Type: INDEX
--

CREATE INDEX "IDX_7ab9dc2ee4cb5ea61935dec86e" ON public.legacy_cotisations USING btree ("matchKey");

--
-- Name: IDX_7ccab35ec1f228bcf68df85304; Type: INDEX
--

CREATE INDEX "IDX_7ccab35ec1f228bcf68df85304" ON public.webhook_deliveries USING btree ("productId");

--
-- Name: IDX_7d869fca05264be285d85822df; Type: INDEX
--

CREATE INDEX "IDX_7d869fca05264be285d85822df" ON public.forms USING btree ("ownerId");

--
-- Name: IDX_81bb7df4cd2effcd6b045def5d; Type: INDEX
--

CREATE INDEX "IDX_81bb7df4cd2effcd6b045def5d" ON public.minesweeper_scores USING btree ("userId");

--
-- Name: IDX_83f799914b5eae598cc0e77629; Type: INDEX
--

CREATE INDEX "IDX_83f799914b5eae598cc0e77629" ON public.forms USING btree ("associationId");

--
-- Name: IDX_9629923011b205c2664bd80b18; Type: INDEX
--

CREATE INDEX "IDX_9629923011b205c2664bd80b18" ON public.user_follows USING btree ("followedUserId");

--
-- Name: IDX_9c74f71091cd8ef4f8c25dcdfa; Type: INDEX
--

CREATE INDEX "IDX_9c74f71091cd8ef4f8c25dcdfa" ON public.poster_zones USING btree ("posterProjectId", "sortOrder");

--
-- Name: IDX_a412d73d411b62a6b5520a960c; Type: INDEX
--

CREATE INDEX "IDX_a412d73d411b62a6b5520a960c" ON public.form_reminders USING btree ("formId");

--
-- Name: IDX_a42e106f664367ddca4b68bc71; Type: INDEX
--

CREATE INDEX "IDX_a42e106f664367ddca4b68bc71" ON public.form_files USING btree ("submissionId");

--
-- Name: IDX_a72e9f52c4b6b3c9ef2ea1d97e; Type: INDEX
--

CREATE INDEX "IDX_a72e9f52c4b6b3c9ef2ea1d97e" ON public.associations USING btree ("createdBy");

--
-- Name: IDX_aa3398f5d90dc21a9e532b7190; Type: INDEX
--

CREATE INDEX "IDX_aa3398f5d90dc21a9e532b7190" ON public.form_item_images USING btree ("formId");

--
-- Name: IDX_ab1b4da94e42c45d5a0bf021fd; Type: INDEX
--

CREATE INDEX "IDX_ab1b4da94e42c45d5a0bf021fd" ON public.association_documents USING btree ("associationId");

--
-- Name: IDX_account_bells_target; Type: INDEX
--

CREATE INDEX "IDX_account_bells_target" ON public.account_bells USING btree ("targetKind", "targetId", "userId");

--
-- Name: IDX_admin_queue_seen_item; Type: INDEX
--

CREATE INDEX "IDX_admin_queue_seen_item" ON public.admin_queue_seen USING btree (queue, "itemId");

--
-- Name: IDX_ae6cc70d5d0eadab325b36406a; Type: INDEX
--

CREATE UNIQUE INDEX "IDX_ae6cc70d5d0eadab325b36406a" ON public.form_reminders USING btree ("formId", "userId");

--
-- Name: IDX_agenda_subscriptions_association; Type: INDEX
--

CREATE INDEX "IDX_agenda_subscriptions_association" ON public.agenda_subscriptions USING btree ("associationId");

--
-- Name: IDX_b239de953f9355eff69fc6ab6b; Type: INDEX
--

CREATE INDEX "IDX_b239de953f9355eff69fc6ab6b" ON public.user_follows USING btree ("followerUserId");

--
-- Name: IDX_b2d1abb7b5b91a9f544213aa33; Type: INDEX
--

CREATE INDEX "IDX_b2d1abb7b5b91a9f544213aa33" ON public.association_documents USING btree (visibility);

--
-- Name: IDX_b4be7880c2fe68a192166db5e5; Type: INDEX
--

CREATE INDEX "IDX_b4be7880c2fe68a192166db5e5" ON public.minesweeper_challenges USING btree ("userId");

--
-- Name: IDX_b984a394b98037a64b5e56f3f8; Type: INDEX
--

CREATE INDEX "IDX_b984a394b98037a64b5e56f3f8" ON public.minesweeper_scores USING btree ("durationMs");

--
-- Name: IDX_c13822a1a0d15996f93f3f9bcd; Type: INDEX
--

CREATE INDEX "IDX_c13822a1a0d15996f93f3f9bcd" ON public.webhook_deliveries USING btree ("nextAttemptAt");

--
-- Name: IDX_c255b2094fbd74522d75a3d4c5; Type: INDEX
--

CREATE INDEX "IDX_c255b2094fbd74522d75a3d4c5" ON public.associations USING btree ("paymentParentAssociationId");

--
-- Name: IDX_c32a6c2761e59ac62f6c032482; Type: INDEX
--

CREATE INDEX "IDX_c32a6c2761e59ac62f6c032482" ON public.post_notifications USING btree ("recipientId");

--
-- Name: IDX_c5a322ad12a7bf95460c958e80; Type: INDEX
--

CREATE INDEX "IDX_c5a322ad12a7bf95460c958e80" ON public.posts USING btree ("authorId");

--
-- Name: IDX_c8cb3d83ea51c98ff0851907ee; Type: INDEX
--

CREATE INDEX "IDX_c8cb3d83ea51c98ff0851907ee" ON public.association_products USING btree ("associationId");

--
-- Name: IDX_cc06a14ba016ef94672e9b6ab6; Type: INDEX
--

CREATE INDEX "IDX_cc06a14ba016ef94672e9b6ab6" ON public.poster_projects USING btree ("createdBy");

--
-- Name: IDX_cc87cc9648b0f5a1734989205b; Type: INDEX
--

CREATE UNIQUE INDEX "IDX_cc87cc9648b0f5a1734989205b" ON public.channels USING btree ("workspaceId", name);

--
-- Name: IDX_ceb67d2818b1707cd204159260; Type: INDEX
--

CREATE INDEX "IDX_ceb67d2818b1707cd204159260" ON public.form_files USING btree ("formId");

--
-- Name: IDX_channel_members_user; Type: INDEX
--

CREATE INDEX "IDX_channel_members_user" ON public.channel_members USING btree ("userId");

--
-- Name: IDX_channel_messages_channel_created; Type: INDEX
--

CREATE INDEX "IDX_channel_messages_channel_created" ON public.channel_messages USING btree ("channelId", "createdAt");

--
-- Name: IDX_channel_messages_retention; Type: INDEX
--

CREATE INDEX "IDX_channel_messages_retention" ON public.channel_messages USING btree ("createdAt") WHERE (pinned = false);

--
-- Name: IDX_channel_messages_sender_session; Type: INDEX
--

CREATE INDEX "IDX_channel_messages_sender_session" ON public.channel_messages USING btree ("senderSessionId") WHERE ("senderSessionId" IS NOT NULL);

--
-- Name: IDX_channel_unread_mentions_channel; Type: INDEX
--

CREATE INDEX "IDX_channel_unread_mentions_channel" ON public.channel_unread_mentions USING btree ("channelId");

--
-- Name: IDX_channel_unread_mentions_user_channel_created; Type: INDEX
--

CREATE INDEX "IDX_channel_unread_mentions_user_channel_created" ON public.channel_unread_mentions USING btree ("userId", "channelId", "createdAt");

--
-- Name: IDX_d04c3a2b767d88618c44950542; Type: INDEX
--

CREATE INDEX "IDX_d04c3a2b767d88618c44950542" ON public.association_calendar_event_co_owners USING btree (association_id);

--
-- Name: IDX_d687e5407cb85be0c24463f86e; Type: INDEX
--

CREATE INDEX "IDX_d687e5407cb85be0c24463f86e" ON public.content_reports USING btree ("reporterId");

--
-- Name: IDX_e078b35aa307d7b052c8cfe328; Type: INDEX
--

CREATE INDEX "IDX_e078b35aa307d7b052c8cfe328" ON public.associations USING btree (slug);

--
-- Name: IDX_e48e6f585046ad5b293d012e0a; Type: INDEX
--

CREATE INDEX "IDX_e48e6f585046ad5b293d012e0a" ON public.form_item_images USING btree ("createdAt");

--
-- Name: IDX_ea64a0c760cc6d45109cd8c0a8; Type: INDEX
--

CREATE INDEX "IDX_ea64a0c760cc6d45109cd8c0a8" ON public.association_follows USING btree ("followerUserId");

--
-- Name: IDX_ea9b0d56a5263c892d14c441da; Type: INDEX
--

CREATE INDEX "IDX_ea9b0d56a5263c892d14c441da" ON public.poster_entries USING btree ("zoneId");

--
-- Name: IDX_eae888413ab8fc63cc48759d46; Type: INDEX
--

CREATE INDEX "IDX_eae888413ab8fc63cc48759d46" ON public.submissions USING btree ("userId");

--
-- Name: IDX_eb132017c9e444e3b3e9a6b394; Type: INDEX
--

CREATE INDEX "IDX_eb132017c9e444e3b3e9a6b394" ON public.association_members USING btree ("associationId");

--
-- Name: IDX_fa76723a889a031937d2438030; Type: INDEX
--

CREATE INDEX "IDX_fa76723a889a031937d2438030" ON public.association_role_history USING btree (user_id);

--
-- Name: IDX_fadd47b92b7288a78fad688031; Type: INDEX
--

CREATE UNIQUE INDEX "IDX_fadd47b92b7288a78fad688031" ON public.user_moderation USING btree ("userId");

--
-- Name: IDX_fc7a3e79d0f55107cd456edbc8; Type: INDEX
--

CREATE INDEX "IDX_fc7a3e79d0f55107cd456edbc8" ON public.partnership_codes USING btree ("cardId");

--
-- Name: IDX_follow_suggestion_dismissals_target; Type: INDEX
--

CREATE INDEX "IDX_follow_suggestion_dismissals_target" ON public.follow_suggestion_dismissals USING btree ("targetKind", "targetId");

--
-- Name: IDX_member_repost_notices_recipient; Type: INDEX
--

CREATE INDEX "IDX_member_repost_notices_recipient" ON public.member_repost_notices USING btree ("recipientId");

--
-- Name: IDX_member_reposts_reposter; Type: INDEX
--

CREATE INDEX "IDX_member_reposts_reposter" ON public.member_reposts USING btree ("reposterId");

--
-- Name: IDX_moderation_journal_actor; Type: INDEX
--

CREATE INDEX "IDX_moderation_journal_actor" ON public.moderation_journal USING btree ("actorId");

--
-- Name: IDX_moderation_journal_created; Type: INDEX
--

CREATE INDEX "IDX_moderation_journal_created" ON public.moderation_journal USING btree ("createdAt" DESC, id DESC);

--
-- Name: IDX_moderation_journal_place_author; Type: INDEX
--

CREATE INDEX "IDX_moderation_journal_place_author" ON public.moderation_journal USING btree ("placeAuthorId");

--
-- Name: IDX_opening_reminders_due; Type: INDEX
--

CREATE INDEX "IDX_opening_reminders_due" ON public.opening_reminders USING btree ("opensAt") WHERE (NOT "notifiedOnOpen");

--
-- Name: IDX_opening_reminders_user; Type: INDEX
--

CREATE INDEX "IDX_opening_reminders_user" ON public.opening_reminders USING btree ("userId");

--
-- Name: IDX_payment_delegation_acceptances_child; Type: INDEX
--

CREATE INDEX "IDX_payment_delegation_acceptances_child" ON public.payment_delegation_acceptances USING btree ("childAssociationId", "acceptedAt");

--
-- Name: IDX_post_engagement_notices_recipient; Type: INDEX
--

CREATE INDEX "IDX_post_engagement_notices_recipient" ON public.post_engagement_notices USING btree ("recipientId");

--
-- Name: IDX_post_notifications_recipient_created; Type: INDEX
--

CREATE INDEX "IDX_post_notifications_recipient_created" ON public.post_notifications USING btree ("recipientId", "createdAt");

--
-- Name: IDX_post_republications_association; Type: INDEX
--

CREATE INDEX "IDX_post_republications_association" ON public.post_republications USING btree ("associationId");

--
-- Name: IDX_post_space_pins_space; Type: INDEX
--

CREATE INDEX "IDX_post_space_pins_space" ON public.post_space_pins USING btree (space_id, pinned_at DESC, post_id);

--
-- Name: IDX_post_told_recipient; Type: INDEX
--

CREATE INDEX "IDX_post_told_recipient" ON public.post_told USING btree ("recipientId");

--
-- Name: IDX_profile_birthdays_month_day; Type: INDEX
--

CREATE INDEX "IDX_profile_birthdays_month_day" ON public.profile_birthdays USING btree (month, day);

--
-- Name: IDX_proposals_target_pending; Type: INDEX
--

CREATE INDEX "IDX_proposals_target_pending" ON public.proposals USING btree ("toAssociationId") WHERE ((status)::text = 'pending'::text);

--
-- Name: IDX_proposals_user_target_pending; Type: INDEX
--

CREATE INDEX "IDX_proposals_user_target_pending" ON public.proposals USING btree ("toUserId") WHERE ((status)::text = 'pending'::text);

--
-- Name: IDX_user_follow_notices_followed; Type: INDEX
--

CREATE INDEX "IDX_user_follow_notices_followed" ON public.user_follow_notices USING btree ("followedUserId");

--
-- Name: IDX_user_follows_pending_followed; Type: INDEX
--

CREATE INDEX "IDX_user_follows_pending_followed" ON public.user_follows USING btree ("followedUserId") WHERE ((status)::text = 'pending'::text);

--
-- Name: UQ_association_audiences_rule; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_association_audiences_rule" ON public.association_audiences USING btree ("associationId", COALESCE(formation, ''::character varying), COALESCE(campus, ''::character varying));

--
-- Name: UQ_calendar_event_co_owner; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_calendar_event_co_owner" ON public.association_calendar_event_co_owners USING btree (event_id, association_id);

--
-- Name: UQ_channel_messages_author_client_id; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_channel_messages_author_client_id" ON public.channel_messages USING btree ("authorId", "channelId", "clientMessageId") WHERE ("clientMessageId" IS NOT NULL);

--
-- Name: UQ_channel_messages_session_index; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_channel_messages_session_index" ON public.channel_messages USING btree ("senderSessionId", "messageIndex") WHERE ("senderSessionId" IS NOT NULL);

--
-- Name: UQ_moderation_journal_read; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_moderation_journal_read" ON public.moderation_journal USING btree ("actorId", "targetKind", "targetId") WHERE ((act)::text = 'moderation_read'::text);

--
-- Name: UQ_post_engagement_notices_trend_day; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_post_engagement_notices_trend_day" ON public.post_engagement_notices USING btree ("recipientId", "trendDay") WHERE ("trendDay" IS NOT NULL);

--
-- Name: UQ_post_notifications_erasure; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_post_notifications_erasure" ON public.post_notifications USING btree (((meta ->> 'erasureId'::text))) WHERE (((type)::text = 'moderation_notice'::text) AND ((meta ->> 'erasureId'::text) IS NOT NULL));

--
-- Name: UQ_posts_live; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_posts_live" ON public.posts USING btree ("liveId") WHERE ("liveId" IS NOT NULL);

--
-- Name: UQ_proposals_subject_from_user_target; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_proposals_subject_from_user_target" ON public.proposals USING btree (kind, "subjectId", "fromAssociationId") WHERE (((status)::text <> 'withdrawn'::text) AND ("toUserId" IS NOT NULL));

--
-- Name: UQ_proposals_subject_target; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_proposals_subject_target" ON public.proposals USING btree (kind, "subjectId", "toAssociationId") WHERE ((status)::text <> 'withdrawn'::text);

--
-- Name: booking_availability_exceptions_resource_idx; Type: INDEX
--

CREATE INDEX booking_availability_exceptions_resource_idx ON public.booking_availability_exceptions USING btree ("resourceId");

--
-- Name: booking_availability_rules_resource_idx; Type: INDEX
--

CREATE INDEX booking_availability_rules_resource_idx ON public.booking_availability_rules USING btree ("resourceId");

--
-- Name: booking_blocks_resource_idx; Type: INDEX
--

CREATE INDEX booking_blocks_resource_idx ON public.booking_blocks USING btree ("resourceId", "startsAt");

--
-- Name: booking_files_booking_idx; Type: INDEX
--

CREATE INDEX booking_files_booking_idx ON public.booking_files USING btree ("bookingId");

--
-- Name: booking_files_live_idx; Type: INDEX
--

CREATE INDEX booking_files_live_idx ON public.booking_files USING btree ("createdAt") WHERE ("purgedAt" IS NULL);

--
-- Name: booking_files_space_idx; Type: INDEX
--

CREATE INDEX booking_files_space_idx ON public.booking_files USING btree ("spaceId");

--
-- Name: booking_participants_booking_user_uq; Type: INDEX
--

CREATE UNIQUE INDEX booking_participants_booking_user_uq ON public.booking_participants USING btree ("bookingId", "userId") WHERE (("userId")::text <> '[deleted]'::text);

--
-- Name: booking_participants_reminder_due_idx; Type: INDEX
--

CREATE INDEX booking_participants_reminder_due_idx ON public.booking_participants USING btree ("bookingId") WHERE (("reminderSentAt" IS NULL) AND ("reminderMinutes" IS NOT NULL) AND ("withdrawnAt" IS NULL));

--
-- Name: booking_participants_user_idx; Type: INDEX
--

CREATE INDEX booking_participants_user_idx ON public.booking_participants USING btree ("userId");

--
-- Name: booking_resources_linked_user_idx; Type: INDEX
--

CREATE INDEX booking_resources_linked_user_idx ON public.booking_resources USING btree ("linkedUserId");

--
-- Name: booking_resources_space_idx; Type: INDEX
--

CREATE INDEX booking_resources_space_idx ON public.booking_resources USING btree ("spaceId");

--
-- Name: booking_spaces_association_idx; Type: INDEX
--

CREATE INDEX booking_spaces_association_idx ON public.booking_spaces USING btree ("associationId");

--
-- Name: booking_spaces_owner_idx; Type: INDEX
--

CREATE INDEX booking_spaces_owner_idx ON public.booking_spaces USING btree ("ownerId");

--
-- Name: bookings_ends_idx; Type: INDEX
--

CREATE INDEX bookings_ends_idx ON public.bookings USING btree ("endsAt");

--
-- Name: bookings_holder_idx; Type: INDEX
--

CREATE INDEX bookings_holder_idx ON public.bookings USING btree ("holderId", "startsAt");

--
-- Name: bookings_reminder_due_idx; Type: INDEX
--

CREATE INDEX bookings_reminder_due_idx ON public.bookings USING btree ("startsAt") WHERE (("reminderSentAt" IS NULL) AND ("reminderMinutes" IS NOT NULL) AND ("cancelledAt" IS NULL));

--
-- Name: bookings_resource_starts_idx; Type: INDEX
--

CREATE INDEX bookings_resource_starts_idx ON public.bookings USING btree ("resourceId", "startsAt");

--
-- Name: comment_client_ids_post_idx; Type: INDEX
--

CREATE INDEX comment_client_ids_post_idx ON public.comment_client_ids USING btree ("postId");

--
-- Name: comment_client_ids_user_idx; Type: INDEX
--

CREATE INDEX comment_client_ids_user_idx ON public.comment_client_ids USING btree ("userId");

--
-- Name: content_reports_reporter_content_uniq; Type: INDEX
--

CREATE UNIQUE INDEX content_reports_reporter_content_uniq ON public.content_reports USING btree ("reporterId", "contentId") WHERE (("reporterId")::text <> '[deleted]'::text);

--
-- Name: form_answers_held_form_idx; Type: INDEX
--

CREATE INDEX form_answers_held_form_idx ON public.form_answers_held USING btree ("formId");

--
-- Name: form_files_form_idx; Type: INDEX
--

CREATE INDEX form_files_form_idx ON public.form_files USING btree ("formId");

--
-- Name: form_files_live_idx; Type: INDEX
--

CREATE INDEX form_files_live_idx ON public.form_files USING btree ("createdAt") WHERE ("purgedAt" IS NULL);

--
-- Name: form_files_submission_idx; Type: INDEX
--

CREATE INDEX form_files_submission_idx ON public.form_files USING btree ("submissionId");

--
-- Name: form_item_images_created_idx; Type: INDEX
--

CREATE INDEX form_item_images_created_idx ON public.form_item_images USING btree ("createdAt");

--
-- Name: form_item_images_form_idx; Type: INDEX
--

CREATE INDEX form_item_images_form_idx ON public.form_item_images USING btree ("formId");

--
-- Name: forms_owner_client_create_id; Type: INDEX
--

CREATE UNIQUE INDEX forms_owner_client_create_id ON public.forms USING btree ("ownerId", "clientCreateId") WHERE ("clientCreateId" IS NOT NULL);

--
-- Name: idx_association_categories_slug; Type: INDEX
--

CREATE INDEX idx_association_categories_slug ON public.association_categories USING btree (slug);

--
-- Name: idx_association_documents_visibility; Type: INDEX
--

CREATE INDEX idx_association_documents_visibility ON public.association_documents USING btree (visibility);

--
-- Name: idx_association_role_history_assoc; Type: INDEX
--

CREATE INDEX idx_association_role_history_assoc ON public.association_role_history USING btree (association_id);

--
-- Name: idx_association_role_history_user; Type: INDEX
--

CREATE INDEX idx_association_role_history_user ON public.association_role_history USING btree (user_id);

--
-- Name: idx_associations_category; Type: INDEX
--

CREATE INDEX idx_associations_category ON public.associations USING btree ("categoryId");

--
-- Name: idx_associations_payment_parent; Type: INDEX
--

CREATE INDEX idx_associations_payment_parent ON public.associations USING btree ("paymentParentAssociationId");

--
-- Name: idx_associations_type; Type: INDEX
--

CREATE INDEX idx_associations_type ON public.associations USING btree (type);

--
-- Name: idx_dependency_journal_subject; Type: INDEX
--

CREATE INDEX idx_dependency_journal_subject ON public.dependency_journal USING btree (subject_id, at DESC);

--
-- Name: idx_document_reviewer_grants_user; Type: INDEX
--

CREATE INDEX idx_document_reviewer_grants_user ON public.document_reviewer_grants USING btree ("userId");

--
-- Name: idx_minesweeper_challenges_status; Type: INDEX
--

CREATE INDEX idx_minesweeper_challenges_status ON public.minesweeper_challenges USING btree (status);

--
-- Name: idx_minesweeper_challenges_user; Type: INDEX
--

CREATE INDEX idx_minesweeper_challenges_user ON public.minesweeper_challenges USING btree ("userId");

--
-- Name: idx_minesweeper_scores_duration; Type: INDEX
--

CREATE INDEX idx_minesweeper_scores_duration ON public.minesweeper_scores USING btree ("durationMs", "verifiedAt");

--
-- Name: idx_minesweeper_scores_user; Type: INDEX
--

CREATE INDEX idx_minesweeper_scores_user ON public.minesweeper_scores USING btree ("userId");

--
-- Name: idx_partnership_cards_association; Type: INDEX
--

CREATE INDEX idx_partnership_cards_association ON public.partnership_cards USING btree ("associationId");

--
-- Name: idx_partnership_codes_card; Type: INDEX
--

CREATE INDEX idx_partnership_codes_card ON public.partnership_codes USING btree ("cardId");

--
-- Name: idx_partnership_codes_card_claimant; Type: INDEX
--

CREATE UNIQUE INDEX idx_partnership_codes_card_claimant ON public.partnership_codes USING btree ("cardId", "claimedByUserId") WHERE ("claimedByUserId" IS NOT NULL);

--
-- Name: idx_partnership_codes_card_code; Type: INDEX
--

CREATE UNIQUE INDEX idx_partnership_codes_card_code ON public.partnership_codes USING btree ("cardId", code);

--
-- Name: idx_poster_entries_zone; Type: INDEX
--

CREATE INDEX idx_poster_entries_zone ON public.poster_entries USING btree ("zoneId");

--
-- Name: idx_poster_projects_creator; Type: INDEX
--

CREATE INDEX idx_poster_projects_creator ON public.poster_projects USING btree ("createdBy");

--
-- Name: idx_poster_projects_live_per_space; Type: INDEX
--

CREATE UNIQUE INDEX idx_poster_projects_live_per_space ON public.poster_projects USING btree ("spaceId") WHERE (publication IS NOT NULL);

--
-- Name: idx_poster_zones_project; Type: INDEX
--

CREATE INDEX idx_poster_zones_project ON public.poster_zones USING btree ("posterProjectId", "sortOrder");

--
-- Name: idx_posts_awaiting_announcement; Type: INDEX
--

CREATE INDEX idx_posts_awaiting_announcement ON public.posts USING btree ("createdAt") WHERE ("feedNotifiedAt" IS NULL);

--
-- Name: idx_posts_expiry; Type: INDEX
--

CREATE INDEX idx_posts_expiry ON public.posts USING btree ("expiresAt") WHERE ("expiresAt" IS NOT NULL);

--
-- Name: idx_posts_published_at; Type: INDEX
--

CREATE INDEX idx_posts_published_at ON public.posts USING btree ("publishedAt" DESC);

--
-- Name: idx_read_grant_journal_at; Type: INDEX
--

CREATE INDEX idx_read_grant_journal_at ON public.read_grant_journal USING btree (at DESC);

--
-- Name: idx_read_grants_user; Type: INDEX
--

CREATE INDEX idx_read_grants_user ON public.read_grants USING btree (user_id);

--
-- Name: idx_webhook_deliveries_next_attempt; Type: INDEX
--

CREATE INDEX idx_webhook_deliveries_next_attempt ON public.webhook_deliveries USING btree ("nextAttemptAt") WHERE ("nextAttemptAt" IS NOT NULL);

--
-- Name: idx_workspace_invites_token; Type: INDEX
--

CREATE UNIQUE INDEX idx_workspace_invites_token ON public.workspace_invites USING btree (token);

--
-- Name: idx_workspace_invites_workspace; Type: INDEX
--

CREATE INDEX idx_workspace_invites_workspace ON public.workspace_invites USING btree ("workspaceId");

--
-- Name: legacy_cotisations_pending_unique; Type: INDEX
--

CREATE UNIQUE INDEX legacy_cotisations_pending_unique ON public.legacy_cotisations USING btree ("matchKey", "associationId") WHERE ("claimedByUserId" IS NULL);

--
-- Name: live_chat_messages_author_idx; Type: INDEX
--

CREATE INDEX live_chat_messages_author_idx ON public.live_chat_messages USING btree ("authorId", "createdAt");

--
-- Name: live_chat_messages_client; Type: INDEX
--

CREATE UNIQUE INDEX live_chat_messages_client ON public.live_chat_messages USING btree ("liveId", "authorId", "clientId");

--
-- Name: live_chat_messages_seq; Type: INDEX
--

CREATE UNIQUE INDEX live_chat_messages_seq ON public.live_chat_messages USING btree ("liveId", seq);

--
-- Name: live_chat_reported_lines_author_idx; Type: INDEX
--

CREATE INDEX live_chat_reported_lines_author_idx ON public.live_chat_reported_lines USING btree ("authorId");

--
-- Name: live_chat_reported_lines_kept_at_idx; Type: INDEX
--

CREATE INDEX live_chat_reported_lines_kept_at_idx ON public.live_chat_reported_lines USING btree ("keptAt");

--
-- Name: live_cuts_broadcaster_idx; Type: INDEX
--

CREATE INDEX live_cuts_broadcaster_idx ON public.live_cuts USING btree ("broadcasterId", "cutAt");

--
-- Name: live_cuts_cut_at_idx; Type: INDEX
--

CREATE INDEX live_cuts_cut_at_idx ON public.live_cuts USING btree ("cutAt");

--
-- Name: live_reaction_bursts_burst; Type: INDEX
--

CREATE UNIQUE INDEX live_reaction_bursts_burst ON public.live_reaction_bursts USING btree ("liveId", "userId", "burstId");

--
-- Name: live_reaction_bursts_user_idx; Type: INDEX
--

CREATE INDEX live_reaction_bursts_user_idx ON public.live_reaction_bursts USING btree ("userId", "createdAt");

--
-- Name: live_replay_cap_evictions_at; Type: INDEX
--

CREATE INDEX live_replay_cap_evictions_at ON public.live_replay_cap_evictions USING btree ("evictedAt");

--
-- Name: live_starts_broadcaster_idx; Type: INDEX
--

CREATE INDEX live_starts_broadcaster_idx ON public.live_starts USING btree ("broadcasterId", "startedAt");

--
-- Name: lives_ended_idx; Type: INDEX
--

CREATE INDEX lives_ended_idx ON public.lives USING btree ("endedAt") WHERE ("endedAt" IS NOT NULL);

--
-- Name: lives_one_open_per_broadcaster; Type: INDEX
--

CREATE UNIQUE INDEX lives_one_open_per_broadcaster ON public.lives USING btree ("broadcasterId") WHERE ("endedAt" IS NULL);

--
-- Name: lives_plaintext_key_idx; Type: INDEX
--

CREATE INDEX lives_plaintext_key_idx ON public.lives USING btree (id) WHERE ("liveKey" IS NOT NULL);

--
-- Name: lydia_account_bridges_enrolled; Type: INDEX
--

CREATE UNIQUE INDEX lydia_account_bridges_enrolled ON public.lydia_account_bridges USING btree ("enrolledVendorToken") WHERE ("enrolledVendorToken" IS NOT NULL);

--
-- Name: lydia_account_bridges_historical; Type: INDEX
--

CREATE UNIQUE INDEX lydia_account_bridges_historical ON public.lydia_account_bridges USING btree ("historicalVendorToken");

--
-- Name: lydia_cashiers_one_live_member; Type: INDEX
--

CREATE UNIQUE INDEX lydia_cashiers_one_live_member ON public.lydia_cashiers USING btree ("associationId", "userId") WHERE ("removedAt" IS NULL);

--
-- Name: lydia_cashiers_one_responsable; Type: INDEX
--

CREATE UNIQUE INDEX lydia_cashiers_one_responsable ON public.lydia_cashiers USING btree ("associationId") WHERE (((role)::text = 'responsable'::text) AND ("removedAt" IS NULL));

--
-- Name: lydia_cashiers_user; Type: INDEX
--

CREATE INDEX lydia_cashiers_user ON public.lydia_cashiers USING btree ("userId");

--
-- Name: lydia_refunds_association; Type: INDEX
--

CREATE INDEX lydia_refunds_association ON public.lydia_refunds USING btree ("associationId");

--
-- Name: lydia_refunds_one_pending; Type: INDEX
--

CREATE UNIQUE INDEX lydia_refunds_one_pending ON public.lydia_refunds USING btree ("purchaseRecordId") WHERE ((status)::text = 'pending'::text);

--
-- Name: lydia_refunds_one_per_key; Type: INDEX
--

CREATE UNIQUE INDEX lydia_refunds_one_per_key ON public.lydia_refunds USING btree ("purchaseRecordId", "idempotencyKey");

--
-- Name: product_checkouts_one_open; Type: INDEX
--

CREATE UNIQUE INDEX product_checkouts_one_open ON public.product_checkouts USING btree ("productId", "userId") WHERE ((status)::text = 'open'::text);

--
-- Name: product_checkouts_product_user_status; Type: INDEX
--

CREATE INDEX product_checkouts_product_user_status ON public.product_checkouts USING btree ("productId", "userId", status);

--
-- Name: product_checkouts_request_id; Type: INDEX
--

CREATE INDEX product_checkouts_request_id ON public.product_checkouts USING btree ("requestId");

--
-- Name: product_checkouts_request_uuid; Type: INDEX
--

CREATE INDEX product_checkouts_request_uuid ON public.product_checkouts USING btree ("requestUuid");

--
-- Name: purchase_record_closings_one_per_record; Type: INDEX
--

CREATE UNIQUE INDEX purchase_record_closings_one_per_record ON public.purchase_record_closings USING btree ("purchaseRecordId");

--
-- Name: queued_edit_ids_post_idx; Type: INDEX
--

CREATE INDEX queued_edit_ids_post_idx ON public.queued_edit_ids USING btree ("postId");

--
-- Name: queued_edit_ids_user_idx; Type: INDEX
--

CREATE INDEX queued_edit_ids_user_idx ON public.queued_edit_ids USING btree ("userId");

--
-- Name: submissions_guest_receipt_hash_uniq; Type: INDEX
--

CREATE UNIQUE INDEX submissions_guest_receipt_hash_uniq ON public.submissions USING btree ("guestReceiptHash") WHERE ("guestReceiptHash" IS NOT NULL);

--
-- Name: submissions_guest_visitor_idx; Type: INDEX
--

CREATE INDEX submissions_guest_visitor_idx ON public.submissions USING btree ("formId", "guestVisitorKey") WHERE ("guestVisitorKey" IS NOT NULL);

--
-- Name: submissions_waitlist_idx; Type: INDEX
--

CREATE INDEX submissions_waitlist_idx ON public.submissions USING btree ("formId", "waitlistOrder") WHERE (("paymentStatus")::text = 'waiting'::text);

--
-- Name: uq_read_grants_cell; Type: INDEX
--

CREATE UNIQUE INDEX uq_read_grants_cell ON public.read_grants USING btree (user_id, campus, COALESCE(formation, ''::character varying));

--
-- Name: association_calendar_events TRG_admin_queue_seen_event_delete; Type: TRIGGER
--

CREATE TRIGGER "TRG_admin_queue_seen_event_delete" AFTER DELETE ON public.association_calendar_events FOR EACH ROW EXECUTE FUNCTION public.admin_queue_seen_forget('agenda');

--
-- Name: association_calendar_events TRG_admin_queue_seen_event_status; Type: TRIGGER
--

CREATE TRIGGER "TRG_admin_queue_seen_event_status" AFTER UPDATE OF status ON public.association_calendar_events FOR EACH ROW WHEN (((old.status)::text IS DISTINCT FROM (new.status)::text)) EXECUTE FUNCTION public.admin_queue_seen_forget('agenda');

--
-- Name: content_reports TRG_admin_queue_seen_report_delete; Type: TRIGGER
--

CREATE TRIGGER "TRG_admin_queue_seen_report_delete" AFTER DELETE ON public.content_reports FOR EACH ROW EXECUTE FUNCTION public.admin_queue_seen_forget('moderation');

--
-- Name: content_reports TRG_admin_queue_seen_report_status; Type: TRIGGER
--

CREATE TRIGGER "TRG_admin_queue_seen_report_status" AFTER UPDATE OF status ON public.content_reports FOR EACH ROW WHEN (((old.status)::text IS DISTINCT FROM (new.status)::text)) EXECUTE FUNCTION public.admin_queue_seen_forget('moderation');

--
-- Name: association_calendar_events TRG_calendar_events_drop_coorganise; Type: TRIGGER
--

CREATE TRIGGER "TRG_calendar_events_drop_coorganise" AFTER DELETE ON public.association_calendar_events FOR EACH ROW EXECUTE FUNCTION public.proposals_drop_deleted_event();

--
-- Name: posts TRG_posts_drop_repost_proposals; Type: TRIGGER
--

CREATE TRIGGER "TRG_posts_drop_repost_proposals" AFTER DELETE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.proposals_drop_deleted_post();

--
-- Name: form_reminders canari_form_reminder_claim; Type: TRIGGER
--

CREATE TRIGGER canari_form_reminder_claim BEFORE UPDATE ON public.form_reminders FOR EACH ROW EXECUTE FUNCTION public.canari_form_reminder_to_opening();

--
-- Name: form_reminders canari_form_reminder_to_opening; Type: TRIGGER
--

CREATE TRIGGER canari_form_reminder_to_opening AFTER INSERT OR DELETE ON public.form_reminders FOR EACH ROW EXECUTE FUNCTION public.canari_form_reminder_to_opening();

--
-- Name: association_push_mutes canari_push_mute_to_bell; Type: TRIGGER
--

CREATE TRIGGER canari_push_mute_to_bell AFTER INSERT OR DELETE OR UPDATE ON public.association_push_mutes FOR EACH ROW EXECUTE FUNCTION public.canari_push_mute_to_bell();

--
-- Name: posts posts_forget_queued_write_ids; Type: TRIGGER
--

CREATE TRIGGER posts_forget_queued_write_ids AFTER DELETE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.forget_queued_write_ids();

--
-- Name: posts posts_remember_deleted_id; Type: TRIGGER
--

CREATE TRIGGER posts_remember_deleted_id AFTER DELETE ON public.posts FOR EACH ROW EXECUTE FUNCTION public.remember_deleted_post_id();

--
-- Name: associations trg_associations_dependency; Type: TRIGGER
--

CREATE TRIGGER trg_associations_dependency BEFORE INSERT OR UPDATE OF "parentAssociationId", type ON public.associations FOR EACH ROW EXECUTE FUNCTION public.canari_associations_dependency_check();

--
-- Name: spaces trg_spaces_dependency; Type: TRIGGER
--

CREATE TRIGGER trg_spaces_dependency BEFORE INSERT OR UPDATE OF "bdeAssociationId" ON public.spaces FOR EACH ROW EXECUTE FUNCTION public.canari_spaces_dependency_check();

--
-- Name: form_answers_held FK_3d1102f7e47b9283ac9058048ea; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.form_answers_held
    ADD CONSTRAINT "FK_3d1102f7e47b9283ac9058048ea" FOREIGN KEY ("formId") REFERENCES public.forms(id);

--
-- Name: minesweeper_scores FK_4a5c921b75fb3874e7c818a76c1; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.minesweeper_scores
    ADD CONSTRAINT "FK_4a5c921b75fb3874e7c818a76c1" FOREIGN KEY ("challengeId") REFERENCES public.minesweeper_challenges(id);

--
-- Name: agenda_subscriptions FK_agenda_subscriptions_association; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.agenda_subscriptions
    ADD CONSTRAINT "FK_agenda_subscriptions_association" FOREIGN KEY ("associationId") REFERENCES public.associations(id) ON DELETE CASCADE;

--
-- Name: association_calendar_event_co_owners FK_d04c3a2b767d88618c449505428; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.association_calendar_event_co_owners
    ADD CONSTRAINT "FK_d04c3a2b767d88618c449505428" FOREIGN KEY (association_id) REFERENCES public.associations(id) ON DELETE CASCADE;

--
-- Name: form_anonymous_tail_released FK_f652a0c0472ed729e1dbb5a87a5; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.form_anonymous_tail_released
    ADD CONSTRAINT "FK_f652a0c0472ed729e1dbb5a87a5" FOREIGN KEY ("formId") REFERENCES public.forms(id) ON DELETE CASCADE;

--
-- Name: posts FK_posts_live; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.posts
    ADD CONSTRAINT "FK_posts_live" FOREIGN KEY ("liveId") REFERENCES public.lives(id);

--
-- Name: association_push_mutes association_push_mutes_associationId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.association_push_mutes
    ADD CONSTRAINT "association_push_mutes_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES public.associations(id) ON DELETE CASCADE;

--
-- Name: booking_availability_exceptions booking_availability_exceptions_resource_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.booking_availability_exceptions
    ADD CONSTRAINT booking_availability_exceptions_resource_fk FOREIGN KEY ("resourceId") REFERENCES public.booking_resources(id) ON DELETE CASCADE;

--
-- Name: booking_availability_rules booking_availability_rules_resource_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.booking_availability_rules
    ADD CONSTRAINT booking_availability_rules_resource_fk FOREIGN KEY ("resourceId") REFERENCES public.booking_resources(id) ON DELETE CASCADE;

--
-- Name: booking_blocks booking_blocks_resource_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.booking_blocks
    ADD CONSTRAINT booking_blocks_resource_fk FOREIGN KEY ("resourceId") REFERENCES public.booking_resources(id) ON DELETE CASCADE;

--
-- Name: booking_files booking_files_booking_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.booking_files
    ADD CONSTRAINT booking_files_booking_fk FOREIGN KEY ("bookingId") REFERENCES public.bookings(id) ON DELETE SET NULL;

--
-- Name: booking_participants booking_participants_booking_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.booking_participants
    ADD CONSTRAINT booking_participants_booking_fk FOREIGN KEY ("bookingId") REFERENCES public.bookings(id) ON DELETE CASCADE;

--
-- Name: booking_resources booking_resources_space_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.booking_resources
    ADD CONSTRAINT booking_resources_space_fk FOREIGN KEY ("spaceId") REFERENCES public.booking_spaces(id) ON DELETE CASCADE;

--
-- Name: booking_spaces booking_spaces_association_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.booking_spaces
    ADD CONSTRAINT booking_spaces_association_fk FOREIGN KEY ("associationId") REFERENCES public.associations(id) ON DELETE CASCADE;

--
-- Name: bookings bookings_resource_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.bookings
    ADD CONSTRAINT bookings_resource_fk FOREIGN KEY ("resourceId") REFERENCES public.booking_resources(id) ON DELETE CASCADE;

--
-- Name: calendar_month_projects calendar_month_projects_spaceId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.calendar_month_projects
    ADD CONSTRAINT "calendar_month_projects_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES public.spaces(id) ON DELETE CASCADE;

--
-- Name: calendar_month_publications calendar_month_publications_projectId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.calendar_month_publications
    ADD CONSTRAINT "calendar_month_publications_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES public.calendar_month_projects(id) ON DELETE CASCADE;

--
-- Name: channel_message_client_tombstones channel_message_client_tombstones_channelId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.channel_message_client_tombstones
    ADD CONSTRAINT "channel_message_client_tombstones_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES public.channels(id) ON DELETE CASCADE;

--
-- Name: channel_unread_mentions channel_unread_mentions_channelId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.channel_unread_mentions
    ADD CONSTRAINT "channel_unread_mentions_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES public.channels(id) ON DELETE CASCADE;

--
-- Name: channel_unread_mentions channel_unread_mentions_messageId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.channel_unread_mentions
    ADD CONSTRAINT "channel_unread_mentions_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES public.channel_messages(id) ON DELETE CASCADE;

--
-- Name: form_drafts form_drafts_formId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.form_drafts
    ADD CONSTRAINT "form_drafts_formId_fkey" FOREIGN KEY ("formId") REFERENCES public.forms(id) ON DELETE CASCADE;

--
-- Name: form_files form_files_submission_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.form_files
    ADD CONSTRAINT form_files_submission_fk FOREIGN KEY ("submissionId") REFERENCES public.submissions(id) ON DELETE SET NULL;

--
-- Name: live_chat_messages live_chat_messages_live_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.live_chat_messages
    ADD CONSTRAINT live_chat_messages_live_fk FOREIGN KEY ("liveId") REFERENCES public.lives(id) ON DELETE CASCADE;

--
-- Name: live_chat_reported_lines live_chat_reported_lines_report_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.live_chat_reported_lines
    ADD CONSTRAINT live_chat_reported_lines_report_fk FOREIGN KEY ("reportId") REFERENCES public.content_reports(id) ON DELETE CASCADE;

--
-- Name: live_reaction_bursts live_reaction_bursts_live_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.live_reaction_bursts
    ADD CONSTRAINT live_reaction_bursts_live_fk FOREIGN KEY ("liveId") REFERENCES public.lives(id) ON DELETE CASCADE;

--
-- Name: live_removed_viewers live_removed_viewers_live_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.live_removed_viewers
    ADD CONSTRAINT live_removed_viewers_live_fk FOREIGN KEY ("liveId") REFERENCES public.lives(id) ON DELETE CASCADE;

--
-- Name: live_segments live_segments_live_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.live_segments
    ADD CONSTRAINT live_segments_live_fk FOREIGN KEY ("liveId") REFERENCES public.lives(id) ON DELETE CASCADE;

--
-- Name: lydia_account_bridges lydia_account_bridges_associationId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.lydia_account_bridges
    ADD CONSTRAINT "lydia_account_bridges_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES public.associations(id) ON DELETE CASCADE;

--
-- Name: lydia_cashiers lydia_cashiers_associationId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.lydia_cashiers
    ADD CONSTRAINT "lydia_cashiers_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES public.associations(id) ON DELETE CASCADE;

--
-- Name: lydia_enrolled_businesses lydia_enrolled_businesses_associationId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.lydia_enrolled_businesses
    ADD CONSTRAINT "lydia_enrolled_businesses_associationId_fkey" FOREIGN KEY ("associationId") REFERENCES public.associations(id) ON DELETE SET NULL;

--
-- Name: post_engagement_notices post_engagement_notices_postId_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.post_engagement_notices
    ADD CONSTRAINT "post_engagement_notices_postId_fkey" FOREIGN KEY ("postId") REFERENCES public.posts(id) ON DELETE CASCADE;

--
-- Name: post_space_pins post_space_pins_post_id_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.post_space_pins
    ADD CONSTRAINT post_space_pins_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;

--
-- Name: post_space_pins post_space_pins_space_id_fkey; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.post_space_pins
    ADD CONSTRAINT post_space_pins_space_id_fkey FOREIGN KEY (space_id) REFERENCES public.spaces(id) ON DELETE CASCADE;

--
-- Name: poster_projects poster_projects_space_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.poster_projects
    ADD CONSTRAINT poster_projects_space_fk FOREIGN KEY ("spaceId") REFERENCES public.spaces(id) ON DELETE RESTRICT;

--
-- Name: submissions submissions_form_fk; Type: FK CONSTRAINT
--

ALTER TABLE ONLY public.submissions
    ADD CONSTRAINT submissions_form_fk FOREIGN KEY ("formId") REFERENCES public.forms(id) ON DELETE RESTRICT;

--
-- Data for Name: spaces; Type: TABLE DATA
--

INSERT INTO public.spaces ("formation", "campus", "bdeAssociationId") VALUES ('Autre', 'gardanne', NULL);
INSERT INTO public.spaces ("formation", "campus", "bdeAssociationId") VALUES ('Autre', 'saint-etienne', NULL);
INSERT INTO public.spaces ("formation", "campus", "bdeAssociationId") VALUES ('FISA', 'gardanne', NULL);
INSERT INTO public.spaces ("formation", "campus", "bdeAssociationId") VALUES ('FISA', 'saint-etienne', NULL);
INSERT INTO public.spaces ("formation", "campus", "bdeAssociationId") VALUES ('ICM', 'gardanne', NULL);
INSERT INTO public.spaces ("formation", "campus", "bdeAssociationId") VALUES ('ICM', 'saint-etienne', NULL);
INSERT INTO public.spaces ("formation", "campus", "bdeAssociationId") VALUES ('ISMIN', 'gardanne', NULL);
INSERT INTO public.spaces ("formation", "campus", "bdeAssociationId") VALUES ('ISMIN', 'saint-etienne', NULL);
INSERT INTO public.spaces ("formation", "campus", "bdeAssociationId") VALUES ('PDIS', 'gardanne', NULL);
INSERT INTO public.spaces ("formation", "campus", "bdeAssociationId") VALUES ('PDIS', 'saint-etienne', NULL);
