/// <reference types="jest" />

import { TEST_GRID } from '../users/grid.fixture';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { hkdfSync } from 'node:crypto';
import type { Request, Response } from 'express';
import * as jwt from 'jsonwebtoken';
import { mintAvatarToken } from './avatar-token';
import { AuthController } from './auth.controller';
import { loadAccessTokenKeys } from './access-token-keys';
import { UserRowGoneError } from '../users/user-write';
import {
  SESSION_TTL_SECONDS,
  VISITOR_SESSION_TTL_SECONDS,
  type AuthSessionsService,
  type RotateResult,
} from './auth-sessions.service';

const JWT_SECRET = 'test-secret-not-the-production-one';

/** Minimal Express response double: records what the controller wrote. */
function makeRes() {
  const cookies: Record<string, string> = {};
  // The OPTIONS, not just the value: `secure` and `sameSite` decide whether a refresh credential
  // crosses the network protected, so they are part of what this double has to be able to show.
  const cookieOptions: Record<string, Record<string, unknown>> = {};
  const clearedOptions: Record<string, Record<string, unknown>> = {};
  const cleared: string[] = [];
  const headers: Record<string, string> = {};
  let statusCode = 0;
  const res = {
    cookie: (name: string, value: string, options?: Record<string, unknown>) => {
      cookies[name] = value;
      cookieOptions[name] = options ?? {};
      return res;
    },
    clearCookie: (name: string, options?: Record<string, unknown>) => {
      cleared.push(name);
      clearedOptions[name] = options ?? {};
      return res;
    },
    set: (name: string, value: string) => {
      headers[name] = value;
      return res;
    },
    status: (code: number) => {
      statusCode = code;
      return res;
    },
    send: () => res,
    json: () => res,
  };
  return {
    res: res as unknown as Response,
    cookies,
    cookieOptions,
    cleared,
    clearedOptions,
    headers,
    status: () => statusCode,
  };
}

