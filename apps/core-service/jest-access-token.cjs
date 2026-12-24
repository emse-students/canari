/**
 * THE SPECS SIGN THEIR ACCESS TOKENS HS256, WHICH ONLY THE ROLLING WINDOW STILL VERIFIES.
 *
 * Since 2026-12-24 an access token is ES256 and the shared secret verifies one only while
 * `ACCESS_TOKEN_LEGACY_HS256_UNTIL` is ahead (`src/auth/access-token-keys.ts`). Most specs just need
 * a token the controller accepts, so the window is held open far ahead for them; the spec of the keys
 * (`access-token-keys.spec.ts`) passes its own environment and never reads this one.
 */
process.env.ACCESS_TOKEN_LEGACY_HS256_UNTIL = '4102444800';
