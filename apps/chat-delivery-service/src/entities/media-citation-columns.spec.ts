/// <reference types="jest" />

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DefaultNamingStrategy, getMetadataArgsStorage } from 'typeorm';

/**
 * The media-id citations of this service, as a CLOSED list. The classification pass (social-service)
 * reads every column of its own database generically, but asks THIS service over
 * `POST internal/media-references` for what it holds, and that route answers from ONE column:
 * `dm_groups.imageMediaId`. A column that can carry a media id and is not asked about reads as
 * "cited by nothing", and the entry it names is classified ephemeral and swept. So every
 * string-like or json column here is reviewed by name: a new one FAILS this spec until somebody
 * decides, in the lists below, whether it can hold a media id (then the route must ask about it).
 */
const CITES_A_MEDIA_ID = new Set(['dm_groups.imageMediaId']);

/**
 * Reviewed 2026-12-15: none of these can hold a media-service id (identifiers of users, devices,
 * groups and messages, ciphertext, keys, tokens, push and routing state, counters and labels).
 * Message payloads are MLS ciphertext: a media reference inside one is opaque to the server by
 * design, and is the citing row's business in the social-service tables.
 */
const CANNOT_HOLD_A_MEDIA_ID = new Set<string>([
  'device_signature_key.deviceId',
  'device_signature_key.id',
  'device_signature_key.signatureKey',
  'device_signature_key.userId',
  'key_package.deviceAppVersion',
  'key_package.deviceId',
  'key_package.deviceName',
  'key_package.deviceOs',
  'key_package.id',
  'key_package.keyPackage',
  'key_package.notificationChannels',
  'key_package.notificationState',
  'key_package.pushOutcome',
  'key_package.userId',
  'notification_preference.disabledCategories',
  'notification_preference.enabledCategories',
  'notification_preference.userId',
  'one_time_key_package.deviceId',
  'one_time_key_package.id',
  'one_time_key_package.keyPackage',
  'one_time_key_package.userId',
  'pin_verifier.id',
  'pin_verifier.salt',
  'pin_verifier.userId',
  'pin_verifier.verifier',
  'pin_verifier.verifierScheme',
  'push_token.deviceId',
  'push_token.id',
  'push_token.locale',
  'push_token.platform',
  'push_token.pushSecret',
  'push_token.sessionId',
  'push_token.token',
  'push_token.userId',
  'push_token.voipToken',
  'revoked_device.deviceId',
  'revoked_device.id',
  'revoked_device.reason',
  'revoked_device.userId',
  'device_routes_owed.deviceId',
  'device_routes_owed.groupIds',
  'device_routes_owed.id',
  'device_routes_owed.userId',
  'dm_device_group_memberships.deviceId',
  'dm_device_group_memberships.groupId',
  'dm_device_group_memberships.id',
  'dm_device_group_memberships.skippedReason',
  'dm_device_group_memberships.userId',
  'dm_group_departures.groupId',
  'dm_group_departures.id',
  'dm_group_departures.noticeId',
  'dm_group_departures.userId',
  'dm_group_last_message.groupId',
  'dm_group_members.groupId',
  'dm_group_members.id',
  'dm_group_members.notifLevel',
  'dm_group_members.userId',
  'dm_group_membership_intervals.groupId',
  'dm_group_membership_intervals.id',
  'dm_group_membership_intervals.userId',
  'dm_groups.createdBy',
  'dm_groups.distributionChannelId',
  'dm_groups.distributionWorkspaceId',
  'dm_groups.id',
  'dm_groups.kind',
  'dm_ended_feed_cursors.deviceId',
  'dm_ended_feed_cursors.userId',
  'dm_group_endings.groupId',
  'dm_group_endings.reason',
  'dm_group_endings.userId',
  'dm_groups.name',
  'dm_join_ask_pushes.groupId',
  'dm_join_ask_pushes.userId',
  'dm_revoked_device_groups.deviceId',
  'dm_revoked_device_groups.groupId',
  'dm_revoked_device_groups.userId',
  'dm_seat_evictions.groupId',
  'dm_seat_evictions.userId',
  'dm_sent_frame_receipt.groupId',
  'dm_sent_frame_receipt.messageId',
  'dm_sent_frame_receipt.protoSha256',
  'dm_sent_frame_receipt.senderDeviceId',
  'dm_sent_frame_receipt.senderId',
  'dm_user_dismissed_groups.groupId',
  'dm_user_dismissed_groups.id',
  'dm_user_dismissed_groups.userId',
  'group_invites.createdBy',
  'group_invites.groupId',
  'group_invites.id',
  'group_invites.token',
  'mls_commit_log.commit',
  'mls_commit_log.groupId',
  'mls_commit_log.id',
  'mls_commit_log.senderDeviceId',
  'mls_group_info.groupId',
  'mls_group_info.groupInfo',
  'mls_group_info.writtenBy',
  'pin_reset_attempt.attempt',
  'pin_reset_attempt.state',
  'pin_reset_attempt.userId',
  'push_delivery_daily.code',
  'push_delivery_daily.kind',
  'push_delivery_daily.outcome',
  'push_delivery_daily.platform',
  'push_wake_daily.app_version',
  'push_wake_daily.code',
  'push_wake_daily.kind',
  'push_wake_daily.notification_state',
  'push_wake_daily.outcome',
  'push_wake_daily.platform',
  'push_envelope.collapseKey',
  'push_envelope.deviceId',
  'push_envelope.id',
  'push_envelope.payload',
  'push_envelope.userId',
  'queued_message.deviceId',
  'queued_message.groupId',
  'queued_message.id',
  'queued_message.payloadId',
  'queued_message.proto',
  'queued_message.ratchetTree',
  'queued_message.recipientId',
  'queued_message.senderDeviceId',
  'queued_message.senderId',
  'queued_message.type',
  'queued_payload.groupId',
  'queued_payload.id',
  'queued_payload.proto',
  'report_accusations.itemId',
  'report_accusations.report',
  'report_accusations.state',
  'uninvited_entries.entrantUserDevice',
  'uninvited_entries.epoch',
  'uninvited_entries.groupId',
  'uninvited_entries.kind',
  'uninvited_entries.watchedFrom',
]);

