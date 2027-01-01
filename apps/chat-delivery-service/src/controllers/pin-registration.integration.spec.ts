/**
 * THE FIRST PIN OF AN ACCOUNT, AGAINST A REAL POSTGRESQL (PIN audit, 2026-11-20).
 *
 * `pin-check` used to read the placeholder row `GET pin-salt` writes, see the empty verifier, and save
 * its own unconditionally: two devices creating at once were BOTH told `registered` and the row kept
 * the last save. The registration is now one conditional write, and these cases hold it against the
 * database rather than a mocked repository:
 *
 * - two creations racing on the placeholder: exactly one `registered`, the other COMPARED (`ok` for
 *   the same PIN, `mismatch` for another), and the row holds the registered one;
 * - a creation whose placeholder a reset replaced between its read and its write (a new salt):
 *   `stale-salt`, never `registered` on a row whose salt it did not derive from;
 * - the legacy path (no salt, no row): two inserts racing, decided by the returned row,
 *   and an insert meeting a placeholder minted meanwhile, which it must not fill;
 * - an unlock on an account with no PIN: `not-set`, nothing stored;
 * - a PIN from before salts (`salt IS NULL`): `pin-salt` salts it IN PLACE and the account still
 *   reads as having a PIN, so its next unlock re-registers it - never `not-set`;
 * - two first `pin-salt` at once on an account with no row: one salt, one row, no 500;
 * - `pin-status` reads the placeholder as NOT registered, a stored verifier as registered.
 *
 * THE RACES ARE HELD, NOT HOPED FOR: {@link afterReads} parks every racer after its read of the row
 * until all of them have read it, so each test fails on a write that is not conditional.
 *
 * GATED ON `CHAT_DELIVERY_IT_DATABASE_URL`, the one name every chat-delivery integration spec reads.
 * Locally:
 *
 *   CHAT_DELIVERY_IT_DATABASE_URL=postgres://user:pass@localhost:5432/scratch bun run test -- pin-registration.integration
 *
 * A throwaway schema, created before the DataSource initializes and dropped at the end.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { DataSource, Repository } from 'typeorm';
import { SecurityController } from './security.controller';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { KeyPackage } from '../entities/key-package.entity';
import type { MessagingService } from '../services/messaging.service';
import {
  PIN_PEPPER_ENV,
  PIN_WRITE_HASHED_ENV,
  PinVerifierHasher,
} from '../utils/pin-verifier-hash';

const URL = process.env.CHAT_DELIVERY_IT_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const MIGRATION_011 = readFileSync(
  join(__dirname, '..', 'migrations', '011_pin_verifier_salt.sql'),
  'utf8'
);

const MIGRATION_276 = readFileSync(
  join(__dirname, '..', 'migrations', '276_pin_verifier_scheme.sql'),
  'utf8'
);

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

maybe('the first PIN of an account (PostgreSQL)', () => {
  const schema = `pin_registration_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let controller: SecurityController;
  let pinRepo: Repository<PinVerifier>;
  let hasher: PinVerifierHasher;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);
  /** The placeholder row `GET pin-salt` writes for an account with no PIN yet. */
  const placeholder = (userId: string) => controller.getPinSalt(userId, userId);
  const create = (userId: string, verifier: string, salt: string) =>
    controller.checkPinVerifier({ userId, verifier, salt, intent: 'create' }, userId);
  /** A client that sends no salt (from before salts): no row read, an INSERT. */
  const legacyCreate = (userId: string, verifier: string) =>
    controller.checkPinVerifier({ userId, verifier, intent: 'create' }, userId);
  /** What a "forgot PIN" reset does to the row: deletes it (`pin-salt` then mints a new one). */
  const resetRow = (userId: string) => q(`DELETE FROM pin_verifier WHERE "userId" = $1`, [userId]);

  /**
   * Parks the next `count` reads of `pin_verifier` until all of them have been made, runs `between`,
   * then lets them go: every racer has read the row before any of them writes. Later reads (the
   * re-read after a lost write, `between`'s own) pass straight through.
   */
  const afterReads = (count: number, between: () => Promise<unknown> = async () => undefined) => {
    const read = pinRepo.findOne.bind(pinRepo);
    let arrived = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const spy = jest.spyOn(pinRepo, 'findOne').mockImplementation(async (options) => {
      const row = await read(options);
      if (arrived < count) {
        arrived += 1;
        if (arrived === count) {
          await between();
          release();
        }
        await gate;
      }
      return row;
    });
    return () => spy.mockRestore();
  };
  const storedRow = async (userId: string) =>
    (
      (await q(`SELECT verifier, "verifierScheme" FROM pin_verifier WHERE "userId" = $1`, [
        userId,
      ])) as { verifier: string; verifierScheme: string }[]
    )[0];
  const storedVerifier = async (userId: string) => (await storedRow(userId))?.verifier;
  /** Whether the row holds `verifier`'s PIN, whatever its form. */
  const holds = async (userId: string, verifier: string) =>
    hasher.matches(await storedRow(userId), verifier);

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
    await ds.synchronize();
    await q(MIGRATION_011);
    await q(MIGRATION_276);
    pinRepo = ds.getRepository(PinVerifier);
    process.env[PIN_PEPPER_ENV] = 'p'.repeat(64);
    process.env[PIN_WRITE_HASHED_ENV] = '1';
    hasher = new PinVerifierHasher();
    controller = new SecurityController(
      pinRepo,
      ds.getRepository(RevokedDevice),
      {} as MessagingService,
      hasher
    );
  });

  afterAll(async () => {
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
    jest.restoreAllMocks();
  });

  it('two creations racing on the placeholder: one registered, the other compared', async () => {
    const { salt } = await placeholder('u-race');
    const done = afterReads(2);
    const answers = await Promise.all([create('u-race', A, salt), create('u-race', B, salt)]);
    done();

    expect(answers.map((r) => r.status).sort()).toEqual(['mismatch', 'registered']);
    const winner = answers[0].status === 'registered' ? A : B;
    expect(await holds('u-race', winner)).toBe(true);
  });

  it('the same PIN created on two devices at once: registered and ok', async () => {
    const { salt } = await placeholder('u-same');
    const done = afterReads(2);
    const answers = await Promise.all([create('u-same', A, salt), create('u-same', A, salt)]);
    done();

    expect(answers.map((r) => r.status).sort()).toEqual(['ok', 'registered']);
    expect(await holds('u-same', A)).toBe(true);
  });

  it('a reset between the read and the write: stale-salt, the new placeholder left empty', async () => {
    const { salt: oldSalt } = await placeholder('u-reset-race');
    const done = afterReads(1, async () => {
      await resetRow('u-reset-race');
      await placeholder('u-reset-race');
    });
    const answer = await create('u-reset-race', A, oldSalt);
    done();

    expect(answer).toEqual({ status: 'stale-salt', resetRequired: false });
    expect(await storedVerifier('u-reset-race')).toBe('');
  });

  it('a creation with the salt of a placeholder a reset replaced: never registered', async () => {
    const { salt: oldSalt } = await placeholder('u-reset');
    await resetRow('u-reset');
    const { salt: newSalt } = await placeholder('u-reset');
    expect(newSalt).not.toBe(oldSalt);

    await expect(create('u-reset', A, oldSalt)).resolves.toEqual({
      status: 'stale-salt',
      resetRequired: false,
    });
    expect(await storedVerifier('u-reset')).toBe('');
  });

  it('LEGACY: two inserts racing on no row - the returned row decides', async () => {
    const done = afterReads(2);
    const answers = await Promise.all([legacyCreate('u-legacy', A), legacyCreate('u-legacy', B)]);
    done();

    expect(answers.map((r) => r.status).sort()).toEqual(['mismatch', 'registered']);
    const winner = answers[0].status === 'registered' ? A : B;
    expect(await holds('u-legacy', winner)).toBe(true);
  });

  it('LEGACY: an insert meeting a placeholder minted meanwhile does not fill it', async () => {
    const done = afterReads(1, () => placeholder('u-legacy-mint'));
    const answer = await legacyCreate('u-legacy-mint', A);
    done();

    expect(answer).toEqual({ status: 'stale-salt', resetRequired: false });
    expect(await storedVerifier('u-legacy-mint')).toBe('');
  });

  it('an unlock on an account with no PIN answers not-set and stores nothing', async () => {
    const { salt } = await placeholder('u-unlock');
    await expect(
      controller.checkPinVerifier(
        { userId: 'u-unlock', verifier: A, salt, intent: 'unlock' },
        'u-unlock'
      )
    ).resolves.toEqual({ status: 'not-set', resetRequired: false });
    expect(await storedVerifier('u-unlock')).toBe('');
  });

  it('a PIN from before salts: salted in place, still registered, its next unlock re-registers', async () => {
    await q(`INSERT INTO pin_verifier ("userId", verifier, salt) VALUES ($1, $2, NULL)`, [
      'u-legacy-salt',
      B,
    ]);
    const { salt } = await placeholder('u-legacy-salt');
    expect(salt).toMatch(/^[0-9a-f]{32}$/);
    await expect(controller.getPinStatus('u-legacy-salt', 'u-legacy-salt')).resolves.toEqual({
      registered: true,
    });

    const unlock = () =>
      controller.checkPinVerifier(
        { userId: 'u-legacy-salt', verifier: A, salt, intent: 'unlock' },
        'u-legacy-salt'
      );
    await expect(unlock()).resolves.toEqual({ status: 'registered', resetRequired: false });
    expect(await holds('u-legacy-salt', A)).toBe(true);
    // From then on an ordinary PIN: compared, never registered again.
    await expect(unlock()).resolves.toEqual({ status: 'ok', resetRequired: false });
  });

  it('two first pin-salt GETs at once: the same salt, one row, no 500', async () => {
    const done = afterReads(2);
    const answers = await Promise.all([placeholder('u-salt-race'), placeholder('u-salt-race')]);
    done();

    expect(answers[0].salt).toBe(answers[1].salt);
    const rows = (await q(`SELECT salt FROM pin_verifier WHERE "userId" = $1`, [
      'u-salt-race',
    ])) as { salt: string }[];
    expect(rows).toEqual([{ salt: answers[0].salt }]);
  });

  it('two pin-salt GETs at once on a legacy row: the same salt', async () => {
    await q(`INSERT INTO pin_verifier ("userId", verifier, salt) VALUES ($1, $2, NULL)`, [
      'u-legacy-race',
      B,
    ]);
    const done = afterReads(2);
    const answers = await Promise.all([placeholder('u-legacy-race'), placeholder('u-legacy-race')]);
    done();

    expect(answers[0].salt).toBe(answers[1].salt);
  });

  it('migration 276 marks an existing row raw, and its next check stores it hashed', async () => {
    await q(`ALTER TABLE pin_verifier DROP COLUMN "verifierScheme"`);
    await q(`INSERT INTO pin_verifier ("userId", verifier, salt) VALUES ('u-raw', $1, $2)`, [
      A,
      'c'.repeat(32),
    ]);
    await q(MIGRATION_276);
    await q(MIGRATION_276);
    expect(await storedRow('u-raw')).toEqual({ verifier: A, verifierScheme: 'raw' });

    await expect(
      controller.checkPinVerifier(
        { userId: 'u-raw', verifier: A, salt: 'c'.repeat(32), intent: 'unlock' },
        'u-raw'
      )
    ).resolves.toEqual({ status: 'ok', resetRequired: false });

    expect((await storedRow('u-raw')).verifierScheme).toBe('argon2id-v1');
    expect(await storedVerifier('u-raw')).not.toBe(A);
    expect(await holds('u-raw', A)).toBe(true);
  });

  it('pin-status reads the placeholder as not registered, a stored PIN as registered', async () => {
    const { salt } = await placeholder('u-status');
    await expect(controller.getPinStatus('u-status', 'u-status')).resolves.toEqual({
      registered: false,
    });
    await create('u-status', A, salt);
    await expect(controller.getPinStatus('u-status', 'u-status')).resolves.toEqual({
      registered: true,
    });
  });
});
