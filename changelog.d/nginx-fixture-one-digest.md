### Fixed - an nginx digest bump no longer breaks the CI script self-tests

The rolling-deploy fixture repeated the nginx digest of the frontend image, so every Dependabot bump of that image failed `Test CI Scripts (self-tests)` until the fixture was edited by hand. The fixture now takes its base from the FROM line of `infrastructure/local/Dockerfile.frontend` through a build argument ([durable rule](docs/wiki/durable-rules-ci-deploy-and-scripts.md)); the G6 backlog entry also records the 2026-12-22 production reading.
