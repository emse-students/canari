import 'reflect-metadata';
import { ForbiddenException, Logger } from '@nestjs/common';
import type { ArgumentMetadata } from '@nestjs/common';
import { BioErasureController } from './bio-erasure.controller';
import { BioErasureService, internalMayModerateUserUrl } from './bio-erasure.service';
import {
  BIO_ERASURE_CODES,
  BioErasureOutOfScopeError,
  BioErasureScopeUnavailableError,
  BioErasureTakesNoTextError,
} from './bio-erasure.errors';
import { EraseBioDto, eraseBioPipe } from './dto/erase-bio.dto';
import type { UsersService } from './users.service';
import { UserRowGoneError } from './user-write';

jest.mock('axios');

/**
 * A moderator erases a bio (owner, 2026-11-15, decision 16). The platform admin is global; a BDE
 * moderator is judged by social-service over the internal channel; the route takes no text.
 */
describe('a moderator erases a bio', () => {
  const axios = jest.requireMock('axios') as {
    post: jest.Mock;
    isAxiosError: jest.Mock;
  };
  const env = { ...process.env };
  const eraseBio = jest.fn();
  const service = () => new BioErasureService({ eraseBio } as unknown as UsersService);

  /** An axios error as the library shapes one. */
  const axiosError = (status: number | undefined, data?: unknown, code?: string) =>
    Object.assign(new Error('boom'), { response: status ? { status, data } : undefined, code });

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'shared-secret';
    eraseBio.mockReset().mockResolvedValue(undefined);
    axios.post = jest.fn();
    axios.isAxiosError = jest.fn(() => true);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('lets the platform admin erase, without asking social-service', async () => {
    await service().erase({ actorId: 'admin', isGlobalAdmin: true, targetId: 'u1' });
    expect(eraseBio).toHaveBeenCalledWith('u1');
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('asks social-service with the internal secret and erases when it answers 200', async () => {
    axios.post.mockResolvedValue({ status: 200, data: { allowed: true } });
    await service().erase({ actorId: 'bde', isGlobalAdmin: false, targetId: 'u1' });
    const [url, body, config] = axios.post.mock.calls[0] as [
      string,
      unknown,
      { headers: Record<string, string> },
    ];
    expect(url).toBe(internalMayModerateUserUrl('u1'));
    expect(url).toContain('/api/internal/moderation/users/u1/may-moderate');
    expect(body).toEqual({ moderatorId: 'bde' });
    expect(config.headers['X-Internal-Secret']).toBe('shared-secret');
    expect(eraseBio).toHaveBeenCalledWith('u1');
  });

  it.each(['MODERATION_OUT_OF_SCOPE', 'MODERATION_OUTSIDE_OWN_INSTITUTION', 'MODERATOR_REQUIRED'])(
    'forwards social-service typed refusal %s as a 403 and erases nothing',
    async (code) => {
      axios.post.mockRejectedValue(axiosError(403, { code, message: 'no' }));
      const refusal = await service()
        .erase({ actorId: 'bde', isGlobalAdmin: false, targetId: 'u1' })
        .catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(BioErasureOutOfScopeError);
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code });
      expect(eraseBio).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['social-service unreachable', axiosError(undefined, undefined, 'ECONNREFUSED')],
    ['social-service failing', axiosError(500)],
    ['the internal secret refused (401)', axiosError(401)],
  ])('a failure to ASK (%s) is a typed 503, never a yes', async (_name, error) => {
    axios.post.mockRejectedValue(error);
    const refusal = await service()
      .erase({ actorId: 'bde', isGlobalAdmin: false, targetId: 'u1' })
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(BioErasureScopeUnavailableError);
    expect((refusal as BioErasureScopeUnavailableError).getStatus()).toBe(503);
    expect((refusal as BioErasureScopeUnavailableError).getResponse()).toMatchObject({
      code: BIO_ERASURE_CODES.scopeUnavailable,
    });
    expect(eraseBio).not.toHaveBeenCalled();
  });

  it('a person that is gone stays the 404 of the write', async () => {
    eraseBio.mockRejectedValue(new UserRowGoneError('u1'));
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(
      service().erase({ actorId: 'admin', isGlobalAdmin: true, targetId: 'u1' })
    ).rejects.toMatchObject({ status: 404 });
  });

  describe('the route', () => {
    const meta: ArgumentMetadata = { type: 'body', metatype: EraseBioDto };

    it('reads the caller from the gateway headers and the flag as the string "true"', async () => {
      const erase = jest.fn().mockResolvedValue(undefined);
      const controller = new BioErasureController({ erase } as unknown as BioErasureService);
      await controller.erase('u1', 'bde', undefined, { reason: 'insult' });
      await controller.erase('u2', 'admin', 'true', {});
      expect(erase).toHaveBeenNthCalledWith(1, {
        actorId: 'bde',
        isGlobalAdmin: false,
        targetId: 'u1',
        reason: 'insult',
      });
      expect(erase).toHaveBeenNthCalledWith(2, {
        actorId: 'admin',
        isGlobalAdmin: true,
        targetId: 'u2',
        reason: undefined,
      });
    });

    it('accepts no body at all, and a reason', async () => {
      await expect(eraseBioPipe.transform(undefined, meta)).resolves.toEqual({});
      await expect(eraseBioPipe.transform({ reason: 'insult' }, meta)).resolves.toMatchObject({
        reason: 'insult',
      });
    });

    it.each([{ bio: 'a better one' }, { reason: 'x', bio: '' }, { text: 'hello' }])(
      'refuses any text, %j, with the typed 400 - a rewrite is never possible',
      async (body) => {
        const refusal = await eraseBioPipe.transform(body, meta).catch((e: unknown) => e);
        expect(refusal).toBeInstanceOf(BioErasureTakesNoTextError);
        expect((refusal as BioErasureTakesNoTextError).getResponse()).toMatchObject({
          code: BIO_ERASURE_CODES.takesNoText,
        });
      }
    );

    it('refuses a reason that is not a string or is too long as an ordinary 400', async () => {
      await expect(eraseBioPipe.transform({ reason: 3 }, meta)).rejects.toMatchObject({
        status: 400,
      });
      await expect(eraseBioPipe.transform({ reason: 'x'.repeat(501) }, meta)).rejects.toMatchObject(
        { status: 400 }
      );
    });

    it('is behind the gateway guard', () => {
      const guards = Reflect.getMetadata(
        '__guards__',
        Object.getOwnPropertyDescriptor(BioErasureController.prototype, 'erase')!.value
      ) as {
        name: string;
      }[];
      expect(guards.map((g) => g.name)).toEqual(['NginxAuthGuard']);
    });
  });
});
