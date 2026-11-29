### Fixed - the Rust dependency audit is green again after `RUSTSEC-2026-0620` (curve25519-dalek, AVX-512 backend)

The 5.0.0 copies move to 5.1.0 in the four lockfiles; the 4.1.3 copy has no fix and is ignored with its reason, the backend being nightly-only there and the repo pinning stable ([cicd](docs/wiki/cicd.md#the-rust-ignores-live-in-cargoaudittoml-and-retire-themselves-too-2026-10-24)).
