# Backup system

**Source**: `infrastructure/backup/` (`backup.sh`, `backup-objects.sh`, `restore.sh`, `backup-config.sh`, [README](../../../infrastructure/backup/README.md)). Every copy and who holds it: [every-backup-and-who-holds-its-copy](every-backup-and-who-holds-its-copy.md).

## Schedule

The deploy account's crontab on the production host runs `backup.sh` daily at 03:30 (log in `BACKUP_DIR/backup.log`) and `backup-objects.sh` at 04:00. The systemd units in `infrastructure/backup/` belong to a retired box and are not installed. A manual run: `./infrastructure/backup/backup.sh`.

## What is backed up

**A complete backup is two artefacts**: the nightly archive and a restic repository of the media blobs. `restore.sh` reads both and refuses to finish if it can reach neither source for the media.

`canari-backup-YYYYMMDD-HHMMSS.tar.gz` holds:

| File | Source | Method |
|---|---|---|
| `postgres_auth_db.sql.gz` | PostgreSQL `auth_db` (including the encrypted MLS history in `queued_message`, `mls_*`) | `pg_dump --clean --if-exists` in the container |
| `media_meta.tar.gz` | media-service `media_meta` volume | `tar czf` via a throwaway Alpine container |
| `authentik_db.sql.gz` | Authentik PostgreSQL | `pg_dump` in the Authentik container |
| `MANIFEST.txt` | - | Timestamp, git commit, content, where the media are |

There is no MongoDB member (the instance held no application database); `restore.sh` ignores `mongo_chat_db.archive.gz` in old archives deliberately. `queued_message` stays in the archive, because it is the encrypted history still owed to offline devices and has no other home.

