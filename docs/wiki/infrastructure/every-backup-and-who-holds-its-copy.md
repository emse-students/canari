# Every backup, which machine holds its copy, and what reads it

Machines are named generically on purpose: the repository is public, and the real hosts, accounts, disks and paths stay in the private operations notes.

- **the production host**: the shared school host running Canari production and dev, Authentik, Le Cercle and Sky.
- **the NAS**: a physical machine running MiGallery, Immich, the wiki and the Sky relay; also the offsite target of the production host.
- **the hypervisor**: a Proxmox box running the relay container and a few infrastructure containers.

| Data set | Source machine | Copy location | Schedule | Retention | What reports a failure |
| --- | --- | --- | --- | --- | --- |
| Canari database archive (`backup.sh`) | production host | local disk (plain), then the NAS (encrypted with a public key, private key held off-host) | nightly | 7 days local, 14 days offsite | the daily report (`backup-report.sh`), which also reads the nightly restore test's verdict ([backup](backup.md#the-nightly-restore-test-2026-12-25)) |
| Canari media (restic, Garage blobs) | production host | local restic repository, then a mirror on the NAS | nightly | 14d/8w/0m | the daily report |
| Le Cercle archive | production host | local disk, then the NAS (encrypted `.gpg` copy and a nightly restore test built in Le Cercle !59, pending its deploy) | nightly | its own wiki | the daily report (accepts the plain or the `.gpg` offsite name; reads its restore-test verdict) |
| Sky | production host | the NAS (encrypted `.gpg` copy and a nightly restore test built in Sky #241, pending its deploy) | nightly | its own wiki | its restore-test verdict only (below); its archive and NAS copy nothing yet |
| MiGallery and Immich database dumps | the NAS | the relay container on the hypervisor | nightly | the script's own | nothing yet |
| The wiki | the NAS | the relay container on the hypervisor (a systemd timer on the NAS) | nightly | the timer's own | nothing yet |
| The hypervisor's container dumps (zstd) | hypervisor | its own backup disk (keep-last=7), and the newest dump per container mirrored to the NAS (a root script, through a dedicated write-only rsync account) | nightly | 7 on the hypervisor; the newest per container on the NAS | the daily report, `HYPERVISOR_MIRROR_DIR` |
| Immich photo library (about 406 GB) | the NAS | **none outside the NAS's RAID1** | - | - | nothing: accepted risk below |

## What reads each copy

The daily report ([backup](backup.md)) runs on the production runner and reaches the NAS over SSH as the offsite account. It reads these: the Canari database archive, the media snapshot, the Le Cercle archive, the three restore-test verdicts (Canari, Le Cercle, Sky) and the hypervisor mirror. For the mirror it lists the directory named by the GitHub repository VARIABLE `HYPERVISOR_MIRROR_DIR` (group-readable by the offsite account) and goes red when it is empty, unreadable, or when any file's mtime (the dump time; `rsync -a` keeps it) is older than 30 hours. An empty variable skips the check and the report says so; a set variable with no offsite host is a finding of its own. The mirror script rsyncs with `--delete-after` and stages only containers that exist at run time, so a removed container's dump leaves the mirror the next night and cannot turn the report permanently red.

- **Sky's restore-test verdict is read** (`sky-restore-test.result`, same format and wording as Canari's) from `SKY_BACKUP_DIR`, a value on the production crontab line, never in the repo; unset, the report prints a NOTICE. **Sky's archive and its NAS copy are still read by nothing**: the next slice, a Sky artefact-and-offsite section in `backup-report.sh` (newest archive after its scheduled run, `.gpg` copy present and non-zero on the NAS), needs Sky's schedule and its NAS path passed as env vars (`SKY_BACKUP_SSH_PATH`, host defaulting to `BACKUP_SSH_HOST`); no host fact enters the repo.
- **Decisions of 2026-12-31 (taken by the lead during the owner's absence, reversible)**: Le Cercle and Sky get archive encryption and a restore test as pull requests in their OWN repositories, modelled on Canari's `encrypt-offsite.sh` and `restore-test.sh` (Le Cercle !59, Sky #241); they reuse Canari's backup PUBLIC key (one holder of the private key); the Sky/NAS half of `backup-report.sh` waits for host values passed as environment variables on the cron line (`SKY_BACKUP_SSH_PATH` and the like), no host in the repo.
- **The NAS to hypervisor copies (MiGallery, Immich dumps, the wiki) are read by nothing**: the report has no route to the relay container. It would be lifted by a read-only SSH route from the NAS to the relay container (or a small status file the copy jobs write on the NAS, which the report already reaches).

## Accepted risk: the Immich photo library has no second copy

About 406 GB of photos live only on the NAS's RAID1 mirror, which protects against one disk dying and nothing else (deletion, corruption, fire, theft, a bad upgrade). Neither the hypervisor's backup disk nor the production host has room. The owner accepted this risk. It would be lifted by a 1-2 TB disk on the hypervisor or an encrypted external store.

## Rule: an offsite copy must be a different machine

MiGallery's offsite copy must not land on the NAS MiGallery itself runs on; it lands in the relay container on the hypervisor, a different physical machine (`OFFSITE_PATH` of MiGallery's `backup-offsite.sh` stays available).
