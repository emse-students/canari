/**
 * What each PIN route leaves in `pin_verifier`: hashed on every write, and a `raw` row from before
 * upgraded by its next successful check only. The row is an in-memory one; the conditional writes
 * against PostgreSQL are `pin-registration.integration.spec.ts`.
 */
import { Logger } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { SecurityController } from './security.controller';
import type { PinVerifier } from '../entities/pin-verifier.entity';
import type { RevokedDevice } from '../entities/revoked-device.entity';
import type { MessagingService } from '../services/messaging.service';
import {
  PIN_PEPPER_ENV,
  PIN_SCHEME_ARGON2,
  PIN_SCHEME_RAW,
  PIN_WRITE_HASHED_ENV,
  PinVerifierHasher,
} from '../utils/pin-verifier-hash';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const SALT = 's'.repeat(32);

describe.each([
  ['on', '1'],
  ['off', ''],
])('the PIN verifier at rest, through the routes, hashed writes %s', (mode, flag) => {
  const on = mode === 'on';
  /** The form a write is expected to take in this mode. */
  const written = on ? PIN_SCHEME_ARGON2 : PIN_SCHEME_RAW;
  let saved: string | undefined;
  let savedFlag: string | undefined;
  let row: PinVerifier;
  let hasher: PinVerifierHasher;
  let controller: SecurityController;
  let update: jest.Mock;

  const held = (verifier: string, verifierScheme = PIN_SCHEME_RAW) => {
    row = { id: 'row', userId: 'u', verifier, verifierScheme, salt: SALT } as PinVerifier;
  };
  const check = (verifier: string) =>
    controller.checkPinVerifier({ userId: 'u', verifier, salt: SALT, intent: 'unlock' }, 'u');
  const change = (oldVerifier: string, newVerifier: string) =>
    controller.changePin({ userId: 'u', oldVerifier, newVerifier }, 'u');

  beforeEach(() => {
    saved = process.env[PIN_PEPPER_ENV];
    process.env[PIN_PEPPER_ENV] = 'p'.repeat(64);
    savedFlag = process.env[PIN_WRITE_HASHED_ENV];
    process.env[PIN_WRITE_HASHED_ENV] = flag;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    update = jest.fn(async (where: Partial<PinVerifier>, values: Partial<PinVerifier>) => {
      const met = Object.entries(where).every(([k, v]) => row[k as keyof PinVerifier] === v);
      if (met) row = { ...row, ...values };
      return { affected: met ? 1 : 0 };
    });
    const repo = { findOne: jest.fn(async () => ({ ...row })), update };
    hasher = new PinVerifierHasher();
    controller = new SecurityController(
      repo as unknown as Repository<PinVerifier>,
      {} as Repository<RevokedDevice>,
      {} as MessagingService,
      hasher
    );
  });

  afterEach(() => {
    if (saved === undefined) delete process.env[PIN_PEPPER_ENV];
    else process.env[PIN_PEPPER_ENV] = saved;
    if (savedFlag === undefined) delete process.env[PIN_WRITE_HASHED_ENV];
    else process.env[PIN_WRITE_HASHED_ENV] = savedFlag;
    jest.restoreAllMocks();
  });

  it(`a successful check of a raw row ${on ? 'upgrades it' : 'writes nothing'}`, async () => {
    held(A);

    await expect(check(A)).resolves.toEqual({ status: 'ok', resetRequired: false });

    expect(row.verifierScheme).toBe(written);
    expect(row.verifier === A).toBe(!on);
    await expect(check(A)).resolves.toEqual({ status: 'ok', resetRequired: false });
    await expect(check(B)).resolves.toEqual({ status: 'mismatch', resetRequired: false });
    expect(update).toHaveBeenCalledTimes(on ? 1 : 0);
  });

  it('reads a hashed row whatever the mode, and leaves it hashed', async () => {
    const stored = await hasher.hash(A);
    held(stored, PIN_SCHEME_ARGON2);

    await expect(check(A)).resolves.toEqual({ status: 'ok', resetRequired: false });
    await expect(check(B)).resolves.toEqual({ status: 'mismatch', resetRequired: false });

    expect(row.verifier).toBe(stored);
    expect(update).not.toHaveBeenCalled();
  });

  it('leaves a raw row as it is on a wrong PIN', async () => {
    held(A);

    await expect(check(B)).resolves.toEqual({ status: 'mismatch', resetRequired: false });

    expect(row).toMatchObject({ verifier: A, verifierScheme: PIN_SCHEME_RAW });
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ['the placeholder', ''],
    ['the legacy marker', 'legacy-unsalted'],
  ])('registers over %s in the form of the mode', async (_, verifier) => {
    held(verifier);
    const intent = { userId: 'u', verifier: A, salt: SALT, intent: 'create' as const };

    await expect(controller.checkPinVerifier(intent, 'u')).resolves.toMatchObject({
      status: 'registered',
    });

    expect(row.verifierScheme).toBe(written);
    await expect(hasher.matches(row, A)).resolves.toBe(true);
  });

  it.each([
    ['raw', false],
    ['hashed', true],
  ])(
    'changes the PIN of a %s row and stores the new one in the form of the mode',
    async (_, isHashed) => {
      if (isHashed) held(await hasher.hash(A), PIN_SCHEME_ARGON2);
      else held(A);

      await expect(change(A, B)).resolves.toEqual({ ok: true });

      expect(row.verifierScheme).toBe(written);
      await expect(hasher.matches(row, B)).resolves.toBe(true);
      await expect(hasher.matches(row, A)).resolves.toBe(false);
    }
  );

  it('refuses a change with a wrong current PIN and writes nothing', async () => {
    held(await hasher.hash(A), PIN_SCHEME_ARGON2);

    await expect(change(B, B)).rejects.toThrow('current PIN is incorrect');

    expect(update).not.toHaveBeenCalled();
  });

  it('changes the PIN of a row a check upgraded between the read and the write', async () => {
    held(A);
    const upgraded = await hasher.hash(A);
    update.mockImplementationOnce(async () => {
      held(upgraded, PIN_SCHEME_ARGON2);
      return { affected: 0 };
    });

    await expect(change(A, B)).resolves.toEqual({ ok: true });

    await expect(hasher.matches(row, B)).resolves.toBe(true);
  });

  it('refuses a change when another PIN took the row meanwhile', async () => {
    held(A);
    const other = await hasher.hash(B);
    update.mockImplementationOnce(async () => {
      held(other, PIN_SCHEME_ARGON2);
      return { affected: 0 };
    });

    await expect(change(A, A)).rejects.toThrow('current PIN is incorrect');

    expect(row.verifier).toBe(other);
  });

  // The mirror race: the check read A, the PIN became B before its upgrade was written.
  it.each([
    ['raw (an old or switched-off replica)', false],
    ['hashed', true],
  ])('a check that read A leaves the B a change wrote %s', async (_, isHashed) => {
    held(A);
    const next = isHashed ? await hasher.hash(B) : B;
    const apply = update.getMockImplementation()!;
    update.mockImplementationOnce(async (where, values) => {
      held(next, isHashed ? PIN_SCHEME_ARGON2 : PIN_SCHEME_RAW);
      return apply(where, values);
    });

    await expect(check(A)).resolves.toMatchObject({ status: 'ok' });
    // With the switch off there is no upgrade: the change is played on the row directly.
    if (!on) held(next, isHashed ? PIN_SCHEME_ARGON2 : PIN_SCHEME_RAW);

    expect(row.verifier).toBe(next);
    await expect(hasher.matches(row, B)).resolves.toBe(true);
  });
});
