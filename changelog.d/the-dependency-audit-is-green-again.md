### Fixed - the dependency audit, red on every pull request on 2026-12-04

DOMPurify moves to 3.5.1 (`GHSA-hrxw-jjj6-2g2j`, `GHSA-qm7q-q8h9-jg8q`; frontend, reached through jsPDF). OpenSSL `CVE-2026-107494` and `CVE-2026-124709` in `goauthentik/server:2026.8.6` are allowlisted by purl: no authentik release, `2026.8.7` and `2026.11.0` included, carries Debian's fix yet
([cicd](docs/wiki/cicd.md#container-images-are-scanned-2026-10-23)).
