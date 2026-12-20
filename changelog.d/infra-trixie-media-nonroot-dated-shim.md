### Changed - the two Rust runtimes move to Debian trixie, media-service runs as a non-root user, and a dated shim goes

`chat-gateway` and `call-service` build and run on pinned `trixie` images (the bookworm PAM workaround is gone with the old base), `media-service` ends on `USER bun`, and the admin dot no longer falls back to the whole queue for a server older than migration 192 (date passed). See [legacy compatibility](docs/wiki/legacy-compatibility.md) and [cicd](docs/wiki/cicd.md#container-images-are-scanned-2026-10-23).
