### Fixed - the dev reset stops and restarts services without xargs

`reset-dev-to-seed.sh` passes the container names to `docker stop` and `docker start` as an array, so `dev-reset-guards.test.sh` no longer aborts on Windows Git Bash (MSYS xargs asserts on its own ARG_MAX) and the rest of `make test-ci-scripts` runs.
