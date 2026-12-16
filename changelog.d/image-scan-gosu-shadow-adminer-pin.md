### Fixed - CI: the image scan is green again (Go stdlib in gosu, shadow in authentik), and adminer is upstream's pinned image again

Five Go standard-library advisories in the postgres images' gosu and CVE-2026-150246 (shadow) in authentik 2026.11.0 had no fixed image to move to, so they are allowlisted with their reasons; the patched adminer build was deleted, since the scan found all its upgrades no-ops ([cicd](docs/wiki/cicd.md#container-images-are-scanned-2026-10-23)).