/** Minimal Express request double carrying cookies and headers. */
function makeReq(
  options: {
    cookies?: Record<string, string>;
    bearer?: string;
    origin?: string;
    carriedRefresh?: string;
  } = {}
): Request {
  const headers: Record<string, string> = { 'user-agent': 'jest' };
  if (options.bearer) headers['authorization'] = `Bearer ${options.bearer}`;
  if (options.origin) headers['origin'] = options.origin;
  if (options.carriedRefresh) headers['x-canari-refresh'] = options.carriedRefresh;
  return {
    cookies: options.cookies ?? {},
    headers,
    get: (name: string) => headers[name.toLowerCase()],
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as Request;
}

function signRefresh(claims: Record<string, unknown>): string {
  return jwt.sign(claims, JWT_SECRET, { expiresIn: SESSION_TTL_SECONDS });
}

/** An access token as the one issuer mints it - naming its session - or, with `sid: null`, without. */
function signAccess(sub: string, admin = false, sid: string | null = 'sid-of-the-token'): string {
  return jwt.sign(sid === null ? { sub, admin } : { sub, admin, sid }, JWT_SECRET, {
    expiresIn: '1h',
  });
}

describe('AuthController sessions', () => {
  let controller: AuthController;
  /** The platform switch, kept so a case can turn maintenance on. */
  let platform: {
    getConfig: jest.Mock;
    isAccessBlockedByMaintenance: jest.Mock;
  };
  let sessions: jest.Mocked<
    Pick<
      AuthSessionsService,
      | 'create'
      | 'rotate'
      | 'revoke'
      | 'revokeOwned'
      | 'revokeOthers'
      | 'listForUser'
      | 'bindDevice'
      | 'isLive'
    >
  >;

  beforeEach(() => {
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.NODE_ENV = 'test';
    // Required outside production, and deliberately without a default: the controller refuses
    // to start rather than guess whether the refresh cookie should carry `Secure`.
    process.env.ALLOW_INSECURE_COOKIES = 'false';

    sessions = {
      create: jest.fn().mockResolvedValue({
        sessionId: 'sid-new',
        tokenId: 'jti-new',
        expiresAt: new Date(Date.now() + 1000),
      }),
      rotate: jest.fn(),
      revoke: jest.fn().mockResolvedValue(undefined),
      revokeOwned: jest.fn().mockResolvedValue(true),
      revokeOthers: jest.fn().mockResolvedValue(2),
      listForUser: jest.fn().mockResolvedValue([]),
      bindDevice: jest.fn().mockResolvedValue('bound'),
      isLive: jest.fn().mockResolvedValue(true),
    } as never;

    const users = {
      findOne: jest.fn().mockResolvedValue({ id: 'user-1', admin: false }),
      isUserAdmin: jest.fn().mockResolvedValue(false),
    };
    platform = {
      getConfig: jest.fn().mockResolvedValue({}),
      isAccessBlockedByMaintenance: jest.fn().mockReturnValue(false),
    };

    controller = new AuthController(
      users as never,
      platform as never,
      sessions as unknown as AuthSessionsService,
      { enabled: false } as never,
      {
        erasureState: jest.fn().mockResolvedValue('none'),
        confirmAfterSignIn: jest.fn().mockResolvedValue('none'),
      } as never,
      {} as never, // RestoreCredentialsService: no restore route here
      {} as never, // HandoffService: no handoff route here
      { suspensionOf: jest.fn().mockResolvedValue(null) } as never // AccountSuspensionService: nobody is suspended here
    );
  });

  afterEach(() => {
    delete process.env.JWT_SECRET;
    delete process.env.ALLOW_INSECURE_COOKIES;
  });

  describe('refresh cookie attributes', () => {
    /**
     * Until 2026-09-01 these attributes were decided per request, from `Origin` or `Referer`, so
     * outside production a caller could ask for its own credential to be sent without `Secure`
     * simply by claiming to come from localhost. They are now a deployment fact.
     */
    const buildController = (): AuthController =>
      new AuthController(
        { findOne: jest.fn().mockResolvedValue({ id: 'user-1', admin: false }) } as never,
        {
          getConfig: jest.fn().mockResolvedValue({}),
          isAccessBlockedByMaintenance: jest.fn().mockReturnValue(false),
        } as never,
        sessions as unknown as AuthSessionsService,
        { enabled: false } as never,
        {
          erasureState: jest.fn().mockResolvedValue('none'),
          confirmAfterSignIn: jest.fn().mockResolvedValue('none'),
        } as never,
        {} as never, // RestoreCredentialsService: no restore route here
        {} as never, // HandoffService: no handoff route here
        { suspensionOf: jest.fn().mockResolvedValue(null) } as never // AccountSuspensionService: nobody is suspended here
      );

    const cookieOptionsFor = async (origin: string): Promise<Record<string, unknown>> => {
      sessions.rotate.mockResolvedValue({
        status: 'rotated',
        tokenId: 'jti-2',
        visitor: false,
        expiresAt: new Date(Date.now() + 1000),
      } as RotateResult);
      const req = makeReq({
        origin,
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'jti-1',
          }),
        },
      });
      const out = makeRes();
      await buildController().refreshToken(req, out.res);
      return out.cookieOptions['canari_refresh'] ?? {};
    };

    it('ignores the Origin header, which the caller writes', async () => {
      const fromLocalhost = await cookieOptionsFor('http://localhost:1420');
      const fromProd = await cookieOptionsFor('https://canari.emse.fr');

      expect(fromLocalhost['secure']).toBe(true);
      expect(fromLocalhost['sameSite']).toBe('none');
      expect(fromLocalhost).toEqual(fromProd);
    });

    it('drops Secure only when the deployment says so', async () => {
      process.env.ALLOW_INSECURE_COOKIES = 'true';
      const options = await cookieOptionsFor('http://localhost:1420');

      expect(options['secure']).toBe(false);
      expect(options['sameSite']).toBe('lax');
    });

    it('refuses to start when nothing says which attributes to use', () => {
      delete process.env.ALLOW_INSECURE_COOKIES;

      expect(() => buildController()).toThrow(/ALLOW_INSECURE_COOKIES must be set/);
    });

    it('refuses an insecure cookie in production rather than ignoring the request for one', () => {
      process.env.NODE_ENV = 'production';
      process.env.ALLOW_INSECURE_COOKIES = 'true';

      expect(() => buildController()).toThrow(/without Secure over HTTPS/);
    });
  });

  describe('a refused signature leaves no orphan', () => {
    // Unreachable at runtime (core refuses to boot with no key and a numeric window), so the
    // controller is handed a verifier-shaped key set whose window has closed: nothing can be signed.
    const cannotSign = () => {
      (controller as unknown as { accessKeys: unknown }).accessKeys = loadAccessTokenKeys(
        {
          JWT_SECRET: 'test-secret-not-the-production-one',
          ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER: '',
          ACCESS_TOKEN_LEGACY_HS256_UNTIL: String(Math.floor(Date.now() / 1000) - 10),
          ACCESS_TOKEN_PUBLIC_KEY: process.env.ACCESS_TOKEN_PUBLIC_KEY,
        },
        Math.floor(Date.now() / 1000) - 20,
        { signs: false }
      );
    };

    it('writes no session row at sign-in', async () => {
      cannotSign();
      const issue = (
        controller as unknown as {
          issueSession: (u: unknown, r: Request, s: Response) => Promise<unknown>;
        }
      ).issueSession.bind(controller);
      await expect(
        issue({ id: 'user-1', admin: false }, makeReq({}), makeRes().res)
      ).rejects.toThrow(ServiceUnavailableException);
      expect(sessions.create).not.toHaveBeenCalled();
    });

    it('rotates nothing at refresh', async () => {
      cannotSign();
      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'jti-1',
          }),
        },
      });
      await expect(
        controller.refreshToken(req, makeRes().res, undefined, undefined)
      ).rejects.toThrow(ServiceUnavailableException);
      expect(sessions.rotate).not.toHaveBeenCalled();
    });
  });

  describe('refresh', () => {
    // THE DECLARATION IS THE CLIENT'S OWN, read as sent: only the exact value the receipt-capable
    // bundle sends selects the receipt rule; any other value, absence included, is the narrower clock.
    it.each([
      ['1', 'receipt'],
      [undefined, 'clock'],
      ['0', 'clock'],
      ['true', 'clock'],
    ] as const)('reads receipt=%s as the %s rule', async (declared, protocol) => {
      sessions.rotate.mockResolvedValue({
        status: 'rotated',
        tokenId: 'jti-2',
        visitor: false,
        expiresAt: new Date(Date.now() + 1000),
      });
      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'jti-1',
          }),
        },
      });

      await controller.refreshToken(req, makeRes().res, undefined, declared);

      expect(sessions.rotate).toHaveBeenCalledWith('sid-1', 'jti-1', protocol, expect.anything(), {
        userId: 'user-1',
        issuedAt: expect.any(Date),
      });
    });

    // AN EMPTY COOKIE HEADER (KILL-2, a relaunch after a hard kill): an anonymous first visit or a lost
    // credential, and only the client knows which. Held, it ends in a sign-out and is a warn.
    it.each([
      ['1', 1],
      [undefined, 0],
      ['0', 0],
    ] as const)(
      'warns about an empty jar only for a client stating held=%s',
      async (held, lines) => {
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
        const req = makeReq({ cookies: {} });

        await expect(
          controller.refreshToken(req, makeRes().res, undefined, undefined, held)
        ).rejects.toThrow(UnauthorizedException);

        const said = warn.mock.calls
          .map(([line]) => String(line))
          .filter((l) => l.startsWith('Refresh refused for a client that held a signed-in user'));
        expect(said).toHaveLength(lines);
        for (const line of said) expect(line).toContain('cookies=[]');
        warn.mockRestore();
      }
    );

    it('rotates the session and hands back a cookie carrying the new jti', async () => {
      const rotated: RotateResult = {
        status: 'rotated',
        tokenId: 'jti-2',
        visitor: false,
        expiresAt: new Date(Date.now() + 1000),
      };
      sessions.rotate.mockResolvedValue(rotated);

      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'jti-1',
          }),
        },
      });
      const out = makeRes();

      await controller.refreshToken(req, out.res);

      // No declaration: the 60 s clock every release before the receipt protocol applied.
      expect(sessions.rotate).toHaveBeenCalledWith(
        'sid-1',
        'jti-1',
        'clock',
        expect.anything(),
        expect.anything()
      );
      const cookie = jwt.verify(out.cookies['canari_refresh'], JWT_SECRET) as {
        sid: string;
        jti: string;
        type?: string;
      };
      expect(cookie.sid).toBe('sid-1');
      expect(cookie.jti).toBe('jti-2');
      // The refresh credential is typed as such and never carries the admin claim: only the
      // short-lived access token may assert a role.
      expect(cookie.type).toBe('refresh');
      expect(cookie).not.toHaveProperty('admin');
    });

    it('mints an access token naming the session it was refreshed from', async () => {
      sessions.rotate.mockResolvedValue({
        status: 'rotated',
        tokenId: 'jti-2',
        visitor: false,
        expiresAt: new Date(Date.now() + 1000),
      });
      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'jti-1',
          }),
        },
      });

      const body = await controller.refreshToken(req, makeRes().res);

      const access = jwt.verify(body.access_token, JWT_SECRET) as { sub: string; sid?: string };
      // `type: 'access'` is what every websocket handshake checks: losing it breaks them silently.
      // `rti` is the refresh `jti` minted in the same response: its first use proves the receipt.
      expect(access).toEqual(
        expect.objectContaining({ sub: 'user-1', sid: 'sid-1', type: 'access', rti: 'jti-2' })
      );
    });

    // The previous token answered: the access token names the CURRENT refresh jti handed back, so its
    // use is the proof that the client finally received it.
    it('mints the access token of a reissue against the current refresh jti it hands back', async () => {
      sessions.rotate.mockResolvedValue({
        status: 'reissued',
        tokenId: 'jti-current',
        visitor: false,
        expiresAt: new Date(Date.now() + 1000),
      });
      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'jti-previous',
          }),
        },
      });

      const body = await controller.refreshToken(req, makeRes().res);

      const access = jwt.verify(body.access_token, JWT_SECRET) as { rti?: string };
      expect(access.rti).toBe('jti-current');
    });

    it('hands back the avatar token of the SAME session beside the access token', async () => {
      process.env.AVATAR_TOKEN_SECRET = 'x'.repeat(40);
      try {
        sessions.rotate.mockResolvedValue({
          status: 'rotated',
          tokenId: 'jti-2',
          visitor: false,
          expiresAt: new Date(Date.now() + 1000),
        });
        const req = makeReq({
          cookies: {
            canari_refresh: signRefresh({
              sub: 'user-1',
              type: 'refresh',
              sid: 'sid-1',
              jti: 'jti-1',
            }),
          },
        });
        const body = await controller.refreshToken(req, makeRes().res);
        expect(body.avatar_token).toBe(mintAvatarToken('sid-1'));
      } finally {
        delete process.env.AVATAR_TOKEN_SECRET;
      }
    });

    it('answers a maintenance 503 and leaves the cookie AND the session as they were', async () => {
      // A temporary refusal: clearing the cookie sent every web and Android user to login once the
      // maintenance ended, and left their session row behind with nobody able to present it.
      platform.getConfig.mockResolvedValue({ maintenanceMessage: 'Back at noon' });
      platform.isAccessBlockedByMaintenance.mockReturnValue(true);
      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'jti-1',
          }),
        },
      });
      const out = makeRes();

      const outcome = await controller.refreshToken(req, out.res).catch((e: unknown) => e);

      expect(outcome).toBeInstanceOf(ServiceUnavailableException);
      expect((outcome as ServiceUnavailableException).getResponse()).toEqual({
        code: 'MAINTENANCE',
        message: 'Back at noon',
        maintenanceMessage: 'Back at noon',
      });
      // No Set-Cookie of any kind: neither a clear nor a new credential.
      expect(out.cleared).toEqual([]);
      expect(out.cookies).toEqual({});
      // The session row is untouched: not rotated, not revoked.
      expect(sessions.rotate).not.toHaveBeenCalled();
      expect(sessions.revoke).not.toHaveBeenCalled();
      expect(sessions.revokeOwned).not.toHaveBeenCalled();
      expect(sessions.revokeOthers).not.toHaveBeenCalled();
    });

    it('names no operator text when there is none, so the client words the default itself', async () => {
      platform.getConfig.mockResolvedValue({ maintenanceMessage: null });
      platform.isAccessBlockedByMaintenance.mockReturnValue(true);
      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'jti-1',
          }),
        },
      });

      const outcome = await controller.refreshToken(req, makeRes().res).catch((e: unknown) => e);

      expect((outcome as ServiceUnavailableException).getResponse()).toEqual(
        expect.objectContaining({ code: 'MAINTENANCE', maintenanceMessage: null })
      );
    });

    it('refuses a replayed token and clears the cookie', async () => {
      sessions.rotate.mockResolvedValue({ status: 'replayed' });

      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'old',
          }),
        },
      });
      const out = makeRes();

      await expect(controller.refreshToken(req, out.res)).rejects.toThrow(UnauthorizedException);
      expect(out.cleared).toContain('canari_refresh');
      expect(out.cookies['canari_refresh']).toBeUndefined();
    });

    // The device answers THIS refusal with a full local reset, so the cause travels as a code - and
    // inside Nest's envelope, so a client older than the code reads the 401 it always read.
    it("refuses a session its owner's device revocation ended with the typed DEVICE_REVOKED_BY_OWNER", async () => {
      sessions.rotate.mockResolvedValue({
        status: 'device-revoked',
        userId: 'user-1',
        deviceId: 'phone-1',
      });

      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({ sub: 'user-1', type: 'refresh', sid: 'sid-1', jti: 'x' }),
        },
      });
      const out = makeRes();

      const refusal = await controller.refreshToken(req, out.res).catch((e: unknown) => e);
      expect(refusal).toBeInstanceOf(UnauthorizedException);
      expect((refusal as UnauthorizedException).getResponse()).toEqual(
        expect.objectContaining({
          statusCode: 401,
          code: 'DEVICE_REVOKED_BY_OWNER',
          // WHICH device and account: a client resets only when both are its own.
          userId: 'user-1',
          deviceId: 'phone-1',
        })
      );
      expect(out.cleared).toContain('canari_refresh');
    });

    it('refuses a token whose session no longer exists', async () => {
      sessions.rotate.mockResolvedValue({ status: 'unknown' });

      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'gone',
            jti: 'x',
          }),
        },
      });
      const out = makeRes();

      await expect(controller.refreshToken(req, out.res)).rejects.toThrow(UnauthorizedException);
      expect(out.cleared).toContain('canari_refresh');
    });

    it('REFUSES a pre-WP-SESS-2 token that carries no session, rather than adopting it', async () => {
      // It used to be adopted into a fresh session, so the release that introduced the table would
      // not sign everyone out. That window was one refresh TTL wide and closed on 2026-08-12, and
      // the branch minted a session for a token nothing had checked against a row - the exact
      // property the table exists to remove. A token with no `sid` is now expired by its own `exp`.
      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({ sub: 'user-1', type: 'refresh' }),
        },
      });
      const out = makeRes();

      await expect(controller.refreshToken(req, out.res)).rejects.toThrow(UnauthorizedException);
      expect(sessions.create).not.toHaveBeenCalled();
      expect(sessions.rotate).not.toHaveBeenCalled();
      expect(out.cleared).toContain('canari_refresh');
    });

    it('refuses an access token presented as a refresh cookie', async () => {
      const req = makeReq({
        cookies: { canari_refresh: signAccess('user-1') },
      });
      const out = makeRes();

      await expect(controller.refreshToken(req, out.res)).rejects.toThrow(UnauthorizedException);
      expect(sessions.rotate).not.toHaveBeenCalled();
      expect(sessions.create).not.toHaveBeenCalled();
    });
  });

  /**
   * The credential's transport, for the platforms whose WebView refuses a third-party cookie.
   *
   * Measured on production 2026-08-27: an iPhone presented `cookies=[]` on 120 consecutive refreshes
   * while an Android device answered 200 on the same server, and A1 kept its session across an
   * `am force-stop` with a single `refresh 200`. These pin the seam that closes that gap, because a
   * device round trip is otherwise the only witness to it.
   */
  describe('refresh of a passing-computer session', () => {
    /** The row's deadline, which the rotating UPDATE kept and returned (whole seconds, as created). */
    const deadline = Math.floor(Date.now() / 1000) + 3600;
    const keptByTheRow: RotateResult = {
      status: 'rotated',
      tokenId: 'jti-2',
      expiresAt: new Date(deadline * 1000),
      visitor: true,
    };

    it.each([
      ['a token carrying the claim', { vis: true, exp: deadline }],
      // A token an earlier release signed: no `vis`, the ordinary idle-window `exp`. The ROW decides.
      ['a token signed by an earlier release, with no claim', {}],
    ])(
      'rotates from %s with the ROW deadline, re-deriving the claim, keeping the session cookie (review of #4427)',
      async (_case, extra) => {
        jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
        sessions.rotate.mockResolvedValue(keptByTheRow);
        const req = makeReq({
          cookies: {
            canari_refresh: jwt.sign(
              { sub: 'user-1', type: 'refresh', sid: 'sid-1', jti: 'jti-1', ...extra },
              JWT_SECRET,
              'exp' in extra ? undefined : { expiresIn: SESSION_TTL_SECONDS }
            ),
          },
        });
        const out = makeRes();

        const answer = await controller.refreshToken(req, out.res);
        // The client refuses a passing session on every adoption: the answer says what it is.
        expect((answer as { visitor?: boolean }).visitor).toBe(true);

        // The deadline is never handed to the rotation: the row keeps its own.
        expect(sessions.rotate).toHaveBeenCalledWith(
          'sid-1',
          'jti-1',
          expect.anything(),
          expect.anything(),
          expect.anything()
        );
        const claims = jwt.verify(out.cookies['canari_refresh'], JWT_SECRET) as {
          vis?: boolean;
          exp: number;
        };
        expect(claims.vis).toBe(true);
        // No refresh extends a passing session: the next token carries the row's very deadline.
        expect(claims.exp).toBe(deadline);
        expect(out.cookieOptions['canari_refresh']?.['maxAge']).toBeUndefined();
      }
    );

    it('a token CLAIMING vis on an ordinary row is an ordinary session: the row decides', async () => {
      sessions.rotate.mockResolvedValue({
        status: 'rotated',
        tokenId: 'jti-2',
        expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000),
        visitor: false,
      } as RotateResult);
      const req = makeReq({
        cookies: {
          canari_refresh: jwt.sign(
            {
              sub: 'user-1',
              type: 'refresh',
              sid: 'sid-1',
              jti: 'jti-1',
              vis: true,
              exp: deadline,
            },
            JWT_SECRET
          ),
        },
      });
      const out = makeRes();

      const answer = await controller.refreshToken(req, out.res);

      expect((answer as { visitor?: boolean }).visitor).toBeUndefined();
      const claims = jwt.verify(out.cookies['canari_refresh'], JWT_SECRET) as { vis?: boolean };
      expect(claims.vis).toBeUndefined();
      expect(out.cookieOptions['canari_refresh']?.['maxAge']).toBeDefined();
    });
  });

  describe('refresh transport', () => {
    const rotated: RotateResult = {
      status: 'rotated',
      tokenId: 'jti-2',
      visitor: false,
      expiresAt: new Date(Date.now() + 1000),
    };
    const carried = () =>
      signRefresh({ sub: 'user-1', type: 'refresh', sid: 'sid-1', jti: 'jti-1' });

    it('rotates from the HEADER for a custom-scheme client, and returns the new value in the body', async () => {
      sessions.rotate.mockResolvedValue(rotated);
      const req = makeReq({ origin: 'tauri://localhost', carriedRefresh: carried() });
      const out = makeRes();

      const body = await controller.refreshToken(req, out.res);

      expect(sessions.rotate).toHaveBeenCalledWith(
        'sid-1',
        'jti-1',
        expect.anything(),
        expect.anything(),
        expect.anything()
      );
      // Without this the client has nothing to persist, and the next cold start is a fresh login.
      expect(body.refresh_token).toBeDefined();
      const next = jwt.verify(body.refresh_token as string, JWT_SECRET) as { jti: string };
      expect(next.jti).toBe('jti-2');
    });

    it('does NOT return the credential in the body to a web client, where HttpOnly is the point', async () => {
      sessions.rotate.mockResolvedValue(rotated);
      const req = makeReq({
        origin: 'https://canari.emse.fr',
        cookies: { canari_refresh: carried() },
      });
      const out = makeRes();

      const body = await controller.refreshToken(req, out.res);

      expect(body.refresh_token).toBeUndefined();
      expect(out.cookies['canari_refresh']).toBeDefined();
    });

    it('ignores the header entirely for an origin that can keep its cookie', async () => {
      // Android's cookie is proven and stays authoritative there: a header must not become a second
      // way in, nor a way to present a credential the cookie policy would have refused.
      sessions.rotate.mockResolvedValue(rotated);
      const req = makeReq({ origin: 'http://tauri.localhost', carriedRefresh: carried() });
      const out = makeRes();

      await expect(controller.refreshToken(req, out.res)).rejects.toThrow(UnauthorizedException);
      expect(sessions.rotate).not.toHaveBeenCalled();
    });

    it('still sets the cookie for a custom-scheme client, because that origin is desktop too', async () => {
      // `tauri://localhost` is iOS, macOS AND the Linux AppImage. Where the cookie survives it stays
      // the better credential, so dropping it here would log those installs out on a deploy.
      sessions.rotate.mockResolvedValue(rotated);
      const req = makeReq({ origin: 'tauri://localhost', carriedRefresh: carried() });
      const out = makeRes();

      await controller.refreshToken(req, out.res);

      expect(out.cookies['canari_refresh']).toBeDefined();
    });

    it('accepts the COOKIE from a custom-scheme client that sends no header (the shim)', async () => {
      // A client older than this transport, and every desktop build until it updates. Recorded with
      // its removal condition in docs/wiki/legacy-compatibility.md.
      sessions.rotate.mockResolvedValue(rotated);
      const req = makeReq({
        origin: 'tauri://localhost',
        cookies: { canari_refresh: carried() },
      });
      const out = makeRes();

      const body = await controller.refreshToken(req, out.res);

      expect(sessions.rotate).toHaveBeenCalledWith(
        'sid-1',
        'jti-1',
        expect.anything(),
        expect.anything(),
        expect.anything()
      );
      // It is still TOLD to carry it from now on: that is how an updated client stops needing the shim.
      expect(body.refresh_token).toBeDefined();
    });

    it('revokes the session named by the CARRIED credential on logout, not just the cookie', async () => {
      // Without this, a logout on iOS clears the local copy and leaves the row alive for seven days.
      const req = makeReq({ origin: 'tauri://localhost', carriedRefresh: carried() });
      const out = makeRes();

      await controller.logout(req, out.res);

      expect(sessions.revoke).toHaveBeenCalledWith('sid-1');
    });

    it('names the BUILD that asked when it refuses, which is the only thing that attributes it', async () => {
      // Without this field the line reads IDENTICALLY for the two causes it now has: a client too
      // old to carry a credential, which is expected and owes nothing, and a client that should have
      // carried one and whose store write failed, which is a defect. A client with an empty store
      // correctly sends no header, so no other field separates them. Measured 2026-08-27: every iOS
      // device on prod was on 0.14.5, one build before this transport existed.
      // A build BEFORE the launch guard is expected (debug); a current one is the defect (WARN).
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
      const req = makeReq({ origin: 'tauri://localhost' });
      const out = makeRes();

      await expect(controller.refreshToken(req, out.res, '1.8.7')).rejects.toThrow(
        UnauthorizedException
      );
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('client=1.8.7'));

      await expect(controller.refreshToken(req, makeRes().res, '1.8.3')).rejects.toThrow(
        UnauthorizedException
      );
      expect(warn).toHaveBeenCalledTimes(1);
      expect(debug).toHaveBeenCalledWith(expect.stringContaining('client=1.8.3'));
      warn.mockRestore();
      debug.mockRestore();
    });

    it('says `unstated` rather than nothing when the client is too old to name itself', async () => {
      // An absent parameter must read as an ANSWER - "a build from before this existed" - not as a
      // gap in the line that leaves a reader wondering whether the field was dropped.
      const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => {});
      const req = makeReq({ origin: 'tauri://localhost' });
      const out = makeRes();

      await expect(controller.refreshToken(req, out.res)).rejects.toThrow(UnauthorizedException);

      expect(debug).toHaveBeenCalledWith(expect.stringContaining('client=unstated'));
      debug.mockRestore();
    });

    it('does not accuse a cookie platform of an empty header - there it is IGNORED, not missing', async () => {
      // The first version of this line called it `empty` for a header that was present and valid, on
      // an origin whose policy is simply to ignore it. A field that accuses on a healthy request is
      // worse than no field at all, so the three states stay three.
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      const req = makeReq({ origin: 'http://tauri.localhost', carriedRefresh: carried() });
      const out = makeRes();

      await expect(controller.refreshToken(req, out.res, '0.14.7')).rejects.toThrow(
        UnauthorizedException
      );

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('x-canari-refresh=ignored'));
      warn.mockRestore();
    });
  });

  describe('logout', () => {
    const carried = () =>
      signRefresh({ sub: 'user-1', type: 'refresh', sid: 'sid-1', jti: 'jti-1' });

    it('destroys the session named by the cookie, not just the cookie', async () => {
      const req = makeReq({
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'j',
          }),
        },
      });
      const out = makeRes();

      await controller.logout(req, out.res);

      expect(sessions.revoke).toHaveBeenCalledWith('sid-1');
      expect(out.cleared).toContain('canari_refresh');
    });

    it('revokes the session named by a CARRIED credential from the Android app origin (cookie expired)', async () => {
      // A parked Android sign-out is retried with the credential read from the jar at sign-out; the
      // jar cookie is gone by then, so only the header can name the session.
      const req = makeReq({ origin: 'http://tauri.localhost', carriedRefresh: carried() });
      const out = makeRes();

      await controller.logout(req, out.res);

      expect(sessions.revoke).toHaveBeenCalledWith('sid-1');
    });

    it('revokes NOTHING and clears nothing when the carried credential is expired, even with a live cookie', async () => {
      // A parked token that expired (or a rotated secret) must not fall back to the cookie: the
      // cookie belongs to whoever is signed in now.
      const expired = jwt.sign(
        { sub: 'user-1', type: 'refresh', sid: 'sid-old', jti: 'j' },
        JWT_SECRET,
        { expiresIn: -10 }
      );
      const live = signRefresh({ sub: 'user-2', type: 'refresh', sid: 'sid-now', jti: 'j2' });
      const req = makeReq({
        origin: 'http://tauri.localhost',
        carriedRefresh: expired,
        cookies: { canari_refresh: live },
      });
      const out = makeRes();

      await controller.logout(req, out.res);

      expect(sessions.revoke).not.toHaveBeenCalled();
      expect(out.cleared).toEqual([]);
    });

    it('revokes the carried session but does NOT clear a cookie that belongs to another session', async () => {
      const live = signRefresh({ sub: 'user-2', type: 'refresh', sid: 'sid-B', jti: 'j2' });
      const req = makeReq({
        origin: 'http://tauri.localhost',
        carriedRefresh: signRefresh({ sub: 'user-1', type: 'refresh', sid: 'sid-A', jti: 'j1' }),
        cookies: { canari_refresh: live },
      });
      const out = makeRes();

      await controller.logout(req, out.res);

      expect(sessions.revoke).toHaveBeenCalledWith('sid-A');
      expect(out.cleared).toEqual([]);
    });

    it('clears the cookie when the carried credential and the cookie name the same session', async () => {
      const t = signRefresh({ sub: 'user-1', type: 'refresh', sid: 'sid-A', jti: 'j1' });
      const req = makeReq({
        origin: 'http://tauri.localhost',
        carriedRefresh: t,
        cookies: { canari_refresh: t },
      });
      const out = makeRes();

      await controller.logout(req, out.res);

      expect(sessions.revoke).toHaveBeenCalledWith('sid-A');
      expect(out.cleared).toContain('canari_refresh');
    });

    it('does NOT read the carried header from an origin that is not the app', async () => {
      const req = makeReq({ origin: 'https://evil.example', carriedRefresh: carried() });
      const out = makeRes();

      await controller.logout(req, out.res);

      expect(sessions.revoke).not.toHaveBeenCalled();
    });

    it('still clears the cookie when no session can be read from it', async () => {
      const out = makeRes();
      await controller.logout(makeReq(), out.res);

      expect(sessions.revoke).not.toHaveBeenCalled();
      expect(out.cleared).toContain('canari_refresh');
    });
  });

  /**
   * THE SIGN-OUT NEEDS MICONNECT'S id_token, AND ONLY THIS EXCHANGE EVER SEES IT. Authentik's
   * end-session refuses a return address without an `id_token_hint`, so a callback that drops it
   * leaves every sign-out unable to end the MiConnect session (user decision, 2026-10-14).
   */
  describe('oidc callback', () => {
    let fetchSpy: jest.SpyInstance;

    function callbackController(
      erasure: { before: string; after: string; during?: string } = {
        before: 'none',
        after: 'none',
      },
      users: {
        findOrCreateFromOidc: jest.Mock;
        claimLegacyCotisations: jest.Mock;
        isUserAdmin?: jest.Mock;
      } = {
        findOrCreateFromOidc: jest.fn().mockResolvedValue({ id: 'user-1', admin: false }),
        claimLegacyCotisations: jest.fn().mockResolvedValue(undefined),
        isUserAdmin: jest.fn().mockResolvedValue(false),
      }
    ): AuthController {
      process.env.AUTHENTIK_BASE_URL = 'https://auth.example';
      process.env.AUTHENTIK_CLIENT_ID = 'client';
      process.env.AUTHENTIK_CLIENT_SECRET = 'secret';
      const platform = {
        getConfig: jest.fn().mockResolvedValue({}),
        isAccessBlockedByMaintenance: jest.fn().mockReturnValue(false),
      };
      return new AuthController(
        // The sign-in reads the campus and formation grid to parse the profile claims.
        { readGrid: jest.fn().mockResolvedValue(TEST_GRID), ...users } as never,
        platform as never,
        sessions as unknown as AuthSessionsService,
        { enabled: false } as never,
        {
          // The first read is the check before the upsert; any later one (the upsert found its row
          // gone) answers `during`, which defaults to the first.
          erasureState: jest
            .fn()
            .mockResolvedValueOnce(erasure.before)
            .mockResolvedValue(erasure.during ?? erasure.before),
          confirmAfterSignIn: jest.fn().mockResolvedValue(erasure.after),
        } as never,
        {} as never, // RestoreCredentialsService: no restore route here
        {} as never, // HandoffService: no handoff route here
        { suspensionOf: jest.fn().mockResolvedValue(null) } as never // AccountSuspensionService: nobody is suspended here
      );
    }

    /**
     * Authentik's token endpoint (with or without an id_token, `scope` the GRANTED scopes, as
     * authentik 2026.8 answers - measured by `test-school-mail-claim.py`), then its userinfo.
     */
    function authentikAnswers(
      idToken?: string,
      sub = 'user-1',
      claims: object = {},
      scope = 'openid profile'
    ) {
      fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(
          new globalThis.Response(
            JSON.stringify({
              access_token: 'ak-access',
              ...(idToken ? { id_token: idToken } : {}),
              scope,
            }),
            { status: 200 }
          )
        )
        .mockResolvedValueOnce(
          new globalThis.Response(JSON.stringify({ sub, ...claims }), { status: 200 })
        );
    }

    afterEach(() => {
      fetchSpy?.mockRestore();
      delete process.env.AUTHENTIK_BASE_URL;
      delete process.env.AUTHENTIK_CLIENT_ID;
      delete process.env.AUTHENTIK_CLIENT_SECRET;
    });

    it("hands MiConnect's id_token to the client, for the sign-out's id_token_hint", async () => {
      authentikAnswers('h.idtoken.s');
      const body = await callbackController().oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(body.id_token).toBe('h.idtoken.s');
    });

    describe('which source THIS sign-in came through (claim signin_via_alumni)', () => {
      async function signInWith(claims: object) {
        authentikAnswers('h.idtoken.s', 'user-1', claims);
        return callbackController().oidcCallback(
          {
            code: 'c',
            redirect_uri: 'https://canari.example/auth/callback',
            code_verifier: 'v'.repeat(43),
          } as never,
          makeReq({ origin: 'https://canari.example' }),
          makeRes().res
        );
      }

      it('hands true on to the client for an Alumni sign-in', async () => {
        expect((await signInWith({ signin_via_alumni: true })).signin_via_alumni).toBe(true);
      });

      it('hands false on for a sign-in that did not come through Alumni', async () => {
        expect((await signInWith({ signin_via_alumni: false })).signin_via_alumni).toBe(false);
      });

      it('hands nothing on, and accuses it, when the claim is absent, null or not a boolean', async () => {
        for (const claims of [{}, { signin_via_alumni: null }, { signin_via_alumni: 'alumni' }]) {
          const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
          const body = await signInWith(claims);
          expect(body).not.toHaveProperty('signin_via_alumni');
          expect(warn).toHaveBeenCalledWith(expect.stringContaining('[SIGNIN_SOURCE_UNKNOWN]'));
          warn.mockRestore();
        }
      });
    });

    describe('a passing-computer sign-in (owner decision of 2026-12-03)', () => {
      async function signIn(visitor: unknown) {
        authentikAnswers('h.idtoken.s');
        const out = makeRes();
        const body = await callbackController().oidcCallback(
          {
            code: 'c',
            redirect_uri: 'https://canari.example/auth/callback',
            code_verifier: 'v'.repeat(43),
            ...(visitor === undefined ? {} : { visitor }),
          } as never,
          makeReq({ origin: 'https://canari.example' }),
          out.res
        );
        return { body, out };
      }

      it('opens a visitor session, says so, and sets a browser-session cookie', async () => {
        const deadline = new Date(Date.now() + VISITOR_SESSION_TTL_SECONDS * 1000);
        sessions.create.mockResolvedValueOnce({
          sessionId: 'sid-new',
          tokenId: 'jti-new',
          expiresAt: deadline,
        });
        const { body, out } = await signIn(true);
        expect(sessions.create).toHaveBeenCalledWith('user-1', expect.anything(), {
          visitor: true,
        });
        expect(body.visitor).toBe(true);
        // No Max-Age: closing the browser drops the credential.
        expect(out.cookieOptions['canari_refresh']?.['maxAge']).toBeUndefined();
        const claims = jwt.verify(out.cookies['canari_refresh'], JWT_SECRET) as {
          vis?: boolean;
          exp: number;
          iat: number;
        };
        expect(claims.vis).toBe(true);
        // The token's deadline IS the row's: what every rotation copies.
        expect(claims.exp).toBe(Math.floor(deadline.getTime() / 1000));
      });

      it('refuses a passing sign-in from the installed app (review of #4427)', async () => {
        authentikAnswers('h.idtoken.s');
        for (const origin of ['http://tauri.localhost', 'tauri://localhost']) {
          const err = await callbackController()
            .oidcCallback(
              {
                code: 'c',
                redirect_uri: 'https://canari.example/auth/callback',
                code_verifier: 'v'.repeat(43),
                visitor: true,
              } as never,
              makeReq({ origin }),
              makeRes().res
            )
            .catch((e: unknown) => e);
          expect(err).toBeInstanceOf(BadRequestException);
        }
        expect(sessions.create).not.toHaveBeenCalled();
      });

      it('leaves an ordinary sign-in exactly as it was', async () => {
        const { body, out } = await signIn(undefined);
        expect(sessions.create).toHaveBeenCalledWith('user-1', expect.anything(), {
          visitor: false,
        });
        expect(body.visitor).toBeUndefined();
        expect(out.cookieOptions['canari_refresh']?.['maxAge']).toBe(30 * 24 * 60 * 60 * 1000);
        const claims = jwt.verify(out.cookies['canari_refresh'], JWT_SECRET) as {
          vis?: boolean;
          iat: number;
          exp: number;
        };
        expect(claims.vis).toBeUndefined();
        // The credential's own deadline is thirty days, written out (owner, 2026-12-14).
        expect(claims.exp - claims.iat).toBe(30 * 24 * 60 * 60);
      });

      it('refuses a visitor field that is not a boolean', async () => {
        authentikAnswers('h.idtoken.s');
        const err = await callbackController()
          .oidcCallback(
            {
              code: 'c',
              redirect_uri: 'https://canari.example/auth/callback',
              code_verifier: 'v'.repeat(43),
              visitor: 'yes',
            } as never,
            makeReq({ origin: 'https://canari.example' }),
            makeRes().res
          )
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(BadRequestException);
      });
    });

    /** A users service whose upsert answers the row as stored, with `mailClass`. */
    function usersStoring(mailClass: string | null) {
      return {
        findOrCreateFromOidc: jest
          .fn()
          .mockResolvedValue({ id: 'user-1', admin: false, mailClass }),
        claimLegacyCotisations: jest.fn().mockResolvedValue(undefined),
        isUserAdmin: jest.fn().mockResolvedValue(false),
      };
    }

    it('hands the school address to the client once, and stores only its class', async () => {
      authentikAnswers(
        'h.idtoken.s',
        'user-1',
        { school_mail: 'Jane.Doe@etu.emse.fr' },
        'openid profile school_mail'
      );
      const users = {
        findOrCreateFromOidc: jest
          .fn()
          .mockResolvedValue({ id: 'user-1', admin: false, mailClass: 'student' }),
        claimLegacyCotisations: jest.fn().mockResolvedValue(undefined),
        isUserAdmin: jest.fn().mockResolvedValue(false),
      };
      const body = await callbackController(undefined, users).oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(body.school_mail).toBe('jane.doe@etu.emse.fr');
      // What the upsert stores: the profile's class, and the address nowhere in its arguments.
      const stored = users.findOrCreateFromOidc.mock.calls[0];
      expect(stored[4]).toEqual(expect.objectContaining({ mailClass: 'student' }));
      expect(JSON.stringify(stored)).not.toContain('jane.doe');
    });

    it('an old client that was not granted school_mail leaves the stored class untouched', async () => {
      // Even were the claim there, a sign-in without the scope says nothing about the class.
      authentikAnswers('h.idtoken.s', 'user-1', { school_mail: 'jane.doe@etu.emse.fr' });
      const users = usersStoring('student');
      const body = await callbackController(undefined, users).oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(users.findOrCreateFromOidc.mock.calls[0][4]).not.toHaveProperty('mailClass');
      expect(body).not.toHaveProperty('school_mail');
    });

    it('hands no address for a class the database did not store', async () => {
      authentikAnswers(
        'h.idtoken.s',
        'user-1',
        { school_mail: 'jane.doe@etu.emse.fr' },
        'openid profile school_mail'
      );
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const body = await callbackController(undefined, usersStoring(null)).oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(body).not.toHaveProperty('school_mail');
      expect(warn.mock.calls.flat().join(' ')).toContain('not stored');
      expect(warn.mock.calls.flat().join(' ')).not.toContain('jane.doe');
      warn.mockRestore();
    });

    it('hands no address when MiConnect sends none or one off the school domains', async () => {
      for (const claims of [{}, { school_mail: 'someone@example.org' }]) {
        authentikAnswers('h.idtoken.s', 'user-1', claims, 'openid profile school_mail');
        const body = await callbackController().oidcCallback(
          {
            code: 'c',
            redirect_uri: 'https://canari.example/auth/callback',
            code_verifier: 'v'.repeat(43),
          } as never,
          makeReq({ origin: 'https://canari.example' }),
          makeRes().res
        );
        expect(body).not.toHaveProperty('school_mail');
      }
    });

    it('says the account can never have a school address once that is STORED (D10 third state)', async () => {
      // Granted, no claim (an Alumni-created account): the column holds `none`, and the answer says so.
      authentikAnswers('h.idtoken.s', 'user-1', {}, 'openid profile school_mail');
      const users = usersStoring('none');
      const body = await callbackController(undefined, users).oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(users.findOrCreateFromOidc.mock.calls[0][4]).toEqual(
        expect.objectContaining({ mailClass: 'none' })
      );
      expect(body.no_school_mail).toBe(true);
      expect(body).not.toHaveProperty('school_mail');
    });

    it('never says "no school address" unstored, nor on a sign-in not granted the scope', async () => {
      // The write was refused: the column still says "not known", and so does the answer.
      authentikAnswers('h.idtoken.s', 'user-1', {}, 'openid profile school_mail');
      const refused = await callbackController(undefined, usersStoring(null)).oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(refused).not.toHaveProperty('no_school_mail');
      // An old client's sign-in says nothing about the class, whatever is stored.
      authentikAnswers('h.idtoken.s', 'user-1', {});
      const old = await callbackController(undefined, usersStoring('none')).oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(old).not.toHaveProperty('no_school_mail');
      // A school address stored is never "none".
      authentikAnswers(
        'h.idtoken.s',
        'user-1',
        { school_mail: 'jane.doe@etu.emse.fr' },
        'openid profile school_mail'
      );
      const school = await callbackController(undefined, usersStoring('student')).oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(school).not.toHaveProperty('no_school_mail');
    });

    it('mints an access token naming the session the sign-in opened', async () => {
      authentikAnswers();
      const out = makeRes();
      const body = await callbackController().oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        out.res
      );
      const access = jwt.verify(body.access_token, JWT_SECRET) as { sid?: string };
      // `type: 'access'` is what every websocket handshake checks: losing it breaks them silently.
      expect(access).toEqual(expect.objectContaining({ sid: 'sid-new', type: 'access' }));
      const cookieJti = (jwt.decode(out.cookies['canari_refresh']) as { jti?: string }).jti;
      expect(access).toEqual(expect.objectContaining({ rti: cookieJti }));
      const cookie = jwt.verify(out.cookies['canari_refresh'], JWT_SECRET) as { type?: string };
      expect(cookie.type).toBe('refresh');
      expect(cookie).not.toHaveProperty('admin');
    });

    it('hands the sign-in an avatar token for the session it opened, and none with no secret', async () => {
      process.env.AVATAR_TOKEN_SECRET = 'x'.repeat(40);
      try {
        authentikAnswers();
        const body = await callbackController().oidcCallback(
          {
            code: 'c',
            redirect_uri: 'https://canari.example/auth/callback',
            code_verifier: 'v'.repeat(43),
          } as never,
          makeReq({ origin: 'https://canari.example' }),
          makeRes().res
        );
        expect(body.avatar_token).toBe(mintAvatarToken('sid-new'));
      } finally {
        delete process.env.AVATAR_TOKEN_SECRET;
      }
      authentikAnswers();
      const unsigned = await callbackController().oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(unsigned).not.toHaveProperty('avatar_token');
    });

    /**
     * `users.id` IS the OIDC subject: a sign-in while the erasure is still running would recreate
     * the account under the same id, and the erasure's next pass would delete what it then wrote.
     */
    it.each([
      ['pending', 'ACCOUNT_ERASURE_PENDING'],
      ['blocked', 'ACCOUNT_ERASURE_BLOCKED'],
    ])(
      'refuses a sign-in while the account erasure is %s, before any account is made',
      async (state, code) => {
        authentikAnswers('h.idtoken.s');
        const users = {
          findOrCreateFromOidc: jest.fn(),
          claimLegacyCotisations: jest.fn(),
        };
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        const err = await callbackController({ before: state, after: state }, users)
          .oidcCallback(
            {
              code: 'c',
              redirect_uri: 'https://canari.example/auth/callback',
              code_verifier: 'v'.repeat(43),
            } as never,
            makeReq({ origin: 'https://canari.example' }),
            makeRes().res
          )
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ForbiddenException);
        expect((err as ForbiddenException).getResponse()).toMatchObject({ code });
        expect(users.findOrCreateFromOidc).not.toHaveBeenCalled();
        expect(sessions.create).not.toHaveBeenCalled();
        warn.mockRestore();
      }
    );

    /**
     * The race the first check cannot see: the deletion committed while this sign-in was writing the
     * user row and its session. The confirmation runs under the erasure's lock, before any token
     * leaves; the sign-in is refused and no cookie is set.
     */
    it('refuses a sign-in that raced a deletion, after the session but before any token leaves', async () => {
      authentikAnswers('h.idtoken.s');
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { res, cookies } = makeRes();
      const err = await callbackController({ before: 'none', after: 'pending' })
        .oidcCallback(
          {
            code: 'c',
            redirect_uri: 'https://canari.example/auth/callback',
            code_verifier: 'v'.repeat(43),
          } as never,
          makeReq({ origin: 'https://canari.example' }),
          res
        )
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        code: 'ACCOUNT_ERASURE_PENDING',
      });
      expect(cookies).toEqual({});
      warn.mockRestore();
    });

    /**
     * A role change that commits between the upsert's read of the row and the session's creation:
     * the token is signed from the flag as it stands once the session exists, never from that read.
     */
    it('signs the admin flag read after the session exists, not the one the upsert read', async () => {
      authentikAnswers('h.idtoken.s');
      let adminNow = true;
      const users = {
        findOrCreateFromOidc: jest.fn().mockResolvedValue({ id: 'user-1', admin: true }),
        claimLegacyCotisations: jest.fn().mockResolvedValue(undefined),
        isUserAdmin: jest.fn(async () => adminNow),
      };
      // The change commits while the session is being opened.
      sessions.create.mockImplementationOnce(async () => {
        adminNow = false;
        return { sessionId: 'sid-new', tokenId: 'jti-new', expiresAt: new Date(Date.now() + 1000) };
      });
      const body = await callbackController(undefined, users).oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      const access = jwt.verify(body.access_token, JWT_SECRET) as { admin?: boolean };
      expect(access.admin).toBe(false);
      expect(body.user.admin).toBe(false);
      expect(users.isUserAdmin).toHaveBeenCalledWith('user-1');
    });

    /**
     * The user row was read, then deleted by an erasure before the upsert's update landed: the
     * upsert refuses, typed, and the callback answers with the erasure's own refusal - no session.
     */
    it('answers a row gone during the upsert with the erasure refusal, and opens no session', async () => {
      authentikAnswers('h.idtoken.s');
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const users = {
        findOrCreateFromOidc: jest.fn().mockRejectedValue(new UserRowGoneError('user-1')),
        claimLegacyCotisations: jest.fn(),
      };
      const { res, cookies } = makeRes();
      const err = await callbackController(
        { before: 'none', during: 'pending', after: 'pending' },
        users
      )
        .oidcCallback(
          {
            code: 'c',
            redirect_uri: 'https://canari.example/auth/callback',
            code_verifier: 'v'.repeat(43),
          } as never,
          makeReq({ origin: 'https://canari.example' }),
          res
        )
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect((err as ForbiddenException).getResponse()).toMatchObject({
        code: 'ACCOUNT_ERASURE_PENDING',
      });
      expect(sessions.create).not.toHaveBeenCalled();
      expect(cookies).toEqual({});
      warn.mockRestore();
    });

    /**
     * `users.id` IS the subject, and every comparison downstream lowercases ASCII letters only: a
     * subject outside visible ASCII (whitespace included), or holding a ':', is refused before any account is made.
     */
    it.each(['Élise', 'alice:dev'])(
      'refuses a subject that is not a mintable user id (%s), before any account is made',
      async (sub) => {
        authentikAnswers('h.idtoken.s', sub);
        const users = { findOrCreateFromOidc: jest.fn(), claimLegacyCotisations: jest.fn() };
        const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        const err = await callbackController(undefined, users)
          .oidcCallback(
            {
              code: 'c',
              redirect_uri: 'https://canari.example/auth/callback',
              code_verifier: 'v'.repeat(43),
            } as never,
            makeReq({ origin: 'https://canari.example' }),
            makeRes().res
          )
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(BadRequestException);
        expect((err as BadRequestException).getResponse()).toMatchObject({
          code: 'USER_ID_INVALID',
        });
        expect(users.findOrCreateFromOidc).not.toHaveBeenCalled();
        expect(sessions.create).not.toHaveBeenCalled();
        expect(error.mock.calls.flat().join(' ')).not.toContain(sub);
        error.mockRestore();
      }
    );

    /** The form body of the token request this controller sent to Authentik. */
    function tokenRequestBody(): URLSearchParams {
      const init = fetchSpy.mock.calls[0]![1] as RequestInit;
      return new URLSearchParams(String(init.body));
    }

    it('redeems the code with the PKCE verifier the client sent', async () => {
      authentikAnswers('h.idtoken.s');
      await callbackController().oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(tokenRequestBody().get('code_verifier')).toBe('v'.repeat(43));
    });

    it('refuses a sign-in with no verifier (400) before MiConnect is asked anything (2026-12-29)', async () => {
      authentikAnswers('h.idtoken.s');
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const err = await callbackController()
        .oidcCallback(
          {
            code: 'c',
            redirect_uri: 'https://canari.example/auth/callback',
          } as never,
          makeReq({ origin: 'https://canari.example' }),
          makeRes().res
        )
        .catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect((err as BadRequestException).getResponse()).toMatchObject({
        code: 'OIDC_CODE_VERIFIER_REQUIRED',
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('without a PKCE verifier'));
      warn.mockRestore();
    });

    it('refuses a verifier that is not a string', async () => {
      authentikAnswers('h.idtoken.s');
      const err = await callbackController()
        .oidcCallback(
          {
            code: 'c',
            redirect_uri: 'https://canari.example/auth/callback',
            code_verifier: { $ne: 1 },
          } as never,
          makeReq({ origin: 'https://canari.example' }),
          makeRes().res
        )
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(BadRequestException);
    });

    it("keeps Authentik's refusal in the log and out of the response", async () => {
      fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
        new globalThis.Response('{"error":"invalid_grant","detail":"provider internals"}', {
          status: 400,
        })
      );
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const err = await callbackController()
        .oidcCallback(
          {
            code: 'c',
            redirect_uri: 'https://canari.example/auth/callback',
            code_verifier: 'v'.repeat(43),
          } as never,
          makeReq({ origin: 'https://canari.example' }),
          makeRes().res
        )
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UnauthorizedException);
      expect((err as UnauthorizedException).message).not.toContain('provider internals');
      expect(JSON.stringify((err as UnauthorizedException).getResponse())).not.toContain(
        'provider internals'
      );
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('provider internals'));
      warn.mockRestore();
    });

    /** Runs a callback that Authentik refuses with `status`, and returns the typed refusal code. */
    async function refusalCode(status: number, verifier: string | undefined): Promise<unknown> {
      fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValueOnce(new globalThis.Response('{"error":"invalid_grant"}', { status }));
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const err = await callbackController()
        .oidcCallback(
          {
            code: 'c',
            redirect_uri: 'https://canari.example/auth/callback',
            code_verifier: 'v'.repeat(43),
            ...(verifier === undefined ? {} : { code_verifier: verifier }),
          } as never,
          makeReq({ origin: 'https://canari.example' }),
          makeRes().res
        )
        .catch((e: unknown) => e);
      warn.mockRestore();
      expect(err).toBeInstanceOf(UnauthorizedException);
      return ((err as UnauthorizedException).getResponse() as { code?: unknown }).code;
    }

    it('types a refused PKCE redemption', async () => {
      expect(await refusalCode(400, 'v'.repeat(43))).toBe('OIDC_PKCE_REFUSED');
    });

    it('does not call a provider failure a refusal of the code', async () => {
      expect(await refusalCode(502, 'v'.repeat(43))).toBe('OIDC_TOKEN_EXCHANGE_FAILED');
    });

    it('says so when Authentik sent none, since that sign-out cannot end MiConnect', async () => {
      authentikAnswers();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const body = await callbackController().oidcCallback(
        {
          code: 'c',
          redirect_uri: 'https://canari.example/auth/callback',
          code_verifier: 'v'.repeat(43),
        } as never,
        makeReq({ origin: 'https://canari.example' }),
        makeRes().res
      );
      expect(body.id_token).toBeUndefined();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('no id_token'));
      warn.mockRestore();
    });
  });

  describe('session management', () => {
    it('flags the session the request came from', async () => {
      sessions.listForUser.mockResolvedValue([
        {
          id: 'sid-1',
          createdAt: new Date(),
          lastUsedAt: new Date(),
          expiresAt: new Date(),
          userAgent: 'Firefox',
          lastIp: '10.0.0.1',
          deviceId: 'web-a-b',
          visitor: false,
        },
        {
          id: 'sid-2',
          createdAt: new Date(),
          lastUsedAt: new Date(),
          expiresAt: new Date(),
          userAgent: null,
          lastIp: null,
          deviceId: null,
          visitor: true,
        },
      ]);

      const req = makeReq({
        bearer: signAccess('user-1'),
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-2',
            jti: 'j',
          }),
        },
      });

      const { sessions: listed } = await controller.listSessions(req);

      expect(listed.map((s) => s.current)).toEqual([false, true]);
      expect(listed.map((s) => s.visitor)).toEqual([false, true]);
    });

    it('binds the calling session to the device the client names', async () => {
      sessions.bindDevice.mockResolvedValue('bound');
      const req = makeReq({
        bearer: signAccess('user-1'),
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-2',
            jti: 'j',
          }),
        },
      });

      await expect(
        controller.bindCurrentSessionDevice(req, { deviceId: 'web-a-b' })
      ).resolves.toEqual({
        bound: true,
      });
      expect(sessions.bindDevice).toHaveBeenCalledWith('user-1', 'sid-2', 'web-a-b');
    });

    it('binds only the session the request came from, never one named in the body', async () => {
      // The session id is read from the caller's own cookie and is not an input, so there is no
      // shape of request that stamps a device onto somebody else's login.
      sessions.bindDevice.mockResolvedValue('bound');
      const req = makeReq({
        bearer: signAccess('user-1'),
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-mine',
            jti: 'j',
          }),
        },
      });

      await controller.bindCurrentSessionDevice(req, {
        deviceId: 'web-a-b',
        sessionId: 'sid-victim',
      } as { deviceId: unknown });

      expect(sessions.bindDevice).toHaveBeenCalledWith('user-1', 'sid-mine', 'web-a-b');
    });

    it('refuses a binding with no device id, and one from an unauthenticated caller', async () => {
      const authed = makeReq({
        bearer: signAccess('user-1'),
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-2',
            jti: 'j',
          }),
        },
      });

      await expect(controller.bindCurrentSessionDevice(authed, {})).rejects.toThrow(
        BadRequestException
      );
      await expect(
        controller.bindCurrentSessionDevice(makeReq(), { deviceId: 'web-a-b' })
      ).rejects.toThrow(UnauthorizedException);
      expect(sessions.bindDevice).not.toHaveBeenCalled();
    });

    it('reports a session that is already gone rather than recreating one', async () => {
      sessions.bindDevice.mockResolvedValue('no-session');
      const req = makeReq({
        bearer: signAccess('user-1'),
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-2',
            jti: 'j',
          }),
        },
      });

      await expect(
        controller.bindCurrentSessionDevice(req, { deviceId: 'web-a-b' })
      ).rejects.toThrow(NotFoundException);
    });

    it.each(['device-retiring', 'device-held-durably', 'passing-device-fixed'] as const)(
      'answers a passing-computer refusal as a 409 typed %s, never the 404 of a gone session (review of #4427)',
      async (code) => {
        jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        sessions.bindDevice.mockResolvedValue(code);
        const req = makeReq({
          bearer: signAccess('user-1'),
          cookies: {
            canari_refresh: signRefresh({ sub: 'user-1', type: 'refresh', sid: 'sid-2', jti: 'j' }),
          },
        });

        const refused = await controller
          .bindCurrentSessionDevice(req, { deviceId: 'web-a-b' })
          .then(() => null)
          .catch((err: unknown) => err);

        expect(refused).toBeInstanceOf(ConflictException);
        expect((refused as ConflictException).getResponse()).toEqual(
          expect.objectContaining({ code })
        );
      }
    );

    it('refuses a refresh token presented as a bearer access token', async () => {
      const req = makeReq({
        bearer: signRefresh({
          sub: 'user-1',
          type: 'refresh',
          sid: 'sid-1',
          jti: 'j',
        }),
      });

      await expect(controller.listSessions(req)).rejects.toThrow(UnauthorizedException);
      expect(sessions.listForUser).not.toHaveBeenCalled();
    });

    it('refuses an unauthenticated caller', async () => {
      await expect(controller.listSessions(makeReq())).rejects.toThrow(UnauthorizedException);
    });

    /**
     * ONLY AN ACCESS TOKEN IS ONE (an allowlist, not a denylist of 'refresh'): a CanaQuiz guest token
     * carrying a live-looking `sid` is refused by its TYPE, so it is not the missing `sid` that
     * stops it. Signed with the root secret here, which a guest token never is, to prove the type
     * check alone does it.
     */
    it('refuses a guest game token even when it names a live session', async () => {
      const bearer = jwt.sign(
        { sub: 'qg:player', type: 'quiz_guest', sid: '0a0a0a0a-0000-4000-8000-0000000000a3' },
        JWT_SECRET,
        { expiresIn: '1h' }
      );
      await expect(controller.listSessions(makeReq({ bearer }))).rejects.toThrow(
        UnauthorizedException
      );
      expect(sessions.listForUser).not.toHaveBeenCalled();
    });

    /**
     * The session routes read the token themselves (`requireAccessToken`), so they apply the same
     * liveness rule as `verify`: a token whose session has ended lists, revokes and binds nothing.
     */
    it('refuses a token whose session has ended, on every session route', async () => {
      sessions.isLive.mockResolvedValue(false);
      const bearer = jwt.sign(
        { sub: 'user-1', type: 'access', sid: '0a0a0a0a-0000-4000-8000-0000000000a2' },
        JWT_SECRET,
        { expiresIn: '1h' }
      );
      const req = makeReq({ bearer });
      await expect(controller.listSessions(req)).rejects.toThrow(UnauthorizedException);
      await expect(controller.revokeSession('sid-other', req, makeRes().res)).rejects.toThrow(
        UnauthorizedException
      );
      await expect(controller.revokeOtherSessions(req)).rejects.toThrow(UnauthorizedException);
      await expect(
        controller.bindCurrentSessionDevice(req, { deviceId: 'web-a-b' })
      ).rejects.toThrow(UnauthorizedException);
      expect(sessions.listForUser).not.toHaveBeenCalled();
      expect(sessions.revokeOwned).not.toHaveBeenCalled();
      expect(sessions.revokeOthers).not.toHaveBeenCalled();
      expect(sessions.bindDevice).not.toHaveBeenCalled();
    });

    it('scopes a single revocation to the calling user', async () => {
      const req = makeReq({ bearer: signAccess('user-1') });
      const out = makeRes();

      await controller.revokeSession('sid-other', req, out.res);

      expect(sessions.revokeOwned).toHaveBeenCalledWith('user-1', 'sid-other');
      // Not the current session, so the caller keeps its own cookie.
      expect(out.cleared).toHaveLength(0);
    });

    it('clears the cookie when the caller revokes its own session', async () => {
      const req = makeReq({
        bearer: signAccess('user-1'),
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'j',
          }),
        },
      });
      const out = makeRes();

      await controller.revokeSession('sid-1', req, out.res);

      expect(out.cleared).toContain('canari_refresh');
    });

    it('keeps the current session when revoking the others', async () => {
      const req = makeReq({
        bearer: signAccess('user-1'),
        cookies: {
          canari_refresh: signRefresh({
            sub: 'user-1',
            type: 'refresh',
            sid: 'sid-1',
            jti: 'j',
          }),
        },
      });

      await expect(controller.revokeOtherSessions(req)).resolves.toEqual({
        revoked: 2,
      });
      expect(sessions.revokeOthers).toHaveBeenCalledWith('user-1', 'sid-1');
    });
  });

  describe('verify (nginx auth_request)', () => {
    it('does not authenticate a refresh token used as a bearer token', async () => {
      const req = makeReq({
        bearer: signRefresh({
          sub: 'user-1',
          type: 'refresh',
          sid: 'sid-1',
          jti: 'j',
        }),
      });
      const out = makeRes();

      await controller.verify(req, out.res);

      expect(out.headers['X-Logged-In']).toBe('false');
      expect(out.headers['X-User-Id']).toBe('');
    });

    const SID = '0a0a0a0a-0000-4000-8000-0000000000a1';

    /**
     * A CANAQUIZ GUEST TOKEN IS NOT A MEMBER (`apps/social-service/src/canaquiz/canaquiz-guest-token.ts`):
     * signed with a key derived from the secret it fails the signature, and signed with the secret
     * itself it fails the type allowlist - with a `sid` named, so the missing-session path is not
     * what answers. Neither may log anyone in.
     */
    it('does not authenticate a guest game token, signed either way', async () => {
      const derived = hkdfSync(
        'sha256',
        Buffer.from(JWT_SECRET),
        Buffer.from('canari-quiz-guest'),
        Buffer.from('quiz-guest/v1'),
        32
      );
      const body = { sub: 'qg:player', type: 'quiz_guest', sid: SID };
      for (const key of [JWT_SECRET, Buffer.from(derived)]) {
        const out = makeRes();
        await controller.verify(
          makeReq({ bearer: jwt.sign(body, key, { expiresIn: '1h' }) }),
          out.res
        );
        expect(out.headers['X-Logged-In']).toBe('false');
        expect(out.headers['X-User-Id']).toBe('');
      }
      expect(sessions.isLive).not.toHaveBeenCalled();
    });

    const accessFor = (sid: string | undefined, admin = false): string =>
      jwt.sign({ sub: 'user-1', admin, type: 'access', ...(sid ? { sid } : {}) }, JWT_SECRET, {
        expiresIn: '1h',
      });

    it('authenticates a genuine access token whose session is live', async () => {
      const out = makeRes();

      await controller.verify(makeReq({ bearer: accessFor(SID, true) }), out.res);

      expect(sessions.isLive).toHaveBeenCalledWith(SID, 'user-1');
      expect(out.headers['X-Logged-In']).toBe('true');
      expect(out.headers['X-User-Id']).toBe('user-1');
      expect(out.headers['X-Global-Admin']).toBe('true');
      expect(out.headers['X-Session-Id']).toBe(SID);
    });

    // THE PROOF OF RECEIPT: an access token naming the refresh jti minted beside it hands that jti to
    // the liveness read, which records the first use - and the previous refresh token stops being
    // answered from then on (docs/wiki/sessions.md).
    it('hands the refresh jti an access token was minted beside to the liveness read, as its receipt', async () => {
      const out = makeRes();
      const bearer = jwt.sign(
        { sub: 'user-1', admin: false, type: 'access', sid: SID, rti: 'jti-current' },
        JWT_SECRET,
        { expiresIn: '1h' }
      );

      await controller.verify(makeReq({ bearer }), out.res);

      expect(sessions.isLive).toHaveBeenCalledWith(SID, 'user-1', expect.any(Date), 'jti-current');
      expect(out.headers['X-Logged-In']).toBe('true');
    });

    /**
     * THE CHOKE POINT FOR A SESSION THAT HAS ENDED: its access token authenticates nothing, from
     * the moment the session row is gone. Every guarded route of every service reads `X-Logged-In`,
     * so an anonymous answer here is a 401 everywhere.
     */
    it('answers anonymous for an access token whose session has ended', async () => {
      sessions.isLive.mockResolvedValue(false);
      const out = makeRes();

      await controller.verify(makeReq({ bearer: accessFor(SID) }), out.res);

      expect(out.status()).toBe(200);
      expect(out.headers['X-Logged-In']).toBe('false');
      expect(out.headers['X-User-Id']).toBe('');
      expect(out.headers['X-Session-Id']).toBe('');
      expect(out.headers['X-Internal-Token']).toBeUndefined();
    });

    /**
     * A TOKEN NAMING NO SESSION IS REFUSED, like an ended one. The one issuer has written `sid` since
     * 2026-10-25 and an access token lives one hour, so no legitimate token lacks it any more; the
     * acceptance kept for the deploy's hour is gone (docs/wiki/legacy-compatibility.md).
     */
    it('answers anonymous for an access token that names no session, without a read, at warn', async () => {
      const warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        const out = makeRes();
        await controller.verify(makeReq({ bearer: signAccess('user-1', false, null) }), out.res);
        expect(out.status()).toBe(200);
        expect(out.headers['X-Logged-In']).toBe('false');
        expect(out.headers['X-User-Id']).toBe('');
        expect(out.headers['X-Session-Id']).toBe('');
        expect(sessions.isLive).not.toHaveBeenCalled();
        expect(warned.mock.calls.some((c) => String(c[0]).includes('names no session'))).toBe(true);
      } finally {
        warned.mockRestore();
      }
    });

    it('answers anonymous for an expired access token, sid or not, without a read', async () => {
      for (const sid of [SID, undefined]) {
        const expired = jwt.sign(
          {
            sub: 'user-1',
            type: 'access',
            ...(sid ? { sid } : {}),
            exp: Math.floor(Date.now() / 1000) - 60,
          },
          JWT_SECRET
        );
        const out = makeRes();
        await controller.verify(makeReq({ bearer: expired }), out.res);
        expect(out.headers['X-Logged-In']).toBe('false');
        expect(out.headers['X-User-Id']).toBe('');
      }
      expect(sessions.isLive).not.toHaveBeenCalled();
    });

    it('says an ended session at warn once, not once per request', async () => {
      sessions.isLive.mockResolvedValue(false);
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      try {
        for (let i = 0; i < 3; i++) {
          const out = makeRes();
          await controller.verify(makeReq({ bearer: accessFor(SID) }), out.res);
          expect(out.headers['X-Logged-In']).toBe('false');
        }
        const refusals = warn.mock.calls.filter((c) => String(c[0]).includes('Access refused'));
        expect(refusals).toHaveLength(1);
      } finally {
        warn.mockRestore();
      }
    });

    it('does not turn a failed session read into an answer: it propagates', async () => {
      sessions.isLive.mockRejectedValue(new Error('database down'));
      const out = makeRes();

      await expect(controller.verify(makeReq({ bearer: accessFor(SID) }), out.res)).rejects.toThrow(
        'database down'
      );
      expect(out.headers['X-Logged-In']).toBe('false');
    });

    it('names no session for a refresh token used as a bearer token', async () => {
      const out = makeRes();
      await controller.verify(
        makeReq({
          bearer: signRefresh({ sub: 'user-1', type: 'refresh', sid: 'sid-1', jti: 'j' }),
        }),
        out.res
      );
      expect(out.headers['X-Session-Id']).toBe('');
    });
  });
});