`backup-objects.sh` snapshots `canari-prod_garage_data`, `canari-prod_garage_meta` and `canari-prod_media_meta` into restic (its `backup` step reads as root, for Garage's `node_key`), keeps 14 daily / 8 weekly / 0 monthly (about two months, [decision](../decisions/2026-12-09/media-backups-keep-about-two-months.md)), runs `restic check`, and mirrors to the offsite server with rsync.

- **Those three volumes are an allowlist**: `canari-prod_live_segments` (live segments and replays) is never backed up, because a replay promised gone after 3 days must not survive two months in a snapshot. `.github/scripts/tests/backup-sources.test.sh` runs the script against a stub `docker` and fails if it mounts anything else ([live-replays](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)).
- **Media are not in the archive** because they are client-side encrypted (incompressible, immutable): re-archiving nightly made every live byte cost 16 on the disk. restic stores deduplicated chunks (an unchanged night costs kilobytes). Model: [storage-forecast](storage-forecast.md).
- Object storage is Garage ([docker](docker.md)); snapshots from before the MinIO migration are in the old `infrastructure_minio_data` format (see the top of `restore.sh`).
- **A restored Garage needs `garage_meta/node_key`** (root-owned `0600`), or it comes back as a different node absent from its own layout. The `backup` step reads as root and hands the repository back to the account before its exit status is looked at. A snapshot from before that fix has no `node_key`: it has not changed since the migration, so take it from any later snapshot.

## Retention

| Location | Retention |
|---|---|
| Local (`BACKUP_DIR`) | 7 days (`LOCAL_RETENTION_DAYS`) |
| Offsite (`<backup-user>@<offsite-host>:<offsite-dir>/`) | 14 days (`BACKUP_RETENTION_DAYS`), enforced via SSH |
| Local `BACKUP_DIR/pre-migration/` | none, kept until removed by hand |

- **The offsite retention is the promise**: it keeps the 14 days the privacy policy states. The local disk is the shared host's, so it keeps fewer (an archive is several hundred MB). `find -mtime +N` deletes a file once N+1 whole days old at the next run (a local archive lives up to about 9 days, an offsite one about 16). `backup-retention.test.sh` runs `backup.sh` against stubs and asserts each purge reads its own variable.
- **`pre-migration/` has no retention rule, deliberately.** The deploy writes one dump there before each owner-approved held migration (`<project>-<UTC time>-<migration>.sql.gz`, [cicd](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)): the only restore point before a change that may lose data, so an age rule would delete exactly that. Local only; remove one by hand once its migration is past doubt. The nightly purge (`-maxdepth 1`, `canari-backup-*.tar.gz`) does not reach it.
- **The deploy reads the backup directory from the crontab and has no default.** `canari_backup_dir` (`dump-auth-db.sh`) reads the `BACKUP_DIR=` line of the runner account's crontab (the line cron hands `backup.sh`, also read by `backup-report.sh` and `host-update-report.sh`) and refuses with `::error::` when missing, because any default would be a path of a box production left.

## Offsite transfer

`rsync -az --partial canari-backup-*.tar.gz <backup-user>@<offsite-host>:<offsite-dir>/` over SSH with `BatchMode=yes`; the key must be pre-authorized. If the host is unreachable a warning is logged and the backup still completes.

## Configuration variables (`infrastructure/.env`)

| Variable | Default | Description |
|---|---|---|
| `BACKUP_DIR` | a manual-run default only; in production the crontab sets it | Local backup directory |
| `BACKUP_RETENTION_DAYS` | `14` | Days to keep offsite archives |
| `LOCAL_RETENTION_DAYS` | `7` | Days to keep local archives (never more than offsite) |
| `BACKUP_SSH_HOST` | none (private address: unset stops the script, the crontab must carry it) | Offsite rsync destination (empty to disable) |
| `BACKUP_SSH_PATH` | the offsite directory | Offsite directory |
| `MICONNECT_PG_CONTAINER` | the Authentik PostgreSQL container | Empty to skip the Authentik dump |
| `MICONNECT_SSH_HOST` | empty | ssh alias of a box running Authentik; empty means the container runs on this machine (true) |
| `HYPERVISOR_MIRROR_DIR` | unset (the `backups` job takes the GitHub repository variable of the same name) | Directory on the offsite host holding the hypervisor's mirrored dumps; only the report reads it; empty skips the check with a notice |
| `POSTGRES_USER` | required | User for `pg_dump` |

Rules:

- **An empty value is a decision, an unset one takes the default.** The three variables whose empty value means something (`BACKUP_SSH_HOST`, `MICONNECT_PG_CONTAINER`, `MICONNECT_SSH_HOST`) are read with `${VAR-default}`, never `${VAR:-default}` (`:-` puts the default back on an empty value).
- **The Authentik backup fails when its container is absent**, it is not skipped: only an empty `MICONNECT_PG_CONTAINER` excludes it, because a set but unreachable value is a backup that would succeed without the identities. **A failed step aborts the whole archive**, so a wrong alias for the Authentik host also loses Canari's own dump.
- **The restic password is not in `infrastructure/.env` and not a GitHub secret**, because the CD rewrites that file on every deploy and a repository whose password changes is unreadable. It lives in the deploy account's `~/.config/canari/restic-password` and **must be copied off the machine**: the offsite mirror is a copy of an encrypted repository, not a second chance.
- The dumps are logical, portable across PostgreSQL minor versions. A `media_meta` restore replaces the whole volume. No S3 offsite is in use (the `BACKUP_S3_*` variables exist but are inactive).

## What reports it: `backup-report.sh`

The `backups` job of `scheduled.yml` (daily 07:30 UTC, on the production runner, the account owning the backups) reads the **artefacts, never an exit code** (a vanished cron line produces no exit code) and asks what a restore would: is the newest archive later than the last scheduled run; does it hold every member with pg_dump's closing line; is it offsite at the same size; is the newest restic snapshot later than its run; does it hold `garage_data` files and `node_key`; is it in the offsite mirror. A red run is the report. `backup-report.test.sh` tests the verdict against each shape. The four scripts share `backup-config.sh`.

It also reads the hypervisor's dump mirror (map: [every-backup-and-who-holds-its-copy](every-backup-and-who-holds-its-copy.md)) and Le Cercle's archive, because its 04:15 line lives in the same crontab: a line and a daily run, an archive later than the run, `le_cercle.db.gz` in it, and the same size offsite, with its own finding for a host without a path. That line carries its own `BACKUP_SSH_PATH` (a `le-cercle` subdirectory of Canari's offsite directory; Canari's purge is `-maxdepth 1` by name and the restic mirror's `--delete` is confined to `restic-objects/`). The report reads the variables cron hands that line (crontab-wide, then the line's own prefix), never Canari's `backup-config.sh` or `.env`.

## Restore

```bash
./infrastructure/backup/restore.sh canari-backup-YYYYMMDD-HHMMSS.tar.gz --yes
```

The restore is destructive: it overwrites the current postgres, garage, media and Authentik data with the archive, and refuses to run without `--yes`.

The full procedure is in `infrastructure/backup/README.md`. A brand-new production database is bootstrapped from a restore, never by replaying migrations ([databases](databases.md#migrations)).

## See also

[databases](databases.md), [storage-and-retention](storage-and-retention.md), [storage-forecast](storage-forecast.md), [host-updates](host-updates.md).
