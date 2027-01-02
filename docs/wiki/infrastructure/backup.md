# Backup system

**Source**: `infrastructure/backup/` (`backup.sh`, `backup-objects.sh`, `restore.sh`, `backup-config.sh`, [README](../../../infrastructure/backup/README.md)). Every copy and who holds it: [every-backup-and-who-holds-its-copy](every-backup-and-who-holds-its-copy.md).

## Schedule

The deploy account's crontab on the production host runs `backup.sh` daily at 03:30 (log in `BACKUP_DIR/backup.log`) and `backup-objects.sh` at 04:00; the restore test is not a crontab line ([below](#the-nightly-restore-test-2026-12-25)). The systemd units in `infrastructure/backup/` belong to a retired box and are not installed. Manual run: `./infrastructure/backup/backup.sh`.

## What is backed up

**A complete backup is two artefacts**: the nightly archive and a restic repository of the media blobs. `restore.sh` reads both and refuses to finish if it can reach neither source for the media.

`canari-backup-YYYYMMDD-HHMMSS.tar.gz` holds:

| File | Source | Method |
|---|---|---|
| `postgres_auth_db.sql.gz` | PostgreSQL `auth_db` (including the encrypted MLS history in `queued_message`, `mls_*`) | `pg_dump --clean --if-exists` in the container |
| `media_meta.tar.gz` | NO LONGER PRODUCED (2026-12-26): the legacy media index volume is gone, the index is in `auth_db`. Archives older than that date still hold it; `restore.sh` and `restore-test.sh` ignore it with a log line, `backup-report.sh` no longer judges it (the check was deleted, those archives having aged out) | - |
| `authentik_db.sql.gz` | Authentik PostgreSQL | `pg_dump` in the Authentik container |
| `MANIFEST.txt` | - | Timestamp, git commit, content, where the media are |

There is no MongoDB member (the instance held no application database); `restore.sh` ignores `mongo_chat_db.archive.gz` in old archives deliberately. `queued_message` stays in the archive, because it is the encrypted history still owed to offline devices and has no other home.

