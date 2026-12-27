### Added - a server-only release kind for a digest bump, cut by the weekly image scan

`vX.Y.Z-server.N` deploys production's servers from the latest pre-release's commit with no store build and no version bump, only when the diff since production is image pins and nothing larger; the weekly deployed-image scan publishes it (or opens one issue naming the command) ([cicd](docs/wiki/cicd.md#server-only-releases-vxyz-servern-2026-12-26)).
