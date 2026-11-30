### Fixed - the local-migrations self-test talks to the real PostgreSQL, not the image's init server

Its readiness probe was answered on the unix socket by the entrypoint's temporary init server, which
then stopped, and every later statement found no server; it now speaks over TCP, which only the real
server serves (`.github/scripts/tests/local-migrations.test.sh`, [cicd](docs/wiki/cicd.md)).
