### Added - the daily backup report reads the hypervisor's dump mirror, and every backup now has a map

`backup-report.sh` lists the directory named by the repository variable `HYPERVISOR_MIRROR_DIR` on the offsite host and goes red when it is empty or a file is older than 30 hours (unset: skipped, with a notice). The new [map](docs/wiki/infrastructure/every-backup-and-who-holds-its-copy.md) lists each data set, its copy, and what reads it, with the Immich library's missing second copy written down as an accepted risk.
