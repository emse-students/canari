import { Logger } from '@nestjs/common';

/**
 * THE SECRETS THIS SERVICE KEYS ITS OWN DERIVED KEYS WITH (docs/wiki/access-token-keys.md, "What
 * is left", settled 2026-12-26). Until then the CanaQuiz guest-token key and the VSS work MAC were
 * both derived from the platform's the platform signing secret, so a break-in at any service holding it could
 * mint a guest token or a deposit challenge. Each key now has a secret of its own, held here (and,
 * for the guest token, by chat-gateway, which verifies it) and nowhere that signs an account token.
 *
 * One name per key, never one shared by two purposes: a rotation of one must not move the other.
 */
export const GUEST_TOKEN_SECRET_ENV = 'CANAQUIZ_GUEST_TOKEN_SECRET';
export const VSS_WORK_SECRET_ENV = 'VSS_WORK_SECRET';

const logger = new Logger('OwnSecrets');

/**
 * The value of one of this service's own secrets.
 *
 * @throws Error when it is unset or empty: a key derived from nothing would sign with a known
 *   key, so there is no default and no fallback to the platform signing secret
 */
export function ownSecret(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = env[name];
  if (!value) {
    logger.error(`[own-secrets] ${name} is unset: nothing it keys can be signed or verified`);
    throw new Error(`${name} is required`);
  }
  return value;
}

/** The secret the CanaQuiz guest token is signed and verified with (shared with chat-gateway). */
export function guestTokenSecret(env: NodeJS.ProcessEnv = process.env): string {
  return ownSecret(GUEST_TOKEN_SECRET_ENV, env);
}

/** The secret the anonymous-deposit work challenge is sealed with. */
export function vssWorkSecret(env: NodeJS.ProcessEnv = process.env): string {
  return ownSecret(VSS_WORK_SECRET_ENV, env);
}

/**
 * The boot check: refuses to start without either secret, so a missing one is one loud failure at
 * boot and never a 500 on the first guest join or the first anonymous deposit.
 *
 * @throws Error naming the first missing secret
 */
export function assertOwnSecretsConfigured(env: NodeJS.ProcessEnv = process.env): void {
  logger.log('[own-secrets] checking the derived-key secrets');
  guestTokenSecret(env);
  vssWorkSecret(env);
}
