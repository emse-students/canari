### Fixed - the dependency audit no longer fails every pull request

Four advisories published on 2026-12-30 (glob, js-yaml, ws) failed the audit of every pull request. The overrides move to `glob` 15, `js-yaml` 4.3.3 and, in the frontend, `ws` 8.23.2 ([cicd](docs/wiki/cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17)).
