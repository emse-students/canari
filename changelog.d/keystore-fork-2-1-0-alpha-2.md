### Changed - the vendored `tauri-plugin-keystore` fork is rebased onto upstream 2.1.0-alpha.2

The Monday vendored-fork watch was red: upstream alpha.2 only reworked the single-secret API Canari deleted, so the fork takes its manifest and Gradle changes and keeps its own `*_key_bytes` sources ([what was and was not taken](docs/wiki/cicd.md#a-vendored-fork-is-watched-for-upstream-releases-2026-10-21)).
