/**
 * AN ADD WHOSE ANSWER THE SEAT ALREADY HOLDS IS REFUSED WHOLE BY THE COMMIT GATE, AGAINST A REAL
 * POSTGRESQL - and a genuine "my Welcome was lost" re-Add still lands.
 *
 * The production sequence of 2026-12-02 (`1.8.4`): a new web device asked for its Welcome with no
 * member online, so its ask was stored in Redis for every member's next connection. A member's phone
 * admitted it within seconds; the device installed the Welcome and reported its join. Two members
 * connecting 11 and 27 minutes later drained the stored ask and each REPLACED the device's leaf - the
 * gate dropped only the admit (`already_active`) and accepted the commit (`EXCLUSION_DROPPED`). The
 * stored ask cannot tell an answered ask from an open one; the seat can, and the gate reads it under
 * the seat lock (`utils/redundant-admission.ts`, docs/wiki/protocols/mls-availability-no-holder.md).
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, like every chat-delivery integration spec. Locally:
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- redundant-admission.integration
 *
 * A throwaway schema, created before the DataSource initializes and dropped at the end; Redis is
 * stubbed - nothing on this path decides from it.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import type Redis from 'ioredis';
import { MessagingService } from './messaging.service';
import { QueuedMessage } from '../entities/queued-message.entity';
import { QueuedPayload } from '../entities/queued-payload.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { GroupMember } from '../entities/group-member.entity';
import { Group } from '../entities/group.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { PushToken } from '../entities/push-token.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { GroupInvite } from '../entities/group-invite.entity';
import { GroupMembershipInterval } from '../entities/group-membership-interval.entity';
import { memberCommitFrame } from '../testing/mlsFrameFixture';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const dir = join(__dirname, '..', 'migrations');
const MIGRATION_036 = readFileSync(join(dir, '036_seat_evictions.sql'), 'utf8');
const MIGRATION_038 = readFileSync(join(dir, '038_group_member_awaiting_admission.sql'), 'utf8');
const MIGRATION_039 = readFileSync(join(dir, '039_departure_seat_generation.sql'), 'utf8');
const MIGRATION_042 = readFileSync(join(dir, '042_group_created_by.sql'), 'utf8');
const MIGRATION_277 = readFileSync(
  join(dir, '277_device_group_membership_self_join_claimed_at.sql'),
  'utf8'
);

const GROUP = '00000000-0000-4000-8000-0000000000c1';
/** The phone that answered the ask within seconds. */
const PHONE = { userId: 'member-a', deviceId: 'dev-phone' };
/** The member device that connected 11 minutes later and drained the stored ask. */
const LATE = { userId: 'member-b', deviceId: 'dev-late' };
/** The new web device of member-a's account. */
const WEB = { userId: 'member-a', deviceId: 'dev-web' };

