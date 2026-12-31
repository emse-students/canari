### Fixed - the backup report reads Le Cercle's encrypted copy and the Le Cercle and Sky restore tests; a failed media offsite mirror now fails the run

`backup-report.sh` accepts Le Cercle's offsite copy under its plain or `.gpg` name and reports the restore-test verdicts of Le Cercle and Sky like Canari's; `backup-objects.sh` swallowed a failed `rsync` and ended with `Done` and exit 0 ([backup](docs/wiki/infrastructure/backup.md#the-nightly-restore-test-2026-12-25)).
