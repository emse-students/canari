import * as crypto from 'crypto';

/**
 * THE ONE SHARED-API-KEY COMPARISON of this service: true only when `presented` equals `configured`,
 * in constant time over the bytes, and CLOSED on an empty `configured` (an unset key matches nothing).
 *
 * The shape is the repo's own for every `x-api-key` guard (core-service `ExternalController`,
 * `assertCercleApiKey`): equal lengths first, then `timingSafeEqual`. A length mismatch answers early,
 * which tells a prober the length of the secret and nothing else; the keys are high-entropy random
 * values (`openssl rand -hex 32`), never passwords, so no hash is involved (and none is wanted: a
 * password hash has a cost, a fast digest of a key is what CodeQL's `js/insufficient-password-hash`
 * flags, and neither is needed to compare two equal-length buffers).
 */
export function apiKeyMatches(
  configured: string | undefined,
  presented: string | undefined
): boolean {
  const expected = Buffer.from(configured ?? '');
  const received = Buffer.from(presented ?? '');
  return (
    expected.length > 0 &&
    received.length === expected.length &&
    crypto.timingSafeEqual(expected, received)
  );
}
