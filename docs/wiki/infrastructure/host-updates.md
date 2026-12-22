# Host OS updates

**The per-host table, findings per box and operating notes are kept in the operators' private notes**: they map which machines run what and where updates are missing. The mechanism and the rules that bind code stay here.

Dependabot, auto-merge and the ceiling reason about `package.json` and `Cargo.toml`; nothing else reasons about the Debian packages of the hosts the services run on. `unattended-upgrades` (security) plus a report closes that.

## The policy: security origins only, and nothing reboots

`/etc/apt/apt.conf.d/52canari-unattended-upgrades`:

```
#clear "Unattended-Upgrade::Origins-Pattern";
#clear "Unattended-Upgrade::Package-Blacklist";

Unattended-Upgrade::Origins-Pattern {
        "origin=Debian,codename=${distro_codename}-security,label=Debian-Security";
        "origin=Debian,codename=${distro_codename},label=Debian-Security";
};
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Remove-Unused-Kernel-Packages "false";
Unattended-Upgrade::SyslogEnable "true";
```

- **`#clear` comes first, and without it the file is decorative**: an APT configuration list accumulates across files, so declaring `Origins-Pattern` appends to what `50unattended-upgrades` already allows (the resolved list opened with the whole of stable, and two Debian releases disagree on the defaults).
- **Security only**, because the risk is asymmetric: ignoring a security update is the larger risk; everything else (`-updates`, where a PostgreSQL major would arrive) stays a decision. Nothing reboots and no kernel is removed.

## The report, and why a red workflow run is the channel

**A correct mechanism with no report is found by hand, a day late.** `scheduled.yml` runs `infrastructure/deploy/host-update-report.sh` daily on the self-hosted runner and FAILS the run on any finding; a failing run is the only alert channel this estate has. It reports the host it runs on. It never reads a pending count alone: it reads whether the timer RAN (`is-enabled` says nothing), the last log outcome and the resolved origin list. A switch reading "on" with the package absent is a finding.

**A software-RAID monitor with no alert destination refuses to start on every boot.** Rule: **an alert address on a host with no mail transport is worse than no alert** (the unit reads healthy while the spool is unread); route the event to syslog with severity by event class, and prove the alarm by firing a test event through the real path. A stale `spares=` declaration cries wolf at every boot and is removed.

## The root disk

The host's administrators asked for **no new container on that host until they extend the root disk and say go** (a new service, estate or sidecar alike). The report (`host-update-report.sh`, the `hosts` job of `scheduled.yml`, daily) prints the root filesystem's percentage and the three consumers that are ours, and **turns the run red at `DISK_FAIL_PERCENT` (85)**:

| Line | Read from | Note |
| --- | --- | --- |
| root filesystem | `df -P -k /` | the finding; an unreadable `df` is a finding too |
| backups | `du -sk` of the `BACKUP_DIR` the runner account's crontab sets | archives and the local restic repository ([backup](backup.md#retention)) |
| docker | `docker system df` | the WHOLE daemon, co-tenants included; images pruned by [docker-prune](../../../infrastructure/docker-prune/README.md) |
| runner leftovers | every runner beside the one running the job, from `RUNNER_WORKSPACE` | a note, never a finding |

The threshold is pinned by `host-update-report.test.sh` (85 fails, 84 passes, the variable moves it, an unreadable `df` fails).

**What is safe to delete by hand** (never by cron: the runners' home is a directory of the shared host and a cron there is a change its administrators have not agreed to):

- **Old runner versions.** A runner updates itself: it unpacks `bin.<new>` and `externals.<new>` beside the old ones, moves the `bin` and `externals` symlinks, and never deletes the old pair (several GB over the four runners). Safe: a `bin.<v>` or `externals.<v>` directory that the symlink does NOT point to (read it with `readlink`), and the contents of `_work/_update`. Not safe: the directory a symlink names, the symlinks, the runner's configuration (`.runner`, `.credentials*`), `_work/<repo>` while a job runs, `_diag`. Every runner release leaves one more pair, so it comes back.
- **Local nightly archives older than 7 days**, after checking the offsite copy holds the same files ([backup](backup.md#retention)).

## Scope, deliberately

The report covers only the host the runner lives on. A RAID sensor without a report channel and a library security fix installed but not yet in effect stay as they are, on purpose: the shared host's update policy is the school's, judged on our questions only, and a library it installed but did not restart is the school's to restart. The owner's three older VMs get no runner key, no RAID report channel and no decommission plan (a decision, not a gap, not reopened without the owner).
