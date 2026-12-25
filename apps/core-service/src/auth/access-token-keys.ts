import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { Logger } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';

/**
 * THE KEYS OF THE ACCESS TOKEN (owner, 2026-12-24: "Cle publique / privee"; sessions.md, "Access
 * tokens are signed with a private key").
 *
 * core-service is the ONLY issuer: it signs an access token with ES256 (P-256) under
 * `ACCESS_TOKEN_SIGNING_KEY`, and every verifier - this service's own routes, media-service,
 * chat-gateway, call-service - holds the PUBLIC key alone (`ACCESS_TOKEN_PUBLIC_KEY`), so one that
 * is broken into can read tokens and never mint one. The refresh token is not an access token: it
 * stays HS256 under `JWT_SECRET` and only this service reads it.
 *
 * THE ROLLING WINDOW. A token signed the old way (HS256 under `JWT_SECRET`) lives at most one hour
 * ({@link ACCESS_TOKEN_TTL_SECONDS}); nobody is signed out for the change. While
 * `ACCESS_TOKEN_LEGACY_HS256_UNTIL` (unix seconds) is in the future an HS256 access token is still
 * verified; at that instant and after, it is refused. Until `ACCESS_TOKEN_SIGNING_KEY` is set,
 * core-service itself keeps SIGNING HS256 (step 1 of the rollout: verifiers first, signer second),
 * and THAT state has no clock: the window is the explicit value `open` (no deadline), so a step 2
 * that slips can never close the estate. A numeric deadline is only accepted beside a signing key
 * (step 2 sets it to the deploy plus two hours), and a signer with no key refuses to start on one:
 * "no key and a closed window" is unreachable at runtime. The shim and its removal date:
 * docs/wiki/legacy-compatibility.md.
 */

const logger = new Logger('AccessTokenKeys');

/** How an access token is signed once the private key is configured. */
export const ACCESS_TOKEN_ALGORITHM = 'ES256' as const;

/** The furthest ahead the window's deadline may be set: 30 days (a milliseconds value is a typo). */
export const MAX_WINDOW_AHEAD_SECONDS = 30 * 24 * 3600;

/** Whether `key` is an elliptic-curve key on P-256, the one curve ES256 means. */
function isP256(key: KeyObject): boolean {
  return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
}

/**
 * The line that names the gap between the HS256 window and the missing signing key, so it is seen
 * before it bites: while core-service signs HS256, the instant the window closes every verifier
 * refuses what it signs.
 */
export function signingGapReport(legacy: AccessTokenKeys['legacy'], nowSec: number): string {
  if (!legacy) return 'No HS256 window is open and no signing key is set: nothing can be signed.';
  if (legacy.local) {
    return 'The HS256 window is held open by the local override and no signing key is set.';
  }
  if (legacy.untilSec >= Number.MAX_SAFE_INTEGER) {
    return 'The HS256 window is open with no deadline and no signing key is set (rollout step 1).';
  }
  const hours = Math.floor((legacy.untilSec - nowSec) / 3600);
  if (hours < 0) return 'The HS256 window has CLOSED and no signing key is set.';
  return `HS256 window closes in ${hours} h and no signing key is set.`;
}

/** The keys one process holds. */
export interface AccessTokenKeys {
  /** The issuer's public key, or null on an estate still inside the window with none configured. */
  publicKey: KeyObject | null;
  /** The signing key: set on core-service alone, once the rollout reaches step 2. */
  privateKey: KeyObject | null;
  /**
   * The old shared secret and the instant it stops being honoured; null when no window is open.
   * `local` marks the local/test override (LOCAL_FOREVER), so a report names the right cause.
   */
  legacy: { secret: string; untilSec: number; local?: boolean } | null;
}

/** Why a token was refused, so a caller can log the cause and answer 401 either way. */
export class AccessTokenRefusal extends Error {
  constructor(
    readonly reason:
      | 'malformed'
      | 'algorithm'
      | 'legacy-window-closed'
      | 'no-public-key'
      | 'signing-unavailable'
      | 'signature'
      | 'expired',
    message: string
  ) {
    super(message);
    this.name = 'AccessTokenRefusal';
  }
}

/**
 * Reads the keys from `env`.
 *
 * @param options.signs false for a process that only verifies (the other services' shape; specs)
 * @throws Error on a malformed value, on a public key that is not the signing key's, and on an
 *   estate that could verify (or, for the signer, sign) nothing - the caller refuses to start.
 */
