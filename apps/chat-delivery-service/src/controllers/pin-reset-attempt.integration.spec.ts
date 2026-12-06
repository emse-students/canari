/**
 * A "FORGOT PIN" RESET ATTEMPT HAS ONE FATE, AGAINST A REAL POSTGRESQL (migration 060, 2026-12-02).
 *
 * A client that lost the answer to `pin-reset` used to decide from the salt alone. Two holes: a
 * request still in flight could land AFTER the client rolled its state back (the PIN deleted under
 * the state just put back), and a salt changed by ANOTHER device's reset read as this one's. The
 * attempt id and its row close both, and these cases hold them against the database:
 *
 * - an attempt asked against the current salt is `applied`, the verifier deleted, its fence `applied`;
 * - an attempt asked against a salt already reset elsewhere is `superseded`: nothing deleted, and its
 *   fence then reads `fenced`;
 * - an attempt FENCED first and arriving later is refused (`fenced`), the PIN left as it is;
 * - the same attempt asked again after it applied redoes nothing - a PIN chosen since stays, and so do
 *   the device registered since and the revocation recorded since (the purge and the revocations
 *   clear are NOT run again);
 * - a device enrolled the moment the reset commits keeps everything it wrote - a NEW device, and the
 *   ASKING device set up again under its OWN id (key package, one-time prekey, push token, seat and
 *   route) - and a revocation recorded then stays: the revocations and every row of the purge go IN
 *   the verifier-delete transaction, with the REAL purge (`MessagingService.purgeDeviceRows`);
 * - the retention prune deletes only attempts past the window;
 * - a reset and a fence of one attempt racing: exactly one fate, and the verifier agrees with it;
 * - a purge failing on the second device rolls the whole reset back: verifier, revocations and every
 *   row intact, the fence `fenced`, the salt unchanged;
 * - an admit of the devices racing a reset (seat locks, then key packages, the one order of
 *   `utils/seat-eviction.ts`) never deadlocks and never leaves an orphan seat;
 * - a body with no attempt (an older app) still resets unconditionally;
 * - the migration replays as a no-op.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, the one name every chat-delivery integration spec reads.
 * Locally:
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- pin-reset-attempt.integration
 *
 * A throwaway schema, created before the DataSource initializes and dropped at the end.
 */
import { createHash, randomBytes, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource, EntityManager } from 'typeorm';
import { SecurityController } from './security.controller';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { PushToken } from '../entities/push-token.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { QueuedPayload } from '../entities/queued-payload.entity';
import { Group } from '../entities/group.entity';
import { GroupMember } from '../entities/group-member.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import type Redis from 'ioredis';
import { MessagingService } from '../services/messaging.service';
import { deletePinResetAttemptsPastRetention } from '../utils/pin-reset-attempts';
import { heldKeyPackages, takeSeatLock } from '../utils/seat-eviction';
import { RETENTION_WINDOW_MS } from '../retention.constants';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION_011 = readFileSync(
  join(__dirname, '..', 'migrations', '011_pin_verifier_salt.sql'),
  'utf8'
);
const MIGRATION_060 = readFileSync(
  join(__dirname, '..', 'migrations', '060_pin_reset_attempt.sql'),
  'utf8'
);

const VERIFIER = 'a'.repeat(64);
const NEW_VERIFIER = 'b'.repeat(64);

/** An attempt as the client mints it: the salt fingerprint's first 32 hex, then a nonce. */
const attemptFor = (salt: string) =>
  createHash('sha256').update(salt, 'utf8').digest('hex').slice(0, 32) +
  randomBytes(16).toString('hex');

