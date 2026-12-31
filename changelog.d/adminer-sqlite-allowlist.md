### Fixed - the image scan no longer fails on two new sqlite-libs advisories in adminer

CVE-2026-154739 and CVE-2026-154740 (fixed in Alpine 3.54.1-r2, in no upstream adminer image yet) are allowlisted on the pinned digest only, and retire when the pin is rebuilt ([cicd](docs/wiki/cicd.md#container-images-are-scanned-2026-10-23)).
