### Fixed - the local migration replay self-test no longer races the PostgreSQL image's temporary server

The test treated the first answered `SELECT 1` as ready, but the image first serves a temporary socket-only server and then restarts it, losing the fixtures created in between (red main, [cicd](docs/wiki/cicd.md)). Readiness now means answering over TCP, which only the final server does.
