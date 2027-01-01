## P1 - the PIN check value is hashed at rest: create the pepper, then check it on dev

target: 1.12.7

Built: [the PIN verifier at rest](../services/chat-delivery-security-and-link-preview.md#the-pin-verifier-at-rest-2027-01-01)
(migration 276). Left:

- The secrets `PIN_VERIFIER_PEPPER` and `DEV_PIN_VERIFIER_PEPPER` exist before the release that carries
  it (the render refuses a deploy without them).
- On dev: unlock a test account with its PIN on the web, change the PIN, unlock again. PASS =
  chat-delivery starts (the first meeting of the Argon2 native module and the deployed image), logs
  `raw verifier of ... upgraded to argon2id-v1` once, the row reads `verifierScheme = argon2id-v1`, and
  both unlocks answer ok.
- Follow-up, after one release has run with this: convert every existing `raw` row eagerly. The server
  needs only the stored value and the pepper, so no member has to unlock. The shim in
  [legacy-compatibility](../legacy-compatibility.md#a-raw-pin-verifier-row-is-compared-as-received-then-hashed-2027-01-01)
  goes with it.
