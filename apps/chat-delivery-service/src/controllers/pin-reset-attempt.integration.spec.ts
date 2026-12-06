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
 * - a key package published between the verifier delete and the purge survives it: the purge takes
 *   the devices read INSIDE the verifier-delete transaction, never one enrolled under the new PIN;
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
import { createHash, randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { SecurityController } from './security.controller';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { KeyPackage } from '../entities/key-package.entity';
import type { MessagingService } from '../services/messaging.service';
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

  /**
   * The purge, faked to DO what it is named for on the one table this spec seeds: a device's key
   * packages go. So a purge run where it must not be leaves a measurable hole, not just a call.
   */
  const purge = jest.fn(async (userId: string, deviceId: string) => {
    await q(`DELETE FROM key_package WHERE "userId" = $1 AND "deviceId" = $2`, [userId, deviceId]);
  });
  /** The `pin_reset_elsewhere` signal (#4381): a replay must not tell any device again. */
  const notify = jest.fn(async () => true);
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
      entities: [PinVerifier, RevokedDevice, KeyPackage],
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
    controller = new SecurityController(
      ds.getRepository(PinVerifier),
      ds.getRepository(RevokedDevice),
      {
        purgeDeviceFootprint: purge,
        notifyPinResetElsewhere: notify,
      } as unknown as MessagingService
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
   * The purge takes the devices that held a key package AT THE COMMIT POINT, read in the
   * verifier-delete transaction - never one enrolled after it. The enrolment is injected at the
   * first step after the commit (the revocations clear), which is before the old post-commit read:
   * that read listed the new device, and the purge took it.
   */
  it.each([
    ['an attempt', true],
    ['LEGACY: no attempt', false],
  ])(
    '%s: a key package published between the verifier delete and the purge survives it',
    async (_label, withAttempt) => {
      const user = withAttempt ? 'u-enrol-after' : 'u-enrol-after-legacy';
      const salt = await withPin(user);
      await seedDevice(user, 'd-before');
      const revocations = ds.getRepository(RevokedDevice);
      const clearRevocations = revocations.delete.bind(revocations);
      const enrolAfterCommit = jest
        .spyOn(revocations, 'delete')
        .mockImplementationOnce(async (criteria) => {
          // The verifier is gone: another device chooses the new PIN and publishes its key package.
          await withPin(user, NEW_VERIFIER);
          await seedDevice(user, 'd-after');
          return clearRevocations(criteria);
        });
      purge.mockClear();
      try {
        await expect(reset(user, withAttempt ? attemptFor(salt) : undefined)).resolves.toEqual({
          ok: true,
          devicesPurged: 1,
          outcome: 'applied',
        });
      } finally {
        enrolAfterCommit.mockRestore();
      }
      expect(purge.mock.calls).toEqual([[user, 'd-before']]);
      const left = (await q(`SELECT "deviceId" FROM key_package WHERE "userId" = $1`, [user])) as {
        deviceId: string;
      }[];
      expect(left.map((r) => r.deviceId)).toEqual(['d-after']);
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
