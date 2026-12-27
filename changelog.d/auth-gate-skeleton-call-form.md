### Changed - the auth_request gate credits a Rust handler only for a real CALL of its idiom

The coverage gate now matches the Rust authorization idioms as calls on a string-blanked skeleton (a mention in a message or `unredeemed` credits nothing), reads only production declarations and refuses an ambiguous duplicate handler name. See [the gate](.github/scripts/tests/auth-request-coverage.test.mjs).
