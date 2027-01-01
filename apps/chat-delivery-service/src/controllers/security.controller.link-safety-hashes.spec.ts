/// <reference types="jest" />

/**
 * The partial-hash link check: the route takes prefixes, relays them to Google, and answers full
 * hashes. It never receives an address, so nothing here builds one.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ThrottlerGuard } from '@nestjs/throttler';
import { BadRequestException } from '@nestjs/common';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { ClientIpThrottlerGuard } from '../guards/client-ip-throttler.guard';
import { PinVerifier } from '../entities/pin-verifier.entity';
import { RevokedDevice } from '../entities/revoked-device.entity';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { MessagingService } from '../services/messaging.service';
import { PinVerifierHasher } from '../utils/pin-verifier-hash';

jest.mock('../utils/safe-browsing', () => ({
  ...jest.requireActual('../utils/safe-browsing'),
  lookupFullHashes: jest.fn(),
}));

import { SecurityController } from './security.controller';
import { lookupFullHashes } from '../utils/safe-browsing';

const lookup = lookupFullHashes as jest.MockedFunction<typeof lookupFullHashes>;
const makeRes = () => {
  const headers: Record<string, string> = {};
  return { headers, setHeader: (k: string, v: string) => void (headers[k] = v) };
};
const hash = (prefix: string) => prefix + 'cd'.repeat(28);

describe('SecurityController - getLinkSafetyHashes', () => {
  let controller: SecurityController;

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [SecurityController],
      providers: [
        { provide: getRepositoryToken(PinVerifier), useValue: {} },
        { provide: getRepositoryToken(RevokedDevice), useValue: {} },
        { provide: MessagingService, useValue: {} },
        { provide: PinVerifierHasher, useValue: {} },
      ],
    })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(ClientIpThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(HeaderAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    controller = module.get<SecurityController>(SecurityController);
  });

  it.each([
    ['no prefixes', {}],
    ['an empty list', { prefixes: [] }],
    ['a non-list', { prefixes: 'abababab' }],
    ['a long prefix', { prefixes: ['abababababab'] }],
    ['an uppercase prefix', { prefixes: ['ABABABAB'] }],
    ['a URL', { prefixes: ['https://evil.example/'] }],
    [
      'more than 30 prefixes',
      { prefixes: Array.from({ length: 31 }, (_, i) => `0000000${i % 10}`) },
    ],
  ])('refuses %s with a 400 and asks Google nothing', async (_name, body) => {
    await expect(
      controller.getLinkSafetyHashes(body as never, makeRes() as never)
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('relays the prefixes and answers the full hashes', async () => {
    lookup.mockResolvedValue({ hashes: [hash('11111111')], cacheTtlMs: 60_000, kind: 'answered' });
    const res = makeRes();
    const out = await controller.getLinkSafetyHashes(
      { prefixes: ['11111111', '22222222'] },
      res as never
    );
    expect(lookup).toHaveBeenCalledWith(['11111111', '22222222']);
    expect(out).toEqual({ hashes: [hash('11111111')], answered: true });
    expect(res.headers['Cache-Control']).toBe('no-store');
  });

  it('answers a repeated prefix from the cache, and asks only for the new one', async () => {
    lookup.mockResolvedValueOnce({
      hashes: [hash('33333333')],
      cacheTtlMs: 60_000,
      kind: 'answered',
    });
    await controller.getLinkSafetyHashes({ prefixes: ['33333333'] }, makeRes() as never);
    lookup.mockResolvedValueOnce({ hashes: [], cacheTtlMs: 60_000, kind: 'answered' });
    const out = await controller.getLinkSafetyHashes(
      { prefixes: ['33333333', '44444444'] },
      makeRes() as never
    );
    expect(lookup).toHaveBeenNthCalledWith(2, ['44444444']);
    expect(out).toEqual({ hashes: [hash('33333333')], answered: true });
  });

  it('does NOT cache a failed lookup as "clean": the next ask goes to Google again', async () => {
    lookup.mockResolvedValue({ hashes: [], cacheTtlMs: 300_000, kind: 'unavailable' });
    await controller.getLinkSafetyHashes({ prefixes: ['66666666'] }, makeRes() as never);
    lookup.mockResolvedValue({ hashes: [hash('66666666')], cacheTtlMs: 60_000, kind: 'answered' });
    const out = await controller.getLinkSafetyHashes(
      { prefixes: ['66666666'] },
      makeRes() as never
    );
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(out).toEqual({ hashes: [hash('66666666')], answered: true });
  });

  it('says answered:false, not an empty "clean" list, when Google is unavailable', async () => {
    lookup.mockResolvedValue({ hashes: [], cacheTtlMs: 300_000, kind: 'unavailable' });
    const out = await controller.getLinkSafetyHashes(
      { prefixes: ['55555555'] },
      makeRes() as never
    );
    expect(out).toEqual({ hashes: [], answered: false });
  });

  it.each(['refused', 'unconfigured'] as const)(
    'says answered:false when Google is %s',
    async (kind) => {
      lookup.mockResolvedValue({ hashes: [], cacheTtlMs: 300_000, kind });
      const out = await controller.getLinkSafetyHashes(
        { prefixes: ['5a5a5a5a'] },
        makeRes() as never
      );
      expect(out.answered).toBe(false);
    }
  );

  it('mixed case: the cached part is returned and the unanswered rest makes answered:false', async () => {
    lookup.mockResolvedValueOnce({
      hashes: [hash('77777777')],
      cacheTtlMs: 60_000,
      kind: 'answered',
    });
    await controller.getLinkSafetyHashes({ prefixes: ['77777777'] }, makeRes() as never);
    lookup.mockResolvedValueOnce({ hashes: [], cacheTtlMs: 300_000, kind: 'unavailable' });
    const out = await controller.getLinkSafetyHashes(
      { prefixes: ['77777777', '88888888'] },
      makeRes() as never
    );
    expect(out).toEqual({ hashes: [hash('77777777')], answered: false });
  });

  it('sets Cache-Control: no-store when everything came from the cache too', async () => {
    lookup.mockResolvedValueOnce({ hashes: [], cacheTtlMs: 60_000, kind: 'answered' });
    await controller.getLinkSafetyHashes({ prefixes: ['99999999'] }, makeRes() as never);
    const res = makeRes();
    const out = await controller.getLinkSafetyHashes({ prefixes: ['99999999'] }, res as never);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(out.answered).toBe(true);
    expect(res.headers['Cache-Control']).toBe('no-store');
  });
});
