import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ForbiddenException, Logger, ValidationPipe } from '@nestjs/common';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'node:net';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import type { ArgumentMetadata } from '@nestjs/common';
import type { BioErasureNoticeService } from './bio-erasure-notice.service';
import { BioErasureController } from './bio-erasure.controller';
import { BioErasureService, internalMayModerateUserUrl } from './bio-erasure.service';
import {
  BIO_ERASURE_CODES,
  BIO_SCOPE_REFUSAL_CODES,
  BioErasureOutOfScopeError,
  BioErasureScopeUnavailableError,
  BioErasureTakesNoTextError,
} from './bio-erasure.errors';
import { EraseBioDto, eraseBioPipe } from './dto/erase-bio.dto';
import type { UsersService } from './users.service';
import { UserRowGoneError } from './user-write';

jest.mock('axios');

/**
 * A moderator erases a bio (owner, 2026-11-15, decision 16), RECORDED AND RECOVERABLE (lead,
 * 2026-11-30). The platform admin is global; a BDE moderator is judged by social-service over the
 * internal channel and permitted ONLY by a `200 { allowed: true }`; the route takes a required reason
 * and no text.
 */
describe('a moderator erases a bio', () => {
  const axios = jest.requireMock('axios') as {
    post: jest.Mock;
    isAxiosError: jest.Mock;
  };
  const env = { ...process.env };
  const eraseBio = jest.fn();
  const tellPending = jest.fn();
  const service = () =>
    new BioErasureService(
      { eraseBio } as unknown as UsersService,
      {
        tellPending,
      } as unknown as BioErasureNoticeService
    );
  const asBde = {
    actorId: 'bde-actor-id',
    isGlobalAdmin: false,
    targetId: 'u1',
    reason: 'insult',
    reasonShown: true,
  };
  let errorLog: jest.SpyInstance;
  let infoLog: jest.SpyInstance;

  /** An axios error as the library shapes one. */
  const axiosError = (status: number | undefined, data?: unknown, code?: string) =>
    Object.assign(new Error('boom'), { response: status ? { status, data } : undefined, code });

  beforeEach(() => {
    process.env.INTERNAL_SECRET = 'shared-secret';
    eraseBio.mockReset().mockResolvedValue(true);
    tellPending.mockReset().mockResolvedValue(1);
    axios.post = jest.fn();
    axios.isAxiosError = jest.fn(() => true);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    infoLog = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('lets the platform admin erase, without asking social-service, recorded as platform-admin', async () => {
    await service().erase({ ...asBde, actorId: 'admin-id', isGlobalAdmin: true });
    expect(eraseBio).toHaveBeenCalledWith('u1', {
      actorId: 'admin-id',
      actorRole: 'platform-admin',
      reason: 'insult',
      place: { kind: 'platform', name: null },
      reasonShown: true,
    });
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('asks for the notice of the erased bio once, after the erasure, and none when nothing was erased', async () => {
    await service().erase({ ...asBde, actorId: 'admin-id', isGlobalAdmin: true });
    expect(tellPending).toHaveBeenCalledTimes(1);
    expect(tellPending).toHaveBeenCalledWith('u1');
    tellPending.mockClear();
    eraseBio.mockResolvedValue(false);
    await service().erase({ ...asBde, actorId: 'admin-id', isGlobalAdmin: true });
    expect(tellPending).not.toHaveBeenCalled();
  });

  it('asks social-service with the internal secret and erases ONLY on 200 { allowed: true }', async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: { allowed: true, place: { kind: 'bde', name: 'BDE SE' } },
    });
    await service().erase(asBde);
    const [url, body, config] = axios.post.mock.calls[0] as [
      string,
      unknown,
      { headers: Record<string, string> },
    ];
    expect(url).toBe(internalMayModerateUserUrl('u1'));
    expect(url).toContain('/api/internal/moderation/users/u1/may-moderate');
    expect(body).toEqual({ moderatorId: 'bde-actor-id' });
    expect(config.headers['X-Internal-Secret']).toBe('shared-secret');
    expect(eraseBio).toHaveBeenCalledWith('u1', {
      actorId: 'bde-actor-id',
      actorRole: 'bde-moderator',
      reason: 'insult',
      reasonShown: true,
      // The place captured WITH the verdict, kept with the act.
      place: { kind: 'bde', name: 'BDE SE' },
    });
  });

  it('a verdict with no readable place still permits, recording none, at warn', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    axios.post.mockResolvedValue({ status: 200, data: { allowed: true } });
    await service().erase(asBde);
    expect(eraseBio).toHaveBeenCalledWith('u1', expect.objectContaining({ place: null }));
    expect(warn).toHaveBeenCalled();
  });

  it.each([
    ['a 204 with no body', { status: 204, data: '' }],
    ['a 200 with an empty object', { status: 200, data: {} }],
    ['a 200 with allowed false', { status: 200, data: { allowed: false } }],
    ['a 200 with allowed as a string', { status: 200, data: { allowed: 'true' } }],
    ['a 202 allowed', { status: 202, data: { allowed: true } }],
  ])('%s is NOT a permission: a typed 503, erases nothing, accuses at ERROR', async (_n, res) => {
    axios.post.mockResolvedValue(res);
    const refusal = await service()
      .erase(asBde)
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(BioErasureScopeUnavailableError);
    expect(eraseBio).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalled();
  });

  it.each(BIO_SCOPE_REFUSAL_CODES)(
    'forwards social-service typed refusal %s as a 403 and erases nothing',
    async (code) => {
      axios.post.mockRejectedValue(axiosError(403, { code, message: 'no' }));
      const refusal = await service()
        .erase(asBde)
        .catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(BioErasureOutOfScopeError);
      expect(refusal).toBeInstanceOf(ForbiddenException);
      expect((refusal as ForbiddenException).getResponse()).toMatchObject({ code });
      expect(eraseBio).not.toHaveBeenCalled();
    }
  );

  it.each([
    ['no body (a WAF page)', undefined],
    ['a body with no code (a bad internal secret)', { message: 'Forbidden' }],
    ['an unknown code', { code: 'SOMETHING_ELSE' }],
  ])('a 403 with %s is no verdict: a 503 and an ERROR, never forwarded', async (_n, data) => {
    axios.post.mockRejectedValue(axiosError(403, data));
    const refusal = await service()
      .erase(asBde)
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(BioErasureScopeUnavailableError);
    expect(errorLog).toHaveBeenCalled();
    expect(eraseBio).not.toHaveBeenCalled();
  });

  it.each([
    ['social-service unreachable', axiosError(undefined, undefined, 'ECONNREFUSED')],
    ['social-service failing (500)', axiosError(500)],
    ['the route unauthenticated (401)', axiosError(401)],
  ])('a failure to ASK (%s) is a typed 503, never a yes', async (_name, error) => {
    axios.post.mockRejectedValue(error);
    const refusal = await service()
      .erase(asBde)
      .catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(BioErasureScopeUnavailableError);
    expect((refusal as BioErasureScopeUnavailableError).getStatus()).toBe(503);
    expect((refusal as BioErasureScopeUnavailableError).getResponse()).toMatchObject({
      code: BIO_ERASURE_CODES.scopeUnavailable,
    });
    expect(eraseBio).not.toHaveBeenCalled();
  });

  it('canonicalises both ids like social-service: an uppercase id is the same person, not a 404', async () => {
    await service().erase({ ...asBde, actorId: ' Admin-ID ', targetId: 'U1', isGlobalAdmin: true });
    expect(eraseBio).toHaveBeenCalledWith('u1', expect.objectContaining({ actorId: 'admin-id' }));
  });

  it('logs full ids and the role, never the bio text or the reason', async () => {
    await service().erase({ ...asBde, isGlobalAdmin: true, reason: 'a secret reason' });
    const line = (infoLog.mock.calls[0] as [string])[0];
    expect(line).toContain('actor=bde-actor-id');
    expect(line).toContain('role=platform-admin');
    expect(line).toContain('target=u1');
    expect(line).not.toContain('a secret reason');
  });

  it('a person that is gone stays the 404 of the write', async () => {
    eraseBio.mockRejectedValue(new UserRowGoneError('u1'));
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await expect(service().erase({ ...asBde, isGlobalAdmin: true })).rejects.toMatchObject({
      status: 404,
    });
  });

  it('knows only moderation codes social-service declares', () => {
    const source = readFileSync(
      join(__dirname, '../../../social-service/src/spaces/bde-moderation.ts'),
      'utf8'
    );
    for (const code of BIO_SCOPE_REFUSAL_CODES) {
      expect(source).toContain(`'${code}'`);
    }
  });

  describe('the route', () => {
    const meta: ArgumentMetadata = { type: 'body', metatype: EraseBioDto };

    it('reads the caller from the gateway headers and the flag as the string "true"', async () => {
      const erase = jest.fn().mockResolvedValue(undefined);
      const controller = new BioErasureController({ erase } as unknown as BioErasureService);
      await controller.erase('u1', 'bde', undefined, { reason: 'insult' });
      await controller.erase('u2', 'admin', 'true', { reason: 'spam', reasonShown: true });
      expect(erase).toHaveBeenNthCalledWith(1, {
        actorId: 'bde',
        isGlobalAdmin: false,
        targetId: 'u1',
        reason: 'insult',
        reasonShown: false,
      });
      expect(erase).toHaveBeenNthCalledWith(2, {
        actorId: 'admin',
        isGlobalAdmin: true,
        targetId: 'u2',
        reason: 'spam',
        reasonShown: true,
      });
    });

    it('accepts reasonShown only as a boolean, and still refuses any other field', async () => {
      await expect(
        eraseBioPipe.transform({ reason: 'x', reasonShown: true }, meta)
      ).resolves.toMatchObject({ reasonShown: true });
      await expect(
        eraseBioPipe.transform({ reason: 'x', reasonShown: 'yes' }, meta)
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        eraseBioPipe.transform({ reason: 'x', reasonShown: true, bio: 'b' }, meta)
      ).rejects.toBeInstanceOf(BioErasureTakesNoTextError);
    });

    it('requires a reason: none, an empty or a blank one is a 400', async () => {
      for (const body of [undefined, {}, { reason: '' }, { reason: '   ' }]) {
        await expect(eraseBioPipe.transform(body, meta)).rejects.toMatchObject({ status: 400 });
      }
    });

    it('trims the reason it accepts', async () => {
      await expect(eraseBioPipe.transform({ reason: '  insult ' }, meta)).resolves.toMatchObject({
        reason: 'insult',
      });
    });

    it.each([
      { reason: 'x', bio: 'a better one' },
      { reason: 'x', text: 'hello' },
    ])('refuses any text, %j, with the typed 400 - a rewrite is never possible', async (body) => {
      const refusal = await eraseBioPipe.transform(body, meta).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(BioErasureTakesNoTextError);
      expect((refusal as BioErasureTakesNoTextError).getResponse()).toMatchObject({
        code: BIO_ERASURE_CODES.takesNoText,
      });
    });

    it('refuses a reason that is not a string or is too long as an ordinary 400', async () => {
      await expect(eraseBioPipe.transform({ reason: 3 }, meta)).rejects.toMatchObject({
        status: 400,
      });
      await expect(eraseBioPipe.transform({ reason: 'x'.repeat(501) }, meta)).rejects.toMatchObject(
        { status: 400 }
      );
    });

    describe('through the real bootstrap (the global pipe included)', () => {
      let app: INestApplication;
      const erase = jest.fn();

      beforeAll(async () => {
        const moduleRef = await Test.createTestingModule({
          controllers: [BioErasureController],
          providers: [{ provide: BioErasureService, useValue: { erase } }],
        })
          .overrideGuard(NginxAuthGuard)
          .useValue({ canActivate: () => true })
          .compile();
        app = moduleRef.createNestApplication();
        // The SAME global pipe main.ts installs: it runs BEFORE the route's own pipe.
        app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
        await app.listen(0);
      });
      afterAll(async () => {
        await app.close();
      });
      beforeEach(() => erase.mockReset().mockResolvedValue(undefined));

      const post = async (body: unknown) => {
        const { port } = app.getHttpServer().address() as AddressInfo;
        const res = await fetch(`http://127.0.0.1:${port}/users/u1/bio/erase`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-user-id': 'admin' },
          body: JSON.stringify(body),
        });
        return { status: res.status, json: res.status === 204 ? null : await res.json() };
      };

      it.each([
        { reason: 'x', bio: 'nouveau' },
        { reason: 'x', foo: 1 },
      ])('refuses %j with the typed 400 and erases nothing', async (body) => {
        const res = await post(body);
        expect(res.status).toBe(400);
        expect(res.json).toMatchObject({ code: BIO_ERASURE_CODES.takesNoText });
        expect(erase).not.toHaveBeenCalled();
      });

      it('erases on a reason alone, and a body with no reason is the ordinary 400', async () => {
        expect((await post({ reason: ' insult ' })).status).toBe(204);
        expect(erase).toHaveBeenCalledWith(expect.objectContaining({ reason: 'insult' }));
        const none = await post({});
        expect(none.status).toBe(400);
        expect(none.json.code).toBeUndefined();
      });
    });

    it('is behind the gateway guard', () => {
      const guards = Reflect.getMetadata(
        '__guards__',
        Object.getOwnPropertyDescriptor(BioErasureController.prototype, 'erase')!.value
      ) as { name: string }[];
      expect(guards.map((g) => g.name)).toEqual(['NginxAuthGuard']);
    });
  });
});
