### Fixed - the queued-payload migration spec no longer fails on a cold PostgreSQL

Migration 034's `CREATE INDEX CONCURRENTLY` waits for every older transaction of the whole database, so parallel specs' first `synchronize` could outlast its 5 s `lock_timeout`; the spec now runs in a database of its own ([cicd](docs/wiki/cicd.md)).
