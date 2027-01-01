/// <reference types="jest" />

import { ForbiddenException, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import * as jwt from 'jsonwebtoken';
import { AuthController } from './auth.controller';
import type { AuthSessionsService } from './auth-sessions.service';

/**
 * THE SUSPENSION AT EVERY DOOR OF `AuthController` (docs/wiki/services/account-suspension.md): verify,
 * the socket upgrade, the refresh, the sign-in, the restore and the session routes all read the one
 * `suspensionOf` and refuse a suspended account with the 403 `ACCOUNT_SUSPENDED` - and, for the three
 * that would otherwise touch a session, BEFORE they touch it.
 */
const JWT_SECRET = 'test-secret-not-the-production-one';
const SID = '0a0a0a0a-0000-4000-8000-0000000000a1';
const SUSPENDED_AT = new Date('2026-12-20T10:00:00.000Z');

function makeRes() {
  const headers: Record<string, string> = {};
  const cleared: string[] = [];
  let statusCode = 0;
  let body: unknown;
  const res = {
    set: (name: string, value: string) => {
      headers[name] = value;
      return res;
    },
    status: (code: number) => {
      statusCode = code;
      return res;
    },
    send: () => res,
    json: (b: unknown) => {
      body = b;
      return res;
    },
    cookie: () => res,
    clearCookie: (name: string) => {
      cleared.push(name);
      return res;
    },
  };
  return {
    res: res as unknown as Response,
    headers,
    cleared,
    status: () => statusCode,
    body: () => body,
  };
}

function makeReq(opts: {
  bearer?: string;
  cookies?: Record<string, string>;
  originalUri?: string;
}): Request {
  const headers: Record<string, string> = { 'user-agent': 'jest' };
  if (opts.bearer) headers['authorization'] = `Bearer ${opts.bearer}`;
  if (opts.originalUri) headers['x-original-uri'] = opts.originalUri;
  return {
    cookies: opts.cookies ?? {},
    headers,
    get: (name: string) => headers[name.toLowerCase()],
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as Request;
}

const access = (sub = 'user-1'): string =>
  jwt.sign({ sub, admin: false, type: 'access', sid: SID }, JWT_SECRET, { expiresIn: '1h' });

describe('AuthController: a suspended account is refused at every door', () => {
  let sessions: { isLive: jest.Mock; create: jest.Mock; rotate: jest.Mock };
  let suspensionOf: jest.Mock;
  let controller: AuthController;

  beforeEach(() => {
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.NODE_ENV = 'test';
    process.env.ALLOW_INSECURE_COOKIES = 'false';
    sessions = {
      isLive: jest.fn().mockResolvedValue(true),
      create: jest.fn().mockResolvedValue({
        sessionId: 'sid-new',
        tokenId: 'jti-new',
        expiresAt: new Date(Date.now() + 1000),
      }),
      rotate: jest.fn(),
    };
    suspensionOf = jest
      .fn()
      .mockResolvedValue({ suspendedAt: SUSPENDED_AT, reason: 'Harcelement' });
    controller = new AuthController(
      { findOne: jest.fn().mockResolvedValue({ id: 'user-1', admin: false }) } as never,
      {
        getConfig: jest.fn().mockResolvedValue({}),
        isAccessBlockedByMaintenance: jest.fn().mockReturnValue(false),
      } as never,
      sessions as unknown as AuthSessionsService,
      { enabled: false } as never,
      { erasureState: jest.fn().mockResolvedValue('none') } as never,
      {} as never,
      {} as never,
      { suspensionOf } as never
    );
  });

  afterEach(() => {
    delete process.env.JWT_SECRET;
    delete process.env.ALLOW_INSECURE_COOKIES;
  });

  describe('verify (nginx auth_request)', () => {
    it('answers 403 ACCOUNT_SUSPENDED before it reads the session', async () => {
      const out = makeRes();

      await controller.verify(makeReq({ bearer: access() }), out.res);

      expect(out.status()).toBe(403);
      expect(out.body()).toEqual({ statusCode: 403, code: 'ACCOUNT_SUSPENDED' });
      expect(out.headers['X-Account-Suspended']).toBe('true');
      // The suspension ends the sessions: asking about one first would answer anonymous (a 401 that
      // logs the client out) instead of the 403 that keeps its identity.
      expect(sessions.isLive).not.toHaveBeenCalled();
      expect(out.headers['X-Logged-In']).toBe('false');
    });

    it('lets a live account through as before', async () => {
      suspensionOf.mockResolvedValue(null);
      const out = makeRes();

      await controller.verify(makeReq({ bearer: access() }), out.res);

      expect(out.status()).toBe(200);
      expect(out.headers['X-Logged-In']).toBe('true');
    });

    it('does not read the suspension of a token that is not an access token', async () => {
      const refresh = jwt.sign({ sub: 'user-1', type: 'refresh', sid: SID, jti: 'j' }, JWT_SECRET);

      await controller.verify(makeReq({ bearer: refresh }), makeRes().res);

      expect(suspensionOf).not.toHaveBeenCalled();
    });

    it('does not turn a database failure into an answer', async () => {
      suspensionOf.mockRejectedValue(new Error('connection reset'));

      await expect(controller.verify(makeReq({ bearer: access() }), makeRes().res)).rejects.toThrow(
        'connection reset'
      );
    });
  });

  describe('verify of a socket upgrade (no Authorization header)', () => {
    it('refuses a suspended account whose token rides in the ws cookie', async () => {
      const out = makeRes();

      await controller.verify(
        makeReq({ cookies: { canari_ws_token: access() }, originalUri: '/api/ws?device_id=d' }),
        out.res
      );

      expect(out.status()).toBe(403);
      expect(out.body()).toEqual({ statusCode: 403, code: 'ACCOUNT_SUSPENDED' });
    });

    it('refuses a suspended account whose token rides in the query of a native socket', async () => {
      const out = makeRes();

      await controller.verify(
        makeReq({ originalUri: `/api/call/ws?ticket=${access()}&x=1` }),
        out.res
      );

      expect(out.status()).toBe(403);
    });

    it('refuses a suspended account whose single-use ticket rides in the query', async () => {
      const ticket = jwt.sign(
        { sub: 'user-1', type: 'ws_ticket', jti: 'j', dev: 'd', sock: 'ws' },
        JWT_SECRET,
        { expiresIn: 30 }
      );
      const out = makeRes();

      await controller.verify(
        makeReq({ originalUri: `/api/ws?ticket=${ticket}&device_id=d` }),
        out.res
      );

      expect(out.status()).toBe(403);
      expect(out.body()).toEqual({ statusCode: 403, code: 'ACCOUNT_SUSPENDED' });
    });

    it('stays anonymous for a live account, and for a token that does not verify', async () => {
      suspensionOf.mockResolvedValue(null);
      const live = makeRes();
      await controller.verify(
        makeReq({ cookies: { canari_ws_token: access() }, originalUri: '/api/ws' }),
        live.res
      );
      expect(live.status()).toBe(200);
      expect(live.headers['X-Logged-In']).toBe('false');

      suspensionOf.mockClear();
      const garbage = makeRes();
      await controller.verify(
        makeReq({ cookies: { canari_ws_token: 'not.a.jwt' }, originalUri: '/api/ws' }),
        garbage.res
      );
      expect(garbage.status()).toBe(200);
      expect(suspensionOf).not.toHaveBeenCalled();
    });

    // nginx matches its locations on the NORMALISED URI while X-Original-URI is the raw one, so the
    // path proves nothing: every one of these reaches `location /api/call` or `/api/ws`.
    it.each([
      '/api//call?ticket=',
      '/api/%63all?ticket=',
      '/api/./call?ticket=',
      '/api/x/../ws?ticket=',
      '/api/mail//relay?ticket=',
    ])('refuses a suspended token on a non-canonical path: %s', async (prefix) => {
      const out = makeRes();

      await controller.verify(makeReq({ originalUri: `${prefix}${access()}` }), out.res);

      expect(out.status()).toBe(403);
      expect(out.body()).toEqual({ statusCode: 403, code: 'ACCOUNT_SUSPENDED' });
    });

    it('refuses on an ordinary API path too: the path is never what decides', async () => {
      const out = makeRes();

      await controller.verify(
        makeReq({ cookies: { canari_ws_token: access() }, originalUri: '/api/users/me' }),
        out.res
      );

      expect(out.status()).toBe(403);
    });

    it('tries the query when the cookie is a live account of another, so neither hides the other', async () => {
      suspensionOf.mockImplementation(async (id: string) =>
        id === 'user-2' ? { suspendedAt: new Date('2026-12-20T10:00:00Z'), reason: 'r' } : null
      );
      const out = makeRes();

      await controller.verify(
        makeReq({
          cookies: { canari_ws_token: access('user-1') },
          originalUri: `/api/ws?ticket=${access('user-2')}`,
        }),
        out.res
      );

      expect(out.status()).toBe(403);
    });

    it('refuses whatever Authorization header the request carries: the sockets read only the cookie and the query', async () => {
      for (const bearer of ['junk', access('user-2')]) {
        suspensionOf.mockImplementation(async (id: string) =>
          id === 'user-1' ? { suspendedAt: new Date('2026-12-20T10:00:00Z'), reason: 'r' } : null
        );
        const out = makeRes();

        await controller.verify(
          makeReq({ bearer, originalUri: `/api/ws?ticket=${access('user-1')}` }),
          out.res
        );

        expect(out.status()).toBe(403);
      }
    });

    it('refuses an expired token of a suspended account (the socket services allow 60 s of leeway)', async () => {
      const expired = jwt.sign(
        { sub: 'user-1', type: 'access', sid: SID, exp: Math.floor(Date.now() / 1000) - 30 },
        JWT_SECRET
      );
      const out = makeRes();

      await controller.verify(makeReq({ originalUri: `/api/ws?ticket=${expired}` }), out.res);

      expect(out.status()).toBe(403);
    });

    it('fails closed, and says so at error, when the suspension cannot be read', async () => {
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      suspensionOf.mockRejectedValue(new Error('connection reset'));

      await expect(
        controller.verify(
          makeReq({ cookies: { canari_ws_token: access() }, originalUri: '/api/ws' }),
          makeRes().res
        )
      ).rejects.toThrow('connection reset');
      expect(error).toHaveBeenCalledWith(expect.stringContaining('fails closed'));
      error.mockRestore();
    });
  });

  describe('the refusal is said once per SUSPENSION, not once per account', () => {
    it('says a second suspension of the same account again', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const first = new Date('2026-12-20T10:00:00Z');
      const second = new Date('2026-12-21T10:00:00Z');

      suspensionOf.mockResolvedValue({ suspendedAt: first, reason: 'r' });
      await controller.verify(makeReq({ bearer: access() }), makeRes().res);
      await controller.verify(makeReq({ bearer: access() }), makeRes().res);
      suspensionOf.mockResolvedValue({ suspendedAt: second, reason: 'r' });
      await controller.verify(makeReq({ bearer: access() }), makeRes().res);

      const said = warn.mock.calls.filter(([m]) => String(m).includes('[SUSPENSION]'));
      expect(said).toHaveLength(2);
      warn.mockRestore();
    });
  });

  describe('refresh', () => {
    it('answers 403 with the date and the reason, and touches neither the session nor the cookie', async () => {
      const refresh = jwt.sign(
        { sub: 'user-1', type: 'refresh', sid: 'sid-1', jti: 'jti-1' },
        JWT_SECRET,
        { expiresIn: 3600 }
      );
      const out = makeRes();

      const error = await controller
        .refreshToken(makeReq({ cookies: { canari_refresh: refresh } }), out.res)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getStatus()).toBe(403);
      expect((error as ForbiddenException).getResponse()).toEqual({
        statusCode: 403,
        code: 'ACCOUNT_SUSPENDED',
        message: 'This account is suspended',
        suspendedAt: '2026-12-20T10:00:00.000Z',
        reason: 'Harcelement',
      });
      expect(sessions.rotate).not.toHaveBeenCalled();
      expect(out.cleared).toEqual([]);
    });
  });

  describe('sign-in and restore', () => {
    it('issues no session for a suspended account', async () => {
      const issue = (
        controller as unknown as {
          issueSession: (u: { id: string }, r: Request, s: Response) => Promise<unknown>;
        }
      ).issueSession.bind(controller);

      await expect(issue({ id: 'user-1' }, makeReq({}), makeRes().res)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'ACCOUNT_SUSPENDED' }),
      });
      expect(sessions.create).not.toHaveBeenCalled();
    });
  });

  describe('the session routes', () => {
    it('refuse a suspended account before the liveness of its session', async () => {
      await expect(controller.listSessions(makeReq({ bearer: access() }))).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'ACCOUNT_SUSPENDED' }),
      });
      expect(sessions.isLive).not.toHaveBeenCalled();
    });
  });
});
