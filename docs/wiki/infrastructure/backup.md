# Backup system

**Source**: `infrastructure/backup/`  
**Script**: `infrastructure/backup/backup.sh`  
**Schedule**: the deploy account's crontab on the production host, `30 3 * * *` (the systemd
units in `infrastructure/backup/` belonged to the old box and are not installed there)

## Schedule

Daily at 03:30, from `gha-runner`'s crontab on the production host, logging to
`/srv/canari-backups/backup.log`. Can also be run manually:

```bash
./infrastructure/backup/backup.sh
```

## What is backed up

**A complete backup is TWO artefacts since the cutover of 2026-08-11**: the nightly archive below,
and a restic repository holding the media blobs. `restore.sh` reads both and refuses to finish if it
can reach neither source for the media.

Each nightly run produces one timestamped archive (`canari-backup-YYYYMMDD-HHMMSS.tar.gz`):

| File | Source | Method |
|---|---|---|
| `postgres_auth_db.sql.gz` | PostgreSQL `auth_db` | `pg_dump --clean --if-exists` in the container |
| `media_meta.tar.gz` | media-service `media_meta` volume | `tar czf` via throwaway Alpine container |
| `authentik_db.sql.gz` | Authentik PostgreSQL | `pg_dump` in the Authentik container (skipped if absent) |
| `MANIFEST.txt` | - | Timestamp, git commit, content description, and where the media are |

Plus, at 04:00, `backup-objects.sh` (`canari-prod_garage_data` + `canari-prod_garage_meta` +
`canari-prod_media_meta` into restic, its `backup` step reading as root for `node_key`, 14d/8w/0m (about 2 months; 6 monthly points before 2026-12-09, [decision](../decisions/2026-12-09/media-backups-keep-about-two-months.md)), `restic check`, rsync mirror to the offsite server).
Those three volumes are an ALLOWLIST: **`canari-prod_live_segments` (live segments and replays) is
never backed up**, by owner decision D2 of 2026-11-09 - a replay promised gone after 3 days must not
survive 2 months in a snapshot - and `.github/scripts/tests/backup-sources.test.sh` runs the script
against a stub `docker` and fails if it mounts anything else
([live-replays](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)).
The object storage backend migrated from MinIO to Garage on 2026-08-14 (MinIO is no longer
maintained upstream) - see [docker](docker.md). Snapshots taken before that date are in the old
`infrastructure_minio_data` format; see the comment at the top of `restore.sh`.

> **MongoDB was REMOVED from the stack on 2026-08-18**, and its dump with it. The instance held no
> application database - only `admin`, `config` and `local`, measured on 2026-08-11 and again on
> 2026-08-18 - and nothing in the codebase ever carried a MongoDB connection string. The encrypted
> MLS history is in **PostgreSQL** (`queued_message`, `mls_*`), inside `postgres_auth_db.sql.gz`.
> The manifest claimed otherwise until 2026-08-11, which is the kind of error that only matters
> once, on the day someone is restoring - and a 116-byte member that stays on the list reads as a
> backup, which is worse than an absent one. Archives taken before 2026-08-18 still carry
> `mongo_chat_db.archive.gz`; `restore.sh` ignores it deliberately.

### Why the media are not in the archive

They are client-side encrypted, hence incompressible and immutable. Re-archiving the volume nightly
and keeping 15 made every live byte cost 16 on a 125 GB disk, and the projection at 400 daily users
filled the disk in 9 to 34 days. restic stores deduplicated chunks: a night where nothing changed
cost **24 KB** when measured. The cutover was taken only after a control restore matched the live
volume sha256-identically over 172 objects. Full model:
[storage-forecast](storage-forecast.md).

## Retention

| Location | Retention |
|---|---|
| Local (`BACKUP_DIR`) | 7 days (`LOCAL_RETENTION_DAYS`) |
| Offsite (`<backup-user>@<offsite-host>:<offsite-dir>/`) | 14 days (`BACKUP_RETENTION_DAYS`), enforced via SSH |
| Local `BACKUP_DIR/pre-migration/` | none - kept until removed by hand (below) |

