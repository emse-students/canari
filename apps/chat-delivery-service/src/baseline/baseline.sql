-- canari:baseline chat-delivery-service
-- canari:cut v1.9.2
-- canari:cut-commit 995757af6ed3f9156b309603af6c7fb390d3588a
-- canari:replaces apps/chat-delivery-service/src/migrations/001_device_group_status_enum.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/002_drop_group_member_left_at.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/003_group_invites.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/004_group_successor_claimed_by.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/005_user_dismissed_groups.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/006_dm_groups_image.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/007_drop_orphan_columns.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/008_mls_group_info.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/009_drop_group_successor.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/010_push_token_voip.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/011_pin_verifier_salt.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/012_mls_commit_log.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/013_queued_message_autovacuum.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/014_dm_groups_distribution.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/015_the_cut_distribution_groups.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/016_group_owned_orphans.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/017_queued_message_toast_autovacuum.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/018_distribution_group_channel_scope.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/019_release_scope_on_retired_distribution_group.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/020_push_token_locale.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/021_device_group_membership_kicked_at.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/022_drop_dead_manual_key_rotation.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/023_device_group_membership_pending_since.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/024_key_package_not_after.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/025_one_time_key_package_not_after_total.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/026_device_group_membership_admitted_at_epoch.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/027_device_signature_keys.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/028_notification_preferences.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/029_group_member_notif_level.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/030_group_membership_intervals.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/031_dm_group_members_user_index.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/032_group_member_calls_allowed.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/033_group_membership_interval_admitted_at.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/034_queued_payload.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/035_queued_message_addressed.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/036_seat_evictions.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/037_push_token_session.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/038_group_member_awaiting_admission.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/039_departure_seat_generation.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/040_revoked_device_reason.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/041_revoked_device_groups.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/042_group_created_by.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/043_join_ask_pushes.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/044_device_admission_base_epoch.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/045_push_token_wake_capable.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/046_push_envelope.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/047_notification_opt_in.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/048_sent_frame_receipt.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/049_report_accusations.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/050_push_token_group_call_version.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/052_key_package_push_outcome.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/053_uninvited_entries.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/054_push_delivery_records.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/055_key_package_notification_state.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/056_dm_groups_self_kind.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/057_dm_group_last_message.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/058_queued_message_delivery_ran.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/059_push_token_destination_indexes.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/060_pin_reset_attempt.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/061_mail_check_subscription.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/062_device_routes_owed.sql
-- canari:replaces apps/chat-delivery-service/src/migrations/063_device_group_membership_skipped_reason.sql
-- canari:seeded mail_check_round
-- GENERATED by `bun tools/migration-baseline/cli.mjs generate` from the entities and the migration chain; never hand-edited.
-- Design, safety argument and the runner: docs/wiki/infrastructure/migration-baseline.md

SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET client_min_messages = warning;

--
-- Name: btree_gist; Type: EXTENSION
--

CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public;

--
-- Name: EXTENSION btree_gist; Type: COMMENT
--

COMMENT ON EXTENSION btree_gist IS 'support for indexing common datatypes in GiST';

--
-- Name: uuid-ossp; Type: EXTENSION
--

CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA public;

--
-- Name: EXTENSION "uuid-ossp"; Type: COMMENT
--

COMMENT ON EXTENSION "uuid-ossp" IS 'generate universally unique identifiers (UUIDs)';

--
-- Name: dm_device_group_memberships_status_enum; Type: TYPE
--

CREATE TYPE public.dm_device_group_memberships_status_enum AS ENUM (
    'pending',
    'active'
);

--
-- Name: dm_group_members_role_enum; Type: TYPE
--

CREATE TYPE public.dm_group_members_role_enum AS ENUM (
    'admin',
    'member'
);

--
-- Name: device_routes_owed; Type: TABLE
--

