import { createPublicKey, type KeyObject } from 'node:crypto';
import { Logger } from '@nestjs/common';

/**
 * THE KEYS AN ACCESS TOKEN IS VERIFIED WITH (owner, 2026-12-24: "Cle publique / privee").
 *
 * core-service signs an access token with ES256 and this service holds the PUBLIC key alone
 * (`ACCESS_TOKEN_PUBLIC_KEY`, SPKI DER in base64), so a break-in here can read tokens and never mint
 * one. For the rolling window only, an HS256 token signed with the old shared `JWT_SECRET` is still
 * verified while `ACCESS_TOKEN_LEGACY_HS256_UNTIL` (unix seconds, or `open` for the deadline-free
 * step 1 of the rollout) is ahead of the request's clock; at that instant and after, it is refused. The shim and its removal date:
 * docs/wiki/legacy-compatibility.md. Mirrors core-service's `access-token-keys.ts`.
 */

const logger = new Logger('AccessKeys');

/** The furthest ahead the window's deadline may be set: 30 days (a milliseconds value is a typo). */
export const MAX_WINDOW_AHEAD_SECONDS = 30 * 24 * 3600;

/** The keys one process verifies with. */
export interface AccessKeys {
  /** The issuer's public key, or null while an estate is still inside the window with none set. */
  publicKey: KeyObject | null;
  /** The old shared secret and the instant it stops being honoured; null when no window is open. */
  legacy: { secret: string; untilSec: number } | null;
}

/**
 * Reads the keys from `env`.
 *
 * @throws Error on a malformed value, or on an estate that could verify NOTHING (no public key and
 *   no open window): the caller answers 500, which is this service's misconfiguration and never a 401.
 */
export function loadAccessKeys(env: NodeJS.ProcessEnv, nowSec: number): AccessKeys {
  logger.debug('[access-keys] reading the verification keys');
  let legacy: AccessKeys['legacy'] = null;
  const untilRaw = env.ACCESS_TOKEN_LEGACY_HS256_UNTIL?.trim();
  let untilSec: number | null = null;
  if (env.ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER === '1') {
    // The local stack and the specs only: production's compose and deploy render never carry it.
    logger.warn('[access-keys] HS256 window held open for ever (local/test override)');
    untilSec = Number.MAX_SAFE_INTEGER;
  } else if (untilRaw === 'open') {
    // Rollout step 1: the window has no deadline, it stays open until a signing key exists.
    logger.warn('[access-keys] HS256 window is open with no deadline (rollout step 1)');
    untilSec = Number.MAX_SAFE_INTEGER;
  } else if (untilRaw) {
    // Judged whatever JWT_SECRET holds, so an empty secret never hides a typo.
    if (!/^\d+$/.test(untilRaw)) {
      throw new Error(
        `ACCESS_TOKEN_LEGACY_HS256_UNTIL=${untilRaw} is neither "open" nor unix seconds`
      );
    }
    untilSec = Number(untilRaw);
    if (untilSec > nowSec + MAX_WINDOW_AHEAD_SECONDS) {
      throw new Error(
        `ACCESS_TOKEN_LEGACY_HS256_UNTIL=${untilRaw} is more than 30 days ahead (a milliseconds value?)`
      );
    }
  }
  if (untilSec !== null) {
    if (!env.JWT_SECRET) {
      // A window with no secret to verify it under is a misconfiguration to STOP on, never a quiet
      // "no legacy token verifies".
      logger.error('[access-keys] a HS256 window is set but JWT_SECRET is empty');
      throw new Error(
        'a HS256 window is set (ACCESS_TOKEN_LEGACY_HS256_UNTIL) but JWT_SECRET is empty'
      );
    }
    legacy = { secret: env.JWT_SECRET, untilSec };
  }
  let publicKey: KeyObject | null = null;
  const publicB64 = env.ACCESS_TOKEN_PUBLIC_KEY?.trim();
  if (publicB64) {
    publicKey = createPublicKey({
      key: Buffer.from(publicB64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    if (
      publicKey.asymmetricKeyType !== 'ec' ||
      publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
    ) {
      throw new Error('ACCESS_TOKEN_PUBLIC_KEY is not a P-256 key');
    }
  }
  const windowOpen = legacy !== null && nowSec < legacy.untilSec;
  if (!publicKey && !windowOpen) {
    throw new Error(
      'no way to verify an access token: ACCESS_TOKEN_PUBLIC_KEY is unset and the HS256 window (ACCESS_TOKEN_LEGACY_HS256_UNTIL) is not open'
    );
  }
  if (windowOpen) {
    logger.warn(
      `[access-keys] HS256 access tokens are still accepted until unix ${legacy?.untilSec} (rolling window)`
    );
  }
  return { publicKey, legacy };
}

let cached: { fingerprint: string; keys: AccessKeys } | null = null;

/**
 * The keys of this process: parsed once per distinct environment (the three variables that decide
 * them), so a request never re-parses a DER key and a spec that changes the environment reads its own.
 *
 * @throws Error as {@link loadAccessKeys}
 */
export function accessKeys(env: NodeJS.ProcessEnv = process.env): AccessKeys {
  const fingerprint = [
    env.JWT_SECRET,
    env.ACCESS_TOKEN_PUBLIC_KEY,
    env.ACCESS_TOKEN_LEGACY_HS256_UNTIL,
    env.ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER,
  ].join('|');
  if (cached?.fingerprint !== fingerprint) {
    cached = { fingerprint, keys: loadAccessKeys(env, Math.floor(Date.now() / 1000)) };
  }
  return cached.keys;
}
