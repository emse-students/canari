## P2 - Access tokens: drop the HS256 window (d, what is left)

target: 1.12.5

Built 2026-12-24: core-service alone signs an access token (ES256) and every verifier holds the public key
([access token keys](../access-token-keys.md), decision d of the
[hardening decisions of 2026-12-24](../decisions/2026-12-24/hardening-decisions-of-2026-12-24.md)). Built 2026-12-26: the
four derived keys have their own secrets ([why and what a rotation costs](../access-token-keys.md#the-derived-keys-have-their-own-secrets-2026-12-26)).
Left, and date-gated:

- **Remove the HS256 window** from every verifier from 2027-01-07, once it has been closed on production for a week
  ([legacy-compatibility](../legacy-compatibility.md#access-tokens-signed-hs256-2026-12-24-window-closed-by-the-lead-code-removed-from-2027-01-07)).
  That ends the last read of `JWT_SECRET` in media-service, chat-gateway and call-service: drop the variable from their
  compose entries in the same change, so `JWT_SECRET` is core-service's alone (refresh tokens).