CREATE TABLE public.device_routes_owed (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    "deviceId" character varying(255) NOT NULL,
    "groupIds" text[] DEFAULT '{}'::text[] NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: device_signature_key; Type: TABLE
--

CREATE TABLE public.device_signature_key (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    "deviceId" character varying(255) NOT NULL,
    "signatureKey" character varying(44) NOT NULL,
    "firstSeenAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: dm_device_group_memberships; Type: TABLE
--

CREATE TABLE public.dm_device_group_memberships (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    "deviceId" character varying NOT NULL,
    "groupId" uuid NOT NULL,
    status public.dm_device_group_memberships_status_enum DEFAULT 'pending'::public.dm_device_group_memberships_status_enum NOT NULL,
    "kickedAt" timestamp with time zone,
    "pendingSince" timestamp with time zone DEFAULT now() NOT NULL,
    "skippedReason" character varying(40),
    "admittedAtEpoch" integer,
    "admittedByBaseEpoch" integer,
    "admissionInferred" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: dm_group_last_message; Type: TABLE
--

CREATE TABLE public.dm_group_last_message (
    "groupId" uuid NOT NULL,
    "lastMessageAt" timestamp with time zone NOT NULL
);

--
-- Name: dm_group_members; Type: TABLE
--

CREATE TABLE public.dm_group_members (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "groupId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    role public.dm_group_members_role_enum DEFAULT 'member'::public.dm_group_members_role_enum NOT NULL,
    "notifLevel" character varying(16) DEFAULT 'all'::character varying NOT NULL,
    "callsAllowed" boolean,
    "awaitingAdmission" boolean DEFAULT false NOT NULL,
    "joinedAt" timestamp without time zone DEFAULT now() NOT NULL,
    CONSTRAINT dm_group_members_notif_level_check CHECK ((("notifLevel")::text = ANY ((ARRAY['all'::character varying, 'mentions'::character varying, 'none'::character varying])::text[])))
);

--
-- Name: dm_group_membership_intervals; Type: TABLE
--

CREATE TABLE public.dm_group_membership_intervals (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "groupId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "joinedAt" timestamp without time zone DEFAULT now() NOT NULL,
    "leftAt" timestamp without time zone,
    "admittedAt" timestamp without time zone,
    "leftAtSeatGeneration" integer
);

--
-- Name: dm_groups; Type: TABLE
--

CREATE TABLE public.dm_groups (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    name character varying,
    "imageMediaId" character varying(255),
    "createdBy" character varying(255),
    "isGroup" boolean DEFAULT false NOT NULL,
    kind character varying(16) DEFAULT 'conversation'::character varying NOT NULL,
    "distributionWorkspaceId" uuid,
    "distributionChannelId" uuid,
    "activeEpoch" integer DEFAULT 0 NOT NULL,
    "seatGeneration" integer DEFAULT 0 NOT NULL,
    "epochSeatGeneration" integer DEFAULT 0 NOT NULL,
    "deletedAt" timestamp without time zone,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_dm_groups_kind CHECK ((((kind)::text = ANY ((ARRAY['conversation'::character varying, 'self'::character varying])::text[])) AND (((kind)::text <> 'self'::text) OR (("isGroup" = false) AND ("distributionWorkspaceId" IS NULL) AND ("distributionChannelId" IS NULL))))),
    CONSTRAINT dm_groups_one_distribution_scope CHECK ((("distributionWorkspaceId" IS NULL) OR ("distributionChannelId" IS NULL)))
);

--
-- Name: dm_join_ask_pushes; Type: TABLE
--

CREATE TABLE public.dm_join_ask_pushes (
    "groupId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    gen integer DEFAULT 0 NOT NULL
);

--
-- Name: dm_revoked_device_groups; Type: TABLE
--

CREATE TABLE public.dm_revoked_device_groups (
    "groupId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "deviceId" character varying(255) NOT NULL,
    "recordedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: dm_seat_evictions; Type: TABLE
--

CREATE TABLE public.dm_seat_evictions (
    "groupId" uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    generation integer DEFAULT 0 NOT NULL,
    "owedDeparture" integer,
    "declinedAtSeatGeneration" integer,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: dm_sent_frame_receipt; Type: TABLE
--

CREATE TABLE public.dm_sent_frame_receipt (
    "groupId" uuid NOT NULL,
    "senderId" character varying(255) NOT NULL,
    "senderDeviceId" character varying(255) NOT NULL,
    "messageId" character varying(128) NOT NULL,
    "receivedAt" timestamp with time zone NOT NULL,
    "protoSha256" character(64) NOT NULL,
    settled boolean DEFAULT false NOT NULL
);

--
-- Name: dm_user_dismissed_groups; Type: TABLE
--

CREATE TABLE public.dm_user_dismissed_groups (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    "groupId" character varying(255) NOT NULL,
    "dismissedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: group_invites; Type: TABLE
--

CREATE TABLE public.group_invites (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "groupId" uuid NOT NULL,
    token character varying NOT NULL,
    "createdBy" character varying(255) NOT NULL,
    "expiresAt" timestamp with time zone,
    "maxUses" integer,
    uses integer DEFAULT 0 NOT NULL,
    revoked boolean DEFAULT false NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: key_package; Type: TABLE
--

CREATE TABLE public.key_package (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    "deviceId" character varying NOT NULL,
    "keyPackage" character varying NOT NULL,
    "deviceName" character varying(80),
    "deviceOs" character varying(32),
    "deviceAppVersion" character varying(32),
    "selfConversationVersion" smallint DEFAULT '0'::smallint NOT NULL,
    "pushOutcome" character varying(32),
    "notificationState" character varying(16),
    "notificationChannels" character varying(64),
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "notAfter" timestamp with time zone
);

--
-- Name: mail_check_round; Type: TABLE
--

CREATE TABLE public.mail_check_round (
    id smallint NOT NULL,
    slot bigint NOT NULL
);

--
-- Name: mls_commit_log; Type: TABLE
--

CREATE TABLE public.mls_commit_log (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "groupId" uuid NOT NULL,
    "baseEpoch" integer NOT NULL,
    commit text NOT NULL,
    "senderDeviceId" character varying(255),
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: mls_group_info; Type: TABLE
--

CREATE TABLE public.mls_group_info (
    "groupId" uuid NOT NULL,
    "groupInfo" text NOT NULL,
    "baseEpoch" integer NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: notification_preference; Type: TABLE
--

CREATE TABLE public.notification_preference (
    "userId" character varying(255) NOT NULL,
    "disabledCategories" jsonb DEFAULT '[]'::jsonb NOT NULL,
    "enabledCategories" jsonb DEFAULT '[]'::jsonb NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: one_time_key_package; Type: TABLE
--

CREATE TABLE public.one_time_key_package (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    "deviceId" character varying NOT NULL,
    "keyPackage" text NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "notAfter" timestamp with time zone DEFAULT (now() + '84 days'::interval)
);

--
-- Name: pin_reset_attempt; Type: TABLE
--

CREATE TABLE public.pin_reset_attempt (
    "userId" character varying(255) NOT NULL,
    attempt character(64) NOT NULL,
    state character varying(8) NOT NULL,
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: pin_verifier; Type: TABLE
--

CREATE TABLE public.pin_verifier (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    verifier character varying NOT NULL,
    salt character varying(32),
    "registeredAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: push_delivery_daily; Type: TABLE
--

CREATE TABLE public.push_delivery_daily (
    day date NOT NULL,
    kind character varying(16) NOT NULL,
    platform character varying(16) NOT NULL,
    outcome character varying(16) NOT NULL,
    code character varying(96) DEFAULT ''::character varying NOT NULL,
    count bigint DEFAULT '0'::bigint NOT NULL
);

--
-- Name: push_envelope; Type: TABLE
--

CREATE TABLE public.push_envelope (
    id uuid NOT NULL,
    "userId" character varying(255) NOT NULL,
    "deviceId" character varying NOT NULL,
    payload jsonb NOT NULL,
    silent boolean NOT NULL,
    "collapseKey" character varying(255),
    "createdAt" timestamp with time zone DEFAULT now() NOT NULL,
    "servedAt" timestamp with time zone,
    "servedCount" integer DEFAULT 0 NOT NULL
);

--
-- Name: push_token; Type: TABLE
--

CREATE TABLE public.push_token (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "userId" character varying(255) NOT NULL,
    "deviceId" character varying NOT NULL,
    token character varying NOT NULL,
    platform character varying(10) NOT NULL,
    "pushSecret" character varying(64),
    "voipToken" character varying(255),
    locale character varying(5),
    "sessionId" uuid,
    "wakeCapable" boolean DEFAULT false NOT NULL,
    "wakeVersion" integer DEFAULT 0 NOT NULL,
    "groupCallVersion" integer DEFAULT 0 NOT NULL,
    "lastPushSentAt" timestamp with time zone,
    "lastPushFetchedAt" timestamp with time zone,
    "mailCheck" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL,
    "updatedAt" timestamp without time zone DEFAULT now() NOT NULL
);

--
-- Name: queued_message; Type: TABLE
--

CREATE TABLE public.queued_message (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "recipientId" character varying(255) NOT NULL,
    "deviceId" character varying NOT NULL,
    proto character varying,
    "payloadId" uuid,
    "isWelcome" boolean,
    "isCommit" boolean,
    "senderId" character varying(255),
    "senderDeviceId" character varying,
    "groupId" uuid,
    type character varying,
    content character varying,
    "ratchetTree" character varying,
    addressed boolean DEFAULT false NOT NULL,
    "deliveryRan" boolean DEFAULT false NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
)
WITH (autovacuum_vacuum_scale_factor='0.05', autovacuum_vacuum_threshold='200', autovacuum_analyze_scale_factor='0.05', autovacuum_analyze_threshold='200', toast.autovacuum_vacuum_scale_factor='0.05', toast.autovacuum_vacuum_threshold='200');

--
-- Name: queued_payload; Type: TABLE
--

CREATE TABLE public.queued_payload (
    id uuid DEFAULT public.uuid_generate_v4() NOT NULL,
    "groupId" uuid NOT NULL,
    proto text NOT NULL,
    "createdAt" timestamp without time zone DEFAULT now() NOT NULL
)
WITH (autovacuum_vacuum_scale_factor='0.05', autovacuum_vacuum_threshold='200', autovacuum_analyze_scale_factor='0.05', autovacuum_analyze_threshold='200', toast.autovacuum_vacuum_scale_factor='0.05', toast.autovacuum_vacuum_threshold='200');

--
-- Name: report_accusations; Type: TABLE
--

CREATE TABLE public.report_accusations (
    report character varying(64) NOT NULL,
    "itemId" character varying(512) NOT NULL,
    state text NOT NULL,
    "accusedAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: revoked_device; Type: TABLE
--

CREATE TABLE public.revoked_device (
    id character varying(36) NOT NULL,
    "userId" character varying(255) NOT NULL,
    "deviceId" character varying NOT NULL,
    "revokedAt" timestamp without time zone DEFAULT now() NOT NULL,
    reason character varying(16)
);

--
-- Name: uninvited_entries; Type: TABLE
--

CREATE TABLE public.uninvited_entries (
    "groupId" uuid NOT NULL,
    "entrantUserDevice" character varying(255) NOT NULL,
    epoch character varying(32) NOT NULL,
    kind character varying(32) NOT NULL,
    "watchedFrom" character varying(32) NOT NULL,
    "firstSeenAt" timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: dm_group_last_message PK_2595936dec35c1004ef1626cbbd; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_group_last_message
    ADD CONSTRAINT "PK_2595936dec35c1004ef1626cbbd" PRIMARY KEY ("groupId");

--
-- Name: mls_group_info PK_2aa54e205a88bacaf4bf13e1c33; Type: CONSTRAINT
--

ALTER TABLE ONLY public.mls_group_info
    ADD CONSTRAINT "PK_2aa54e205a88bacaf4bf13e1c33" PRIMARY KEY ("groupId");

--
-- Name: one_time_key_package PK_34312bec04063b282ae8b825cb6; Type: CONSTRAINT
--

ALTER TABLE ONLY public.one_time_key_package
    ADD CONSTRAINT "PK_34312bec04063b282ae8b825cb6" PRIMARY KEY (id);

--
-- Name: pin_reset_attempt PK_3646851d0eae3921724e25803b6; Type: CONSTRAINT
--

ALTER TABLE ONLY public.pin_reset_attempt
    ADD CONSTRAINT "PK_3646851d0eae3921724e25803b6" PRIMARY KEY ("userId", attempt);

--
-- Name: dm_join_ask_pushes PK_4071672e0c428ec3eb2fdf2c2d9; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_join_ask_pushes
    ADD CONSTRAINT "PK_4071672e0c428ec3eb2fdf2c2d9" PRIMARY KEY ("groupId", "userId");

--
-- Name: mls_commit_log PK_4a8140c2c0b442f09a1cea3ce16; Type: CONSTRAINT
--

ALTER TABLE ONLY public.mls_commit_log
    ADD CONSTRAINT "PK_4a8140c2c0b442f09a1cea3ce16" PRIMARY KEY (id);

--
-- Name: mail_check_round PK_4c159d9bb288cd38604ac50fa2c; Type: CONSTRAINT
--

ALTER TABLE ONLY public.mail_check_round
    ADD CONSTRAINT "PK_4c159d9bb288cd38604ac50fa2c" PRIMARY KEY (id);

--
-- Name: dm_seat_evictions PK_4e74cbeff668ed4b84fa60d4a35; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_seat_evictions
    ADD CONSTRAINT "PK_4e74cbeff668ed4b84fa60d4a35" PRIMARY KEY ("groupId", "userId");

--
-- Name: device_signature_key PK_4fe57d69b816a418f07381320ed; Type: CONSTRAINT
--

ALTER TABLE ONLY public.device_signature_key
    ADD CONSTRAINT "PK_4fe57d69b816a418f07381320ed" PRIMARY KEY (id);

--
-- Name: uninvited_entries PK_52004ec9ee6ae4411fa5722a07e; Type: CONSTRAINT
--

ALTER TABLE ONLY public.uninvited_entries
    ADD CONSTRAINT "PK_52004ec9ee6ae4411fa5722a07e" PRIMARY KEY ("groupId", "entrantUserDevice", epoch, kind);

--
-- Name: dm_device_group_memberships PK_572728c78fb1f56cff534e79ddb; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_device_group_memberships
    ADD CONSTRAINT "PK_572728c78fb1f56cff534e79ddb" PRIMARY KEY (id);

--
-- Name: dm_group_membership_intervals PK_65c41c4cafe310421e7496f6828; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_group_membership_intervals
    ADD CONSTRAINT "PK_65c41c4cafe310421e7496f6828" PRIMARY KEY (id);

--
-- Name: dm_revoked_device_groups PK_699f142f5a9c59fb727099734da; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_revoked_device_groups
    ADD CONSTRAINT "PK_699f142f5a9c59fb727099734da" PRIMARY KEY ("groupId", "userId", "deviceId");

--
-- Name: queued_message PK_6c111f75c4f5d1c4aee11c30452; Type: CONSTRAINT
--

ALTER TABLE ONLY public.queued_message
    ADD CONSTRAINT "PK_6c111f75c4f5d1c4aee11c30452" PRIMARY KEY (id);

--
-- Name: pin_verifier PK_9e5b25d40732eb1d5846e3513ca; Type: CONSTRAINT
--

ALTER TABLE ONLY public.pin_verifier
    ADD CONSTRAINT "PK_9e5b25d40732eb1d5846e3513ca" PRIMARY KEY (id);

--
-- Name: queued_payload PK_a1b75f5de29520d41f5906e1ebd; Type: CONSTRAINT
--

ALTER TABLE ONLY public.queued_payload
    ADD CONSTRAINT "PK_a1b75f5de29520d41f5906e1ebd" PRIMARY KEY (id);

--
-- Name: dm_groups PK_a27e2b98f845085a518815486f2; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_groups
    ADD CONSTRAINT "PK_a27e2b98f845085a518815486f2" PRIMARY KEY (id);

--
-- Name: dm_sent_frame_receipt PK_c445def8eb2539421b0664ce76b; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_sent_frame_receipt
    ADD CONSTRAINT "PK_c445def8eb2539421b0664ce76b" PRIMARY KEY ("groupId", "senderId", "senderDeviceId", "messageId");

--
-- Name: device_routes_owed PK_c450121499f4b28251636d94c6c; Type: CONSTRAINT
--

ALTER TABLE ONLY public.device_routes_owed
    ADD CONSTRAINT "PK_c450121499f4b28251636d94c6c" PRIMARY KEY (id);

--
-- Name: dm_user_dismissed_groups PK_c7193dbc9915657217ada408424; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_user_dismissed_groups
    ADD CONSTRAINT "PK_c7193dbc9915657217ada408424" PRIMARY KEY (id);

--
-- Name: notification_preference PK_c8721bd56ae600308745ad49744; Type: CONSTRAINT
--

ALTER TABLE ONLY public.notification_preference
    ADD CONSTRAINT "PK_c8721bd56ae600308745ad49744" PRIMARY KEY ("userId");

--
-- Name: group_invites PK_ca736add48a2a0f2f7950e4ac9b; Type: CONSTRAINT
--

ALTER TABLE ONLY public.group_invites
    ADD CONSTRAINT "PK_ca736add48a2a0f2f7950e4ac9b" PRIMARY KEY (id);

--
-- Name: push_token PK_cdd834aa4f6dc2efd7df5041233; Type: CONSTRAINT
--

ALTER TABLE ONLY public.push_token
    ADD CONSTRAINT "PK_cdd834aa4f6dc2efd7df5041233" PRIMARY KEY (id);

--
-- Name: push_delivery_daily PK_ce34beaf60a2edc7fcd0c0096c2; Type: CONSTRAINT
--

ALTER TABLE ONLY public.push_delivery_daily
    ADD CONSTRAINT "PK_ce34beaf60a2edc7fcd0c0096c2" PRIMARY KEY (day, kind, platform, outcome, code);

--
-- Name: dm_group_members PK_d749a5dd3147e559eb1467a4624; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_group_members
    ADD CONSTRAINT "PK_d749a5dd3147e559eb1467a4624" PRIMARY KEY (id);

--
-- Name: key_package PK_e172229931e5ddd45042d54bfed; Type: CONSTRAINT
--

ALTER TABLE ONLY public.key_package
    ADD CONSTRAINT "PK_e172229931e5ddd45042d54bfed" PRIMARY KEY (id);

--
-- Name: revoked_device PK_e72198af029ac4c8a9bab434819; Type: CONSTRAINT
--

ALTER TABLE ONLY public.revoked_device
    ADD CONSTRAINT "PK_e72198af029ac4c8a9bab434819" PRIMARY KEY (id);

--
-- Name: push_envelope PK_e9a740b69988e3519cde1778815; Type: CONSTRAINT
--

ALTER TABLE ONLY public.push_envelope
    ADD CONSTRAINT "PK_e9a740b69988e3519cde1778815" PRIMARY KEY (id);

--
-- Name: report_accusations PK_faf4f3e73ca96e75d0a56bf1082; Type: CONSTRAINT
--

ALTER TABLE ONLY public.report_accusations
    ADD CONSTRAINT "PK_faf4f3e73ca96e75d0a56bf1082" PRIMARY KEY (report, "itemId");

--
-- Name: group_invites UQ_10d879ff6ab405de7a646a53e00; Type: CONSTRAINT
--

ALTER TABLE ONLY public.group_invites
    ADD CONSTRAINT "UQ_10d879ff6ab405de7a646a53e00" UNIQUE (token);

--
-- Name: dm_group_members UQ_45ea533408bee117294d5f5a124; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_group_members
    ADD CONSTRAINT "UQ_45ea533408bee117294d5f5a124" UNIQUE ("groupId", "userId");

--
-- Name: key_package UQ_475e6ac27705f49a123439a8fb2; Type: CONSTRAINT
--

ALTER TABLE ONLY public.key_package
    ADD CONSTRAINT "UQ_475e6ac27705f49a123439a8fb2" UNIQUE ("userId", "deviceId");

--
-- Name: dm_user_dismissed_groups UQ_51650f9b732902dc87b9305c48d; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_user_dismissed_groups
    ADD CONSTRAINT "UQ_51650f9b732902dc87b9305c48d" UNIQUE ("userId", "groupId");

--
-- Name: dm_device_group_memberships UQ_7b2affc15503c74848d898e94e5; Type: CONSTRAINT
--

ALTER TABLE ONLY public.dm_device_group_memberships
    ADD CONSTRAINT "UQ_7b2affc15503c74848d898e94e5" UNIQUE ("deviceId", "groupId");

--
-- Name: revoked_device UQ_d52f370d4117d24ca2a103dc8cf; Type: CONSTRAINT
--

ALTER TABLE ONLY public.revoked_device
    ADD CONSTRAINT "UQ_d52f370d4117d24ca2a103dc8cf" UNIQUE ("userId", "deviceId");

--
-- Name: device_signature_key UQ_device_signature_key; Type: CONSTRAINT
--

ALTER TABLE ONLY public.device_signature_key
    ADD CONSTRAINT "UQ_device_signature_key" UNIQUE ("userId", "deviceId", "signatureKey");

--
-- Name: pin_verifier UQ_f1a17ffee43d33ce9055b63744a; Type: CONSTRAINT
--

ALTER TABLE ONLY public.pin_verifier
    ADD CONSTRAINT "UQ_f1a17ffee43d33ce9055b63744a" UNIQUE ("userId");

--
-- Name: IDX_10d879ff6ab405de7a646a53e0; Type: INDEX
--

CREATE INDEX "IDX_10d879ff6ab405de7a646a53e0" ON public.group_invites USING btree (token);

--
-- Name: IDX_14a470b209727374b4de41fbc5; Type: INDEX
--

CREATE INDEX "IDX_14a470b209727374b4de41fbc5" ON public.dm_device_group_memberships USING btree ("groupId", status);

--
-- Name: IDX_354c637bb0d652be8a51aed42c; Type: INDEX
--

CREATE UNIQUE INDEX "IDX_354c637bb0d652be8a51aed42c" ON public.mls_commit_log USING btree ("groupId", "baseEpoch");

--
-- Name: IDX_5a7cb0d45e5a0c4bd70d829adf; Type: INDEX
--

CREATE INDEX "IDX_5a7cb0d45e5a0c4bd70d829adf" ON public.one_time_key_package USING btree ("notAfter");

--
-- Name: IDX_74e73a6fa26a71033acf05c7de; Type: INDEX
--

CREATE INDEX "IDX_74e73a6fa26a71033acf05c7de" ON public.device_signature_key USING btree ("userId");

--
-- Name: IDX_795795e87d53fbaf347a176b4f; Type: INDEX
--

CREATE INDEX "IDX_795795e87d53fbaf347a176b4f" ON public.one_time_key_package USING btree ("userId", "deviceId");

--
-- Name: IDX_8f526f1a5165345222f39aa589; Type: INDEX
--

CREATE INDEX "IDX_8f526f1a5165345222f39aa589" ON public.one_time_key_package USING btree ("userId");

--
-- Name: IDX_97ab2d10d70d035cb56f1b407c; Type: INDEX
--

CREATE INDEX "IDX_97ab2d10d70d035cb56f1b407c" ON public.revoked_device USING btree ("userId");

--
-- Name: IDX_a19036d19bd85c157b035d78c8; Type: INDEX
--

CREATE INDEX "IDX_a19036d19bd85c157b035d78c8" ON public.group_invites USING btree ("groupId");

--
-- Name: IDX_c2011be6780e71bd03183d7d15; Type: INDEX
--

CREATE INDEX "IDX_c2011be6780e71bd03183d7d15" ON public.dm_device_group_memberships USING btree ("userId", "groupId");

--
-- Name: IDX_device_routes_owed_user; Type: INDEX
--

CREATE INDEX "IDX_device_routes_owed_user" ON public.device_routes_owed USING btree ("userId");

--
-- Name: IDX_device_signature_key_user; Type: INDEX
--

CREATE INDEX "IDX_device_signature_key_user" ON public.device_signature_key USING btree ("userId");

--
-- Name: IDX_dgm_status_pending_since; Type: INDEX
--

CREATE INDEX "IDX_dgm_status_pending_since" ON public.dm_device_group_memberships USING btree (status, "pendingSince");

--
-- Name: IDX_dm_group_last_message_at; Type: INDEX
--

CREATE INDEX "IDX_dm_group_last_message_at" ON public.dm_group_last_message USING btree ("lastMessageAt");

--
-- Name: IDX_dm_group_members_user; Type: INDEX
--

CREATE INDEX "IDX_dm_group_members_user" ON public.dm_group_members USING btree ("userId");

--
-- Name: IDX_dm_group_membership_intervals_group_user; Type: INDEX
--

CREATE INDEX "IDX_dm_group_membership_intervals_group_user" ON public.dm_group_membership_intervals USING btree ("groupId", "userId");

--
-- Name: IDX_dm_revoked_device_groups_group_user; Type: INDEX
--

CREATE INDEX "IDX_dm_revoked_device_groups_group_user" ON public.dm_revoked_device_groups USING btree ("groupId", "userId");

--
-- Name: IDX_dm_seat_evictions_owed_departure; Type: INDEX
--

CREATE INDEX "IDX_dm_seat_evictions_owed_departure" ON public.dm_seat_evictions USING btree ("owedDeparture") WHERE ("owedDeparture" IS NOT NULL);

--
-- Name: IDX_dm_sent_frame_receipt_receivedAt; Type: INDEX
--

CREATE INDEX "IDX_dm_sent_frame_receipt_receivedAt" ON public.dm_sent_frame_receipt USING btree ("receivedAt");

--
-- Name: IDX_dm_sent_frame_receipt_senderId; Type: INDEX
--

CREATE INDEX "IDX_dm_sent_frame_receipt_senderId" ON public.dm_sent_frame_receipt USING btree ("senderId");

--
-- Name: IDX_e6b70a54dd380c36f627fac768; Type: INDEX
--

CREATE INDEX "IDX_e6b70a54dd380c36f627fac768" ON public.queued_message USING btree ("recipientId", "deviceId");

--
-- Name: IDX_e6cf31548b6fdab6865a4884cf; Type: INDEX
--

CREATE INDEX "IDX_e6cf31548b6fdab6865a4884cf" ON public.key_package USING btree ("userId");

--
-- Name: IDX_eaffa663de9ab5cbf3bbf4c46c; Type: INDEX
--

CREATE UNIQUE INDEX "IDX_eaffa663de9ab5cbf3bbf4c46c" ON public.push_token USING btree ("userId", "deviceId");

--
-- Name: IDX_mls_commit_log_created_at; Type: INDEX
--

CREATE INDEX "IDX_mls_commit_log_created_at" ON public.mls_commit_log USING btree ("createdAt");

--
-- Name: IDX_mls_commit_log_group_epoch; Type: INDEX
--

CREATE UNIQUE INDEX "IDX_mls_commit_log_group_epoch" ON public.mls_commit_log USING btree ("groupId", "baseEpoch");

--
-- Name: IDX_otkp_device_not_after; Type: INDEX
--

CREATE INDEX "IDX_otkp_device_not_after" ON public.one_time_key_package USING btree ("userId", "deviceId", "notAfter");

--
-- Name: IDX_otkp_not_after; Type: INDEX
--

CREATE INDEX "IDX_otkp_not_after" ON public.one_time_key_package USING btree ("notAfter");

--
-- Name: IDX_push_envelope_device; Type: INDEX
--

CREATE INDEX "IDX_push_envelope_device" ON public.push_envelope USING btree ("userId", "deviceId", "createdAt");

--
-- Name: IDX_push_token_mail_check; Type: INDEX
--

CREATE INDEX "IDX_push_token_mail_check" ON public.push_token USING btree ("userId", "deviceId") WHERE ("mailCheck" AND ((platform)::text = 'ios'::text));

--
-- Name: IDX_push_token_token; Type: INDEX
--

CREATE INDEX "IDX_push_token_token" ON public.push_token USING btree (token);

--
-- Name: IDX_push_token_voip_token; Type: INDEX
--

CREATE INDEX "IDX_push_token_voip_token" ON public.push_token USING btree ("voipToken") WHERE ("voipToken" IS NOT NULL);

--
-- Name: IDX_queued_message_payloadId; Type: INDEX
--

CREATE INDEX "IDX_queued_message_payloadId" ON public.queued_message USING btree ("payloadId") WHERE ("payloadId" IS NOT NULL);

--
-- Name: IDX_queued_payload_groupId; Type: INDEX
--

CREATE INDEX "IDX_queued_payload_groupId" ON public.queued_payload USING btree ("groupId");

--
-- Name: IDX_uninvited_entries_firstSeenAt; Type: INDEX
--

CREATE INDEX "IDX_uninvited_entries_firstSeenAt" ON public.uninvited_entries USING btree ("firstSeenAt");

--
-- Name: UQ_dm_group_membership_intervals_open; Type: INDEX
--

CREATE UNIQUE INDEX "UQ_dm_group_membership_intervals_open" ON public.dm_group_membership_intervals USING btree ("groupId", "userId") WHERE ("leftAt" IS NULL);

--
-- Name: idx_dgm_kicked_pending; Type: INDEX
--

CREATE INDEX idx_dgm_kicked_pending ON public.dm_device_group_memberships USING btree ("kickedAt") WHERE ((status = 'pending'::public.dm_device_group_memberships_status_enum) AND ("kickedAt" IS NOT NULL));

--
-- Name: idx_dm_groups_distribution_channel; Type: INDEX
--

CREATE UNIQUE INDEX idx_dm_groups_distribution_channel ON public.dm_groups USING btree ("distributionChannelId") WHERE ("distributionChannelId" IS NOT NULL);

--
-- Name: idx_dm_groups_distribution_workspace; Type: INDEX
--

CREATE UNIQUE INDEX idx_dm_groups_distribution_workspace ON public.dm_groups USING btree ("distributionWorkspaceId") WHERE ("distributionWorkspaceId" IS NOT NULL);

--
-- Name: idx_dm_groups_one_live_self_per_account; Type: INDEX
--

CREATE UNIQUE INDEX idx_dm_groups_one_live_self_per_account ON public.dm_groups USING btree ("createdBy") WHERE (((kind)::text = 'self'::text) AND ("deletedAt" IS NULL));

--
-- Name: idx_group_invites_group; Type: INDEX
--

CREATE INDEX idx_group_invites_group ON public.group_invites USING btree ("groupId");

--
-- Name: idx_group_invites_token; Type: INDEX
--

CREATE UNIQUE INDEX idx_group_invites_token ON public.group_invites USING btree (token);

--
-- Data for Name: mail_check_round; Type: TABLE DATA
--

INSERT INTO public.mail_check_round ("id", "slot") VALUES ('1', '0');
