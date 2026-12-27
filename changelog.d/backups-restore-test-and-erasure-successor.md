### Added - a nightly restore test, a restore that keeps a merged duplicate's owed top-ups, and a stricter erasure call

`restore-test.sh` restores the newest Canari archive into a throwaway database and compares row counts with the dump, and the daily backup report reads its verdict ([backup](docs/wiki/infrastructure/backup.md#the-nightly-restore-test-2026-12-25)). A restore replay now moves an Alumni duplicate's owed Le Cercle top-ups to its target instead of anonymising them, and social-service refuses an erasure parameter it does not know ([account-erasure](docs/wiki/account-erasure.md)).