/** Column types that can hold text: every one of them is reviewed by name in the lists above. */
const STRING_LIKE = new Set(['varchar', 'text', 'jsonb', 'json', 'simple-json', 'uuid', 'char']);

/**
 * Column types that CANNOT hold a media id (numbers, booleans, instants, enums, bytes). A POSITIVE
 * allowlist: a type in neither set fails the spec, so a new exotic type (citext, an array, a custom
 * type) is decided by a human instead of being skipped silently.
 */
const NON_STRING = new Set([
  'int',
  'int2',
  'int4',
  'int8',
  'integer',
  'smallint',
  'bigint',
  'float',
  'float4',
  'float8',
  'double precision',
  'real',
  'numeric',
  'decimal',
  'boolean',
  'bool',
  'timestamp',
  'timestamptz',
  'timestamp with time zone',
  'timestamp without time zone',
  'date',
  'enum',
  'bytea',
  'increment',
]);

/** A TypeScript property type TypeORM maps without an explicit `type` (emitted as design:type). */
const NON_STRING_DESIGN_TYPES = new Set<unknown>([Number, Boolean, Date]);

type Scan = { stringLike: string[]; unknownType: string[] };

/** The real table name: an explicit `@Entity('name')`, else TypeORM's default naming of the class. */
function tableNameOf(table: { name?: string; target: unknown }): string {
  return (
    table.name ??
    new DefaultNamingStrategy().tableName((table.target as { name: string }).name, undefined)
  );
}

