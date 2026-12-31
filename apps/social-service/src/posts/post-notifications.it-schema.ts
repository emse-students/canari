import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * The migrations that add a column to `post_notifications` and need nothing else. Each takes ITS type
 * from the file every estate ran, never from a spec's guess: a hand-written `"associationId"
 * varchar` let #3019 ship a `uuid ~* text` comparison that answered 500 on dev's real `uuid`
 * column while its spec stayed green.
 */
const POST_NOTIFICATIONS_MIGRATIONS = [
  '061_post_notifications_association_identity.sql',
  '117_post_notifications_meta.sql',
] as const;

/**
 * Builds `post_notifications` in the current `search_path` as the estates hold it: the columns no
 * migration adds (TypeORM created them before migrations existed - `\d post_notifications` on dev,
 * 2026-11-04), then the column migrations above, read from `src/migrations`.
 *
 * The two other migrations on the table are the CALLER's to apply in its own migration loop: 126
 * (the bell's index) and 132 (`commentId`), which alters `read_grant_journal` and so must run after
 * 078. A spec that reads the bell through its entity needs 132.
 */
export async function createPostNotificationsTable(
  q: (sql: string) => Promise<unknown>
): Promise<void> {
  await q(`
    CREATE TABLE post_notifications (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "recipientId" varchar NOT NULL, type varchar NOT NULL, "postId" varchar NOT NULL,
      "actorId" varchar NOT NULL, "actorName" varchar, text varchar NOT NULL,
      read boolean NOT NULL DEFAULT false, "createdAt" timestamp NOT NULL DEFAULT now());
  `);
  for (const file of POST_NOTIFICATIONS_MIGRATIONS) {
    await q(readFileSync(join(__dirname, '..', 'migrations', file), 'utf8'));
  }
  // The entity maps `expiresAt` (migration 262), so every SELECT through it names the column. Migration
  // 262 itself cannot run here (it also alters tables these specs do not build, and creates the stamping
  // trigger, which reads `platform_config`); the column is added the way 262 adds it, nullable, and the
  // trigger is proven against a real schema by `262_retention_expires_at.integration.spec.ts`.
  await q(`ALTER TABLE post_notifications ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ NULL`);
  // A gated bell row (`BELL_ROW_GATE`) is written only for a reader whose category is on.
  await createNotificationPreferenceTable(q);
}

/**
 * Makes sure what the bell's TARGET gates read exists (`bell-row-gates.ts`, `targetBoundRowShownSql`):
 * the bell's one statement names the events, their co-organisers, the booking spaces and the forms
 * whatever kinds a reader holds, so a spec that reads the bell needs them even when it writes none.
 * Run AFTER the spec's own tables and migrations (071 and 078 among them, which the event predicate
 * reads), over the `users` and `association_members` tables the spec built (and its `post_notifications`,
 * when it has one rather than reading rows from a `VALUES` list): every table is `IF NOT EXISTS` and every column `ADD COLUMN IF NOT EXISTS`, so a spec that
 * built one of them richer keeps it, and the reach columns come from migration 165, the file every
 * estate ran.
 */
export async function createBellTargetTables(q: (sql: string) => Promise<unknown>): Promise<void> {
  await q(`
    ALTER TABLE IF EXISTS post_notifications ADD COLUMN IF NOT EXISTS meta jsonb;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS admin boolean NOT NULL DEFAULT false;
    ALTER TABLE association_members ADD COLUMN IF NOT EXISTS permissions int NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS association_calendar_events (id uuid PRIMARY KEY);
    ALTER TABLE association_calendar_events
      ADD COLUMN IF NOT EXISTS id uuid,
      ADD COLUMN IF NOT EXISTS "associationId" uuid,
      ADD COLUMN IF NOT EXISTS title varchar(200),
      ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'validated';
    CREATE TABLE IF NOT EXISTS association_calendar_event_co_owners (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_id uuid NOT NULL, association_id uuid NOT NULL);
    -- The estates' key (migration 074): the bell's party gate probes it per row.
    CREATE UNIQUE INDEX IF NOT EXISTS "UQ_calendar_event_co_owner"
      ON association_calendar_event_co_owners (event_id, association_id);
    -- What the bell's gate of a pending association request reads (migration 246); the erasure also names its requester and decider columns.
    CREATE TABLE IF NOT EXISTS association_creation_requests (id uuid PRIMARY KEY);
    ALTER TABLE association_creation_requests
      ADD COLUMN IF NOT EXISTS "bdeId" uuid,
      ADD COLUMN IF NOT EXISTS "requesterId" varchar(255),
      ADD COLUMN IF NOT EXISTS "decidedBy" varchar(255),
      ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'pending';
    CREATE TABLE IF NOT EXISTS booking_spaces (id uuid PRIMARY KEY);
    ALTER TABLE booking_spaces
      ADD COLUMN IF NOT EXISTS "associationId" uuid,
      ADD COLUMN IF NOT EXISTS "ownerId" varchar,
      ADD COLUMN IF NOT EXISTS name varchar,
      ADD COLUMN IF NOT EXISTS discoverability varchar NOT NULL DEFAULT 'listed',
      ADD COLUMN IF NOT EXISTS audience jsonb;
    -- What the bell's gate of a new booking joins (booking_new, bell-row-gates.ts).
    CREATE TABLE IF NOT EXISTS booking_resources (id uuid PRIMARY KEY);
    ALTER TABLE booking_resources ADD COLUMN IF NOT EXISTS "spaceId" uuid;
    CREATE TABLE IF NOT EXISTS bookings (id uuid PRIMARY KEY);
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS "resourceId" uuid;
    CREATE TABLE IF NOT EXISTS forms (id uuid PRIMARY KEY);
    ALTER TABLE forms
      ADD COLUMN IF NOT EXISTS "ownerId" varchar(255),
      ADD COLUMN IF NOT EXISTS "associationId" uuid,
      ADD COLUMN IF NOT EXISTS title varchar,
      -- The question put to a form left open (form_stale_open's gate, stale-open-forms.ts).
      ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'published',
      ADD COLUMN IF NOT EXISTS "deletedAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "closedAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "staleAskedAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "staleKeptAt" timestamptz,
      -- The cash answers waiting (form_cash_pending's gate, cash-pending-notice.ts).
      ADD COLUMN IF NOT EXISTS "cashPendingToldAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "cashPendingToldIds" uuid[];
    -- The answers the refund and cash notices' gates read (bell-row-gates.ts).
    CREATE TABLE IF NOT EXISTS submissions (id uuid PRIMARY KEY);
    ALTER TABLE submissions
      ADD COLUMN IF NOT EXISTS "formId" uuid,
      ADD COLUMN IF NOT EXISTS "paymentStatus" varchar NOT NULL DEFAULT 'free',
      ADD COLUMN IF NOT EXISTS "lydiaVendorToken" varchar(256),
      -- What the account erasure writes on an answer (account-erasure.ts): a suite that runs the
      -- erasure on this schema executes its statements on every table present, so a table here
      -- carries every column they name, typed as the entity declares it.
      ADD COLUMN IF NOT EXISTS "userId" varchar(255),
      ADD COLUMN IF NOT EXISTS answers jsonb NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS "respondentIdentity" jsonb,
      ADD COLUMN IF NOT EXISTS "paymentSettledBy" varchar(64),
      -- A manager's review of an answer (migration 252): the erasure nulls it with the answer.
      ADD COLUMN IF NOT EXISTS "reviewStatus" varchar(16),
      ADD COLUMN IF NOT EXISTS "reviewNote" text,
      ADD COLUMN IF NOT EXISTS "reviewedBy" varchar(255),
      ADD COLUMN IF NOT EXISTS "reviewedAt" timestamptz,
      -- The guests' names of a several-seat answer (migration 255): the erasure nulls them.
      ADD COLUMN IF NOT EXISTS "seatNames" jsonb;
    -- A payment delegation request (delegation_requested's gate).
    CREATE TABLE IF NOT EXISTS associations (id uuid PRIMARY KEY);
    ALTER TABLE associations
      ADD COLUMN IF NOT EXISTS "paymentParentAssociationId" uuid,
      ADD COLUMN IF NOT EXISTS "paymentDelegationStatus" varchar(20),
      ADD COLUMN IF NOT EXISTS "paymentDelegationRequestedAt" timestamptz,
      -- The cash gate drops an archived association's form; the refund gate reads who holds the
      -- Business (HELD_BUSINESSES_SQL, lydia-account-bridge.ts).
      ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "lydiaAccountId" varchar(256),
      ADD COLUMN IF NOT EXISTS "lydiaBusinessKeyCiphertext" text,
      ADD COLUMN IF NOT EXISTS "lydiaOnboardingComplete" boolean NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS lydia_account_bridges ("associationId" uuid PRIMARY KEY,
      "historicalVendorToken" varchar(256) NOT NULL, "enrolledVendorToken" varchar(256),
      state varchar(16) NOT NULL DEFAULT 'historical', "standbyKeyCiphertext" text,
      "standbyReady" boolean NOT NULL DEFAULT false);
    -- The two admin queue notices' gates (admin-queue-sql.ts). The estates' reports table was
    -- created by TypeORM (ContentReport): EVERY column of the entity is here, not only those the
    -- gates read - a suite that runs the account erasure on this schema executes its statements on
    -- the table once it exists, and a column missing here aborts that erasure (2026-11-18).
    CREATE TABLE IF NOT EXISTS content_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    ALTER TABLE content_reports
      ADD COLUMN IF NOT EXISTS "reporterId" varchar NOT NULL DEFAULT 'it-reporter',
      ADD COLUMN IF NOT EXISTS "contentType" varchar(30) NOT NULL DEFAULT 'post',
      ADD COLUMN IF NOT EXISTS "contentId" varchar NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS reason varchar(50) NOT NULL DEFAULT 'other',
      ADD COLUMN IF NOT EXISTS details text,
      ADD COLUMN IF NOT EXISTS status varchar(20) NOT NULL DEFAULT 'pending',
      ADD COLUMN IF NOT EXISTS "reviewedBy" varchar,
      ADD COLUMN IF NOT EXISTS "reviewedAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "reportedUserId" varchar,
      ADD COLUMN IF NOT EXISTS "carriedText" varchar(400),
      ADD COLUMN IF NOT EXISTS "createdAt" timestamp NOT NULL DEFAULT now();
    -- A reported community nickname's notice (community_nickname_report, owner, 2026-12-01) reads
    -- the community's members and roles. A FULL COPY of the two entities' columns, not the four the
    -- gate reads, on purpose: a suite that runs the account erasure on this schema executes its
    -- statements on these tables once they exist, and a column missing here aborts that erasure.
    -- (The simple-array columns are comma-separated text, as production holds them.)
    CREATE TABLE IF NOT EXISTS channel_roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    ALTER TABLE channel_roles
      ADD COLUMN IF NOT EXISTS "workspaceId" uuid,
      ADD COLUMN IF NOT EXISTS name varchar NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS priority int NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS permissions text NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS "displayLabel" varchar(40),
      ADD COLUMN IF NOT EXISTS "createdAt" timestamp NOT NULL DEFAULT now();
    CREATE TABLE IF NOT EXISTS channel_members (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    ALTER TABLE channel_members
      ADD COLUMN IF NOT EXISTS "workspaceId" uuid,
      ADD COLUMN IF NOT EXISTS "userId" varchar(255),
      ADD COLUMN IF NOT EXISTS "roleIds" text NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS "notifLevels" jsonb NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS "sortOrder" int NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "readMarks" jsonb NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS "clearedMarks" jsonb NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS "admissionVoucher" text,
      ADD COLUMN IF NOT EXISTS nickname varchar(100),
      ADD COLUMN IF NOT EXISTS "nicknameSetBy" varchar(255),
      ADD COLUMN IF NOT EXISTS "nicknameSetAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "createdAt" timestamp NOT NULL DEFAULT now(),
      ADD COLUMN IF NOT EXISTS "updatedAt" timestamp NOT NULL DEFAULT now();
  `);
  // The tables the refused Lydia credential notice's gate reads (`admin_lydia_credential_refused`) AND
  // the account erasure anonymises: the real migration, never a hand copy that could drift from it.
  await q(
    readFileSync(join(__dirname, '..', 'migrations', '244_lydia_credentials_vault.sql'), 'utf8')
  );
  // core-service's queue, from the file every estate ran (its `profile_changes` line needs the table).
  await q(
    `CREATE TABLE IF NOT EXISTS profile_changes (id uuid PRIMARY KEY DEFAULT gen_random_uuid())`
  );
  await q(
    readFileSync(
      join(__dirname, '../../../core-service/src/migrations/010_profile_correction_requests.sql'),
      'utf8'
    )
  );
  // The Alumni duplicates' queue (admin-queue-sql.ts): the merge trace (028, 029) and the flags (031).
  for (const file of [
    '028_alumni_link_and_merges.sql',
    '029_alumni_merge_marks.sql',
    '031_alumni_duplicate_flags.sql',
  ]) {
    await q(readFileSync(join(__dirname, '../../../core-service/src/migrations', file), 'utf8'));
  }
  await q(
    readFileSync(join(__dirname, '..', 'migrations', '165_institution_event_reach.sql'), 'utf8')
  );
}

/**
 * Builds chat-delivery's `notification_preference` from the files the estates ran - its migration
 * 028 and 047 (the opt-in categories, "Suggestions" off until turned on), the same database on every
 * estate. Idempotent, so a spec may build it through more than one helper.
 */
export async function createNotificationPreferenceTable(
  q: (sql: string) => Promise<unknown>
): Promise<void> {
  for (const file of ['028_notification_preferences.sql', '047_notification_opt_in.sql']) {
    await q(
      readFileSync(join(__dirname, '../../../chat-delivery-service/src/migrations', file), 'utf8')
    );
  }
}

/**
 * Turns the PUSH of "Suggestions" on for each of `userIds` - opt-in since 2026-11-10 - as a
 * `1.6.10` save of that switch writes it.
 */
export async function turnSuggestionPushOn(
  q: (sql: string, params?: unknown[]) => Promise<unknown>,
  userIds: readonly string[]
): Promise<void> {
  for (const id of userIds) {
    await q(
      `INSERT INTO notification_preference ("userId", "enabledCategories") VALUES ($1, '["suggestions"]')
       ON CONFLICT ("userId") DO UPDATE SET "enabledCategories" = '["suggestions"]'`,
      [id]
    );
  }
}

/**
 * Switches "Suggestions dans l'app" OFF for each of `userIds` (on by default, owner's "Deux niveaux"
 * of 2026-11-11) - the alpha.1 switch's "off" row, which also silences the push.
 */
export async function turnSuggestionsOffInApp(
  q: (sql: string, params?: unknown[]) => Promise<unknown>,
  userIds: readonly string[]
): Promise<void> {
  for (const id of userIds) {
    await q(
      `INSERT INTO notification_preference ("userId", "disabledCategories") VALUES ($1, '["suggestions"]')
       ON CONFLICT ("userId") DO UPDATE SET "disabledCategories" = '["suggestions"]'`,
      [id]
    );
  }
}

/**
 * Builds what the DAILY PUSH CAP reads (engagement WP-8): `engagement_push_days` (migration 157),
 * the weekly trend counters its GC also prunes (migration 163), chat-delivery's
 * `notification_preference` (its migrations 028 and 047, the same database on every estate) - all read from
 * the files the estates ran - and the two chat-delivery tables the claim's device floor reads,
 * `push_token` and `key_package`, which no migration creates (TypeORM did): only the columns the
 * claim reads, typed as the entities type them. Every spec that sends a COUNTED type through the
 * real notification service needs them since the cap widened (owner, 2026-11-10): without them the
 * claim fails, and a failed claim pushes nobody. A reader needs a device ({@link givePushDevices})
 * to be pushed a type with a floor.
 */
export async function createEngagementPushCapTables(
  q: (sql: string) => Promise<unknown>
): Promise<void> {
  for (const file of ['157_engagement_push_days.sql', '163_campus_trend_weeks.sql']) {
    await q(readFileSync(join(__dirname, '..', 'migrations', file), 'utf8'));
  }
  await createNotificationPreferenceTable(q);
  await q(`
    CREATE TABLE IF NOT EXISTS push_token (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "userId" varchar(255) NOT NULL, "deviceId" varchar NOT NULL);
    CREATE TABLE IF NOT EXISTS key_package (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "userId" varchar(255) NOT NULL, "deviceId" varchar NOT NULL,
      "deviceAppVersion" varchar(32), UNIQUE ("userId", "deviceId"));
  `);
}

/**
 * Gives each of `userIds` one push device: a token, and a key package reporting `version` (NULL: a
 * build never reported, which the floor keeps, as chat-delivery does).
 */
export async function givePushDevices(
  q: (sql: string, params?: unknown[]) => Promise<unknown>,
  userIds: readonly string[],
  version: string | null = null
): Promise<void> {
  for (const userId of userIds) {
    await q(`INSERT INTO push_token ("userId", "deviceId") VALUES ($1, 'd1')`, [userId]);
    await q(
      `INSERT INTO key_package ("userId", "deviceId", "deviceAppVersion") VALUES ($1, 'd1', $2)`,
      [userId, version]
    );
  }
}
