import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import axios from 'axios';
import { InternalLydiaCashiersController } from './internal-lydia-cashiers.controller';
import {
  LYDIA_CASHIER_CLAIM_TOKEN_REQUIRED,
  LYDIA_CASHIER_REMOVAL_CLAIM_LOST,
} from './lydia-cashier-ops';

jest.mock('axios');
jest.mock('../internal/internal-secret.util', () => ({ assertInternalSecret: jest.fn() }));
jest.mock('./social-internal-client', () => ({ internalSocialRequestConfig: () => ({}) }));

const mockedAxios = axios as jest.Mocked<typeof axios>;
/** How many calls reached social-service (read through a function: no unbound method reference). */
const postCalls = () => mockedAxios.post.mock.calls.length;
const ASSO = '11111111-1111-4111-8111-111111111111';
const TOKEN = '22222222-2222-4222-8222-222222222222';
const body = (extra: Record<string, unknown> = {}) => ({
  associationId: ASSO,
  vendorToken: 'vendor-1',
  contextPhone: '+33600000001',
  cashierPhone: '+33600000002',
  reason: 'departure',
  ...extra,
});

describe('InternalLydiaCashiersController - the claim fence before a removal (backlog item 8)', () => {
  /** A payment service whose removal runs the fence the way the provider does, then answers. */
  const make = () => {
    const removeLydiaCashier = jest.fn(
      async (
        _asso: string,
        _vendor: string,
        _ctx: string,
        _phone: string,
        beforeRemoval?: () => Promise<void>
      ) => {
        if (beforeRemoval) await beforeRemoval();
        return { verified: true, held: 0 };
      }
    );
    return {
      removeLydiaCashier,
      controller: new InternalLydiaCashiersController({ removeLydiaCashier } as never),
    };
  };

  afterEach(() => jest.resetAllMocks());

  it('asks social-service whether the claim is still held, and goes on while it is', async () => {
    mockedAxios.post.mockResolvedValue({ data: { held: true } });
    const { controller, removeLydiaCashier } = make();
    await expect(controller.revokeForErasure('s', body({ claimToken: TOKEN }))).resolves.toEqual({
      verified: true,
      held: 0,
    });
    expect(String(mockedAxios.post.mock.calls[0][0])).toContain('lydia-cashier-claim-check');
    expect(mockedAxios.post.mock.calls[0][1]).toEqual({ claimToken: TOKEN });
    expect(removeLydiaCashier).toHaveBeenCalled();
  });

  it('a claim released meanwhile: the typed 409 and the removal is never sent', async () => {
    mockedAxios.post.mockResolvedValue({ data: { held: false } });
    const { controller } = make();
    await expect(
      controller.revokeForErasure('s', body({ claimToken: TOKEN }))
    ).rejects.toMatchObject({
      status: 409,
      response: { code: LYDIA_CASHIER_REMOVAL_CLAIM_LOST },
    });
    await expect(
      controller.revokeForErasure('s', body({ claimToken: TOKEN }))
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('social-service unreachable: fail closed, nothing sent', async () => {
    mockedAxios.post.mockRejectedValue(new Error('ECONNREFUSED'));
    const { controller } = make();
    await expect(
      controller.revokeForErasure('s', body({ claimToken: TOKEN }))
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('a malformed or missing token is a typed 400, and nothing reaches Lydia or social', async () => {
    const { controller, removeLydiaCashier } = make();
    for (const claimToken of ['nope', undefined, '']) {
      await expect(
        controller.revokeForErasure('s', body(claimToken === undefined ? {} : { claimToken }))
      ).rejects.toMatchObject({
        response: { code: LYDIA_CASHIER_CLAIM_TOKEN_REQUIRED },
      });
    }
    await expect(controller.revokeForErasure('s', body())).rejects.toBeInstanceOf(
      BadRequestException
    );
    expect(postCalls()).toBe(0);
    expect(removeLydiaCashier).not.toHaveBeenCalled();
  });
});
