### Changed - the access token is signed with a private key only core-service holds

core-service signs the access token with ES256 and media-service, chat-gateway, call-service and its own routes verify with the public key, so a break-in at a verifier can no longer mint a token. Nobody is signed out: until a dated deadline (open until the signer ships) every verifier still accepts an HS256 token ([access token keys](docs/wiki/access-token-keys.md), [the shim](docs/wiki/legacy-compatibility.md#access-tokens-signed-hs256-2026-12-24-window-closed-by-the-lead-code-removed-from-2027-01-07)).
