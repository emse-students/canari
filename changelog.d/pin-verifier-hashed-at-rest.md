### Security - the server keeps a peppered Argon2id of the PIN check value

A row written earlier is converted at its next successful check; the deploy needs the new
`PIN_VERIFIER_PEPPER` secret. Details:
[the PIN verifier at rest](docs/wiki/services/chat-delivery-security-and-link-preview.md#the-pin-verifier-at-rest-2027-01-01).