maybe('the commit gate refuses an Add whose answer the seat already holds (PostgreSQL)', () => {
  const schema = `redundant_admit_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: MessagingService;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  /** A pipeline or transaction of the stored-ask path: every command chains, `exec` resolves. */
  const queuedCommands = () => {
    const chain: Record<string, unknown> = { exec: async () => [] };
    for (const op of ['sadd', 'expire', 'lrem', 'rpush', 'srem']) chain[op] = () => chain;
    return chain;
  };

  /** Only what the commit gate, a Welcome store, an ask and an activation use. */
  const redis = {
    smembers: async () => [],
    sadd: async () => 0,
    del: async () => 0,
    pipeline: () => queuedCommands(),
    multi: () => queuedCommands(),
    srem: jest.fn(async (..._args: string[]) => 0),
    smismember: async (_key: string, ...members: string[]) => members.map(() => 0),
    set: async () => 'OK',
    eval: async () => 1,
    hset: async () => 0,
    hdel: async () => 0,
    hgetall: async () => ({}),
    mget: async (...keys: string[]) => keys.flat().map(() => null),
    exists: async () => 0,
    publish: async () => 1,
  };

  /** A member commit by `by` at `epoch` admitting `WEB` - a replace when its leaf is in the tree. */
  const addWeb = (by: { userId: string; deviceId: string }, epoch: number) =>
    service.validateCommit(
      {
        groupId: GROUP,
        deviceId: by.deviceId,
        baseEpoch: epoch,
        proto: memberCommitFrame(GROUP, BigInt(epoch)),
        senderId: by.userId,
        excludeDeviceIds: [`${WEB.userId}:${WEB.deviceId}`],
        admits: [WEB],
      },
      by.userId
    );
  /** The Welcome of that Add, sent apart as a foreground member's client does. */
  const welcomeWeb = (by: { userId: string }) =>
    service.sendWelcome(by.userId, {
      groupId: GROUP,
      targetUserId: WEB.userId,
      targetDeviceId: WEB.deviceId,
      senderUserId: by.userId,
      welcomePayload: 'd2VsY29tZQ==',
    });
  /** The web device installed its Welcome and reports the join (`POST invitations/status`). */
  const webReportsJoin = () =>
    service.activateDeviceMembership(WEB.userId, WEB.deviceId, GROUP, { authority: 'report' });
  /** The web device acknowledges its queued Welcome - installed or not, the drain ACKs it. */
  const webAcknowledgesWelcome = () =>
    q(
      `DELETE FROM queued_message WHERE "deviceId" = $1 AND "groupId" = $2 AND "isWelcome" = true`,
      [WEB.deviceId, GROUP]
    );
  const epoch = async () => {
    const [row]: { activeEpoch: string | number }[] = await q(
      `SELECT "activeEpoch" FROM dm_groups WHERE id = $1`,
      [GROUP]
    );
    return Number(row.activeEpoch);
  };
  const welcomesForWeb = async () => {
    const [row]: { n: string }[] = await q(
      `SELECT COUNT(*) AS n FROM queued_message WHERE "deviceId" = $1 AND "isWelcome" = true`,
      [WEB.deviceId]
    );
    return Number(row.n);
  };
  const webSeat = async () => {
    const [row]: { status: string; admittedAtEpoch: number | null }[] = await q(
      `SELECT status, "admittedAtEpoch" FROM dm_device_group_memberships
       WHERE "deviceId" = $1 AND "groupId" = $2`,
      [WEB.deviceId, GROUP]
    );
    return row;
  };

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);

    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        QueuedMessage,
        QueuedPayload,
        KeyPackage,
        OneTimeKeyPackage,
        GroupMember,
        Group,
        DeviceGroupMembership,
        PushToken,
        RevokedDevice,
        MlsCommitLog,
        MlsGroupInfo,
        GroupInvite,
        GroupMembershipInterval,
      ],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    await ds.synchronize();
    await q(MIGRATION_036);
    await q(MIGRATION_038);
    await q(MIGRATION_039);
    await q(MIGRATION_042);
    // The claim column from the migration's own SQL, not from `synchronize`; twice, as it is re-run.
    await q(`ALTER TABLE dm_device_group_memberships DROP COLUMN "selfJoinClaimedAt"`);
    await q(MIGRATION_277);
    await q(MIGRATION_277);
    await q(
      `CREATE TABLE user_blocks ("blockerId" varchar NOT NULL, "blockedId" varchar NOT NULL)`
    );
    service = new MessagingService(
      ds.getRepository(QueuedMessage),
      ds.getRepository(GroupMember),
      ds.getRepository(Group),
      ds.getRepository(KeyPackage),
      ds.getRepository(DeviceGroupMembership),
      ds.getRepository(PushToken),
      ds.getRepository(MlsCommitLog),
      ds.getRepository(MlsGroupInfo),
      ds.getRepository(RevokedDevice),
      redis as unknown as Redis
    );
    jest
      .spyOn(service, 'sendMessage')
      .mockResolvedValue({ status: 'processed', queued: 0, sent: 0, receivedAt: 0 });
    jest
      .spyOn(service as unknown as { deliverWelcome: () => Promise<void> }, 'deliverWelcome')
      .mockResolvedValue(undefined);
    await q(`INSERT INTO dm_groups (id, "isGroup", "activeEpoch") VALUES ($1, true, 1)`, [GROUP]);
  });

  beforeEach(async () => {
    await q(
      `UPDATE dm_groups SET "activeEpoch" = 1, "seatGeneration" = 0, "epochSeatGeneration" = 0`
    );
    await q(`DELETE FROM mls_commit_log`);
    await q(`DELETE FROM dm_device_group_memberships`);
    await q(`DELETE FROM dm_group_members`);
    await q(`DELETE FROM dm_group_membership_intervals`);
    await q(`DELETE FROM queued_message`);
    for (const userId of [PHONE.userId, LATE.userId]) {
      await q(`INSERT INTO dm_group_members ("groupId", "userId") VALUES ($1, $2)`, [
        GROUP,
        userId,
      ]);
    }
    for (const who of [PHONE, LATE]) {
      await q(
        `INSERT INTO dm_device_group_memberships ("userId", "deviceId", "groupId", status)
         VALUES ($1, $2, $3, 'active')`,
        [who.userId, who.deviceId, GROUP]
      );
    }
    // The web device registered: its `pending` seat in every group of its account.
    await q(
      `INSERT INTO dm_device_group_memberships ("userId", "deviceId", "groupId", status)
       VALUES ($1, $2, $3, 'pending')`,
      [WEB.userId, WEB.deviceId, GROUP]
    );
    for (const who of [PHONE, LATE, WEB]) {
      await q(
        `INSERT INTO key_package ("userId", "deviceId", "keyPackage") VALUES ($1, $2, 'kp')
         ON CONFLICT DO NOTHING`,
        [who.userId, who.deviceId]
      );
    }
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('THE INCIDENT: a member draining the stale ask after the device joined replaces nothing - no epoch, no Welcome', async () => {
    await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });
    await welcomeWeb(PHONE);
    await webAcknowledgesWelcome();
    await expect(webReportsJoin()).resolves.toEqual({ ok: true });

    // 11 minutes later: the late member drained the ask stored before the admission.
    await expect(addWeb(LATE, 2)).resolves.toEqual({
      accepted: false,
      currentEpoch: 2,
      reason: 'admit_redundant',
      devices: [{ ...WEB, cause: 'active' }],
    });
    expect(await epoch()).toBe(2);
    expect(await welcomesForWeb()).toBe(0);
    expect(await webSeat()).toEqual({ status: 'active', admittedAtEpoch: null });
  });

  it("a second Add while the first admission's Welcome waits in the device's mailbox is refused", async () => {
    await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });
    await welcomeWeb(PHONE);

    await expect(addWeb(LATE, 2)).resolves.toMatchObject({
      accepted: false,
      reason: 'admit_redundant',
      devices: [{ ...WEB, cause: 'welcome_queued' }],
    });
    expect(await epoch()).toBe(2);
    expect(await welcomesForWeb()).toBe(1);
    expect(await webSeat()).toEqual({ status: 'pending', admittedAtEpoch: 2 });
  });

  it('THE GENUINE LOST WELCOME: spent without a join (acknowledged, never reported), the re-Add lands', async () => {
    await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });
    await welcomeWeb(PHONE);
    // NoMatchingKeyPackage: the drain ACKs the Welcome it could not install, and the device asks again.
    await webAcknowledgesWelcome();

    await expect(addWeb(LATE, 2)).resolves.toMatchObject({ accepted: true, newEpoch: 3 });
    expect(await webSeat()).toEqual({ status: 'pending', admittedAtEpoch: 3 });
  });

  it('THE GENUINE LOST WELCOME: never stored (the adder died after its commit), the re-Add lands', async () => {
    await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });

    await expect(addWeb(LATE, 2)).resolves.toMatchObject({ accepted: true, newEpoch: 3 });
  });

  /** The ask route's reading of the web device's seat (`askAlreadyAnswered`). */
  const askAnswered = () =>
    (
      service as unknown as {
        askAlreadyAnswered: (
          g: string,
          u: string,
          d: string,
          t: string
        ) => Promise<{ cause: string; seatStamp?: string } | null>;
      }
    ).askAlreadyAnswered(GROUP, WEB.userId, WEB.deviceId, 'it');
  /** The device's own demotion at a stamp (`POST invitations/status`, `pending`, `seatStamp`). */
  const webDemotesAt = (stamp: string) =>
    service.deactivateDeviceMembership(WEB.userId, WEB.deviceId, GROUP, {
      removedFromTreeAt: null,
      tag: 'INVITATION_STATUS',
      ifActiveAtStamp: stamp,
    });

  it('AN ACTIVE SEAT THAT LOST ITS STATE: answered with its stamp, demoted at it, and the re-Add lands', async () => {
    await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });
    await welcomeWeb(PHONE);
    await expect(webReportsJoin()).resolves.toEqual({ ok: true });
    await webAcknowledgesWelcome();

    const answer = await askAnswered();
    expect(answer).toEqual({ cause: 'active', seatStamp: expect.stringMatching(/^\d+$/) });
    await expect(webDemotesAt(answer!.seatStamp!)).resolves.toBe(true);
    await expect(askAnswered()).resolves.toBeNull();

    await expect(addWeb(LATE, 2)).resolves.toMatchObject({ accepted: true, newEpoch: 3 });
    expect(await webSeat()).toEqual({ status: 'pending', admittedAtEpoch: 3 });
  });

  it('A SEAT STORED UNDER THE CANONICAL SPELLING is demoted at its stamp by a demotion sent in the other', async () => {
    await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });
    await welcomeWeb(PHONE);
    await expect(webReportsJoin()).resolves.toEqual({ ok: true });
    await webAcknowledgesWelcome();
    const stamp = (await askAnswered())!.seatStamp!;

    // The seat is stored canonical (`member-a`); the status route's client sent it upper-cased.
    await expect(
      service.deactivateDeviceMembership(WEB.userId.toUpperCase(), WEB.deviceId, GROUP, {
        removedFromTreeAt: null,
        tag: 'INVITATION_STATUS',
        ifActiveAtStamp: stamp,
      })
    ).resolves.toBe(true);
    expect((await webSeat()).status).toBe('pending');
    // The route the row stored (canonical) is removed, not only the spelling the client sent.
    expect(redis.srem).toHaveBeenCalledWith(
      `group:members:${GROUP}`,
      `${WEB.userId.toUpperCase()}:${WEB.deviceId}`,
      `${WEB.userId}:${WEB.deviceId}`
    );
    await expect(addWeb(LATE, 2)).resolves.toMatchObject({ accepted: true, newEpoch: 3 });
  });

  it('A SEAT WRITTEN SINCE THE ANSWER IS NOT DEMOTED: the stale stamp matches nothing, the join stands', async () => {
    await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });
    await welcomeWeb(PHONE);
    await expect(webReportsJoin()).resolves.toEqual({ ok: true });
    await webAcknowledgesWelcome();
    const stale = (await askAnswered())!.seatStamp!;

    // Between the answer and the demotion the seat is written again: demoted, then re-joined.
    await service.deactivateDeviceMembership(WEB.userId, WEB.deviceId, GROUP, {
      removedFromTreeAt: null,
    });
    await expect(webReportsJoin()).resolves.toEqual({ ok: true });

    await expect(webDemotesAt(stale)).resolves.toBe(false);
    expect((await webSeat()).status).toBe('active');
  });

  it("a seat ACTIVE with its Welcome still queued is answered 'welcome_queued', never told to demote", async () => {
    await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });
    await welcomeWeb(PHONE);
    // The report was written, its answer lost: the device holds its ACK, the Welcome stays queued.
    await expect(webReportsJoin()).resolves.toEqual({ ok: true });

    await expect(askAnswered()).resolves.toEqual({ cause: 'welcome_queued' });
  });

  /** Opens or shuts the D1 door, as the switch would. */
  const selfJoinDoor = (open: boolean) =>
    ((service as unknown as { furtherDeviceSelfJoinOpen: boolean }).furtherDeviceSelfJoinOpen =
      open);
  /** The claim the D1 one-door answer writes, as `notifyWelcomeRequest` calls it. */
  const webClaimsSelfJoin = () =>
    (
      service as unknown as {
        claimSelfJoin: (g: string, u: string, d: string, t: string) => Promise<boolean>;
      }
    ).claimSelfJoin(GROUP, WEB.userId, WEB.deviceId, 'it');

  describe('D1: a self-join and a member Add of one device', () => {
    beforeEach(() => selfJoinDoor(true));
    afterAll(() => selfJoinDoor(false));

    it('self-join answered first: the member Add is refused, nothing advances', async () => {
      await expect(webClaimsSelfJoin()).resolves.toBe(true);

      await expect(addWeb(LATE, 1)).resolves.toEqual({
        accepted: false,
        currentEpoch: 1,
        reason: 'admit_redundant',
        devices: [{ ...WEB, cause: 'self_joining' }],
      });
      expect(await epoch()).toBe(1);
      expect(await welcomesForWeb()).toBe(0);
    });

    it('a member Add accepted first: the self-join claim is refused, the Add is the door', async () => {
      await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });

      await expect(webClaimsSelfJoin()).resolves.toBe(false);
    });

    it('both at once: exactly one door is taken', async () => {
      const [claimed, add] = await Promise.all([webClaimsSelfJoin(), addWeb(LATE, 1)]);

      expect(claimed).not.toBe((add as { accepted: boolean }).accepted);
      expect(await epoch()).toBe(claimed ? 1 : 2);
    });

    it('a claim, then an ask forwarded to an online member: that member Add is accepted', async () => {
      await expect(webClaimsSelfJoin()).resolves.toBe(true);

      // The self-join failed; on the next pass a member is online and the ask goes to them.
      const online = jest
        .spyOn(redis, 'smembers')
        .mockResolvedValue([`${LATE.userId}:${LATE.deviceId}`] as never);
      const present = jest.spyOn(redis, 'exists').mockResolvedValue(1 as never);
      await expect(
        service.notifyWelcomeRequest(WEB.userId, {
          groupId: GROUP,
          requesterUserId: WEB.userId,
          requesterDeviceId: WEB.deviceId,
          selfJoinIfNobody: true,
        })
      ).resolves.toMatchObject({ status: 'forwarded' });
      online.mockRestore();
      present.mockRestore();

      await expect(addWeb(LATE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });
    });

    /** The web device's D1 ask with no member online, on a base it could join on. */
    const webAsksWithNobodyOnline = async () => {
      await ds.getRepository(MlsGroupInfo).save({ groupId: GROUP, groupInfo: 'AAA', baseEpoch: 1 });
      jest
        .spyOn(
          service as unknown as { sendFcmWelcomeRequestPending: () => Promise<void> },
          'sendFcmWelcomeRequestPending'
        )
        .mockResolvedValue(undefined);
      return service.notifyWelcomeRequest(WEB.userId, {
        groupId: GROUP,
        requesterUserId: WEB.userId,
        requesterDeviceId: WEB.deviceId,
        selfJoinIfNobody: true,
      });
    };

    it('a claimable seat with no member online is told to join by itself', async () => {
      await expect(webAsksWithNobodyOnline()).resolves.toMatchObject({
        status: 'no_peer_online',
        selfJoin: true,
      });
    });

    it.each([
      ['a kicked seat', `"kickedAt" = now()`],
      ['a seat an Add admitted', `"admittedAtEpoch" = 1`],
    ])('%s with no member online is NOT told to join by itself', async (_seat, assignment) => {
      await q(`UPDATE dm_device_group_memberships SET ${assignment} WHERE "deviceId" = $1`, [
        WEB.deviceId,
      ]);

      await expect(webAsksWithNobodyOnline()).resolves.toMatchObject({
        status: 'no_peer_online',
        selfJoin: false,
      });
    });

    it('a claim, then the door switched off: the member Add is accepted', async () => {
      await expect(webClaimsSelfJoin()).resolves.toBe(true);
      selfJoinDoor(false);

      await expect(addWeb(LATE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });
    });
  });

  it('a resubmission of the admitting commit itself is still answered as its acceptance', async () => {
    await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });
    await welcomeWeb(PHONE);

    await expect(addWeb(PHONE, 1)).resolves.toMatchObject({ accepted: true, duplicate: true });
  });
});
