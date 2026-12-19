# The shared host: what it does to every operation

Production, dev and the identity provider run on one machine that this project does not own. Other associations and school IT tooling (security software, backups) live beside it. These rules bind any command run there, not just a migration.

## Where the code is

- Deploy scripts: `infrastructure/deploy/render-env.sh`, `infrastructure/deploy/deploy-environment.sh`.
- Port and prune tests: `.github/scripts/tests/deploy-env.test.sh` (`reserved_host_ports`), `.github/scripts/tests/canari-prune-scope.test.mjs`.
- Edge nginx: `infrastructure/local/Dockerfile.frontend`.
- The installed set, access routes and host map are in the private operations notes.

## Rules

### What needs the IT department (DSI)

- **Never ask the school IT department (DSI) for anything.** Because the owner decided no agent writes to them, files a ticket with them or plans work that waits on them. A design that would need a name, a port, a mail rule, an account or an install is redesigned to need nothing. Where a rule still needs their written agreement, the request is the owner's to make: the agent stops and says what is needed.
- **Install, remove or reconfigure nothing for security on the host without the DSI's written agreement, asked before and not after.** Because installed software is reachable software that needs updates and must be mapped for their audit. It covers `apt` install or purge, a package repository, a systemd unit, a user, a group, a `sudoers` rule, a firewall, `unattended-upgrades`, nginx and a cron entry. Read-only inspection stays free. Ask naming the package, its repository, its version, its network exposure and who updates it; "the migration needs it" is not an agreement. See [estate-migration](infrastructure/estate-migration.md#what-this-project-installed-on-the-shared-host-and-what-the-dsi-must-map-2026-10-09).
- **A service inside one of our own compose projects is ours, not a host install.** Because the agreement rule is about the host's software (packages, repositories, units, users, the host nginx, the firewall), which stays untouched; our containers are deployed without a request.
- **Put no new container on the host until the DSI has extended the root disk and said go.** Because the headroom is theirs to grant; the one container let through is the agreed mesh nginx (one in production, one in dev), and any other still needs the written agreement. See [host-updates](infrastructure/host-updates.md#the-root-disk-no-new-container-until-the-dsi-extends-it-2026-10-24).
- **Recreate no container unattended just to apply a log setting.** Because a recreation is a short outage on a host we do not own; a retention bound reaches a container at its next ordinary recreation. See [logging](infrastructure/logging.md#no-unattended-container-recreation-for-log-retention-owner-2026-10-24).

### Operating on it safely

- **Never sweep ports and never retry a login in a loop.** Because the host's security tooling may ban a source address, and the address it sees is production's own, so a careless probe bans the estate. A refused connection can also be a schedule rather than a fault.
- **Verify the state after a bulk file operation, never the exit status; work in small batches.** Because the host's security tooling may interrupt `rm -rf`, a volume restore or an unfiltered `docker system prune` mid-way with no diagnostic we can read. See [estate-migration](infrastructure/estate-migration.md#2-the-measured-starting-point-2026-09-23).
- **Name which storage class a capacity figure means (local disk or network-attached with snapshots).** Because they differ in size, free space and recovery; a snapshot tree is not a backup this project controls, and space freed there stays held by older snapshots.
- **Do not read `find -user` as authorship; delete an account and its files in one operation and give new accounts an explicit uid above the high-water mark.** Because `useradd` hands out the lowest free uid, so a deleted account's leftover files are silently inherited by the next one.
- **Ask which installed package still comes from a repository, by joining its `Packages` index against `dpkg-query`, not "what is installed".** Because a repository outlives the packages it shipped: it stays declared, stays a trusted origin for unattended upgrades, and still owns installed packages, with no warning.
- **Remember uid 1000 belongs to a host account.** Because a container writing through a bind mount as uid 1000 leaves files owned by that account; it is benign only by luck. Prefer named volumes.

### Restores and moves

- **Never change a named volume's contents while its consuming container is running: stop it, restore, start it fresh.** Because the running process holds state in memory that diverges from the restored volume (a Garage node failed its handshake with `failed opening client secret box`).
- **Check a restored directory's mode and owner as its own fact.** Because a copy carries a file's mode and not its directory's: a writable SQLite file in a root-owned `755` directory fails the first write in WAL mode, which must create `-wal` and `-shm` siblings. A hash or `PRAGMA integrity_check` says nothing about the directory.
- **A move finished by hand is untested: re-check every host port, path and unit name a deploy asserts against the new host, in a test that names the measured reserved ports and a reason for each.** Because the first automated deploy runs against production; a port right on a dedicated machine is a claim about that machine. Enforced by: `.github/scripts/tests/deploy-env.test.sh` (`reserved_host_ports`). Do not tidy the production frontend host port back to its old value. See [estate-migration](infrastructure/estate-migration.md#the-move-was-finished-by-hand-so-the-first-automated-deploy-took-production-down---2026-09-25).
- **Keep the deploy's port-conflict repair an allowlist of this project's images.** Because it found a host service, refused to touch it and stopped; a denylist would have killed it. Enforced by: `.github/scripts/tests/canari-prune-scope.test.mjs` (`on_port_conflict`).

### Edge and origins

- **Set `real_ip` (`set_real_ip_from` the connector's address, `real_ip_header X-Forwarded-For`, `real_ip_recursive on`) before pointing any defence or rate limit at a log.** Because behind a tunnel every request carries the connector's address, so the first abusive request would ban the relay and take the hostname down; switching on a defence is itself a change that can cause an outage. Trust the connector's address, not the service's former VM; `realip` runs before the access phase, so the one edit also fixes an in-line bouncer. Verify with a ban list naming no internal address. See [estate-migration](infrastructure/estate-migration.md#crowdsec-covers-this-host-in-two-halves-and-only-one-of-them-reaches-every-vhost).
- **A native app's storage is not tied to a public hostname; a browser's is, and nothing bridges the two.** Because the Tauri apps keep `mls.bin`, SQLite and the device key on the OS filesystem under the app's own identity (the WebView stays on `tauri://localhost`), while on web the same state is IndexedDB, partitioned per origin, so a browser session moved to a new host starts from zero and looks like a new device in every conversation.
- **Redirect only document navigation from the old name; keep `/api/` (the socket is `/api/ws`), `/.well-known/`, `/_app/`, `/fonts/` and `/emoji/` proxied there, and arm the redirect only once the new host is verified working.** Because installed apps and already-open tabs still use those paths at the old name, and a redirect armed early strands every web user on a host where nothing unlocks. The owner knowingly accepted that the old name serves apps only. See [estate-migration](infrastructure/estate-migration.md#a-browser-cannot-follow-a-redirect-and-keep-its-state---and-the-user-took-that-cost-knowingly-2026-09-25).

## See also

- [estate-migration](infrastructure/estate-migration.md)
- [host-updates](infrastructure/host-updates.md)
- [logging](infrastructure/logging.md)
- [decisions of 2026-11-25](decisions/owner-decisions-of-2026-11-25.md)
