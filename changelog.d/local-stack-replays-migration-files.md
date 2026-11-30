### Fixed - the local stack replays the schema-only migration files, so a table only a migration creates exists there

`make run-services`, `reload-services` and `reset-services` wait for healthy services, then replay an allowlist of schema-only migration files (149 of 272; the 123 that move or delete data are skipped and counted), never touching a developer's rows. Production's migration loop is untouched. See [development](docs/wiki/development.md#the-local-database-replays-the-schema-only-migration-files-2026-11-30).
