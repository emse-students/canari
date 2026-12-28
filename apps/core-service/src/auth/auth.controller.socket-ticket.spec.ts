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
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyAccessJwt } from './access-token-keys';
import { signSocketTicket } from './socket-ticket';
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

  it('mints a mail relay ticket with no device and its own socket, no device needed', async () => {
    const { controller } = build();
    const out = await controller.mintSocketTicket(req(bearer({ sub: 'user-a', sid: 's1' })), {
      sock: 'mail',
    });
    const claims = jwt.verify(out.ticket, JWT_SECRET) as Record<string, unknown>;
    expect(claims).toMatchObject({ sub: 'user-a', type: 'ws_ticket', sock: 'mail' });
    expect(claims).not.toHaveProperty('dev');
    expect(isAccessTokenType(claims.type)).toBe(false);
  });

  it('mints a call socket ticket with no device and its own socket', async () => {
    const { controller } = build();
    const out = await controller.mintSocketTicket(req(bearer({ sub: 'user-a', sid: 's1' })), {
      sock: 'call',
    });
    const claims = jwt.verify(out.ticket, JWT_SECRET) as Record<string, unknown>;
    expect(claims).toMatchObject({ sub: 'user-a', type: 'ws_ticket', sock: 'call' });
    expect(claims).not.toHaveProperty('dev');
    expect(isAccessTokenType(claims.type)).toBe(false);
  });

  it.each(['calls', 42, '', {}])('refuses the socket %p', async (sock) => {
    const { controller } = build();
    await expect(
      controller.mintSocketTicket(req(bearer({ sub: 'u', sid: 's' })), { deviceId: 'd', sock })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(['mail', 'call'])(
    'mints no %s ticket for an ended session or a suspended account',
    async (sock) => {
      await expect(
        build({ live: false }).controller.mintSocketTicket(req(bearer({ sub: 'u', sid: 's' })), {
          sock,
        })
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        build({ suspended: true }).controller.mintSocketTicket(
          req(bearer({ sub: 'u', sid: 's' })),
          { sock }
        )
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  );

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

describe('the ES256 ticket contract (libs/contracts/socket-ticket-es256.json)', () => {
  const vector = JSON.parse(
    readFileSync(join(__dirname, '../../../../libs/contracts/socket-ticket-es256.json'), 'utf8')
  );

  it('verifies under its public key with exactly the claims signSocketTicket writes', () => {
    const publicKey = createPublicKey({
      key: Buffer.from(vector.publicKeySpkiDerBase64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    const claims = verifyAccessJwt<Record<string, unknown>>(
      { publicKey, privateKey: null, legacy: null },
      vector.ticket,
      vector.expiresAt - 10
    );
    expect(claims).toMatchObject({
      sub: vector.subject,
      type: 'ws_ticket',
      jti: vector.jti,
      dev: vector.deviceId,
      sock: 'ws',
    });

    // The shape the signer writes today: same claim names as the contract, or the gateway breaks.
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const fresh = jwt.decode(
      signSocketTicket(
        { publicKey: pair.publicKey, privateKey: pair.privateKey, legacy: null },
        'unused',
        'u',
        'd',
        0
      )
    ) as Record<string, unknown>;
    expect(Object.keys(fresh).sort()).toEqual(
      Object.keys(jwt.decode(vector.ticket) as object).sort()
    );
  });
});

describe('the ES256 call ticket contract (libs/contracts/call-socket-ticket-es256.json)', () => {
  const vector = JSON.parse(
    readFileSync(
      join(__dirname, '../../../../libs/contracts/call-socket-ticket-es256.json'),
      'utf8'
    )
  );

  it('verifies under its public key with the claims a call ticket carries: sock call, no dev', () => {
    const publicKey = createPublicKey({
      key: Buffer.from(vector.publicKeySpkiDerBase64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    const claims = verifyAccessJwt<Record<string, unknown>>(
      { publicKey, privateKey: null, legacy: null },
      vector.ticket,
      vector.expiresAt - 10
    );
    expect(claims).toMatchObject({
      sub: vector.subject,
      type: 'ws_ticket',
      jti: vector.jti,
      sock: 'call',
    });
    expect(claims).not.toHaveProperty('dev');
  });
});