`backup-objects.sh` (its `forget` groups by `host,tags`, so a change of backed-up paths never strands old snapshots) snapshots `canari-prod_garage_data`, and `canari-prod_garage_meta` into restic (its `backup` step reads as root, for Garage's `node_key`), keeps 14 daily / 8 weekly / 0 monthly (about two months, [decision](../decisions/2026-12-09/media-backups-keep-about-two-months.md)), runs `restic check`, and mirrors to the offsite server with rsync.

- **Those two volumes are an allowlist**: `canari-prod_live_segments` (live segments and replays) is never backed up, because a replay promised gone after 3 days must not survive two months in a snapshot. `.github/scripts/tests/backup-sources.test.sh` runs the script against a stub `docker` and fails if it mounts anything else ([live-replays](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)).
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

`rsync -az --partial canari-backup-<stamp>.tar.gz.gpg <backup-user>@<offsite-host>:<offsite-dir>/` over SSH with `BatchMode=yes`; the key must be pre-authorized. The file sent is the ENCRYPTED archive ([below](#encrypted-offsite-copy-2026-12-24)); the plain one never leaves the host. If the host is unreachable a warning is logged and the backup still completes.

## Encrypted offsite copy (2026-12-24)

Owner, 2026-12-24: *"Chiffrer avant la copie"* ([hardening decisions](../decisions/2026-12-24/hardening-decisions-of-2026-12-24.md), item e; charter principles 1 and 2). Stealing the offsite copy, or the host, gives no readable archive of the past nights.

- **Asymmetric, so the host can encrypt and cannot decrypt.** `encrypt-offsite.sh` encrypts the whole nightly archive (both databases) to a gpg PUBLIC key, `BACKUP_GPG_RECIPIENT_FILE` (default `$HOME/.config/canari/backup-recipient.pub` of the account whose crontab runs `backup.sh`, the deploy account). **The deploy installs it**: the repository VARIABLE `BACKUP_GPG_RECIPIENT_PUB` (a public key is not a secret) is written there by the step `Install the backup encryption public key` of `serve-prod.yml` (`install-backup-recipient.sh`), before the deploy and before `prod-released` moves; the step fails the deploy on an empty value, anything that is not an armored public key block, or any text naming a PRIVATE key, rewrites the file only when its content differs, and logs which. **Rotation: replace the variable, then deploy** (the previous private key stays valid for the archives it encrypted). The private key is held off the host by the owner and is needed only to restore. The local archive stays plain: it is the fast restore.
- **No package on the host.** gpg runs in our own image (`Dockerfile.gpg`: alpine plus gnupg, tag `canari-backup-gpg:<12 hex of the Dockerfile's hash>`, so a digest bump rebuilds it), built by `docker build` from stdin as the backup account on first use; a failed build refuses the offsite copy. The shared host belongs to the school IT department; nothing is installed on it.
- **Never a plain fallback.** A missing, empty, unreadable or non-public key file, a PRIVATE key where the public one belongs (the host must not hold one), a failed image build, a gpg failure, or an output that is still a gzip stream: the offsite copy is REFUSED, nothing is sent, and `backup.sh` exits non-zero (`REFUSEE` in its log; the local archive is already written). `backup-encryption.test.sh` runs the real scripts against a generated test key: the offsite payload is neither gzip, tar nor readable SQL, it decrypts to the byte-identical archive with the test key and not without it, and each refusal copies nothing.
- **The offsite name is `canari-backup-<stamp>.tar.gz.gpg`.** The offsite purge covers both names, so the plain copies sent before 2026-12-24 age out at 14 days. `backup-report.sh` reads the `.gpg` file and requires it to be at least as large as the local archive (gpg adds a few bytes).
- **Out of scope here:** the restic mirror of the media blobs (client-encrypted, in an encrypted repository), the `pre-migration/` dumps (local only) and the hypervisor and NAS copies of other services.

### Restoring from an encrypted offsite copy

The private key is an off-host secret: bring it for the length of the restore only, and delete it after.

```bash
# on the restoring host: fetch the latest .gpg (or name it), point at the key, restore
export RESTORE_GPG_KEY_FILE=/path/to/backup-private.asc   # armored secret key, from the owner's off-host store
export RESTORE_GPG_PASSPHRASE_FILE=/path/to/passphrase    # only if the key has one
./infrastructure/backup/restore.sh --latest-from-mitv --yes
shred -u "$RESTORE_GPG_KEY_FILE"
```

`restore.sh` decrypts a `*.gpg` archive with `decrypt_offsite` (the same image, a throwaway keyring, deleted afterwards) and then restores as usual. By hand, on any machine holding the key: `gpg --decrypt canari-backup-<stamp>.tar.gz.gpg > canari-backup-<stamp>.tar.gz`. **Drill:** decrypt the newest offsite file with the private key and run `tar -tzf` on the result; run it once the key is installed, after each rotation, and before trusting a restore plan.

### Key lifecycle (the owner's one-off)

`gpg --quick-generate-key` and `--quick-add-key ... cv25519 encr` on a machine that is not the host, `--armor --export` for the public half (set as the repository variable `BACKUP_GPG_RECIPIENT_PUB`; the deploy installs it at `BACKUP_GPG_RECIPIENT_FILE`, mode 0644), `--armor --export-secret-keys` for the private half, kept in at least two off-host places (a password manager and a printed or offline copy). A lost private key makes every encrypted offsite archive unreadable for good: the local 7 days stay plain, so rotate the pair when a copy of the private key is exposed, install the new public key, and keep the old private key until the last archive it encrypted has aged out (14 days).

## The nightly restore test (2026-12-25)

A backup is believed because it restored (decision of 2026-12-03, [testing-methodology](../testing-methodology.md)). `restore-test.sh` unpacks the newest `canari-backup-*.tar.gz` and restores `postgres_auth_db.sql.gz` (and `authentik_db.sql.gz`, unless `MICONNECT_PG_CONTAINER` is empty) into a THROWAWAY container: `--network none`, no volume of the estate, no published port, its data in a `canari-restore-test-*` directory beside the archives, both removed on every exit. It never touches the production database or its containers (`restore.sh` is the destructive one). Checks, each a hard failure: the dump loads with `ON_ERROR_STOP`; at least as many tables as the dump creates; **per table, the rows the dump carries (its `COPY` blocks, counted from the archive) equal the rows restored**; the sentinel (`users`, `queued_message`, `account_erasure_jobs` exist and `users` is not empty); a legacy `media_meta.tar.gz` member (archives before 2026-12-26) is ignored with a log line, its absence is expected. The extracted copy sits in a temporary directory for the run only (the local archive is plain already). **Data sits on disk**: `auth_db` measured 1706 MB on 2027-01-02 (`queued_message` 1415 MB), the host has about 6 GB of RAM free, and `/tmp` may be memory. **Guards**: 1 CPU, 1 GB of memory, no swap, `fsync` off; the restores share 25 min (step 35, job 45); free disk is checked first; `--pull=never` with the exact image of `docker-compose.prod.yml` (the host holds it by digest only: between a digest bump on `main` and its deploy, the test fails naming it); each member must compare a `COPY` block. An `always()` step (`--cleanup`) removes what a cancelled run left, only what carries the script's label or marker. **The result never quotes data**: on a SQL failure `detail` holds only the SQLSTATE and first `ERROR:` line with quoted values removed (it reaches a public Actions annotation); psql's full stderr (which may quote rows in `CONTEXT`/`DETAIL`) goes only to the host-local cron log.

- **The result is a file**, `BACKUP_DIR/restore-test.result` (`epoch`, `archive`, `status`, `detail`), written atomically on success AND failure. `backup-report.sh` reads it: `failed` is a finding, a last success over 36 h old is a finding, an unreadable file is a finding, and a file that does not exist yet is a NOTICE.
- **Scheduled from the repository** (reversible choice, 2027-01-02): the `backups` job of `scheduled.yml` runs `run-restore-test.sh` before the report, so nothing is installed on the shared host. It hands the test the `backup.sh` line's variables (`load_backup_env`, shared with the report) and keeps its output in `BACKUP_DIR/restore-test.log` on the host (mode 600, last run only), never in the public job log. Do not add a crontab line too: two runs sweep each other's scratch container.
- **Tested** by `backup-restore-schedule.test.sh` (the wrapper and the job), `backup-restore-test.test.sh` (a stub `docker` whose PostgreSQL answers from a script: a dump that does not load, missing rows, missing tables, a missing sentinel, an empty `users`, each member missing, no archive, no container) and the report's cases in `backup-report.test.sh`; each was seen to fail with the check removed.
- **Le Cercle's and Sky's restore tests** (Le Cercle !59, Sky #241, scheduled on the host) write the same-format file in their own backup directory; `backup-report.sh` reads both with the same wording (fresh, stale, failed, never ran as a NOTICE). Le Cercle's directory comes from its cron line, Sky's from `SKY_BACKUP_DIR` ([below](#skys-archive-and-its-offsite-copy-2027-01-02); unset: a NOTICE telling to set it; a relative value is a finding; a verdict dated in the future is a finding; only the first line of each key is read).
- **Not covered**: the media (a restic restore is its own drill).

## Sky's archive and its offsite copy (2027-01-02)

The report reads Sky's newest `sky-backup-*.tar.gz`: it must be at most 26 h old, hold `sky.db.gz`, and its `.tar.gz.gpg` offsite copy must be at least as large (Sky encrypts with `--compress-algo none`, and sends no plain copy). A missing or unreadable directory, an unreachable host and a path with no host are findings. Sky's script is not one this report can be sure of finding by name, so its places are values: crontab-wide lines of the account that owns the backups, `SKY_BACKUP_DIR=`, `SKY_BACKUP_SSH_PATH=` and `SKY_BACKUP_SSH_HOST=`, which the report exports as it does `BACKUP_SSH_HOST` (no workflow change, no host fact in the repository or its public log; the repository is also at GitHub's 100-secret cap). `SKY_BACKUP_SSH_HOST` unset means `BACKUP_SSH_HOST`; no directory or no path is a NOTICE, never silent.

**Why an age and not a schedule** (reversible choice, 2027-01-02): it needs no host value. A healthy daily run is never over 24 h old, and a missed 04:45 one is about 28 h old when the report runs at 07:30 UTC, so 26 h separates them. **Not covered:** the account the job runs as must be able to read Sky's directory and stat the offsite file; if it cannot, the report says so.

## Configuration variables (`infrastructure/.env`)

| Variable | Default | Description |
|---|---|---|
| `BACKUP_DIR` | a manual-run default only; in production the crontab sets it | Local backup directory |
| `BACKUP_RETENTION_DAYS` | `14` | Days to keep offsite archives |
| `LOCAL_RETENTION_DAYS` | `7` | Days to keep local archives (never more than offsite) |
| `BACKUP_SSH_HOST` | none (private address: unset stops the script, the crontab must carry it) | Offsite rsync destination (empty to disable) |
| `BACKUP_SSH_PATH` | the offsite directory | Offsite directory |
| `BACKUP_GPG_RECIPIENT_FILE` | `$HOME/.config/canari/backup-recipient.pub` | PUBLIC gpg key the offsite copy is encrypted to; absent, empty or private = the offsite copy is refused |
| `RESTORE_GPG_KEY_FILE`, `RESTORE_GPG_PASSPHRASE_FILE` | none | restore only: the off-host private key (and its passphrase), exported for the length of the restore |
| `MICONNECT_PG_CONTAINER` | the Authentik PostgreSQL container | Empty to skip the Authentik dump |
| `MICONNECT_SSH_HOST` | empty | ssh alias of a box running Authentik; empty means the container runs on this machine (true) |
| `HYPERVISOR_MIRROR_DIR` | unset (the `backups` job takes the GitHub repository variable of the same name) | Directory on the offsite host holding the hypervisor's mirrored dumps; only the report reads it; empty skips the check with a notice |
| `POSTGRES_USER` | required | User for `pg_dump` |
| `RESTORE_TEST_PG_IMAGE`, `RESTORE_TEST_REQUIRED_TABLES`, `RESTORE_TEST_ARCHIVE`, `RESTORE_TEST_SCRATCH_DIR` | production's; `users queued_message account_erasure_jobs`; the newest; `BACKUP_DIR` | `restore-test.sh` only: image, sentinel tables, archive, scratch parent |

Rules:

- **An empty value is a decision, an unset one takes the default.** The three variables whose empty value means something (`BACKUP_SSH_HOST`, `MICONNECT_PG_CONTAINER`, `MICONNECT_SSH_HOST`) are read with `${VAR-default}`, never `${VAR:-default}` (`:-` puts the default back on an empty value).
- **The Authentik backup fails when its container is absent**, it is not skipped: only an empty `MICONNECT_PG_CONTAINER` excludes it, because a set but unreachable value is a backup that would succeed without the identities. **A failed step aborts the whole archive**, so a wrong alias for the Authentik host also loses Canari's own dump.
- **The restic password is not in `infrastructure/.env` and not a GitHub secret**, because the CD rewrites that file on every deploy and a repository whose password changes is unreadable. It lives in the deploy account's `~/.config/canari/restic-password` and **must be copied off the machine**: the offsite mirror is a copy of an encrypted repository, not a second chance.
- The dumps are logical, portable across PostgreSQL minor versions. No S3 offsite is in use (the `BACKUP_S3_*` variables exist but are inactive).

## What reports it: `backup-report.sh`

The `backups` job of `scheduled.yml` (daily 07:30 UTC, on the production runner, the account owning the backups) reads the **artefacts, never an exit code** (a vanished cron line produces no exit code) and asks what a restore would: is the newest archive later than the last scheduled run; does it hold every member with pg_dump's closing line; is it offsite (the `.gpg`) and at least the same size; is the newest restic snapshot later than its run; does it hold `garage_data` files and `node_key`; is it in the offsite mirror. A red run is the report. `backup-report.test.sh` tests the verdict against each shape. The four scripts share `backup-config.sh`.

It also reads the hypervisor's dump mirror (map: [every-backup-and-who-holds-its-copy](every-backup-and-who-holds-its-copy.md)) and Le Cercle's archive, because its 04:15 line lives in the same crontab: a line and a daily run, an archive later than the run, `le_cercle.db.gz` in it, and a whole offsite copy (the plain name at the same size, or, once Le Cercle !59 lands, the `.gpg` name at a non-zero size other than the plain one), with its own finding for a host without a path. **Limit**: the encrypted copy is judged present and non-zero only, because Le Cercle keeps no local `.gpg` to compare with; a truncated `.gpg` passes until Le Cercle's own restore test (which decrypts the offsite copy, if it is built to) or a later size reading covers it. That line carries its own `BACKUP_SSH_PATH` (a `le-cercle` subdirectory of Canari's offsite directory; Canari's purge is `-maxdepth 1` by name and the restic mirror's `--delete` is confined to `restic-objects/`). The report reads the variables cron hands that line (crontab-wide, then the line's own prefix), never Canari's `backup-config.sh` or `.env`.

## Restore

```bash
./infrastructure/backup/restore.sh canari-backup-YYYYMMDD-HHMMSS.tar.gz --yes
```

The restore is destructive: it overwrites the current postgres, garage, media and Authentik data with the archive, and refuses to run without `--yes`.

The full procedure is in `infrastructure/backup/README.md`. A brand-new production database is bootstrapped from a restore, never by replaying migrations ([databases](databases.md#migrations)).

## See also

[databases](databases.md), [storage-and-retention](storage-and-retention.md), [storage-forecast](storage-forecast.md), [host-updates](host-updates.md).
