/// <reference types="jest" />

import { UnauthorizedException } from '@nestjs/common';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { Request } from 'express';
import * as jwt from 'jsonwebtoken';
import { AuthController } from './auth.controller';
import type { AuthSessionsService } from './auth-sessions.service';

/**
 * THE ACCESS TOKEN IS ES256, SIGNED BY THIS SERVICE ALONE (owner, 2026-12-24). What the controller
 * does with the keys: it signs ES256 once the private key is set, verifies ES256 on its own routes,
 * refuses a token of a non-issuer, and honours an HS256 token only inside the rolling window - read
 * by an injected clock (`Date.now`), never the wall.
 */

const JWT_SECRET = 'test-secret-not-the-production-one';
const SID = '0a0a0a0a-0000-4000-8000-0000000000a1';
const NOW_MS = 1_800_000_000_000;

const issuer = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const stranger = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const b64 = (k: KeyObject, type: 'pkcs8' | 'spki') =>
  k.export({ type, format: 'der' }).toString('base64');

const bearerReq = (token: string) =>
  ({
    cookies: {},
    headers: { authorization: `Bearer ${token}`, 'user-agent': 'jest' },
    get: () => undefined,
    socket: { remoteAddress: '127.0.0.1' },
  }) as unknown as Request;

function build(): { controller: AuthController; listForUser: jest.Mock } {
  process.env.JWT_SECRET = JWT_SECRET;
  process.env.NODE_ENV = 'test';
  process.env.ALLOW_INSECURE_COOKIES = 'false';
  const listForUser = jest.fn().mockResolvedValue([]);
  const sessions = {
    isLive: jest.fn().mockResolvedValue(true),
    listForUser,
  } as unknown as AuthSessionsService;
  const controller = new AuthController(
    { findOne: jest.fn() } as never,
    { getConfig: jest.fn().mockResolvedValue({}) } as never,
    sessions,
    { enabled: false } as never,
    { erasureState: jest.fn().mockResolvedValue('none') } as never,
    {} as never,
    {} as never,
    { suspensionOf: jest.fn().mockResolvedValue(null) } as never
  );
  return { controller, listForUser };
}

describe('AuthController access tokens (ES256)', () => {
  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW_MS);
    process.env.ACCESS_TOKEN_SIGNING_KEY = b64(issuer.privateKey, 'pkcs8');
    process.env.ACCESS_TOKEN_PUBLIC_KEY = b64(issuer.publicKey, 'spki');
    // The window is closed by default here: each case that needs it opens it.
    delete process.env.ACCESS_TOKEN_LEGACY_HS256_UNTIL;
    delete process.env.ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.JWT_SECRET;
    delete process.env.ALLOW_INSECURE_COOKIES;
    delete process.env.ACCESS_TOKEN_SIGNING_KEY;
    delete process.env.ACCESS_TOKEN_PUBLIC_KEY;
    delete process.env.ACCESS_TOKEN_LEGACY_HS256_UNTIL;
    process.env.ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER = '1';
  });

  const claims = { sub: 'user-1', type: 'access', sid: SID, iat: NOW_MS / 1000 };

  it('verifies a token of the issuer on a route that reads the token itself', async () => {
    const { controller, listForUser } = build();
    const token = jwt.sign(claims, issuer.privateKey, {
      algorithm: 'ES256',
      expiresIn: 3600,
    });
    await controller.listSessions(bearerReq(token));
    expect(listForUser).toHaveBeenCalledWith('user-1');
  });

  it('refuses a token signed by a non-issuer', async () => {
    const { controller, listForUser } = build();
    const forged = jwt.sign(claims, stranger.privateKey, {
      algorithm: 'ES256',
      expiresIn: 3600,
    });
    await expect(controller.listSessions(bearerReq(forged))).rejects.toThrow(UnauthorizedException);
    expect(listForUser).not.toHaveBeenCalled();
  });

  it('accepts a legacy HS256 token inside the window and refuses it once the window is over', async () => {
    const until = NOW_MS / 1000 + 600;
    process.env.ACCESS_TOKEN_LEGACY_HS256_UNTIL = String(until);
    const { controller, listForUser } = build();
    const legacy = jwt.sign(claims, JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: 7200,
    });
    await controller.listSessions(bearerReq(legacy));
    expect(listForUser).toHaveBeenCalledTimes(1);

    // The clock moves to the window's end: the same token is a stranger's.
    (Date.now as jest.Mock).mockReturnValue(until * 1000);
    await expect(controller.listSessions(bearerReq(legacy))).rejects.toThrow(UnauthorizedException);
    expect(listForUser).toHaveBeenCalledTimes(1);
  });

  it('refuses an HS256 token on an estate that never opened a window', async () => {
    const { controller, listForUser } = build();
    const legacy = jwt.sign(claims, JWT_SECRET, {
      algorithm: 'HS256',
      expiresIn: 7200,
    });
    await expect(controller.listSessions(bearerReq(legacy))).rejects.toThrow(UnauthorizedException);
    expect(listForUser).not.toHaveBeenCalled();
  });
});
