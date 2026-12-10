### Changed - a fresh database is built from one generated baseline per service, not by replaying ~300 migrations

Each service gets a `baseline.sql` generated from the real chain (never hand-written) and proven equal to it; a database that already applied the chain only records it, a half-recorded one is refused loudly, and the old files stay until production and dev are proven past them. See [migration-baseline](docs/wiki/infrastructure/migration-baseline.md).
