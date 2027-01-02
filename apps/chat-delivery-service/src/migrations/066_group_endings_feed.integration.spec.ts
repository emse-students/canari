/// <reference types="jest" />

/**
 * MIGRATION 066 AND THE ENDINGS FEED, AGAINST A REAL POSTGRESQL (backlog
 * `conversations-ended-groups-feed-for-banners`): a deletion or an exclusion that happens while a
 * device is away is served to it ONCE, by a sequence cursor that only an acknowledgement moves; a
 * re-admission or a self-dismissal is never named; a device's first read is owed nothing; the rows
 * every device consumed are pruned.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, like every chat-delivery integration spec.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import type Redis from 'ioredis';
import { Group } from '../entities/group.entity';
import { GroupMember } from '../entities/group-member.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';
import { UserDismissedGroup } from '../entities/user-dismissed-group.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { QueuedPayload } from '../entities/queued-payload.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { SeatEviction } from '../entities/seat-eviction.entity';
import { JoinAskPush } from '../entities/join-ask-push.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { SentFrameReceipt } from '../entities/sent-frame-receipt.entity';
import { UninvitedEntry } from '../entities/uninvited-entry.entity';
import { GroupLastMessage } from '../entities/group-last-message.entity';
import { GroupDeparture } from '../entities/group-departure.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { endGroupMembership } from '../utils/group-membership';
import { tombstoneGroupsIf } from '../utils/group-purge';
import { acknowledgeEndedFeed, readEndedFeed } from '../utils/group-endings';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;
const MIGRATION = readFileSync(join(__dirname, '066_group_endings_feed.sql'), 'utf8');

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';
const G3 = '33333333-3333-4333-8333-333333333333';

maybe('migration 066 (the endings feed) against PostgreSQL', () => {
  jest.setTimeout(60_000);
  const schema = `endings_feed_it_${Date.now()}`;
  let admin: Client;
  let ds: DataSource;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);
  const redis = { del: jest.fn().mockResolvedValue(1) } as unknown as Redis;

  const group = (id: string) =>
    q(
      `INSERT INTO dm_groups (id, name, "isGroup", "createdBy") VALUES ($1, 'g', true, 'u1')
       ON CONFLICT DO NOTHING`,
      [id]
    );
  const seat = async (groupId: string, userId: string, awaiting = false) => {
    await q(
      `INSERT INTO dm_group_members ("groupId", "userId", "awaitingAdmission") VALUES ($1, $2, $3)`,
      [groupId, userId, awaiting]
    );
    await q(`INSERT INTO dm_group_membership_intervals ("groupId", "userId") VALUES ($1, $2)`, [
      groupId,
      userId,
    ]);
  };
  const exclude = (groupId: string, userId: string) =>
    ds.manager.transaction((tx) => endGroupMembership(tx, groupId, userId));
  /** A device is registered to a person by its key package. */
  const register = (userId: string, device: string) =>
    q(
      `INSERT INTO key_package ("userId", "deviceId", "keyPackage")
       SELECT $1::varchar, $2::varchar, 'kp'
        WHERE NOT EXISTS (SELECT 1 FROM key_package WHERE "userId" = $1 AND "deviceId" = $2)`,
      [userId, device]
    );
  const read = async (userId: string, device: string) => {
    await register(userId, device);
    const feed = await readEndedFeed(ds.manager, userId, device);
    return { ...feed, ids: feed.entries.map((e) => `${e.groupId.slice(0, 2)}:${e.reason}`) };
  };

  beforeAll(async () => {
    for (const level of ['log', 'debug', 'error', 'warn'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
    }
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        Group,
        GroupMember,
        GroupMembershipInterval,
        UserDismissedGroup,
        QueuedMessage,
        QueuedPayload,
        DeviceGroupMembership,
        MlsCommitLog,
        MlsGroupInfo,
        GroupInvite,
        SeatEviction,
        JoinAskPush,
        RevokedDeviceGroup,
        SentFrameReceipt,
        UninvitedEntry,
        GroupLastMessage,
        GroupDeparture,
        KeyPackage,
      ],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.synchronize();
    // Applied TWICE: the deploy ledger replays a file whose successor failed.
    await q(MIGRATION);
    await q(MIGRATION);
  }, 60_000);

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
    jest.restoreAllMocks();
  }, 60_000);

  beforeEach(async () => {
    for (const t of [
      'dm_group_endings',
      'dm_ended_feed_cursors',
      'dm_user_dismissed_groups',
      'dm_group_membership_intervals',
      'dm_group_members',
      'key_package',
    ]) {
      await q(`DELETE FROM ${t}`);
    }
    await q(`UPDATE dm_groups SET "deletedAt" = NULL`);
    for (const g of [G1, G2, G3]) await group(g);
  });

  it('a deletion while the app is closed is served at the next boot', async () => {
    await seat(G1, 'u1');
    await seat(G1, 'u2');
    expect((await read('u1', 'phone')).entries).toEqual([]); // first read: the cursor is born
    await tombstoneGroupsIf(ds.manager, redis, [G1], async () => true);
    const feed = await read('u1', 'phone');
    expect(feed.ids).toEqual(['11:deleted']);
    // The other member of the group is told too, on their own device.
    expect((await read('u2', 'laptop')).entries).toEqual([]);
  });

  it('an exclusion is served, a Welcome re-admission is not', async () => {
    await seat(G1, 'u1');
    await seat(G2, 'u1');
    await read('u1', 'phone');
    await exclude(G1, 'u1');
    await exclude(G2, 'u1');
    // Re-admitted into G2 before the device came back (the Welcome re-registers the seat).
    await seat(G2, 'u1');
    const feed = await read('u1', 'phone');
    expect(feed.ids).toEqual(['11:excluded']);
  });

  it('a conversation the person dismissed themselves is never named', async () => {
    await seat(G1, 'u1');
    await read('u1', 'phone');
    await q(`INSERT INTO dm_user_dismissed_groups ("userId", "groupId") VALUES ('u1', $1)`, [G1]);
    await exclude(G1, 'u1');
    expect((await read('u1', 'phone')).entries).toEqual([]);
  });

  it('a seat still awaiting admission holds no banner and records nothing', async () => {
    await seat(G1, 'u1', true);
    await read('u1', 'phone');
    await exclude(G1, 'u1');
    await tombstoneGroupsIf(ds.manager, redis, [G3], async () => true);
    expect(await q(`SELECT 1 FROM dm_group_endings`)).toHaveLength(0);
  });

  it('the cursor advances only once consumed, and only through what was served', async () => {
    await seat(G1, 'u1');
    await seat(G2, 'u1');
    await read('u1', 'phone');
    await exclude(G1, 'u1');
    const first = await read('u1', 'phone');
    // Reading twice without an acknowledgement serves the same thing: an answer lost on the way.
    expect((await read('u1', 'phone')).ids).toEqual(first.ids);
    // A second ending lands AFTER the first answer; the acknowledgement covers only what was served.
    await exclude(G2, 'u1');
    await acknowledgeEndedFeed(ds.manager, 'u1', 'phone', first.through);
    expect((await read('u1', 'phone')).ids).toEqual(['22:excluded']);
    // A value far beyond the head is clamped: it cannot skip an ending that does not exist yet.
    await acknowledgeEndedFeed(ds.manager, 'u1', 'phone', '999999999');
    await seat(G3, 'u1');
    await exclude(G3, 'u1');
    expect((await read('u1', 'phone')).ids).toEqual(['33:excluded']);
  });

  it('a device that is not registered to the person gets an empty feed and no cursor', async () => {
    await seat(G1, 'u1');
    await exclude(G1, 'u1');
    const feed = await readEndedFeed(ds.manager, 'u1', 'junk-device');
    expect(feed.entries).toEqual([]);
    expect(await q(`SELECT 1 FROM dm_ended_feed_cursors`)).toHaveLength(0);
  });

  it('a writer still open when a later one commits is never skipped: the reader waits for it', async () => {
    await seat(G1, 'u1');
    await seat(G2, 'u1');
    await read('u1', 'phone'); // cursor at the head, nothing owed
    // Transaction A takes the lower id and stays OPEN; B takes the higher id and commits.
    const a = ds.createQueryRunner();
    await a.connect();
    await a.startTransaction();
    await endGroupMembership(a.manager, G1, 'u1');
    await exclude(G2, 'u1'); // B: its own transaction, committed
    // The read must WAIT for A (it holds the person's feed lock shared), not serve B alone.
    let settled = false;
    const reading = read('u1', 'phone').then((r) => {
      settled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 700));
    expect(settled).toBe(false);
    await a.commitTransaction();
    await a.release();
    const feed = await reading;
    expect(feed.entries.map((e) => e.groupId.slice(0, 2)).sort()).toEqual(['11', '22']);
    // Acknowledging through the head leaves nothing behind.
    await acknowledgeEndedFeed(ds.manager, 'u1', 'phone', feed.through);
    expect((await read('u1', 'phone')).entries).toEqual([]);
  });

  it('is per device: a new device is owed nothing, another keeps its own cursor, consumed rows go', async () => {
    await seat(G1, 'u1');
    await read('u1', 'phone');
    await read('u1', 'tablet');
    await exclude(G1, 'u1');
    expect((await read('u1', 'newcomer')).entries).toEqual([]);
    const phone = await read('u1', 'phone');
    await acknowledgeEndedFeed(ds.manager, 'u1', 'phone', phone.through);
    expect((await read('u1', 'phone')).entries).toEqual([]);
    // The tablet never acknowledged: its row stands, and is still served to it.
    expect((await read('u1', 'tablet')).ids).toEqual(['11:excluded']);
    expect(await q(`SELECT 1 FROM dm_group_endings`)).toHaveLength(1);
    const tablet = await read('u1', 'tablet');
    await acknowledgeEndedFeed(ds.manager, 'u1', 'tablet', tablet.through);
    // The newcomer's cursor is at the head, so every cursor passed the row: pruned.
    expect(await q(`SELECT 1 FROM dm_group_endings`)).toHaveLength(0);
  });
});
