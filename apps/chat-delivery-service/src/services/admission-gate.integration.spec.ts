/**
 * THE COMMIT GATE'S REFUSAL (slice 5 of the admission fix-forward), AGAINST A REAL POSTGRESQL.
 *
 * What a mock cannot say, and these cases hold against the database:
 *
 * - THE LOCK ORDER. A commit takes `dm_groups` (the conditional advance) THEN `mls_group_info` (the
 *   admission reading, locked, then replaced); `tombstoneGroups` takes the same two in the same
 *   order. A commit parked behind a deletion that holds `dm_groups` and then deletes the base ends
 *   without a deadlock (40P01) - which the reverse order would raise, as a raw 500.
 * - THE ROLLBACK. An armed refusal leaves NOTHING behind: the epoch, the base, the commit log and the
 *   seats are as before, and the refusal is counted AFTER the rollback, once, as `gate-refused`.
 * - AN ABORTED TRANSACTION. A base read that FAILS inside the advance's transaction aborts it
 *   (25P02 on the next statement), so the commit fails typed (503) and nothing is written - never a
 *   raw error, never a half-judged commit.
 * - A leaf holder passes the armed gate.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, the name every chat-delivery integration spec reads; CI's
 * `test-chat-delivery-integration` sets it (postgres:18). A throwaway schema, dropped at the end.
 */
import { GoneException, Logger, ServiceUnavailableException } from '@nestjs/common';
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
import { PinVerifier } from '../entities/pin-verifier.entity';
import { DeviceSignatureKey } from '../entities/device-signature-key.entity';
import { NotificationPreference } from '../entities/notification-preference.entity';
import { UserDismissedGroup } from '../entities/user-dismissed-group.entity';
import { DeviceRoutesOwed } from '../entities/device-routes-owed.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import { SentFrameReceipt } from '../entities/sent-frame-receipt.entity';
import { UninvitedEntry } from '../entities/uninvited-entry.entity';
import { GroupLastMessage } from '../entities/group-last-message.entity';
import { externalCommitFrame } from '../testing/mlsFrameFixture';
import { OPENMLS_BASE } from '../testing/openmlsExternalRemoveFixture';
import { ACTIVITY_DUMP_SQL, settledFlag, untilWaiting } from '../testing/lockWait';
import { applyMigrationsShaping } from '../testing/migrations';
import { tombstoneGroups } from '../utils/group-purge';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

/** The base `OPENMLS_BASE` is a real openmls export whose tree holds `user-0`, `user-1` and `user-2`. */
const HOLDER = 'user-2';
const STRANGER = 'user-7';
const DEVICE = 'device-new';

