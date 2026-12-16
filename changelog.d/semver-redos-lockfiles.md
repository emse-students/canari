### Security - `semver` 7.8.6 in the four NestJS lockfiles

GHSA-rfgr-cjwv-66j6 (a ReDoS in range parsing, published 2026-12-16) turned the dependency audit red on every pull request; `bun audit fix` moved the four services' lockfiles to the patched release.
