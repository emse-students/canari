## P3 - Bump authentik when a release ships Debian's libbrotli1 1.1.0-2+deb13u1 (2026-10-24)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner: Master. The authentik image (`ghcr.io/goauthentik/server`, pinned in
`infrastructure/authentik/compose.yml`, which this repository does not build) carries findings that
`.github/image-scan-allowlist.yaml` allowlists by purl, each retiring itself through the image scan
([cicd](../cicd.md#container-images-are-scanned-2026-10-23)); the bump pull request that moves the pin
to a release without them deletes them (Dependabot opens it). Done when none is left.

**What still reports (read 2026-12-05, authentik 2026.11.0, #4228):** setuptools 70.3.0
(`CVE-2025-47273`) and the Debian OpenSSL `3.5.7-1~deb13u3` pair (`CVE-2026-107494`,
`CVE-2026-124709`, fixed in `3.5.10-1~deb13u1`; QUIC-only code paths) on `openssl`,
`openssl-provider-legacy`, `libssl3t64` and `libssl-dev`. Every earlier entry (libbrotli1, dnspython,
msgpack, oauthlib, aiohttp, krb5, zstd) was retired by a release bump.
