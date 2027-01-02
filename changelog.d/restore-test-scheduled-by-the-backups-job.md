### Changed - the nightly restore test of the database archive now runs by itself

The daily `backups` job restores the newest archive before reporting on it, instead of waiting for a crontab line on the host ([backup](docs/wiki/infrastructure/backup.md#the-nightly-restore-test-2026-12-25)).
