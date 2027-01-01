## P2 - Remove the old token signing (HS256) window on 2027-01-08, one week after the production deploy

target: 1.12.6

Built 2026-12-24: core-service alone signs an access token (ES256) and every verifier holds the public key
([access token keys](../access-token-keys.md), decision d of the
[hardening decisions of 2026-12-24](../decisions/2026-12-24/hardening-decisions-of-2026-12-24.md)). Built 2026-12-26: the
four derived keys have their own secrets ([why and what a rotation costs](../access-token-keys.md#the-derived-keys-have-their-own-secrets-2026-12-26)).
**Production step 2 was stored on 2026-12-31, just before the `1.12.5` stable** (the signing key plus the HS256 deadline,
[the rollout](../access-token-keys.md#the-rollout-in-the-order-that-signs-nobody-out)). The deadline is
`2027-01-03T23:27Z`: three days, not the two hours of the rollout text, because production deploys only once both stores
took the version, so the window has to outlast the wait. Production's window closes at that instant whatever the deploy
did; read it on the estate afterwards (an HS256 test token answers anonymous).

**Production deployed 2027-01-01 (00:26Z, `v1.12.5`)**: the verifiers announce the HS256 window until unix 1799018857, core logs no HS256-signing warning, and the hour after showed 0 x 401. **The removal date is therefore 2027-01-08**, one week after that deploy.

Left, and date-gated:

- **Remove the HS256 window** from every verifier one week after the PRODUCTION deploy of the `1.12.5` stable (the day
  `GET /api/version` on production first says `1.12.5`), not on a fixed date
  ([legacy-compatibility](../legacy-compatibility.md#access-tokens-signed-hs256-2026-12-24-code-removed-from-2027-01-08)).
  That ends the last read of `JWT_SECRET` in media-service, chat-gateway and call-service: drop the variable from their
  compose entries in the same change, so `JWT_SECRET` is core-service's alone (refresh tokens). Then clear
  `ACCESS_TOKEN_LEGACY_HS256_UNTIL` on both estates.
