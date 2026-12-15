/// <reference types="jest" />

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { getMetadataArgsStorage } from 'typeorm';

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
  'DeviceSignatureKey.deviceId',
  'DeviceSignatureKey.id',
  'DeviceSignatureKey.signatureKey',
  'DeviceSignatureKey.userId',
  'KeyPackage.deviceAppVersion',
  'KeyPackage.deviceId',
  'KeyPackage.deviceName',
  'KeyPackage.deviceOs',
  'KeyPackage.id',
  'KeyPackage.keyPackage',
  'KeyPackage.notificationChannels',
  'KeyPackage.notificationState',
  'KeyPackage.pushOutcome',
  'KeyPackage.userId',
  'NotificationPreference.disabledCategories',
  'NotificationPreference.enabledCategories',
  'NotificationPreference.userId',
  'OneTimeKeyPackage.deviceId',
  'OneTimeKeyPackage.id',
  'OneTimeKeyPackage.keyPackage',
  'OneTimeKeyPackage.userId',
  'PinVerifier.id',
  'PinVerifier.salt',
  'PinVerifier.userId',
  'PinVerifier.verifier',
  'PushToken.deviceId',
  'PushToken.id',
  'PushToken.locale',
  'PushToken.platform',
  'PushToken.pushSecret',
  'PushToken.sessionId',
  'PushToken.token',
  'PushToken.userId',
  'PushToken.voipToken',
  'RevokedDevice.deviceId',
  'RevokedDevice.id',
  'RevokedDevice.reason',
  'RevokedDevice.userId',
  'device_routes_owed.deviceId',
  'device_routes_owed.groupIds',
  'device_routes_owed.id',
  'device_routes_owed.userId',
  'dm_device_group_memberships.deviceId',
  'dm_device_group_memberships.groupId',
  'dm_device_group_memberships.id',
  'dm_device_group_memberships.skippedReason',
  'dm_device_group_memberships.userId',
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
  'pin_reset_attempt.attempt',
  'pin_reset_attempt.state',
  'pin_reset_attempt.userId',
  'push_delivery_daily.code',
  'push_delivery_daily.kind',
  'push_delivery_daily.outcome',
  'push_delivery_daily.platform',
  'push_envelope.collapseKey',
  'push_envelope.deviceId',
  'push_envelope.id',
  'push_envelope.payload',
  'push_envelope.userId',
  'queued_message.content',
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

const STRING_LIKE = new Set(['varchar', 'text', 'jsonb', 'json', 'simple-json', 'uuid', 'char']);

function allEntityColumns(): string[] {
  const dir = __dirname;
  for (const file of readdirSync(dir)) {
    // Loading every entity registers its metadata, the same set the application's data source uses.
    if (file.endsWith('.entity.ts')) require(join(dir, file));
  }
  const storage = getMetadataArgsStorage();
  const out: string[] = [];
  for (const col of storage.columns) {
    const table = storage.tables.find((t) => t.target === col.target);
    if (!table) continue;
    const type = typeof col.options.type === 'string' ? col.options.type : undefined;
    // No explicit type: TypeORM derives it from the declared property type (emitted as design:type).
    const designType: unknown = Reflect.getMetadata(
      'design:type',
      (col.target as { prototype: object }).prototype,
      col.propertyName
    );
    const stringLike = type === undefined ? designType === String : STRING_LIKE.has(type);
    if (!stringLike) continue;
    // `@Entity()` with no name: TypeORM's default naming turns the class name into the table.
    const tableName = table.name ?? (table.target as { name: string }).name;
    out.push(`${tableName}.${col.options.name ?? col.propertyName}`);
  }
  return out.sort();
}

describe('every string-like column of chat-delivery is reviewed for a media citation', () => {
  const columns = allEntityColumns();

  it('finds the entities (a vacuous scan would pass anything)', () => {
    expect(columns.length).toBeGreaterThan(40);
    expect(columns).toContain('dm_groups.imageMediaId');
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
