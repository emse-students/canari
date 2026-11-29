### Fixed - the RUSTSEC-2026-0620 ignore names the right compiler for call-service

The call-service ignore no longer cites `rust-toolchain.toml` (its Docker build never copies it): it names the image's stable compiler and the x-only dtls path. The same change dedupes `cssparser-macros 0.7.1` onto syn 3.0.9 in `frontend/src-tauri/Cargo.lock`, a harmless lockfile side effect of #4259. See [cicd](docs/wiki/cicd.md).
