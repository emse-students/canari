import type { LydiaCredentialsSource } from '../payment/lydia-payment-provider';

/** A credentials source answering a fixed Provider pair, for specs (production reads the vault). */
export function fixedLydiaCredentials(
  providerToken: string | null = null,
  providerPrivateToken: string | null = null
): LydiaCredentialsSource {
  return async () => ({ providerToken, providerPrivateToken });
}
