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
import { DataSource } from 'typeorm';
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
   * and an active seat in `groupId` (a seat's device id is unique per group, so one group per case).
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
      expect(
        purge.mock.calls
          .map(([, , deviceId]) => String(deviceId))
          .sort((a, b) => a.localeCompare(b))
      ).toEqual(['d-ask', 'd-other']);
      const left = ['d-ask', 'd-new'];
      expect(await footprintOf(user)).toEqual({
        keyPackages: left,
        oneTimeKeyPackages: left,
        pushTokens: left,
        seats: left,
      });
      // The asking device's seat was written again: its route is kept; the purged one's goes.
      expect(redis.srem.mock.calls).toEqual([[`group:members:${group}`, `${user}:d-other`]]);
      expect(await countOf('revoked_device', user)).toBe(1);
      expect(await verifierOf(user)).toBe(NEW_VERIFIER);
    }
  );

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
