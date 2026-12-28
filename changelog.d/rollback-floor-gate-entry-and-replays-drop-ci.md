### Changed - CI runs the live replays drop migration spec, and the rollback-floor deploy gate is planned

The spec of migration 055 now runs against PostgreSQL in CI, and a backlog entry plans the deploy refusing a tag older than a recorded rollback floor ([cicd](docs/wiki/cicd.md)).
