### Security - the server can keep a peppered Argon2id of the PIN check value

It reads both forms; hashed writes start when `PIN_VERIFIER_WRITE_HASHED` is switched on, and the
deploy needs the new `PIN_VERIFIER_PEPPER` secret. Details:
[the PIN verifier at rest](docs/wiki/services/chat-delivery-security-and-link-preview.md#the-pin-verifier-at-rest-2027-01-01).
