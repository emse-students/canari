### Security - serde_json 1.0.157 in the four Rust lockfiles

RUSTSEC-2026-0649 (a `RawValue` deserialized from a map skipped JSON validation) failed `cargo audit` on every pull request; call-service, chat-gateway, mls-wasm and the Tauri app now lock the patched `serde_json` ([the audit gate](docs/wiki/cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17)).
