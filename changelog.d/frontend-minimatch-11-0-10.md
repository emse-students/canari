### Fixed - the dependency audit is green again (minimatch 11.0.10)

The frontend build tool `protobufjs-cli` pulled `minimatch` 11.0.8, named by GHSA-3924-r96c-gp9w (low); the lockfile now resolves 11.0.10 ([cicd](docs/wiki/cicd.md#the-audit-blocks-on-what-we-ship-2026-11-17)).