**Two retentions since 2026-10-24, and the offsite one is the promise.** The local disk is the
shared host's, which its administrators reported at 90 % that day; an archive weighed ~700 MB a
night ([why](#why-the-archive-went-from-80-mb-to-700-mb-2026-10-13)), so 15 local copies cost about
10 GB. The offsite copy (the same files, checked identical before the local ones were cut) keeps the
14 days the privacy policy states, so no published figure changed. `find -mtime +N` deletes a file
once it is N+1 whole days old, at the next nightly run: a local archive lives up to ~9 days, an
offsite one up to ~16. `.github/scripts/tests/backup-retention.test.sh` runs `backup.sh` against
stubs and asserts that each purge reads its own variable.

**`pre-migration/` has no retention rule, deliberately (2026-11-01).** The deploy writes one dump
there right before each migration the owner approved ([cicd](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)),
`<project>-<UTC time>-<migration>.sql.gz`: one per approved held migration, never one per deploy, and
each is the only restore point taken right before a change that may lose data. An age rule would
delete exactly that, and the nightly purge (`-maxdepth 1`, `canari-backup-*.tar.gz`) does not
reach it. They are LOCAL ONLY - the offsite copy carries the nightly archive - and their weight is
in the host report's `du` of the backup directory ([host-updates](host-updates.md)). Remove one by
hand once the migration it protects is past doubt.

**THE DEPLOY READS THE DIRECTORY FROM THE CRONTAB, AND HAS NO DEFAULT.** `canari_backup_dir`
(`dump-auth-db.sh`) reads the `BACKUP_DIR=` line of the runner account's crontab - the line cron
hands `backup.sh`, and the one `backup-report.sh` and `host-update-report.sh` read - and refuses
with an `::error::` when it is missing. The first version fell back to `/home/canari/backups`, a
path of the box production left on 2026-09-24, which the deploy account cannot create.

## Offsite transfer

Archives are pushed via `rsync` over SSH to a LAN server:

```
rsync -az --partial canari-backup-*.tar.gz <backup-user>@<offsite-host>:<offsite-dir>/
```

The SSH key for the offsite account must be pre-authorized on the offsite server. The transfer uses `BatchMode=yes` (no password prompts); if the host is unreachable, a warning is logged but the backup still completes.

## Configuration variables (in `infrastructure/.env`)

| Variable | Default | Description |
|---|---|---|
| `BACKUP_DIR` | `/home/canari/backups` (a manual run only; in production the crontab sets it, and the deploy's pre-migration dump reads ONLY the crontab) | Local backup directory |
| `BACKUP_RETENTION_DAYS` | `14` | Days to keep offsite archives |
| `LOCAL_RETENTION_DAYS` | `7` | Days to keep local archives (never more than offsite) |
| `BACKUP_SSH_HOST` | `<backup-user>@<offsite-host>` | Offsite rsync destination (empty to disable) |
| `BACKUP_SSH_PATH` | `/srv/canari-backups` | Offsite directory |
| `MICONNECT_PG_CONTAINER` | `miconnect-postgresql-1` | Authentik PostgreSQL container name (empty to skip) |
| `MICONNECT_SSH_HOST` | empty | `~/.ssh/config` alias of the box running Authentik; empty = the container runs on this machine, TRUE since 2026-09-24 ([below](#five-nights-with-no-backup-at-all-2026-09-26-to-2026-09-30)) |
| `HYPERVISOR_MIRROR_DIR` | unset (the `backups` job takes it from the GitHub repository variable of the same name) | Directory on the OFFSITE host holding the hypervisor's mirrored dumps; only the report reads it; empty = check skipped, with a notice |
| `POSTGRES_USER` | (required) | PostgreSQL user for `pg_dump` |

## Five nights with no backup at all (2026-09-26 to 2026-09-30)

**Measured 2026-09-30**, while checking the day's dump before a MiConnect write: the newest archive
was `canari-backup-20260925-033002`. Every night since, `backup.sh` ran, dumped `auth_db`, then died
on `ssh: Could not resolve hostname authentik-target` - and a failed step aborts the WHOLE archive,
so Canari's own database was not saved either.

**Why.** The cutover of 2026-09-24 put Canari AND Authentik on the production host. The migration
plan said `MICONNECT_SSH_HOST` becomes empty again once both stacks meet
([README](../../../infrastructure/backup/README.md)); it stayed `authentik-target` in
`.env.example`, which the deploy renders into `infrastructure/.env`. That alias lived in the OLD
box's `~/.ssh/config`, never in the deploy account's on the new host. Read in `backup.log`: on 09-25 the
script still dumped locally (`Dump PostgreSQL Authentik…`, no `via`); the deploy of that evening
brought the version reading this variable, and from 09-26 every run went `via authentik-target`.
The crontab even said "no
`MICONNECT_SSH_HOST` here, the local path is taken" - true of neither the unset case (the script's
default was the alias) nor the `.env`, which is read after the environment.

**Fixed the same day**: the default and the template are EMPTY (a local `docker exec`), the host's
`.env` and crontab say so explicitly, and a backup run by hand wrote a 58 MB archive
(`authentik_db.sql.gz` 29 MB with the user table, `postgres_auth_db.sql.gz` 31 MB) and copied it
offsite.

**The media backup had failed the same five nights, and differently.** Its snapshots of 09-24 and
09-25 were of EMPTY volumes (`infrastructure_*`, a compose project this host never ran). From 09-26
it read the right ones, but Garage writes `garage_meta/node_key` `root:root 0600`: restic, running
as the account, skipped it, exited 3, and `set -e` stopped the run before retention, check and the
offsite mirror. So the offsite server's newest real media snapshot was the OLD box's of 09-23, and **no snapshot,
on either machine, had ever held `node_key`** - without it a restored Garage comes back as a
different node, absent from its own layout. Mirrored by hand the same night (30 snapshots, checked
first); since then the `backup` step alone reads as root and hands the repository back to the
account before its exit status is looked at (decided by the user, 2026-09-30). **A snapshot taken
before that has no `node_key`**: the key has not changed since 2026-08-14, so restore one with the
key taken from any later snapshot.

**What reports it now: `backup-report.sh`**, the `backups` job of `scheduled.yml` (daily, 07:30 UTC,
on the production runner, which is the account that owns the backups). It reads the ARTEFACTS, never
an exit code - a cron line that vanished produces no exit code at all - and asks what a restore
would: is the newest archive later than the last run the crontab schedules, does it hold every
member with pg_dump's closing line, is it offsite at the same size, is the newest snapshot later
than its run, does it hold garage_data files and `node_key`, is it in the offsite mirror. A red run
is the report. Its verdict is tested against the shapes above (`backup-report.test.sh`). The
configuration the four scripts share is `backup-config.sh`, three copies until then.

**The hypervisor's dump mirror is read by it too (2026-12-13)**, and the whole map of which machine
holds which copy is [every-backup-and-who-holds-its-copy](every-backup-and-who-holds-its-copy.md).

**Le Cercle's archive is read by the same report (2026-12-03)**, because its 04:15 line lives in the
same crontab. From 2026-10-30 that line inherited the crontab-wide `BACKUP_SSH_HOST`, set for Canari
when the script default was removed, without a `BACKUP_SSH_PATH`: Le Cercle's `backup.sh` wrote its
local archive, then stopped on `BACKUP_SSH_HOST is set but BACKUP_SSH_PATH is empty`, 36 nights in a
row, and nothing read its log. The line now carries its own `BACKUP_SSH_PATH` (a `le-cercle`
subdirectory of Canari's offsite directory, on the same offsite host and account; Canari's purge is
`-maxdepth 1` by name and the restic mirror's `--delete` is confined to `restic-objects/`, so neither
touches it). The report reads the variables cron hands THAT line (crontab-wide, then the line's own
`VAR=value` prefix, never Canari's `backup-config.sh` or `.env`) and judges: a line and a daily run,
an archive later than the run, `le_cercle.db.gz` in it, and the same size offsite - with a finding of
its own for a host without a path, the shape of those 36 nights.

## Why the archive went from 80 MB to 700 MB (2026-10-13)

**Measured 2026-10-24**, read-only (`backup.log`, `tar tzvf` of the newest archive, `SELECT`s of
sizes and counts inside `BEGIN READ ONLY`). `backup.log` gives 80 MB on 10-10 and 10-11, 112 MB on
10-12, **716 MB on 10-13**, 751 MB on 10-14, then a slow fall to 648 MB on 10-24; the `auth_db`
dump went from 9 s to 63 s the same night. In the 10-24 archive, `postgres_auth_db.sql.gz` is
644 MB of 679 MB (`authentik_db.sql.gz` 37 MB, `media_meta.tar.gz` 32 KB).

**The growth is ONE table, `queued_message`** (1 489 MB on disk, 272 524 rows), and in it ONE
community key group, `1b1687d0`, the one the
[queue audit](prod-queue-and-epoch-audit-2026-10-12.md) found: 189 205 of its rows were written on
10-12 and 10-13 (797 MB of ciphertext), carrying only 4 772 distinct payloads, each queued for
about 40 seats - the broadcast seed answers that #1768 (`v1.2.6`) addressed to one device. From
10-14 that group writes a few hundred to 3 000 rows a day, so the cause has stopped; what is left
is the rows already written. Rows of 16 KB or more are 8 249 rows and 615 MB.

| Recipient of a `1b1687d0` row | Devices | Rows | MB |
| --- | --- | --- | --- |
| no session, no push token | 109 | 172 060 | 728 |
| session, no push token | 40 | 18 281 | 74 |
| push token, no session | 10 | 10 511 | 44 |
| session and push token | 66 | 3 462 | 14 |

**It belongs in the archive, so nothing is excluded.** `queued_message` is the encrypted MLS
history still owed to devices; a restore without it loses every message an offline device has not
fetched. It has no other home - restic holds the media volumes only. **The first line of the table
is gone since 2026-10-24**: the owner had its 109 devices revoked through the product's revoke path,
which removed their seats, key packages and 184 457 queued rows, rather than deleting the rows alone
([third pass](prod-queue-and-epoch-audit-2026-10-12.md#third-pass---2026-10-24-the-key-groups-orphan-devices)).
Devices with no session and no token still collect rows through their seats, re-measured 2026-11-01
([audit](prod-queue-and-epoch-audit-2026-10-12.md#re-measured-2026-11-01-the-same-predicate-names-a-new-population)).
The next fan-out of
that shape is stored once per frame by #2260 (`queued_payload`, its writer behind
`QUEUED_PAYLOAD_SHARED_WRITES`, still `false` on 2026-10-24), which rewrites no existing row.

## Restore

```bash
./infrastructure/backup/restore.sh canari-backup-YYYYMMDD-HHMMSS.tar.gz
```

See `infrastructure/backup/README.md` for the full restore procedure.

## Important notes

- The backup dumps are **logical** (not physical), so they are portable across PostgreSQL minor versions.
- media_meta is backed up as a volume tar (and again into restic) - a restore replaces the entire volume.
- **An EMPTY value is a decision, an UNSET one takes the default** (`BACKUP_SSH_HOST` has none since 2026-10-29: the address is private, so an unset value stops the script and the crontab must carry it: `infrastructure/.env` is read after the config, too late). The three variables whose empty value means something - `BACKUP_SSH_HOST`, `MICONNECT_PG_CONTAINER`, `MICONNECT_SSH_HOST` - are read with `${VAR-default}`, never `${VAR:-default}`: `:-` treats empty as unset and puts the default back, so until 2026-09-25 none of the three "empty to ..." rows above was true, and the escape hatch `restore.sh` itself names (`MICONNECT_PG_CONTAINER=`) did not exist. Found by the same construction failing a live test of Sky's backup.
- **The Authentik backup is NOT skipped when its container is absent - the backup FAILS.** Only an empty `MICONNECT_PG_CONTAINER` excludes it, because a value that is set and unreachable is a backup that would succeed without the identities.
- No S3 offsite in the current setup (the `BACKUP_S3_*` variables exist in the script but are not actively used).
- **The restic password is not in `infrastructure/.env` and not a GitHub secret**, because the CD
  rewrites that file on every deploy and a repository whose password changes is unreadable forever.
  It lives at `/home/canari/.config/canari/restic-password` and **must be copied off the machine** -
  the offsite mirror is a copy of an encrypted repository, not a second chance.
- The 15 archives predating the cutover were rewritten in place to drop their media member. They were
  **not deleted**: each one also carries the only backup of the databases for its night.
