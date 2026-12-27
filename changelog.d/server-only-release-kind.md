### Added - a server-only release kind for a digest bump, cut by the weekly image scan

`vX.Y.Z-server.N` (X.Y.Z the latest stable) is dispatched, not published: it deploys production's servers from a branch holding production plus the cherry-picked pin commits of `main`, with no store build and no version bump; the weekly deployed-image scan pushes the branch and dispatches it (or opens one issue naming the command) ([cicd](docs/wiki/cicd.md#server-only-releases-vxyz-servern-2026-12-26-redesigned-2026-12-27)). Compose image pins only: a Dockerfile base bump or anything larger stays a stable.