maybe('the commit gate refusal and its lock order (PostgreSQL)', () => {
  const schema = `gate_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let service: MessagingService;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);
  let seq = 0;
  /** A fresh group id per case, so no case sees another's rows. */
  const nextGroup = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

  /** No Redis path is reached beyond the commit lock: always granted, always released. */
  const redis = {
    set: async () => 'OK',
    eval: async () => 1,
    srem: async () => 0,
    sadd: async () => 0,
    smembers: async () => [],
    smismember: async () => [],
    exists: async () => 0,
    hdel: async () => 0,
    hgetall: async () => ({}),
    del: async () => 0,
  };

  /** A group conversation at epoch 1 with a stored base written by a commit, and `user`s on its roster. */
  const makeGroup = async (users: string[], writtenBy: 'commit' | 'refresh' = 'commit') => {
    const id = nextGroup();
    await q(`INSERT INTO dm_groups (id, "isGroup", "activeEpoch") VALUES ($1, true, 1)`, [id]);
    for (const user of users) {
      // The committer's device is registered (its key package), as the gate's identity check asks.
      await q(
        `INSERT INTO key_package ("userId", "deviceId", "keyPackage") VALUES ($1, $2, 'kp') ON CONFLICT DO NOTHING`,
        [user, DEVICE]
      );
      await q(`INSERT INTO dm_group_members ("groupId", "userId") VALUES ($1, $2)`, [id, user]);
    }
    await q(
      `INSERT INTO mls_group_info ("groupId", "groupInfo", "baseEpoch", "writtenBy") VALUES ($1, $2, 1, $3)`,
      [id, OPENMLS_BASE, writtenBy]
    );
    return id;
  };
  const setMode = (mode: 'count' | 'refuse') =>
    q(`UPDATE platform_config SET admission_gate_mode = $1 WHERE id = 1`, [mode]);
  const join = (groupId: string, user: string) =>
    service.validateCommit(
      {
        groupId,
        deviceId: DEVICE,
        baseEpoch: 1,
        proto: externalCommitFrame(groupId, 1n, `${user}:${DEVICE}`),
        senderId: user,
        excludeDeviceIds: [`${user}:${DEVICE}`],
        groupInfo: 'bmV4dC1iYXNl',
      },
      user
    );
  const epochOf = async (groupId: string): Promise<number> =>
    Number(
      (await q(`SELECT "activeEpoch" FROM dm_groups WHERE id = $1`, [groupId]))[0].activeEpoch
    );
  const countOf = async (table: string, groupId: string): Promise<number> =>
    Number((await q(`SELECT count(*) AS n FROM ${table} WHERE "groupId" = $1`, [groupId]))[0].n);
  const baseOf = async (groupId: string) =>
    (
      await q(
        `SELECT "groupInfo", "baseEpoch", "writtenBy" FROM mls_group_info WHERE "groupId" = $1`,
        [groupId]
      )
    )[0] as { groupInfo: string; baseEpoch: number; writtenBy: string } | undefined;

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
        PinVerifier,
        DeviceSignatureKey,
        NotificationPreference,
        UserDismissedGroup,
        RevokedDeviceGroup,
        DeviceRoutesOwed,
        SentFrameReceipt,
        UninvitedEntry,
        GroupLastMessage,
      ],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}`, application_name: schema },
    });
    await ds.initialize();
    await ds.synchronize();
    await applyMigrationsShaping(ds, 'dm_seat_evictions', 2);
    // core-service's table, as the deploy shares one database between the services: only the switch.
    await q(
      `CREATE TABLE platform_config (id INTEGER PRIMARY KEY, admission_gate_mode VARCHAR(8) NOT NULL DEFAULT 'count')`
    );
    await q(`INSERT INTO platform_config (id) VALUES (1)`);
    service = new MessagingService(
      ds.getRepository(QueuedMessage),
      ds.getRepository(GroupMember),
      ds.getRepository(Group),
      ds.getRepository(KeyPackage),
      ds.getRepository(OneTimeKeyPackage),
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
  });

  beforeEach(() => setMode('count'));

  afterAll(async () => {
    jest.restoreAllMocks();
    if (ds?.isInitialized) await ds.destroy();
    if (!admin) return;
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it('refuses an armed no-leaf entry and leaves NOTHING behind, then counts it once after the rollback', async () => {
    await setMode('refuse');
    const group = await makeGroup([STRANGER]);
    const before = await baseOf(group);

    await expect(join(group, STRANGER)).rejects.toMatchObject({
      response: { code: 'EXTERNAL_ENTRY_NOT_ADMITTED' },
    });

    expect(await epochOf(group)).toBe(1);
    expect(await baseOf(group)).toEqual(before);
    expect(await countOf('mls_commit_log', group)).toBe(0);
    expect(await countOf('dm_device_group_memberships', group)).toBe(0);
    // Counted AFTER the rollback, in a transaction of its own; a retry of the same refused commit is
    // the same row, so the pre-flip reading is a GROUP BY.
    const refusedRows = () =>
      q(`SELECT kind, "entrantUserDevice", epoch FROM uninvited_entries WHERE "groupId" = $1`, [
        group,
      ]);
    expect(await refusedRows()).toEqual([
      { kind: 'gate-refused', entrantUserDevice: `${STRANGER.slice(0, 8)}:${DEVICE}`, epoch: '2' },
    ]);
    await expect(join(group, STRANGER)).rejects.toMatchObject({ status: 403 });
    expect(await refusedRows()).toHaveLength(1);
  });

  it('accepts a user holding a leaf through the armed gate, replacing the base as a commit', async () => {
    await setMode('refuse');
    const group = await makeGroup([HOLDER]);

    await expect(join(group, HOLDER)).resolves.toMatchObject({ accepted: true, newEpoch: 2 });

    expect(await epochOf(group)).toBe(2);
    expect(await baseOf(group)).toMatchObject({ baseEpoch: 2, writtenBy: 'commit' });
    expect(await countOf('uninvited_entries', group)).toBe(0);
  });

  it('admits and counts a no-leaf entry while the switch reads count', async () => {
    const group = await makeGroup([STRANGER]);

    await expect(join(group, STRANGER)).resolves.toMatchObject({ accepted: true });

    expect(await epochOf(group)).toBe(2);
    const kinds = await q(`SELECT kind FROM uninvited_entries WHERE "groupId" = $1`, [group]);
    expect(kinds).toEqual([{ kind: 'gate-no-leaf' }]);
  });

  it('reads a base a refresh route wrote as unread: armed, it still admits (and counts gate-unread)', async () => {
    await setMode('refuse');
    const group = await makeGroup([STRANGER], 'refresh');

    await expect(join(group, STRANGER)).resolves.toMatchObject({ accepted: true });

    const kinds = await q(`SELECT kind FROM uninvited_entries WHERE "groupId" = $1`, [group]);
    expect(kinds).toEqual([{ kind: 'gate-unread' }]);
  });

  it('fails the commit TYPED, writing nothing, when the base read fails inside the transaction', async () => {
    await setMode('refuse');
    const group = await makeGroup([STRANGER]);
    // A read that really fails INSIDE the transaction (the column the entity selects is gone): the
    // statement aborts the transaction, so there is no "unread" to fall back to.
    await q(`ALTER TABLE mls_group_info RENAME COLUMN "writtenBy" TO "writtenByX"`);
    try {
      const failure = await join(group, STRANGER).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(ServiceUnavailableException);
      expect((failure as ServiceUnavailableException).getResponse()).toMatchObject({
        error: 'admission_unreadable',
      });
    } finally {
      await q(`ALTER TABLE mls_group_info RENAME COLUMN "writtenByX" TO "writtenBy"`);
    }
    // The advance that ran before the failed read was rolled back with it.
    expect(await epochOf(group)).toBe(1);
    expect(await countOf('mls_commit_log', group)).toBe(0);
    expect(await countOf('uninvited_entries', group)).toBe(0);
  });

  /**
   * THE DEADLOCK THE REVERSE ORDER RAISES, built deterministically. The deletion's session holds the
   * `dm_groups` row (as `tombstoneGroups` does first) and is about to delete the base; the commit is
   * started and PARKS on the `dm_groups` advance - which, in the right order, it reaches before it has
   * locked `mls_group_info`. The deletion then deletes the base: with the commit holding that row
   * too (the reverse order) this is a cycle, 40P01. Here it simply proceeds, and the commit is refused Gone and records nothing.
   */
  it('does not deadlock with a group deletion: dm_groups is locked before mls_group_info', async () => {
    const group = await makeGroup([HOLDER]);
    const deleter = new Client({ connectionString: URL, application_name: schema });
    await deleter.connect();
    await deleter.query(`SET search_path TO ${schema}`);
    try {
      await deleter.query('BEGIN');
      await deleter.query(`UPDATE dm_groups SET "deletedAt" = now() WHERE id = $1`, [group]);

      const committing = join(group, HOLDER).then(
        (r) => ({ ok: true as const, r }),
        (e: unknown) => ({ ok: false as const, e })
      );
      await untilWaiting({
        what: 'the commit',
        settled: settledFlag(committing),
        waiting: async () => {
          const [row]: { n: string }[] = await q(
            `SELECT count(*) AS n FROM pg_stat_activity
             WHERE application_name = $1 AND cardinality(pg_blocking_pids(pid)) > 0`,
            [schema]
          );
          return Number(row.n);
        },
        dump: () => q(ACTIVITY_DUMP_SQL),
      });

      // The deletion's second statement: the base. In the reverse order the parked commit holds it.
      await deleter.query(`DELETE FROM mls_group_info WHERE "groupId" = $1`, [group]);
      await deleter.query(`DELETE FROM dm_group_members WHERE "groupId" = $1`, [group]);
      await deleter.query(`DELETE FROM mls_commit_log WHERE "groupId" = $1`, [group]);
      await deleter.query('COMMIT');

      const outcome = await committing;
      // The group ended while the commit waited: it is refused Gone, and NOTHING of it was recorded
      // (no fresh base, no commit-log row) - not accepted on a deleted group.
      expect(outcome).toMatchObject({ ok: false });
      expect((outcome as { e: unknown }).e).toBeInstanceOf(GoneException);
      expect(await countOf('mls_group_info', group)).toBe(0);
      expect(await countOf('mls_commit_log', group)).toBe(0);
      expect(await countOf('dm_device_group_memberships', group)).toBe(0);
    } finally {
      await deleter.query('ROLLBACK').catch(() => undefined);
      await deleter.end();
    }
  });

  it('survives real tombstones racing real commits: no 40P01 in a burst', async () => {
    const groups = await Promise.all(Array.from({ length: 12 }, () => makeGroup([HOLDER])));
    const results = await Promise.allSettled(
      groups.flatMap((g) => [
        join(g, HOLDER),
        tombstoneGroups(ds.manager, redis as unknown as Redis, [g]),
      ])
    );
    const sqlStates = results
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map((r) => (r.reason as { driverError?: { code?: string } }).driverError?.code);
    // A deadlock or lock timeout inside the gate's read is a typed 503 with no driverError: it would
    // slip past the SQLSTATE check, so the type is asserted too.
    expect(
      results.some(
        (r) => r.status === 'rejected' && r.reason instanceof ServiceUnavailableException
      )
    ).toBe(false);
    expect(sqlStates).not.toContain('40P01');
    expect(sqlStates).not.toContain('25P02');
  });
});
