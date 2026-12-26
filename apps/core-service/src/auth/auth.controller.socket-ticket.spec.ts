/// <reference types="jest" />

/**
 * `POST /api/auth/socket-ticket`, through the controller. Pinned: a LIVE access token mints a ticket
 * bound to its own account and to the device named; the body never names the account; the ticket is
 * NOT an access token (an allowlist refuses it as a bearer); a bad device id, an ended session, a
 * suspended account and a refresh token mint nothing; and the ticket is never written to a log.
 */
import {
  BadRequestException,
  ForbiddenException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import * as jwt from 'jsonwebtoken';
import { AuthController } from './auth.controller';
import { isAccessTokenType } from './access-token-type';
import { SOCKET_TICKET_TTL_SECONDS } from './socket-ticket';

const JWT_SECRET = 'test-secret-not-the-production-one';

const req = (headers: Record<string, string> = {}) =>
  ({ headers, cookies: {}, get: () => undefined }) as unknown as Request;

const bearer = (claims: Record<string, unknown>) => ({
  authorization: `Bearer ${jwt.sign(claims, JWT_SECRET, { expiresIn: '1h' })}`,
});

function build(opts: { live?: boolean; suspended?: boolean } = {}) {
  process.env.JWT_SECRET = JWT_SECRET;
  process.env.ALLOW_INSECURE_COOKIES = 'false';
  process.env.FRONTEND_URL = 'https://canari.example';
  const sessions = { isLive: jest.fn(async () => opts.live ?? true) };
  const controller = new AuthController(
    { findOne: jest.fn() } as never,
    { getConfig: jest.fn(), isAccessBlockedByMaintenance: jest.fn() } as never,
    sessions as never,
    { enabled: false } as never,
    {
      erasureState: jest.fn().mockResolvedValue('none'),
      confirmAfterSignIn: jest.fn().mockResolvedValue('none'),
    } as never,
    {} as never,
    {} as never,
    {
      suspensionOf: jest
        .fn()
        .mockResolvedValue(opts.suspended ? { suspendedAt: new Date(), reason: 'x' } : null),
    } as never
  );
  return { controller, sessions };
}

describe('POST /auth/socket-ticket', () => {
  const logged: string[] = [];
  beforeEach(() => {
    logged.length = 0;
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
  });
  afterEach(() => {
    jest.restoreAllMocks();
    for (const k of ['JWT_SECRET', 'ALLOW_INSECURE_COOKIES', 'FRONTEND_URL']) delete process.env[k];
  });

  it('mints a ticket for the caller, bound to the device, that is no access token', async () => {
    const { controller } = build();
    const out = await controller.mintSocketTicket(req(bearer({ sub: 'user-a', sid: 's1' })), {
      deviceId: 'dev-1',
    });
    const claims = jwt.verify(out.ticket, JWT_SECRET) as Record<string, unknown>;
    expect(claims).toMatchObject({ sub: 'user-a', type: 'ws_ticket', dev: 'dev-1', sock: 'ws' });
    expect(typeof claims.jti).toBe('string');
    expect((claims.exp as number) - (claims.iat as number)).toBe(SOCKET_TICKET_TTL_SECONDS);
    expect(out.expiresIn).toBe(SOCKET_TICKET_TTL_SECONDS);
    expect(isAccessTokenType(claims.type)).toBe(false);
  });

  it('gives every ticket its own jti', async () => {
    const { controller } = build();
    const a = await controller.mintSocketTicket(req(bearer({ sub: 'u', sid: 's' })), {
      deviceId: 'd',
    });
    const b = await controller.mintSocketTicket(req(bearer({ sub: 'u', sid: 's' })), {
      deviceId: 'd',
    });
    expect(jwt.decode(a.ticket)).not.toEqual(jwt.decode(b.ticket));
  });

  it('refuses a ticket presented as a bearer of another route', async () => {
    const { controller } = build();
    const { ticket } = await controller.mintSocketTicket(req(bearer({ sub: 'u', sid: 's' })), {
      deviceId: 'd',
    });
    await expect(
      controller.mintSocketTicket(req({ authorization: `Bearer ${ticket}` }), { deviceId: 'd' })
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it.each([undefined, '', 'has space', 'a/b', 'x'.repeat(257), 42])(
    'refuses the device id %p',
    async (deviceId) => {
      const { controller } = build();
      await expect(
        controller.mintSocketTicket(req(bearer({ sub: 'u', sid: 's' })), { deviceId })
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  );

  it('mints nothing for an ended session, without a token, or for a refresh token', async () => {
    await expect(
      build({ live: false }).controller.mintSocketTicket(req(bearer({ sub: 'u', sid: 's' })), {
        deviceId: 'd',
      })
    ).rejects.toBeInstanceOf(UnauthorizedException);
    const { controller } = build();
    await expect(controller.mintSocketTicket(req(), { deviceId: 'd' })).rejects.toBeInstanceOf(
      UnauthorizedException
    );
    await expect(
      controller.mintSocketTicket(req(bearer({ sub: 'u', sid: 's', type: 'refresh' })), {
        deviceId: 'd',
      })
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('mints nothing for a suspended account', async () => {
    const { controller } = build({ suspended: true });
    await expect(
      controller.mintSocketTicket(req(bearer({ sub: 'u', sid: 's' })), { deviceId: 'd' })
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('never writes the ticket to a log', async () => {
    const { controller } = build();
    const { ticket } = await controller.mintSocketTicket(req(bearer({ sub: 'u', sid: 's' })), {
      deviceId: 'dev-9',
    });
    expect(logged.some((l) => l.includes('dev-9'))).toBe(true);
    expect(logged.filter((l) => l.includes(ticket))).toEqual([]);
  });
});
