### Added - a server-only release kind, and the weekly scan can cut it

`vX.Y.Z-server.N` deploys production's servers from the latest pre-release's commit with no store build and no version bump; the weekly deployed-image scan publishes it (or opens one issue naming the command) once a digest bump has reached that commit ([cicd](docs/wiki/cicd.md#server-only-releases-vxyz-servern-2026-12-26)).
