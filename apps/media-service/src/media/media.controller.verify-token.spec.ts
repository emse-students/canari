/// <reference types="jest" />

/**
 * A service that could verify nothing (no public key, no open HS256 window) is the media service's own
 * misconfiguration: the bearer check answers 500,
 * never a 401 a client would read as its session ending (2026-11-12, the same rule as the
 * `INTERNAL_SHARED_SECRET` guards of core-, social- and chat-delivery-service).
 */
import { InternalServerErrorException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { MediaController } from './media.controller';
import { MediaService } from './media.service';

const controller = new MediaController(
  Object.create(MediaService.prototype) as MediaService,
  {} as never,
  {} as never
);
const verify = (r: Request) =>
  (controller as unknown as { verifyToken: (r: Request) => string }).verifyToken(r);
const bearer = { headers: { authorization: 'Bearer a.b.c' } } as unknown as Request;

const KEY_VARS = [
  'JWT_SECRET',
  'ACCESS_TOKEN_PUBLIC_KEY',
  'ACCESS_TOKEN_LEGACY_HS256_UNTIL',
  'ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER',
];
const prev = Object.fromEntries(KEY_VARS.map((k) => [k, process.env[k]]));
afterEach(() => {
  for (const k of KEY_VARS) {
    if (prev[k] === undefined) delete process.env[k];
    else process.env[k] = prev[k];
  }
});

describe('MediaController bearer check', () => {
  it('answers 500 when there is no way to verify a token', () => {
    delete process.env.ACCESS_TOKEN_PUBLIC_KEY;
    delete process.env.ACCESS_TOKEN_LEGACY_HS256_UNTIL;
    delete process.env.ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER;
    expect(() => verify(bearer)).toThrow(InternalServerErrorException);
  });

  it('still answers 401 for a missing bearer, a caller fault', () => {
    expect(() => verify({ headers: {} } as unknown as Request)).toThrow(UnauthorizedException);
  });
});