function scanEntityColumns(): Scan & { tables: string[] } {
  const dir = __dirname;
  for (const file of readdirSync(dir)) {
    // Loading every entity registers its metadata, the same set the application's data source uses.
    if (file.endsWith('.entity.ts')) require(join(dir, file));
  }
  const storage = getMetadataArgsStorage();
  const out: Scan & { tables: string[] } = { stringLike: [], unknownType: [], tables: [] };
  for (const table of storage.tables) out.tables.push(tableNameOf(table));
  for (const col of storage.columns) {
    const table = storage.tables.find((t) => t.target === col.target);
    if (!table) continue;
    const name = `${tableNameOf(table)}.${col.options.name ?? col.propertyName}`;
    const declared = col.options.type;
    // No explicit type: TypeORM derives it from the declared property type (emitted as design:type).
    const effective: unknown =
      declared ??
      (col.options.enum ? 'enum' : undefined) ??
      Reflect.getMetadata(
        'design:type',
        (col.target as { prototype: object }).prototype,
        col.propertyName
      );
    if (effective === String || (typeof effective === 'string' && STRING_LIKE.has(effective))) {
      out.stringLike.push(name);
    } else if (
      NON_STRING_DESIGN_TYPES.has(effective) ||
      (typeof effective === 'string' && NON_STRING.has(effective))
    ) {
      continue;
    } else {
      out.unknownType.push(
        `${name} (${String(typeof effective === 'function' ? (effective as { name: string }).name : effective)})`
      );
    }
  }
  out.stringLike.sort();
  return out;
}

/** Every `CREATE TABLE` of the baseline and the migrations: the tables that really exist. */
function createdTables(): Set<string> {
  const root = join(__dirname, '..');
  const files = [
    join(root, 'baseline', 'baseline.sql'),
    ...readdirSync(join(root, 'migrations'))
      .filter((f) => f.endsWith('.sql'))
      .map((f) => join(root, 'migrations', f)),
  ];
  const names = new Set<string>();
  for (const file of files) {
    // Line comments are dropped first: a comment may quote `CREATE TABLE IF NOT EXISTS (...)`.
    const sql = readFileSync(file, 'utf8').replace(/--[^\n]*/g, '');
    for (const m of sql.matchAll(
      /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:public\.)?"?([A-Za-z_0-9]+)"?/gi
    )) {
      names.add(m[1]);
    }
  }
  return names;
}

/**
 * Tables that exist only through raw SQL (no entity maps them), so the entity scan cannot see their
 * columns. Each is listed by name with the reason it needs no media citation review; a table that
 * appears in the SQL without an entity and is not listed here is decided by a human.
 */
const RAW_SQL_TABLES_WITHOUT_ENTITY: ReadonlySet<string> = new Set([
  // none today: every table of the baseline and the migrations is mapped by an entity
]);

describe('every string-like column of chat-delivery is reviewed for a media citation', () => {
  const scan = scanEntityColumns();
  const columns = scan.stringLike;

  it('finds the entities (a vacuous scan would pass anything)', () => {
    expect(columns.length).toBeGreaterThan(40);
    expect(columns).toContain('dm_groups.imageMediaId');
  });

  it('knows the type of every column: a type in neither list is decided by a human', () => {
    expect(scan.unknownType).toEqual([]);
  });

  it('names real tables: every entity table exists in the baseline or a migration', () => {
    const created = createdTables();
    expect(scan.tables.filter((t) => !created.has(t))).toEqual([]);
  });

  it('has no table created by raw SQL that no entity maps (its columns would escape the review)', () => {
    const mapped = new Set(scan.tables);
    const orphanTables = [...createdTables()].filter(
      (t) => !mapped.has(t) && !RAW_SQL_TABLES_WITHOUT_ENTITY.has(t)
    );
    expect(orphanTables).toEqual([]);
  });

  it('has no column that is neither a known citation nor reviewed as unable to hold one', () => {
    const unreviewed = columns.filter(
      (c) => !CITES_A_MEDIA_ID.has(c) && !CANNOT_HOLD_A_MEDIA_ID.has(c)
    );
    expect(unreviewed).toEqual([]);
  });

  it('keeps the reviewed list free of columns that no longer exist', () => {
    const known = new Set(columns);
    const stale = [...CITES_A_MEDIA_ID, ...CANNOT_HOLD_A_MEDIA_ID].filter((c) => !known.has(c));
    expect(stale).toEqual([]);
  });
});
