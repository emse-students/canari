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
 * - an admit of the devices held until the reset waits on it (seat locks, then key packages, the one
 *   order of `utils/seat-eviction.ts`) never deadlocks and never leaves an orphan seat; a reader
 *   holding the seat lock and d2 asks for d1 and gets it;
 * - a seat admitted mid-purge into a group whose lock is held rolls the reset back: 409, nothing done;
 * - a device registering during the reset - `DevicesController.registerDevice` itself - waits on the
 *   account's enrolment lock for its commit and keeps its key package;
 * - a route drop failing after the commit answers 5xx, the `device_routes_owed` row the purge wrote
 *   in the reset's transaction kept; the client's REAL next step - the fence, reading `applied` -
 *   drops the routes in the row's known groups at once, and the GC's full walk retires the row
 *   (migration 062);
 * - a device ban whose route drop failed leaves its row owed, and the GC's full walk settles it;
 * - a metadata update is one `UPDATE ... RETURNING` that answers 404 once a purge took the row, and
 *   never writes it back;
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
import { InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource, EntityManager } from 'typeorm';
import { SecurityController } from './security.controller';
import { DevicesController } from './devices.controller';
import type { DeviceSignatureKeysService } from '../services/device-signature-keys.service';
import { memoryRedis } from '../testing/memoryRedis';
import { banAndPurgeDevice } from '../utils/device-ban';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { KeyPackage } from '../entities/key-package.entity';
import { EndedFeedCursor } from '../entities/ended-feed-cursor.entity';
import { OneTimeKeyPackage } from '../entities/one-time-key-package.entity';
import { PushToken } from '../entities/push-token.entity';
import { DeviceGroupMembership } from '../entities/device-group-membership.entity';
import { QueuedMessage } from '../entities/queued-message.entity';
import { QueuedPayload } from '../entities/queued-payload.entity';
import { Group } from '../entities/group.entity';
import { GroupMember } from '../entities/group-member.entity';
import { MlsCommitLog } from '../entities/mls-commit-log.entity';
import { MlsGroupInfo } from '../entities/mls-group-info.entity';
import { RevokedDeviceGroup } from '../entities/revoked-device-group.entity';
import type Redis from 'ioredis';
import { MessagingService, SeatLockBusy } from '../services/messaging.service';
import { deletePinResetAttemptsPastRetention } from '../utils/pin-reset-attempts';
import { heldKeyPackages, takeSeatLock, takeSharedSeatLock } from '../utils/seat-eviction';
import { RefusalCode } from '../utils/refusal-codes';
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
const MIGRATION_062 = readFileSync(
  join(__dirname, '..', 'migrations', '062_device_routes_owed.sql'),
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

  /** The routing sets the real route drop finds off Redis (`SCAN`/`SSCAN`) and removes from. */
  const redis = memoryRedis();
  const routesOf = (groupId: string) => [...(redis.sets.get(`group:members:${groupId}`) ?? [])];
  /** The REAL device registration, under the account's enrolment lock. */
  let devices: DevicesController;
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
  /** A conversation row for seats to stand in. */
  const newGroup = async () => {
    const id = randomUUID();
    await q(`INSERT INTO dm_groups (id, "isGroup", "activeEpoch") VALUES ($1, true, 3)`, [id]);
    return id;
  };
  /** What a purge of every device of an account leaves. */
  const NOTHING_LEFT = {
    keyPackages: [],
    oneTimeKeyPackages: [],
    pushTokens: [],
    seats: [],
    queued: [],
  };
  /**
   * A transaction that parks where it calls `hold` until the test releases it: `pid` is its backend,
   * known once it parks (or once `mark` names it, for a transaction that will itself wait).
   */
  const holdUntilReleased = () => {
    let named!: (pid: number) => void;
    const pid = new Promise<number>((resolve) => (named = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const backend = async (m: EntityManager) =>
      ((await m.query(`SELECT pg_backend_pid() AS pid`)) as { pid: number }[])[0].pid;
    return {
      pid,
      release,
      mark: async (m: EntityManager) => named(await backend(m)),
      hold: async (m: EntityManager) => {
        named(await backend(m));
        await released;
      },
    };
  };
  /**
   * Reads until `sql` returns a row - the fact itself ends the wait, never a delay and never a read
   * COUNT (a count is a clock: on a loaded box the waiter had not reached its lock yet when the old
   * bound ran out). The wait ends by a proof instead: `waiter` is the operation expected to block;
   * once it has settled it can no longer become blocked, so one last read decides, and an unobserved
   * block is then a real failure of the case. The suite's own timeout is only the safety net.
   */
  const pollUntil = async (
    what: string,
    sql: string,
    params: unknown[],
    waiter: Promise<unknown>
  ) => {
    let settled = false;
    void waiter.then(
      () => (settled = true),
      () => (settled = true)
    );
    for (;;) {
      const settledBefore = settled;
      if (((await q(sql, params)) as unknown[]).length > 0) return;
      if (settledBefore) {
        throw new Error(`${what}: not observed, and the waiting operation already settled`);
      }
    }
  };
  /** Until some backend waits on `pid`'s locks; `waiter` is the operation that should be blocked. */
  const waitUntilBlockedBy = (pid: number, waiter: Promise<unknown>) =>
    pollUntil(
      `a backend blocked by ${pid}`,
      `SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`,
      [pid],
      waiter
    );
  /**
   * Until some backend waits for `userId`'s enrolment lock (`takeEnrolmentLock`): the advisory lock
   * on `hashtextextended('enrolment:<userId>', 0)`, a bigint key Postgres shows split into its high
   * (`classid`) and low (`objid`) 32 bits.
   */
  const waitUntilWaitingForEnrolment = (userId: string, waiter: Promise<unknown>) =>
    pollUntil(
      `a backend waiting for the enrolment lock of ${userId}`,
      `SELECT 1 FROM pg_locks, (SELECT hashtextextended($1, 0) AS v) k
        WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
          AND classid::bigint = ((k.v >> 32) & 4294967295)
          AND objid::bigint = (k.v & 4294967295)`,
      [`enrolment:${userId}`],
      waiter
    );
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
        EndedFeedCursor,
        OneTimeKeyPackage,
        PushToken,
        DeviceGroupMembership,
        QueuedMessage,
        QueuedPayload,
        Group,
        GroupMember,
        MlsCommitLog,
        MlsGroupInfo,
        // What a ban records of the key groups the device held, in its purge's transaction.
        RevokedDeviceGroup,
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
    // Like 060, the table every purge owes its routes in comes from the migration's own DDL.
    await q(MIGRATION_062);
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
    devices = new DevicesController(
      ds.getRepository(KeyPackage),
      ds.getRepository(OneTimeKeyPackage),
      ds.getRepository(GroupMember),
      ds.getRepository(Group),
      ds.getRepository(DeviceGroupMembership),
      ds.getRepository(PushToken),
      ds.getRepository(RevokedDevice),
      redis as unknown as Redis,
      ds,
      messaging,
      { record: jest.fn() } as unknown as DeviceSignatureKeysService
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
      await redis.sadd(`group:members:${group}`, `${user}:d-ask`, `${user}:d-other`);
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
      expect(routesOf(group)).toEqual([`${user}:d-ask`]);
      // Dropped in the groups the rows named; one row per purged device waits for the GC walk,
      // the only deleter.
      expect(await countOf('device_routes_owed', user)).toBe(2);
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
   * writes a seat for each held one. It holds its seat lock and both key packages until the reset
   * is SEEN waiting on it (`pg_blocking_pids`, a database fact, never a delay), then seats both
   * devices and commits. The reset then purges what the admit wrote: through the seat lock it waited
   * for (a group the devices hold), or through its re-read after the key packages (a new group,
   * whose lock it then takes). Pinned, never raced at random: an unordered race proves nothing about
   * the interleaving it happened to run.
   */
  it.each([
    ['a group the devices hold', true],
    ['a new group', false],
  ])(
    'an admit of both devices into %s, held until the reset waits on it: both complete, no orphan seat',
    async (label, alreadyHeld) => {
      const user = `u-admit-${label.replace(/[^a-z]/g, '')}`;
      const salt = await withPin(user);
      const home = await newGroup();
      const target = alreadyHeld ? home : await newGroup();
      await enrol(user, 'd1', home);
      await enrol(user, 'd2', home);
      const gate = holdUntilReleased();
      const admit = ds.transaction(async (m) => {
        await takeSeatLock(m, target);
        const held = await heldKeyPackages(m, [
          { userId: user, deviceId: 'd1' },
          { userId: user, deviceId: 'd2' },
        ]);
        await gate.hold(m);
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
      const resetting = reset(user, attemptFor(salt));
      await waitUntilBlockedBy(await gate.pid, resetting);
      gate.release();
      const [answer, seated] = await Promise.all([resetting, admit]);
      expect(answer).toEqual({ ok: true, devicesPurged: 2, outcome: 'applied' });
      // The admit held both key packages first: it seated both, and the reset purged them.
      expect(seated).toBe(2);
      expect(await footprintOf(user)).toEqual(NOTHING_LEFT);
    }
  );

  /**
   * THE TRY-LOCK REALLY FAILS, AND THE RESET ROLLS BACK WHOLE (`SeatLockBusy`, answered 409
   * `DEVICE_PURGE_CONTENDED`). The reset is held at the seat lock of the group its devices hold - so
   * its group read is done - while d1 is seated in a NEW group and committed, and a third
   * transaction holds that group's seat lock SHARED (a send). Released, the reset locks the key
   * packages, re-reads the groups, finds the new one, and its try-lock is refused: nothing done -
   * verifier, revocation and every row intact, the fence `fenced`.
   */
  it('a seat admitted during the purge into a group whose lock is held rolls the reset back: 409, nothing done', async () => {
    const user = 'u-busy';
    const salt = await withPin(user);
    const home = await newGroup();
    const late = await newGroup();
    await enrol(user, 'd1', home);
    await enrol(user, 'd2', home);
    await seedRevocation(user, 'd-stolen');
    const atHome = holdUntilReleased();
    const holder = ds.transaction(async (m) => {
      await takeSeatLock(m, home);
      await atHome.hold(m);
    });
    const attempt = attemptFor(salt);
    const resetting = reset(user, attempt).catch((e: unknown) => e);
    await waitUntilBlockedBy(await atHome.pid, resetting);
    // While the reset waits: d1 seated in a new group, committed; then a send holds that group.
    await q(
      `INSERT INTO dm_device_group_memberships ("userId", "deviceId", "groupId", status) VALUES ($1, 'd1', $2, 'active')`,
      [user, late]
    );
    const sending = holdUntilReleased();
    const send = ds.transaction(async (m) => {
      await takeSharedSeatLock(m, late);
      await sending.hold(m);
    });
    await sending.pid;
    const before = await footprintOf(user);
    jest.spyOn(Logger.prototype, 'error').mockImplementationOnce(() => undefined);
    atHome.release();
    await holder;
    const refused = await resetting;
    sending.release();
    await send;
    expect(refused).toBeInstanceOf(SeatLockBusy);
    expect((refused as SeatLockBusy).getStatus()).toBe(409);
    expect((refused as SeatLockBusy).getResponse()).toMatchObject({
      code: RefusalCode.DEVICE_PURGE_CONTENDED,
    });
    expect(await verifierOf(user)).toBe(VERIFIER);
    expect(await countOf('revoked_device', user)).toBe(1);
    expect(await footprintOf(user)).toEqual(before);
    expect(before.seats).toEqual(['d1', 'd1', 'd2']);
    await expect(fence(user, attempt)).resolves.toEqual({ state: 'fenced' });
  });

  /**
   * A REGISTRATION DURING THE RESET WAITS FOR ITS COMMIT, AND IS NOT PURGED BY IT. The account's
   * enrolment lock (`takeEnrolmentLock`) is taken by the reset before it lists the devices and by
   * `register-device` before it writes a key package. The reset is held at a seat lock - its list
   * already read - while a new device registers: the registration waits on the reset (seen, never
   * timed), and once the reset commits it writes its key package, which survives. Without the lock
   * it landed between the read and the commit: neither purged nor known to the reset.
   */
  it('a device registering while the reset runs waits for its commit, and keeps its key package', async () => {
    const user = 'u-register';
    const salt = await withPin(user);
    const home = await newGroup();
    await enrol(user, 'd1', home);
    const atHome = holdUntilReleased();
    const holder = ds.transaction(async (m) => {
      await takeSeatLock(m, home);
      await atHome.hold(m);
    });
    const resetting = reset(user, attemptFor(salt));
    await waitUntilBlockedBy(await atHome.pid, resetting);
    // THE CONTROLLER ITSELF, not a copy of what it does: a registration that wrote its key package
    // outside the enrolment lock would never be seen waiting below, and the case would fail there.
    const registration = devices.registerDevice(
      // A device id no other case's account holds: one owner per device id (`device_id_taken`).
      { userId: user, deviceId: 'd-registering', keyPackage: 'a2V5' },
      user
    );
    // The registration waits on the reset, which holds the account's enrolment lock.
    await waitUntilWaitingForEnrolment(user, registration);
    atHome.release();
    await holder;
    await expect(resetting).resolves.toEqual({ ok: true, devicesPurged: 1, outcome: 'applied' });
    await expect(registration).resolves.toMatchObject({ status: 'registered' });
    expect((await footprintOf(user)).keyPackages).toEqual(['d-registering']);
  });

  /** The `device_routes_owed` rows of `userId`: what a purge still owes in Redis. */
  const owedOf = async (userId: string) => countOf('device_routes_owed', userId);

  /**
   * A ROUTE DROP THAT FAILED IS MADE BY THE CLIENT'S REAL NEXT STEP. The reset owes the routes by a
   * row written IN its transaction, with the groups its rows named; a Redis failure after the commit
   * answers 5xx. The client then does what `decideStagedReset` does - it never asks the reset again:
   * it FENCES the attempt, reads `applied`, and commits. That fence drops the routes in the known
   * groups at once; the hourly GC's full walk retires the row.
   */
  it('a route drop failing after the commit is made by the fence the client asks next - never by a re-POST', async () => {
    const user = 'u-route-fence';
    const salt = await withPin(user);
    const group = await newGroup();
    await enrol(user, 'd1', group);
    await redis.sadd(`group:members:${group}`, `${user}:d1`, 'someone-else:x1');
    const srem = jest.spyOn(redis, 'srem').mockRejectedValueOnce(new Error('redis down'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const attempt = attemptFor(salt);
      await expect(reset(user, attempt)).rejects.toBeInstanceOf(InternalServerErrorException);
      // Committed: the rows gone, the route left - and OWED, durably.
      expect(await footprintOf(user)).toEqual(NOTHING_LEFT);
      expect(new Set(routesOf(group))).toEqual(new Set([`${user}:d1`, 'someone-else:x1']));
      expect(await owedOf(user)).toBe(1);

      // The client's settle: the fence, and nothing else - the routes go right then.
      await expect(fence(user, attempt)).resolves.toEqual({ state: 'applied' });
      expect(routesOf(group)).toEqual(['someone-else:x1']);
      // The row is retired by the GC's full walk alone.
      expect(await owedOf(user)).toBe(1);
      await expect(messaging.retireOwedRoutes()).resolves.toMatchObject({ stillOwed: 0 });
      expect(await owedOf(user)).toBe(0);
    } finally {
      srem.mockRestore();
      error.mockRestore();
    }
  });

  it('a reset whose drop succeeds has dropped every route when it answers; the walk retires its row', async () => {
    const user = 'u-route-ok';
    const salt = await withPin(user);
    const group = await newGroup();
    await enrol(user, 'd1', group);
    await redis.sadd(`group:members:${group}`, `${user}:d1`);

    await expect(reset(user, attemptFor(salt))).resolves.toMatchObject({ outcome: 'applied' });
    expect(routesOf(group)).toEqual([]);
    expect(await owedOf(user)).toBe(1);
    await expect(messaging.retireOwedRoutes()).resolves.toMatchObject({ stillOwed: 0 });
    expect(await owedOf(user)).toBe(0);
  });

  /**
   * A BAN WHOSE DROP FAILED: banned, told, its row owed - and the hourly GC's full walk, one pass
   * over the routing sets for every row left, drops the route and retires the row. Nothing rests on
   * the caller asking again.
   */
  it('a device ban whose route drop failed leaves its row owed, and the GC walk settles it', async () => {
    const user = 'u-ban-owed';
    const group = await newGroup();
    await enrol(user, 'd-stolen', group);
    await enrol(user, 'd-kept', await newGroup());
    await redis.sadd(`group:members:${group}`, `${user}:d-stolen`, 'someone-else:x1');
    const srem = jest.spyOn(redis, 'srem').mockRejectedValueOnce(new Error('redis down'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const told = jest.spyOn(messaging, 'notifyDeviceRevoked').mockResolvedValue(true);
    try {
      await expect(
        banAndPurgeDevice(
          { messagingService: messaging, dataSource: ds },
          user,
          'd-stolen',
          'retired'
        )
      ).resolves.toMatchObject({ recordedReason: 'retired', routesOwed: true, signalled: true });
      expect(told).toHaveBeenCalledWith(user, 'd-stolen');
      expect(await owedOf(user)).toBe(1);
      expect(routesOf(group)).toContain(`${user}:d-stolen`);

      await expect(messaging.retireOwedRoutes()).resolves.toMatchObject({ stillOwed: 0 });
      expect(routesOf(group)).toEqual(['someone-else:x1']);
      expect(await owedOf(user)).toBe(0);
      // The other device was never touched.
      expect((await footprintOf(user)).keyPackages).toEqual(['d-kept']);
    } finally {
      srem.mockRestore();
      error.mockRestore();
      told.mockRestore();
    }
  });

  /**
   * A METADATA UPDATE NEVER WRITES BACK A ROW A PURGE TOOK: one `UPDATE ... RETURNING` on the device
   * pair - the row there, its columns answered; the row gone, 404 and nothing inserted.
   */
  it('a metadata update writes the row it finds, and answers 404 once a reset purged it - never re-inserting it', async () => {
    const user = 'u-metadata';
    const salt = await withPin(user);
    await seedDevice(user, 'd1');
    await expect(
      devices.updateDeviceMetadata(user, 'd1', { deviceName: 'Mi 9T' }, user)
    ).resolves.toEqual({
      status: 'updated',
      deviceName: 'Mi 9T',
      deviceOs: null,
      deviceAppVersion: null,
    });

    await reset(user, attemptFor(salt));
    await expect(
      devices.updateDeviceMetadata(user, 'd1', { deviceName: 'Mi 9T' }, user)
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(await countOf('key_package', user)).toBe(0);
  });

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
    const home = await newGroup();
    await enrol(user, 'd1', home);
    await enrol(user, 'd2', home);
    const gate = holdUntilReleased();
    const forShare = (m: EntityManager, deviceId: string) =>
      m.query(
        `SELECT "deviceId" FROM key_package WHERE "userId" = $1 AND "deviceId" = $2 FOR SHARE`,
        [user, deviceId]
      ) as Promise<unknown[]>;
    const other = ds.transaction(async (m) => {
      await takeSeatLock(m, home);
      await forShare(m, 'd2');
      await gate.hold(m);
      return (await forShare(m, 'd1')).length;
    });
    const resetting = reset(user, attemptFor(salt));
    await waitUntilBlockedBy(await gate.pid, resetting);
    gate.release();
    const [answer, d1Held] = await Promise.all([resetting, other]);
    expect(answer).toEqual({ ok: true, devicesPurged: 2, outcome: 'applied' });
    // The reset had touched no key package while it waited: d1 was still there to read.
    expect(d1Held).toBe(1);
    expect(await footprintOf(user)).toEqual(NOTHING_LEFT);
  });

  it('a wait for a block that never comes fails once its operation settled, not after a read count', async () => {
    await expect(
      pollUntil('nothing', `SELECT 1 WHERE false`, [], Promise.resolve())
    ).rejects.toThrow('already settled');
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
