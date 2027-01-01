/**
 * The PIN verifier at rest: what is stored, what compares equal to it, and the refusal to start
 * without a pepper. Node's own Argon2id is the independent witness of what the library computed.
 */
import * as nodeCrypto from 'crypto';
import { InternalServerErrorException, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  PIN_ARGON2_PARAMS,
  PIN_PEPPER_ENV,
  PIN_SCHEME_ARGON2,
  PIN_SCHEME_RAW,
  PIN_WRITE_HASHED_ENV,
  PinVerifierHasher,
} from './pin-verifier-hash';

const PEPPER = 'p'.repeat(64);
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);

/** Argon2id as node computes it, with the pepper as the secret input. */
const nodeArgon2id = (verifierHex: string, salt: Buffer, pepper: string): string =>
  (
    nodeCrypto as unknown as {
      argon2Sync: (algorithm: string, options: Record<string, unknown>) => Buffer;
    }
  )
    .argon2Sync('argon2id', {
      message: Buffer.from(verifierHex, 'hex'),
      nonce: salt,
      secret: Buffer.from(pepper),
      memory: PIN_ARGON2_PARAMS.memoryCost,
      passes: PIN_ARGON2_PARAMS.timeCost,
      parallelism: PIN_ARGON2_PARAMS.parallelism,
      tagLength: PIN_ARGON2_PARAMS.outputLen,
    })
    .toString('hex');

describe('PinVerifierHasher', () => {
  let saved: string | undefined;
  let accused: jest.SpyInstance;

  beforeEach(() => {
    saved = process.env[PIN_PEPPER_ENV];
    process.env[PIN_PEPPER_ENV] = PEPPER;
    accused = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    if (saved === undefined) delete process.env[PIN_PEPPER_ENV];
    else process.env[PIN_PEPPER_ENV] = saved;
    jest.restoreAllMocks();
  });

  it.each([
    ['unset', undefined],
    ['blank', '   '],
    ['31 characters', 'x'.repeat(31)],
  ])('refuses to start with the pepper %s, and accuses it', async (_, value) => {
    if (value === undefined) delete process.env[PIN_PEPPER_ENV];
    else process.env[PIN_PEPPER_ENV] = value;

    await expect(
      Test.createTestingModule({ providers: [PinVerifierHasher] }).compile()
    ).rejects.toThrow(PIN_PEPPER_ENV);
    expect(accused).toHaveBeenCalledWith(expect.stringContaining('refusing to start'));
  });

  it.each([
    ['unset', undefined, false, 'mode: raw writes, both forms read (', 'is unset, not 1'],
    ['0', '0', false, 'mode: raw writes', 'is "0", not 1'],
    ['true', 'true', false, 'mode: raw writes', 'is "true", not 1'],
    ['1', '1', true, 'mode: hashed writes', 'raw rows upgraded'],
  ])(
    'with the switch %s, the write follows it and the mode is logged',
    async (_, value, on, mode, said) => {
      const saidBy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      const before = process.env[PIN_WRITE_HASHED_ENV];
      if (value === undefined) delete process.env[PIN_WRITE_HASHED_ENV];
      else process.env[PIN_WRITE_HASHED_ENV] = value;

      const stored = await new PinVerifierHasher().toStored(A);

      if (before === undefined) delete process.env[PIN_WRITE_HASHED_ENV];
      else process.env[PIN_WRITE_HASHED_ENV] = before;
      expect(stored.verifierScheme).toBe(on ? PIN_SCHEME_ARGON2 : PIN_SCHEME_RAW);
      expect(stored.verifier === A).toBe(!on);
      expect(saidBy).toHaveBeenCalledWith(expect.stringContaining(mode));
      expect(saidBy).toHaveBeenCalledWith(expect.stringContaining(said));
    }
  );

  it('stores Argon2id of the verifier with the pepper as secret, under its own salt', async () => {
    const hasher = new PinVerifierHasher();
    const first = await hasher.hash(A);
    const second = await hasher.hash(A);
    const [salt, tag] = first.split('$');

    expect(first).toMatch(/^[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(first).not.toContain(A);
    expect(second.split('$')[0]).not.toBe(salt);
    expect(tag).toBe(nodeArgon2id(A, Buffer.from(salt, 'hex'), PEPPER));
    expect(tag).not.toBe(nodeArgon2id(A, Buffer.from(salt, 'hex'), 'q'.repeat(64)));
  });

  it('accepts the right PIN and refuses a wrong one, in both forms', async () => {
    const hasher = new PinVerifierHasher();
    const hashed = { verifier: await hasher.hash(A), verifierScheme: PIN_SCHEME_ARGON2 };
    const raw = { verifier: A, verifierScheme: PIN_SCHEME_RAW };

    for (const row of [hashed, raw]) {
      await expect(hasher.matches(row, A)).resolves.toBe(true);
      await expect(hasher.matches(row, B)).resolves.toBe(false);
    }
    // A hashed row is not its own verifier: the stored text sent back does not open it.
    await expect(hasher.matches(hashed, hashed.verifier.split('$')[1])).resolves.toBe(false);
  });

  it('answers mismatch under another pepper', async () => {
    const row = {
      verifier: await new PinVerifierHasher().hash(A),
      verifierScheme: PIN_SCHEME_ARGON2,
    };
    process.env[PIN_PEPPER_ENV] = 'q'.repeat(64);
    await expect(new PinVerifierHasher().matches(row, A)).resolves.toBe(false);
  });

  it.each([
    ['raw', { verifier: A, verifierScheme: PIN_SCHEME_RAW }],
    ['hashed', null],
  ])('compares a %s row with timingSafeEqual', async (_, row) => {
    const hasher = new PinVerifierHasher();
    const stored = row ?? { verifier: await hasher.hash(A), verifierScheme: PIN_SCHEME_ARGON2 };
    const compare = jest.spyOn(jest.requireActual<typeof nodeCrypto>('crypto'), 'timingSafeEqual');

    await hasher.matches(stored, B);

    expect(compare).toHaveBeenCalledTimes(1);
    expect(compare.mock.calls[0][0]).toHaveLength(32);
  });

  it.each([
    ['an unknown scheme', { verifier: A, verifierScheme: 'argon2id-v9' }],
    [
      'a raw verifier under the hashed label (an old build wrote it)',
      { verifier: A, verifierScheme: PIN_SCHEME_ARGON2 },
    ],
  ])('answers %s with a 500, never a mismatch', async (_, row) => {
    await expect(new PinVerifierHasher().matches(row, A)).rejects.toThrow(
      InternalServerErrorException
    );
    expect(accused).toHaveBeenCalledWith(expect.stringContaining('unreadable'));
  });
});
