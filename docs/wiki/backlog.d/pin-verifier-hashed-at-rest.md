## P1 - the PIN check value is hashed at rest: create the pepper, then switch hashed writes on

target: 1.12.7

Built: [the PIN verifier at rest](../services/chat-delivery-security-and-link-preview.md#the-pin-verifier-at-rest-2027-01-01)
(migration 276). Left:

- The secrets `PIN_VERIFIER_PEPPER` and `DEV_PIN_VERIFIER_PEPPER` exist before the release that carries
  it (the render refuses a deploy without them).
- `PIN_VERIFIER_WRITE_HASHED` is off. The lead flips it only once a release carrying the read path is
  live on all replicas and will not be rolled back.
- Reading owed - once that holds: set the variable on dev and redeploy, unlock a test account with its
  PIN on the Mi 9T, check the row reads `verifierScheme = argon2id-v1` (chat-delivery logs
  `mode: hashed writes` at boot and `upgraded to argon2id-v1` once), then flip it on prod.
- Follow-up, after one release has run with this: convert every existing `raw` row eagerly. The server
  needs only the stored value and the pepper, so no member has to unlock. The shim in
  [legacy-compatibility](../legacy-compatibility.md#a-raw-pin-verifier-row-is-compared-as-received-then-hashed-2027-01-01)
  goes with it.
