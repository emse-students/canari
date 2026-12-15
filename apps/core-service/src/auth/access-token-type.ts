/**
 * Whether a token's `type` claim is an ACCESS token's: absent (what the one issuer mints) or
 * `"access"`. AN ALLOWLIST, never a denylist of the kinds known today: every token of this platform
 * is signed from the same root secret family, so a new kind (the refresh token, the CanaQuiz guest
 * game token) must be refused here BY DEFAULT, not by someone remembering to add it to a list.
 * media-service (`access-token.ts`) and chat-gateway (`decode_access_claims`) read the same rule.
 */
export function isAccessTokenType(type: unknown): boolean {
  return type === undefined || type === 'access';
}
