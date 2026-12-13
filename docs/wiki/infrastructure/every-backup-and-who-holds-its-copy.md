# Every backup, which machine holds its copy, and what reads it

Written 2026-12-13 (owner decisions of that day). Machines are named generically on purpose: the
repository is public, and the real hosts, accounts, disks and paths stay in the private operations
notes.

- **the production host**: the shared DSI host running Canari production and dev, Authentik, Le Cercle and Sky.
- **the NAS**: a physical machine running MiGallery, Immich, the wiki and the Sky relay; it is also
  the offsite target of the production host.
- **the hypervisor**: a Proxmox box running the relay container and a few infrastructure containers.

| Data set | Source machine | Copy location | Schedule | Retention | What reports a failure |
| --- | --- | --- | --- | --- | --- |
| Canari database archive (`backup.sh`) | production host | local disk, then the NAS | nightly | 7 days local, 14 days offsite | the daily report (`backup-report.sh`) |
| Canari media (restic, Garage blobs) | production host | local restic repository, then a mirror on the NAS | nightly | 14d/8w/0m | the daily report |
| Le Cercle archive | production host | local disk, then the NAS | nightly | see its own wiki | the daily report |
| Sky | production host | the NAS | nightly | see its own wiki | nothing yet: `backup-report.sh` does not read it (below) |
| MiGallery and Immich database dumps | the NAS | the relay container on the hypervisor (MiGallery's `backup-offsite.sh`) | nightly | the script's own | nothing yet |
| The wiki | the NAS | the relay container on the hypervisor (a systemd timer on the NAS) | nightly | the timer's own | nothing yet |
| The hypervisor's container dumps (zstd) | hypervisor | its own backup disk (02:00, keep-last=7), and the newest dump per container mirrored to the NAS at 04:30 (a root script, through a dedicated write-only rsync account) | nightly | 7 on the hypervisor; the newest per container on the NAS | the daily report, `HYPERVISOR_MIRROR_DIR` (below) |
| Immich photo library (about 406 GB) | the NAS | **none outside the NAS's RAID1** | - | - | nothing: see the accepted risk |

## What reads each copy

The daily report ([backup](backup.md)) runs on the production
runner and reaches the NAS over SSH as the offsite account. It reads exactly four things: the Canari
database archive, the media snapshot (restic), the Le Cercle archive and, since 2026-12-13, the
hypervisor mirror. For the mirror it lists the mirror directory named by the GitHub repository
VARIABLE `HYPERVISOR_MIRROR_DIR` (a directory on the NAS, group-readable by the offsite account) and
goes red when it is empty or the directory cannot be read, or when any file's mtime (the dump time,
`rsync -a` keeps it) is older than 30 hours. An empty variable skips the check and the report says
so; a set variable with no offsite host is a finding of its own.

The hypervisor-side mirror script rsyncs with `--delete-after` and stages only the containers that
exist at run time, so the dump of a removed container leaves the mirror on the next night and cannot
turn the report permanently red.

**Sky is read by nothing yet**: its nightly copy to the NAS is not in the report's scope, so a failed
Sky backup would pass. What would lift it: a Sky artefact-and-offsite section in `backup-report.sh`
(newest archive after its scheduled run, whole, same size on the NAS), tested against fabricated
hosts like the others.

**The NAS to hypervisor copies (MiGallery, Immich dumps, the wiki) are read by nothing yet**: the
report runs on the production host and has no route to the relay container. What would lift it: a
read-only SSH route from the NAS to the relay container for the report (or a small status file the
copy jobs write on the NAS, which the report already reaches).

## Accepted risk: the Immich photo library has no second copy (owner, 2026-12-13)

About 406 GB of photos live only on the NAS's RAID1 mirror, which protects against one disk dying
and against nothing else (deletion, corruption, fire, theft, a bad upgrade). Neither the hypervisor's
backup disk (231 GB free since the owner had the retired VMs' old dumps deleted on 2026-12-13, about
160 GB; one retired container's dumps were not named and stay) nor the production host (59 GB free)
has room. The owner accepted this on 2026-12-13.
What would lift it: a 1-2 TB disk on the hypervisor, or an encrypted external store.

## Why the MiGallery offsite entry was closed

The 2026-10-18 decision sent MiGallery's offsite copy to "Canari's own offsite server"; that server
IS the NAS MiGallery runs on, so the decision would have kept the copy on the same machine. The old
VM it used to land on is gone since 2026-11-22, and the copy now lands in the relay container on the
hypervisor, a different physical machine. The entry is deleted (roadmap, 2026-12-13); MiGallery #527's
optional `OFFSITE_PATH` stays available.
