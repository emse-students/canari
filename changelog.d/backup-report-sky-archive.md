### Added - the backup report reads Sky's archive and its encrypted offsite copy

`backup-report.sh` goes red when Sky's newest archive is over 26 h old, lacks its database, or its `.gpg` copy is absent or cut; its places are crontab lines on the host ([backup](docs/wiki/infrastructure/backup.md#skys-archive-and-its-offsite-copy-2027-01-02)).
