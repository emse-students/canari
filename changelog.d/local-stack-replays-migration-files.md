### Fixed - the local stack replays the migration files, so a table only a migration creates exists there

`make run-services`, `reload-services` and `reset-services` now wait for healthy services, then replay every `apps/*/src/migrations/*.sql` over the synchronized schema in one session (269 of 272 files replay cleanly, twice in a row; the three that read a dropped column are listed). Production's hold on migrations is untouched. See [development](docs/wiki/development.md#the-local-database-replays-the-migration-files-2026-11-30).