maybe('a PIN reset attempt has one fate (PostgreSQL)', () => {
  jest.setTimeout(60_000);
  const schema = `pin_reset_attempt_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let controller: SecurityController;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  /** An account holding a chosen PIN under a fresh salt; returns that salt. */
  const withPin = async (userId: string, verifier = VERIFIER): Promise<string> => {
    const { salt } = await controller.getPinSalt(userId, userId);
    await q(`UPDATE pin_verifier SET verifier = $2 WHERE "userId" = $1`, [userId, verifier]);
    return salt;
  };
  const verifierOf = async (userId: string) =>
    (
      (await q(`SELECT verifier FROM pin_verifier WHERE "userId" = $1`, [userId])) as {
        verifier: string;
      }[]
    )[0]?.verifier;
  const reset = (userId: string, attempt?: string) =>
    controller.resetPin(attempt === undefined ? { userId } : { userId, attempt }, userId);
  const fence = (userId: string, attempt: string) =>
    controller.fenceResetAttempt({ userId, attempt }, userId);

  /** The routing sets the real purge drops from; nothing else of Redis is reached. */
  const redis = { srem: jest.fn().mockResolvedValue(1) };
  let messaging: MessagingService;
  /** The REAL row purge, watched: a replay must not run it again. */
  let purge: jest.SpyInstance;
  /** The `pin_reset_elsewhere` signal (#4381): a replay must not tell any device again. */
  let notify: jest.SpyInstance;
  const seedDevice = (userId: string, deviceId: string) =>
    q(`INSERT INTO key_package ("userId", "deviceId", "keyPackage") VALUES ($1, $2, 'kp')`, [
      userId,
      deviceId,
    ]);
  const seedRevocation = (userId: string, deviceId: string) =>
    q(`INSERT INTO revoked_device (id, "userId", "deviceId") VALUES ($1, $2, $3)`, [
      randomBytes(16).toString('hex').slice(0, 32),
      userId,
      deviceId,
    ]);
  /**
   * Everything a device writes when it (re-)enrols: a key package, a one-time prekey, a push token,
   * an active seat in `groupId` (a seat's device id is unique per group, so one group per case) and a
   * frame queued for it there.
   */
  const enrol = async (userId: string, deviceId: string, groupId: string) => {
    await seedDevice(userId, deviceId);
    await q(
      `INSERT INTO one_time_key_package ("userId", "deviceId", "keyPackage") VALUES ($1, $2, 'otk')`,
      [userId, deviceId]
    );
    await q(
      `INSERT INTO push_token ("userId", "deviceId", token, platform) VALUES ($1, $2, $3, 'android')`,
      [userId, deviceId, `tok-${deviceId}-${randomBytes(4).toString('hex')}`]
    );
    await q(
      `INSERT INTO dm_device_group_memberships ("userId", "deviceId", "groupId", status) VALUES ($1, $2, $3, 'active')`,
      [userId, deviceId, groupId]
    );
    await q(
      `INSERT INTO queued_message ("recipientId", "deviceId", "groupId", proto) VALUES ($1, $2, $3, 'frame')`,
      [userId, deviceId, groupId]
    );
  };
  /** Per table, the device ids of `userId` holding a row: what a purge left. */
  const footprintOf = async (userId: string) => {
    const ids = async (table: string) =>
      (
        (await q(`SELECT "deviceId" FROM ${table} WHERE "userId" = $1 ORDER BY "deviceId"`, [
          userId,
        ])) as { deviceId: string }[]
      ).map((r) => r.deviceId);
    return {
      keyPackages: await ids('key_package'),
      oneTimeKeyPackages: await ids('one_time_key_package'),
      pushTokens: await ids('push_token'),
      seats: await ids('dm_device_group_memberships'),
      queued: (
        (await q(
          `SELECT "deviceId" FROM queued_message WHERE "recipientId" = $1 ORDER BY "deviceId"`,
          [userId]
        )) as { deviceId: string }[]
      ).map((r) => r.deviceId),
    };
  };
  const countOf = async (table: string, userId: string) =>
    (
      (await q(`SELECT count(*)::int AS n FROM ${table} WHERE "userId" = $1`, [userId])) as {
        n: number;
      }[]
    )[0].n;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      entities: [
        PinVerifier,
        RevokedDevice,
        KeyPackage,
        OneTimeKeyPackage,
        PushToken,
        DeviceGroupMembership,
        QueuedMessage,
        QueuedPayload,
        Group,
        GroupMember,
        MlsCommitLog,
        MlsGroupInfo,
      ],
      synchronize: false,
      uuidExtension: 'pgcrypto',
      installExtensions: false,
      extra: { options: `-c search_path=${schema}` },
    });
    await ds.initialize();
    // `PinResetAttempt` is deliberately NOT in `entities`: the table comes from migration 060's own
    // DDL below, so the SQL the estates run is the SQL tested.
    await ds.synchronize();
    await q(MIGRATION_011);
    await q(MIGRATION_060);
    messaging = new MessagingService(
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
    purge = jest.spyOn(messaging, 'purgeDeviceRows');
    notify = jest.spyOn(messaging, 'notifyPinResetElsewhere').mockResolvedValue(true);
    controller = new SecurityController(
      ds.getRepository(PinVerifier),
      ds.getRepository(RevokedDevice),
      messaging
    );
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
    jest.restoreAllMocks();
  });

  it('migration 060 replays as a no-op', async () => {
    await q(MIGRATION_060);
    const [{ n }] = (await q(
      `SELECT count(*)::int AS n FROM information_schema.tables
        WHERE table_schema = $1 AND table_name = 'pin_reset_attempt'`,
      [schema]
    )) as { n: number }[];
    expect(n).toBe(1);
  });

  it('an attempt asked against the current salt applies once: verifier gone, fence says applied', async () => {
    const salt = await withPin('u-apply');
    const attempt = attemptFor(salt);
    await expect(reset('u-apply', attempt)).resolves.toMatchObject({ outcome: 'applied' });
    expect(await verifierOf('u-apply')).toBeUndefined();
    await expect(fence('u-apply', attempt)).resolves.toEqual({ state: 'applied' });
  });

  it('an attempt asked against a salt another reset replaced is superseded - nothing deleted', async () => {
    const old = await withPin('u-other');
    await reset('u-other', attemptFor(old)); // another device's reset
    await withPin('u-other', NEW_VERIFIER); // and the PIN chosen since
    const late = attemptFor(old);
    await expect(reset('u-other', late)).resolves.toMatchObject({ outcome: 'superseded' });
    expect(await verifierOf('u-other')).toBe(NEW_VERIFIER);
    await expect(fence('u-other', late)).resolves.toEqual({ state: 'fenced' });
  });

  it('an attempt fenced first and arriving later is refused - the PIN stays', async () => {
    const salt = await withPin('u-late');
    const attempt = attemptFor(salt);
    await expect(fence('u-late', attempt)).resolves.toEqual({ state: 'fenced' });
    await expect(reset('u-late', attempt)).resolves.toMatchObject({ outcome: 'fenced' });
    expect(await verifierOf('u-late')).toBe(VERIFIER);
  });

  it('the same attempt asked again after it applied redoes nothing - a PIN, a device and a revocation made since stay', async () => {
    const salt = await withPin('u-replay');
    const attempt = attemptFor(salt);
    await seedDevice('u-replay', 'd-before');
    await reset('u-replay', attempt);
    expect(await countOf('key_package', 'u-replay')).toBe(0);
    // Since the reset: a new PIN, a new device under it, and a device revoked.
    await withPin('u-replay', NEW_VERIFIER);
    await seedDevice('u-replay', 'd-after');
    await seedRevocation('u-replay', 'd-stolen');
    purge.mockClear();
    notify.mockClear();

    await expect(reset('u-replay', attempt)).resolves.toEqual({
      ok: true,
      devicesPurged: 0,
      outcome: 'applied',
    });
    expect(await verifierOf('u-replay')).toBe(NEW_VERIFIER);
    expect(await countOf('key_package', 'u-replay')).toBe(1);
    expect(await countOf('revoked_device', 'u-replay')).toBe(1);
    expect(purge).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  /**
   * NOTHING A DEVICE WRITES ONCE THE RESET COMMITTED IS DELETED BY IT. The enrolment runs the moment
   * the reset's transaction resolves - its FIRST transaction, wrapped - so it lands before every step
   * the reset takes after its commit: whatever is still to delete then would take it.
   *
   * Two devices enrol: a NEW one (`d-new`), and the ASKING one (`d-ask`) set up again under its OWN
   * id, as it does when its request timed out on a slow purge and its fence read `applied`. A
   * device that never re-enrols (`d-other`) is purged, and a revocation recorded then stays.
   */
  it.each([
    ['an attempt', true],
    ['LEGACY: no attempt', false],
  ])(
    '%s: a device enrolled the moment the reset commits - a new one, or the asking one again - keeps everything',
    async (_label, withAttempt) => {
      const user = withAttempt ? 'u-enrol' : 'u-enrol-legacy';
      const salt = await withPin(user);
      const group = randomUUID();
      await q(`INSERT INTO dm_groups (id, "isGroup", "activeEpoch") VALUES ($1, true, 3)`, [group]);
      await enrol(user, 'd-ask', group);
      await enrol(user, 'd-other', group);
      const original = ds.manager.transaction.bind(ds.manager) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      const enrolAtCommit = jest.spyOn(ds.manager, 'transaction').mockImplementationOnce((async (
        ...args: unknown[]
      ) => {
        const committed = await original(...args);
        // The verifier is gone: a new PIN is chosen, two devices enrol under it, one is revoked.
        await withPin(user, NEW_VERIFIER);
        await enrol(user, 'd-ask', group);
        await enrol(user, 'd-new', group);
        await seedRevocation(user, 'd-stolen');
        return committed;
      }) as never);
      purge.mockClear();
      redis.srem.mockClear();
      try {
        await expect(
          controller.resetPin(
            withAttempt
              ? { userId: user, attempt: attemptFor(salt), deviceId: 'd-ask' }
              : { userId: user, deviceId: 'd-ask' },
            user
          )
        ).resolves.toEqual({ ok: true, devicesPurged: 2, outcome: 'applied' });
      } finally {
        enrolAtCommit.mockRestore();
      }
      // ONE purge of both devices that held a key package at the commit point.
      expect(purge).toHaveBeenCalledTimes(1);
      expect([...(purge.mock.calls[0][2] as string[])].sort((a, b) => a.localeCompare(b))).toEqual([
        'd-ask',
        'd-other',
      ]);
      const left = ['d-ask', 'd-new'];
      expect(await footprintOf(user)).toEqual({
        keyPackages: left,
        oneTimeKeyPackages: left,
        pushTokens: left,
        seats: left,
        queued: left,
      });
      // The asking device's seat was written again: its route is kept; the purged one's goes.
      expect(redis.srem.mock.calls).toEqual([[`group:members:${group}`, `${user}:d-other`]]);
      expect(await countOf('revoked_device', user)).toBe(1);
      expect(await verifierOf(user)).toBe(NEW_VERIFIER);
    }
  );

  /**
   * THE PURGE IS PART OF THE RESET'S ONE TRANSACTION: a failure on the SECOND device - forced by a
   * trigger refusing the delete of its push token, a real database error mid-purge - rolls back the
   * verifier delete, the revocations clear and the first device's purge with it. The fence then reads
   * `fenced` and the salt is the one the attempt was asked against: the client rolls back.
   */
  it('a purge that fails on the second device rolls the whole reset back - the fence reads fenced, the salt unchanged', async () => {
    const user = 'u-rollback';
    const salt = await withPin(user);
    const group = randomUUID();
    await q(`INSERT INTO dm_groups (id, "isGroup", "activeEpoch") VALUES ($1, true, 3)`, [group]);
    await enrol(user, 'd-a', group);
    await enrol(user, 'd-b', group);
    await seedRevocation(user, 'd-stolen');
    const before = await footprintOf(user);
    await q(`CREATE FUNCTION refuse_d_b() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD."deviceId" = 'd-b' THEN RAISE EXCEPTION 'forced purge failure on d-b'; END IF;
        RETURN OLD;
      END $$`);
    await q(
      `CREATE TRIGGER refuse_d_b BEFORE DELETE ON push_token FOR EACH ROW EXECUTE FUNCTION refuse_d_b()`
    );
    const attempt = attemptFor(salt);
    try {
      jest.spyOn(Logger.prototype, 'error').mockImplementationOnce(() => undefined);
      await expect(reset(user, attempt)).rejects.toThrow('forced purge failure on d-b');
    } finally {
      await q(`DROP TRIGGER refuse_d_b ON push_token`);
      await q(`DROP FUNCTION refuse_d_b()`);
    }
    expect(await verifierOf(user)).toBe(VERIFIER);
    expect(await countOf('revoked_device', user)).toBe(1);
    expect(await footprintOf(user)).toEqual(before);
    expect(before.keyPackages).toEqual(['d-a', 'd-b']);
    await expect(fence(user, attempt)).resolves.toEqual({ state: 'fenced' });
    await expect(controller.getPinSalt(user, user)).resolves.toMatchObject({ salt });
  });

  /**
   * NO LOCK CYCLE WITH AN ADMIT. An admit, as every writer that seats a device makes it, takes the
   * group's seat lock, then reads the devices' key packages `FOR SHARE` (`heldKeyPackages`), then
   * writes a seat for each held one. Raced against a reset purging the same two devices - into a
   * group they already hold (the seat locks meet) and into a new one (the key packages meet) - both
   * complete, and no seat is left for a device whose key package is gone.
   *
   * PINNED: the admit holds its seat lock and both key packages until the reset is SEEN waiting on
   * it (`pg_blocking_pids`, a database fact, never a delay), then seats both devices and commits. The
   * reset then purges what the admit wrote: through the seat lock it waited for (a held group), or
   * through its re-read after the key packages (a new group, whose lock it then takes). FREE: eight
   * unordered races of the same two.
   */
  it.each([
    ['a group the devices hold, pinned', true, true],
    ['a new group, pinned', false, true],
    ['a group the devices hold, free', true, false],
    ['a new group, free', false, false],
  ])(
    'an admit of both devices into %s races a reset: both complete, no deadlock, no orphan seat',
    async (label, alreadyHeld, pinned) => {
      for (let i = 0; i < (pinned ? 1 : 8); i++) {
        const user = `u-admit-${label.replace(/[^a-z]/g, '')}-${i}`;
        const salt = await withPin(user);
        const home = randomUUID();
        const target = alreadyHeld ? home : randomUUID();
        await q(`INSERT INTO dm_groups (id, "isGroup", "activeEpoch") VALUES ($1, true, 3)`, [
          home,
        ]);
        if (!alreadyHeld) {
          await q(`INSERT INTO dm_groups (id, "isGroup", "activeEpoch") VALUES ($1, true, 3)`, [
            target,
          ]);
        }
        await enrol(user, 'd1', home);
        await enrol(user, 'd2', home);
        let holding!: (pid: number) => void;
        const admitHolds = new Promise<number>((resolve) => (holding = resolve));
        let release!: () => void;
        const released = new Promise<void>((resolve) => (release = resolve));
        const admit = ds.transaction(async (m) => {
          await takeSeatLock(m, target);
          const held = await heldKeyPackages(m, [
            { userId: user, deviceId: 'd1' },
            { userId: user, deviceId: 'd2' },
          ]);
          if (pinned) {
            const [{ pid }] = (await m.query(`SELECT pg_backend_pid() AS pid`)) as {
              pid: number;
            }[];
            holding(pid);
            await released;
          }
          for (const deviceId of ['d1', 'd2']) {
            if (!held.has(`${user}:${deviceId}`)) continue;
            await m.query(
              `INSERT INTO dm_device_group_memberships ("userId", "deviceId", "groupId", status)
               VALUES ($1, $2, $3, 'pending') ON CONFLICT DO NOTHING`,
              [user, deviceId, target]
            );
          }
          return held.size;
        });
        let answer: unknown;
        let seated: number;
        if (pinned) {
          const admitPid = await admitHolds;
          const resetting = reset(user, attemptFor(salt));
          // Until the reset waits on the admit: polled on the database, ended by the fact itself.
          let blocked = false;
          while (!blocked) {
            const rows = (await q(
              `SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`,
              [admitPid]
            )) as unknown[];
            blocked = rows.length > 0;
          }
          release();
          [answer, seated] = await Promise.all([resetting, admit]);
        } else {
          [answer, seated] = await Promise.all([reset(user, attemptFor(salt)), admit]);
        }
        expect(answer).toEqual({ ok: true, devicesPurged: 2, outcome: 'applied' });
        // Pinned, the admit held both key packages first: it seated both, and the reset purged them.
        expect(pinned ? seated : 'unordered').toBe(pinned ? 2 : 'unordered');
        // Whichever ran first, nothing of the two devices is left: a seat admitted before the reset
        // was purged with the rest; an admit after it found no key package and seated nobody.
        expect(await footprintOf(user)).toEqual({
          keyPackages: [],
          oneTimeKeyPackages: [],
          pushTokens: [],
          seats: [],
          queued: [],
        });
      }
    }
  );

  /**
   * THE SEAT LOCKS COME FIRST, SO EVEN AN OUT-OF-ORDER READER CANNOT CLOSE A CYCLE. A second
   * connection holds the seat lock of a group the devices hold and d2's key package `FOR SHARE`;
   * the reset starts and is SEEN waiting on it (`pg_blocking_pids`); only then does the connection
   * ask for d1. The reset waits at the seat lock, before it touches any key package, so d1 is free:
   * the connection gets it, commits, and the reset completes - no deadlock, nothing left.
   */
  it('a connection holding the seat lock and d2, asking for d1 once the reset waits on it: no deadlock', async () => {
    const user = 'u-interleave';
    const salt = await withPin(user);
    const home = randomUUID();
    await q(`INSERT INTO dm_groups (id, "isGroup", "activeEpoch") VALUES ($1, true, 3)`, [home]);
    await enrol(user, 'd1', home);
    await enrol(user, 'd2', home);
    let holding!: (pid: number) => void;
    const holds = new Promise<number>((resolve) => (holding = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const forShare = (m: EntityManager, deviceId: string) =>
      m.query(
        `SELECT "deviceId" FROM key_package WHERE "userId" = $1 AND "deviceId" = $2 FOR SHARE`,
        [user, deviceId]
      ) as Promise<unknown[]>;
    const other = ds.transaction(async (m) => {
      await takeSeatLock(m, home);
      await forShare(m, 'd2');
      const [{ pid }] = (await m.query(`SELECT pg_backend_pid() AS pid`)) as { pid: number }[];
      holding(pid);
      await released;
      return (await forShare(m, 'd1')).length;
    });
    const otherPid = await holds;
    const resetting = reset(user, attemptFor(salt));
    let blocked = false;
    while (!blocked) {
      const rows = (await q(
        `SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`,
        [otherPid]
      )) as unknown[];
      blocked = rows.length > 0;
    }
    release();
    const [answer, d1Held] = await Promise.all([resetting, other]);
    expect(answer).toEqual({ ok: true, devicesPurged: 2, outcome: 'applied' });
    // The reset had touched no key package while it waited: d1 was still there to read.
    expect(d1Held).toBe(1);
    expect(await footprintOf(user)).toEqual({
      keyPackages: [],
      oneTimeKeyPackages: [],
      pushTokens: [],
      seats: [],
      queued: [],
    });
  });

  it('the retention prune deletes only attempts past the window', async () => {
    const salt = await withPin('u-prune');
    const old = attemptFor(salt);
    const recent = attemptFor(salt);
    await fence('u-prune', old);
    await fence('u-prune', recent);
    await q(
      `UPDATE pin_reset_attempt SET "createdAt" = now() - interval '91 days'
        WHERE "userId" = 'u-prune' AND attempt = $1`,
      [old]
    );
    expect(await deletePinResetAttemptsPastRetention(ds.manager, RETENTION_WINDOW_MS)).toBe(1);
    const left = (await q(`SELECT attempt FROM pin_reset_attempt WHERE "userId" = 'u-prune'`)) as {
      attempt: string;
    }[];
    expect(left.map((r) => r.attempt.trim())).toEqual([recent]);
  });

  it('a reset and a fence of one attempt racing: exactly one fate, and the verifier agrees', async () => {
    for (let i = 0; i < 10; i++) {
      const user = `u-race-${i}`;
      const salt = await withPin(user);
      const attempt = attemptFor(salt);
      const [answer, fate] = await Promise.all([reset(user, attempt), fence(user, attempt)]);
      // The fence's fate decides both the reset's answer and the row: applied deleted, fenced kept.
      const expected =
        fate.state === 'applied'
          ? { outcome: 'applied', verifier: undefined }
          : { outcome: 'fenced', verifier: VERIFIER };
      expect({ outcome: answer.outcome, verifier: await verifierOf(user) }).toEqual(expected);
    }
  });

  it('LEGACY: a body with no attempt still resets unconditionally', async () => {
    await withPin('u-legacy');
    await expect(reset('u-legacy')).resolves.toMatchObject({ ok: true, outcome: 'applied' });
    expect(await verifierOf('u-legacy')).toBeUndefined();
  });
});
