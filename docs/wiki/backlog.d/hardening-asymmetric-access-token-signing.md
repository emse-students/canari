## P2 - Access tokens: give the derived keys their own secrets, then drop the HS256 window (d, what is left)

target: 1.12.5

Built 2026-12-24: core-service alone signs an access token (ES256) and every verifier holds the public key
([access token keys](../access-token-keys.md), decision d of the
[hardening decisions of 2026-12-24](../decisions/2026-12-24/hardening-decisions-of-2026-12-24.md)). Left:

- **`JWT_SECRET` is still in five services**, for keys DERIVED from it: media-service (the erased-owner key; a rotation
  forgets the record), chat-gateway (the CanaQuiz guest-token key and the usage key; a rotation restarts the census),
  social-service (the guest-token mint and the VSS work MAC). Give each its own secret, so `JWT_SECRET` is core-service's
  alone (refresh tokens), and call-service stops holding it. Each is its own slice with its own continuity question.
- **Remove the HS256 window** from every verifier from 2027-01-07, once it has been closed on production for a week
  ([legacy-compatibility](../legacy-compatibility.md#access-tokens-signed-hs256-2026-12-24-window-closed-by-the-lead-code-removed-from-2027-01-07)).
