## P3 - sqlx 0.9 in the Tauri app, which also removes the rsa lock entry

target: 1.10.0

`frontend/src-tauri/Cargo.lock` lists `rsa` 0.9.10 (Dependabot alert 214, GHSA-c38w-74pg-36hr, the Marvin
timing side channel) only through `sqlx-mysql` 0.8, pulled in by `sqlx` and `sqlx-macros-core`. Canari builds
sqlx with `sqlite` only, so `cargo tree -i rsa` is empty and the code is never compiled; the alert was
dismissed as not used.

sqlx 0.9 makes the entry disappear: in a scratch crate with sqlx 0.9 and `sqlite`, `rsa` is absent from the
lockfile. The cost is a persistence-layer major bump: sqlx is used in `src/commands/mls.rs`,
`mls_account_state.rs`, `lib.rs`, `mobile/background.rs` and `state.rs` (the MLS state storage), sqlx 0.9 needs
Rust 1.94, and the TLS and runtime features are renamed (`runtime-tokio-rustls` becomes `runtime-tokio` plus
`tls-rustls`). It needs the cross-version state test and a reading on a device.
