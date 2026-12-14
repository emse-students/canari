### Fixed - the Rust dependency audit is green again (ecdsa 0.17.1, serde 1.0.230, pin-project-lite 0.2.19)

RUSTSEC-2026-0675 (`ecdsa` 0.17.0, P-521 prehash nonce reuse, reached through jsonwebtoken in call-service and chat-gateway) is fixed by a lockfile bump, and the yanked serde, serde_core, serde_derive and pin-project-lite are moved in all five Rust trees. See [cicd](docs/wiki/cicd.md#the-rust-ignores-live-in-cargoaudittoml-and-retire-themselves-too-2026-10-24).