export function loadAccessTokenKeys(
  env: NodeJS.ProcessEnv,
  nowSec: number,
  options: { signs?: boolean } = {}
): AccessTokenKeys {
  const signs = options.signs ?? true;
  logger.debug('[access-token] reading the keys');
  const secret = env.JWT_SECRET;
  const untilRaw = env.ACCESS_TOKEN_LEGACY_HS256_UNTIL?.trim();
  let untilSec: number | null = null;
  let numericDeadline = false;
  if (env.ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER === '1') {
    // The local stack and the specs only: production's compose and deploy render never carry it.
    logger.warn('[access-token] HS256 window held open for ever (local/test override)');
    untilSec = Number.MAX_SAFE_INTEGER;
  } else if (untilRaw === 'open') {
    // Rollout step 1: the window has no deadline, it stays open until a signing key exists.
    logger.warn('[access-token] HS256 window is open with no deadline (rollout step 1)');
    untilSec = Number.MAX_SAFE_INTEGER;
  } else if (untilRaw) {
    // Judged whatever JWT_SECRET holds, so an empty secret never hides a typo.
    if (!/^\d+$/.test(untilRaw)) {
      throw new Error(
        `ACCESS_TOKEN_LEGACY_HS256_UNTIL=${untilRaw} is neither "open" nor unix seconds`
      );
    }
    numericDeadline = true;
    untilSec = Number(untilRaw);
    if (untilSec > nowSec + MAX_WINDOW_AHEAD_SECONDS) {
      throw new Error(
        `ACCESS_TOKEN_LEGACY_HS256_UNTIL=${untilRaw} is more than 30 days ahead (a milliseconds value?)`
      );
    }
  }
  let legacy: AccessTokenKeys['legacy'] = null;
  if (untilSec !== null) {
    if (!secret) {
      // A window with no secret to verify it under is a misconfiguration to STOP on, never a quiet
      // "no legacy token verifies": the estate would sign everybody out unseen.
      logger.error('[access-token] a HS256 window is set but JWT_SECRET is empty');
      throw new Error(
        'a HS256 window is set (ACCESS_TOKEN_LEGACY_HS256_UNTIL) but JWT_SECRET is empty'
      );
    }
    legacy = { secret, untilSec, local: env.ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER === '1' };
  }
  const windowOpen = legacy !== null && nowSec < legacy.untilSec;

  let privateKey: KeyObject | null = null;
  const privateB64 = env.ACCESS_TOKEN_SIGNING_KEY?.trim();
  if (privateB64) {
    privateKey = createPrivateKey({
      key: Buffer.from(privateB64, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
    if (!isP256(privateKey)) throw new Error('ACCESS_TOKEN_SIGNING_KEY is not a P-256 key');
  }

  let publicKey: KeyObject | null = null;
  const publicB64 = env.ACCESS_TOKEN_PUBLIC_KEY?.trim();
  if (publicB64) {
    publicKey = createPublicKey({
      key: Buffer.from(publicB64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (!isP256(publicKey)) throw new Error('ACCESS_TOKEN_PUBLIC_KEY is not a P-256 key');
  }
  if (privateKey) {
    const derived = createPublicKey(privateKey);
    if (publicKey && !derived.equals(publicKey)) {
      throw new Error('ACCESS_TOKEN_PUBLIC_KEY is not the public half of ACCESS_TOKEN_SIGNING_KEY');
    }
    publicKey = derived;
    if (untilRaw === 'open' && env.ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER !== '1') {
      // `open` is rollout step 1, which has no signing key. Beside one it would leave HS256 accepted
      // for ever next to ES256 (the render refuses it too; this is the hand-edited .env).
      throw new Error(
        'ACCESS_TOKEN_LEGACY_HS256_UNTIL=open is only for step 1: with ACCESS_TOKEN_SIGNING_KEY set, give a deadline or clear it'
      );
    }
  }

  if (!publicKey && !windowOpen) {
    throw new Error(
      'no way to verify an access token: ACCESS_TOKEN_PUBLIC_KEY is unset and the HS256 window (ACCESS_TOKEN_LEGACY_HS256_UNTIL) is not open'
    );
  }
  if (signs && !privateKey && (!windowOpen || numericDeadline)) {
    // The signer with no key signs HS256 and must never see that window close: only the explicit
    // deadline-free `open` state is allowed, a numeric one waits for the signing key (step 2).
    throw new Error(
      'ACCESS_TOKEN_SIGNING_KEY is unset: ACCESS_TOKEN_LEGACY_HS256_UNTIL must be "open" (no deadline) until it is set, or this service could sign no access token once the window closed'
    );
  }
  if (signs && !privateKey) {
    logger.warn(
      `[access-token] ACCESS_TOKEN_SIGNING_KEY is unset: access tokens are still signed HS256 (rollout step 1). ${signingGapReport(legacy, nowSec)}`
    );
  }
  if (windowOpen) {
    logger.warn(
      `[access-token] HS256 access tokens are still accepted until unix ${legacy?.untilSec} (rolling window)`
    );
  }
  return { publicKey, privateKey, legacy };
}

let cached: { fingerprint: string; keys: AccessTokenKeys } | null = null;

/**
 * The keys of this process: parsed once per distinct environment (the four variables that decide
 * them), so a request path never re-parses a DER key and a test that changes the environment reads
 * its own.
 */
export function accessTokenKeys(env: NodeJS.ProcessEnv = process.env): AccessTokenKeys {
  const fingerprint = [
    env.JWT_SECRET,
    env.ACCESS_TOKEN_SIGNING_KEY,
    env.ACCESS_TOKEN_PUBLIC_KEY,
    env.ACCESS_TOKEN_LEGACY_HS256_UNTIL,
    env.ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER,
  ].join('|');
  if (cached?.fingerprint !== fingerprint) {
    cached = { fingerprint, keys: loadAccessTokenKeys(env, Math.floor(Date.now() / 1000)) };
  }
  return cached.keys;
}

/** Reports are rate-limited to one an hour, each kind apart; the rest are counted. */
const GAP_REPORT_INTERVAL_SECONDS = 3600;
let lastGapReportSec = 0;
let lastCannotSignSec = 0;
let cannotSignSuppressed = 0;

/** Test hook: forgets the rate-limit state of the gap and CANNOT SIGN lines. */
export function resetGapReportForTests(): void {
  lastGapReportSec = 0;
  lastCannotSignSec = 0;
  cannotSignSuppressed = 0;
}

/**
 * Whether {@link signAccessJwt} would succeed at `nowSec`. A caller asks BEFORE it writes anything
 * (a rotated session, a session row), so a refused signature leaves no orphan behind.
 */
export function canSignAccessJwt(keys: AccessTokenKeys, nowSec: number): boolean {
  return Boolean(keys.privateKey) || (keys.legacy !== null && nowSec < keys.legacy.untilSec);
}

/**
 * Signs an access token at `nowSec`: ES256 under the private key, or - until the rollout reaches it -
 * HS256 under `JWT_SECRET`, and only while the window is open.
 *
 * With no private key and the window closed, every verifier would refuse what is signed (a 401,
 * renew, 401 loop for everybody): so it signs NOTHING, says so at ERROR, and refuses with a typed
 * {@link AccessTokenRefusal}. Within a day of that, an hourly warning names the gap.
 *
 * @throws AccessTokenRefusal('signing-unavailable') past the deadline with no private key
 */
export function signAccessJwt(
  keys: AccessTokenKeys,
  claims: Record<string, unknown>,
  secret: string,
  expiresInSeconds: number,
  nowSec: number
): string {
  if (keys.privateKey) {
    return jwt.sign(claims, keys.privateKey, {
      algorithm: ACCESS_TOKEN_ALGORITHM,
      expiresIn: expiresInSeconds,
    });
  }
  if (!keys.legacy || nowSec >= keys.legacy.untilSec) {
    const report = signingGapReport(keys.legacy, nowSec);
    if (nowSec - lastCannotSignSec >= GAP_REPORT_INTERVAL_SECONDS) {
      logger.error(
        `[access-token] CANNOT SIGN an access token: ${report} (${cannotSignSuppressed} further refusals since the last line)`
      );
      lastCannotSignSec = nowSec;
      cannotSignSuppressed = 0;
    } else {
      cannotSignSuppressed += 1;
    }
    throw new AccessTokenRefusal('signing-unavailable', report);
  }
  if (
    keys.legacy.untilSec - nowSec < 24 * 3600 &&
    nowSec - lastGapReportSec >= GAP_REPORT_INTERVAL_SECONDS
  ) {
    lastGapReportSec = nowSec;
    logger.warn(
      `[access-token] signing HS256 without a private key: ${signingGapReport(keys.legacy, nowSec)}`
    );
  }
  return jwt.sign(claims, secret, { algorithm: 'HS256', expiresIn: expiresInSeconds });
}

/**
 * Verifies an access token at `nowSec`: ES256 under the public key, HS256 under the secret only
 * inside the rolling window. Does not look at `type` - the caller's allowlist does.
 *
 * @throws AccessTokenRefusal for every refusal
 */
export function verifyAccessJwt<T extends object>(
  keys: AccessTokenKeys,
  token: string,
  nowSec: number,
  options: { ignoreExpiration?: boolean } = {}
): T {
  const decoded = jwt.decode(token, { complete: true });
  if (!decoded || typeof decoded === 'string') {
    throw new AccessTokenRefusal('malformed', 'not a JWT');
  }
  const alg = decoded.header.alg;
  const common = { clockTimestamp: nowSec, ignoreExpiration: options.ignoreExpiration ?? false };
  try {
    if (alg === ACCESS_TOKEN_ALGORITHM) {
      if (!keys.publicKey) {
        throw new AccessTokenRefusal('no-public-key', 'no public key configured');
      }
      return jwt.verify(token, keys.publicKey, {
        ...common,
        algorithms: [ACCESS_TOKEN_ALGORITHM],
      }) as T;
    }
    if (alg === 'HS256') {
      if (!keys.legacy || nowSec >= keys.legacy.untilSec) {
        throw new AccessTokenRefusal(
          'legacy-window-closed',
          'an HS256 access token after the rolling window'
        );
      }
      return jwt.verify(token, keys.legacy.secret, { ...common, algorithms: ['HS256'] }) as T;
    }
  } catch (e) {
    if (e instanceof AccessTokenRefusal) throw e;
    const expired = e instanceof jwt.TokenExpiredError;
    throw new AccessTokenRefusal(expired ? 'expired' : 'signature', (e as Error).message);
  }
  throw new AccessTokenRefusal('algorithm', `algorithm ${String(alg)} is not accepted`);
}
