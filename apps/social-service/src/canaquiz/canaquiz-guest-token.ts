import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The GUEST GAME TOKEN of CanaQuiz: what a visitor with no account holds to be a player. It is an
 * HS256 JWT signed with the platform's `JWT_SECRET`, so chat-gateway (which holds the same secret)
 * verifies it with the machinery it already has, and it is NOT an access token: its `type` claim is
 * `quiz_guest`, which core-service and every other service refuse (`type` must be absent or `access`),
 * and which the gateway admits only to a receive-only game socket. It names ONE player of ONE game and
 * lives no longer than a game may live (`CANAQUIZ_STALE_GAME_MS`). The names are one shared contract
 * (`libs/contracts/canaquiz-guest-token.json`) that the gateway's tests read as well.
 */
export interface GuestTokenClaims {
  gameId: string;
  playerId: string;
}

export interface GuestTokenContract {
  type: string;
  subjectPrefix: string;
}

/** Reads the shared contract: the spec and the gateway's tests assert the same two names. */
export function readGuestTokenContract(): GuestTokenContract {
  const file = join(
    __dirname,
    '..',
    '..',
    '..',
    '..',
    'libs',
    'contracts',
    'canaquiz-guest-token.json'
  );
  return JSON.parse(readFileSync(file, 'utf8')) as GuestTokenContract;
}

const CONTRACT: GuestTokenContract = { type: 'quiz_guest', subjectPrefix: 'qg:' };

/** The routing subject a guest's events are addressed to (the gateway keys sockets by `sub`). */
export function guestSubject(playerId: string): string {
  return `${CONTRACT.subjectPrefix}${playerId}`;
}

const b64 = (input: Buffer | string): string => Buffer.from(input).toString('base64url');

const sign = (data: string, secret: string): Buffer =>
  createHmac('sha256', secret).update(data).digest();

/** Mints a token for a player; `nowMs` is the injected clock, `ttlMs` the life of the token. */
export function mintGuestToken(
  claims: GuestTokenClaims,
  secret: string,
  nowMs: number,
  ttlMs: number
): string {
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64(
    JSON.stringify({
      sub: guestSubject(claims.playerId),
      type: CONTRACT.type,
      gid: claims.gameId,
      iat: Math.floor(nowMs / 1000),
      exp: Math.floor((nowMs + ttlMs) / 1000),
    })
  );
  return `${header}.${payload}.${b64(sign(`${header}.${payload}`, secret))}`;
}

/**
 * Reads a token: the claims when the signature, the algorithm, the `type`, the subject shape and the
 * expiry all hold, null otherwise. A token that fails is never described to its sender (one reason
 * for every refusal); the caller logs the refusal.
 */
export function readGuestToken(
  token: string | undefined,
  secret: string,
  nowMs: number
): GuestTokenClaims | null {
  if (!token || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
      alg?: string;
    };
    if (header.alg !== 'HS256') return null;
    const given = Buffer.from(parts[2], 'base64url');
    const expected = sign(`${parts[0]}.${parts[1]}`, secret);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const body = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      sub?: unknown;
      type?: unknown;
      gid?: unknown;
      exp?: unknown;
    };
    if (body.type !== CONTRACT.type) return null;
    if (typeof body.exp !== 'number' || body.exp * 1000 <= nowMs) return null;
    if (typeof body.gid !== 'string' || typeof body.sub !== 'string') return null;
    if (!body.sub.startsWith(CONTRACT.subjectPrefix)) return null;
    return { gameId: body.gid, playerId: body.sub.slice(CONTRACT.subjectPrefix.length) };
  } catch {
    return null;
  }
}
