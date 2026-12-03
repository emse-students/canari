### Fixed - the backup report reads Le Cercle's archive too

Le Cercle's nightly offsite copy, on the same crontab, failed silently for 36 nights (a crontab-wide offsite host with no offsite path on its line); the line is fixed on the host and `backup-report.sh` now judges its archive and offsite copy ([backup](docs/wiki/infrastructure/backup.md)).
