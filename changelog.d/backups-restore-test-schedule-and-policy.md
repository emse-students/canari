### Changed - the privacy policy names the nightly restore test, and its crontab line is shipped

The policy and the register now say that a backup is also read each night by an automatic restore test in a throwaway database, and that the offsite copy is encrypted. The crontab line that schedules the test is a template, `restore-test.crontab.example`, its hour checked by a test ([backup](docs/wiki/infrastructure/backup.md#the-nightly-restore-test-2026-12-25)).
