import { ForbiddenException } from '@nestjs/common';
import { apiKeyMatches } from '../common/api-key-matches';
import { publicAreaRefusal } from '../common/public-refusal-codes';

/**
 * THE ONE CREDENTIAL LE CERCLE PRESENTS TO CANARI: `X-Api-Key`, matched against `CERCLE_API_KEY`
 * (Le Cercle's `CANARI_API_KEY`), the gate of the read-only `cotisant-status`. Read at each call,
 * so a rotated key needs no restart, and kept out of the controller so it is tested on its own.
 *
 * Timing-safe, and CLOSED on an unset key: an empty expected value refuses everything.
 *
 * @throws ForbiddenException unless `key` matches
 */
export function assertCercleApiKey(key: string | undefined): void {
  if (!apiKeyMatches(process.env.CERCLE_API_KEY, key)) {
    throw new ForbiddenException(publicAreaRefusal('PUBLIC_API_KEY_INVALID'));
  }
}
