# Docker prune

**Reclaim what a registry can rebuild. Report, and never delete, what only a human can judge.**

## Why

Checked on 2026-08-27, while asking whether le-cercle's `ENOSPC` could happen here: the production host held 57
dangling images and 64 dangling volumes, the second host held 6 and 77, and **no prune ran at all** on either
host. Neither is near its edge - which is why this is a slope to be measured rather than an incident
to be cleared.

le-cercle fills up for the opposite reason, and the difference decides what may be deleted here. Its
pipeline tags every build `le-cercle:<sha>`; a tag is never dangling, so the `docker image prune -f`
in its deploy reclaimed 0 B for months
([durable-rules](../../docs/wiki/durable-rules.md#shared-gotchas---development-cicd)). Our CD pushes to ghcr and the
compose files pull `:latest`, so the image a deploy replaces **loses its tag** and becomes dangling -
reclaimable by the plainest possible prune, and reconstructible by the next `docker compose pull`.

## What it deletes, and why that list is an allowlist

| Deleted | Command | Why it is safe |
| --- | --- | --- |
| Canari's dangling images | `docker image prune -f --filter label=org.opencontainers.image.source=https://github.com/emse-students/canari` (never `-a`) | an untagged layer set OF OURS no container runs; `compose pull` rebuilds it |

| Unused release images (**opt-in**, `--remove-releases`) | `docker image rm <repo>:v<semver>`, by NAME, never `-f` | see below |

**It never deletes a volume and never removes a container.** A dangling volume may be the orphan of a
removed container or may be data whose container is simply not running; `docker volume prune` cannot
tell those apart and neither can a name. An exited container is frequently the only surviving record
of what a volume belonged to, so removing it turns a decidable question into an undecidable one.

The allowlist is a real check in the code - `reclaim()` raises on any kind but `image`, and the
label filter keeps every other tenant's layers out of reach - so widening it is an edit somebody has
to make on purpose. **The build cache is not pruned** (2026-12-03): Canari builds in CI, never on a
host, so the cache there is not ours, and `docker builder prune` has no filter that names an owner.
`canari-prune-scope.test.mjs` fails on any unscoped prune; the deploy follows the same allowlist
([cicd](../../docs/wiki/cicd.md#housekeeping-only-what-canari-owns-2026-12-03)).

## Release images - an allowlist by name, and three guards

Since 2026-10-06 production deploys `v<version>`: the image a deploy replaces keeps its tag, is not
dangling, and the dangling-only prune never reclaims it (eight images per stable). The removal is
OFF unless `--remove-releases` is given; otherwise the plan is only written into the ledger line
(`release_images.plan`), and `--dry-run` prints it.

- **Candidates are matched by name**: `ghcr.io/emse-students/canari/<repository>:v<semver>` only.
  `dev`, `latest`, untagged layers and every other project's images (Authentik, Cercle, Sky) are not
  listed at all.
- **Per repository, the newest `--keep` (default 3) STABLES and, ranked apart, the newest
  `--keep-prereleases` (default 3) PRE-RELEASES are kept** as the rollback margin, each in semver
  order. Dev and production share the daemon, so one ranking would let dev's alphas evict every
  stable rollback; the deploy keeps the same two counts.
- **Never removed, whatever the rank**: an image any container references, running OR stopped (by
  image id, so every tag sharing that id is protected), and an image a compose file passed with
  `--compose FILE...` names literally.
- Removal is `docker image rm <ref>` without `-f`, so docker's own refusal of an in-use image is a
  second guard; a refusal is recorded in the ledger and does not stop the batch.

Tests (python stdlib, fixtures proving what is kept and removed, including the container guard):

```sh
python3 -m unittest discover -s infrastructure/docker-prune -p "test_*.py"
```

## What it reports instead

One JSON line per pass, appended to `/home/canari/docker-prune/passes.ndjson`
(`$CANARI_PRUNE_DIR` overrides the directory), capped at 800 lines by the writer:

| Field | What it separates |
| --- | --- |
| `disk_before` / `disk_after` | the slope itself, on the filesystem holding `/var/lib/docker` |
| `reclaimed[]` | what each prune actually freed - `bytes: null` means docker's output changed shape |
| `dangling_volumes[]` | every volume nothing references, with the evidence below |
| `exited_containers[]` | what a dead stack's volumes point back to |

Each dangling volume carries `project`, `declared_as`, `project_is_live` and `bytes`, which is the
evidence that separates the two causes a reader would otherwise guess between:

- **`project_is_live: false`** - a dead stack. The volume is its data; deleting it is a decision with
  an owner, not a prune flag.
- **`project_is_live: null`** - anonymous. An image declared it, its container is gone, nothing names
  it and nothing will.
- **`project_is_live: true`** - usually just unmounted, and **this is the reading to be careful
  with.** The label names the PROJECT, never the declaration: a service deleted from a live project's
  compose leaves its volume looking owned. `declared_as` is the name to grep the compose file for,
  and the worked example is in this repo's own history - `infrastructure_kafka_data`,
  `infrastructure_zookeeper_data` and `infrastructure_zookeeper_logs` all reported
  `project_is_live: true` on 2026-08-31, months after the broker was removed from
  `docker-compose.prod.yml` and from every service that used to connect to it.

**This repository is public.** The ledger carries names, sizes, labels and timestamps - never the
contents of a mount, never an environment value.

## Running it

```sh
./infrastructure/docker-prune/prune.py --dry-run   # census and print, delete nothing
./infrastructure/docker-prune/prune.py             # reclaim, append a line, print nothing
```

Silence is success. It prints on exactly two occasions, both of which cron captures into the log: a
failure (`docker-prune FAILED: ...` on stderr, exit 1 - a swallowed pass would look like a clean
one), and free space under 15% after reclaiming, which is the point at which the dangling volumes in
the ledger stop being a slope and become the next question.

## Installing it

On `canari`, where `/home/canari/canari` is a checkout CD keeps current:

```cron
# Docker hygiene (05:30) - reclaims Canari's dangling images, reports volumes
30 5 * * * cd /home/canari/canari && ./infrastructure/docker-prune/prune.py >> /home/canari/docker-prune/prune.log 2>&1
```

The second host has **no checkout of this repo**. The script is copied there, which means it can drift, which means the copy command belongs
here rather than in somebody's memory:

```sh
scp infrastructure/docker-prune/prune.py <second-host>:/root/docker-prune/prune.py
ssh <second-host> 'chmod +x /root/docker-prune/prune.py'
```

```cron
# Docker hygiene (05:45) - see infrastructure/docker-prune/README.md in the canari repository
45 5 * * * CANARI_PRUNE_DIR=/root/docker-prune /root/docker-prune/prune.py >> /root/docker-prune/prune.log 2>&1
```

The two hosts run different docker majors (29 on one, 28 on the other), which is why every label is
read through `docker inspect` and never through `docker ps --format`: docker 29 turned `.Labels`
there into a comma-joined string, so `index .Labels "..."` fails outright on one host and works on
the other.

## On the Portail-etu host (nothing is installed yet)

**The host is the school IT department's: neither the script nor the cron entry below is installed
or run there without their written agreement, asked before**
([durable-rules](../../docs/wiki/durable-rules.md)). The steps are kept so the request can name
exactly what would be installed.

Read-only census of 2026-10-08: `docker system df` showed 67 images (12.15 GB, **6.5 GB
reclaimable**), 133 build-cache entries (**6.98 GB, all reclaimable**), 16 volumes (1.43 GB), and `/`
at **88 % used** (38 G of 45 G, 5.5 G free). Of the 67 images, 24 are Canari releases (`v1.1.0`, `v1.1.1`, `v1.1.2`, eight each, so a
`--keep 3` removal reclaims nothing today; the dry-run plan was 24 kept, 0 removed, and a `v2.4.1`
of another project was not matched), 8 are `dev`, and the rest are dangling `canari/*` layers: the
plain dangling prune plus the build cache is where the space is.

Nothing was installed. Dry-run without installing anything (writes no ledger, deletes nothing):

```sh
ssh <production-host> 'python3 - --dry-run' < infrastructure/docker-prune/prune.py
```

Read-only facts about the host, checked 2026-10-09 so the steps below need no guess: the login
user is in the `docker` group (no sudo needed), `python3` is 3.13, docker is 26.1,
the user has **no crontab yet**, `/var/lib/docker` is `drwx--x--- root` (the script only calls
`statvfs` on it, which needs search permission on the parents and nothing more), `/home/canari` does
not exist (hence `CANARI_PRUNE_DIR` in every command below), and the two compose files are
`/srv/canari/infrastructure/docker-compose.prod.yml` and
`/srv/canari-dev/infrastructure/docker-compose.dev.yml`.

To enable it, the user or Master runs these four commands, in this order, and sends back the output
of the third:

```sh
ssh <production-host> 'mkdir -p ~/docker-prune'
scp infrastructure/docker-prune/prune.py <production-host>:docker-prune/prune.py
ssh <production-host> 'CANARI_PRUNE_DIR=$HOME/docker-prune python3 ~/docker-prune/prune.py --dry-run --remove-releases --keep 3 --compose /srv/canari/infrastructure/docker-compose.prod.yml /srv/canari-dev/infrastructure/docker-compose.dev.yml | head -80'
ssh <production-host> 'CANARI_PRUNE_DIR=$HOME/docker-prune python3 ~/docker-prune/prune.py --remove-releases --keep 3 --compose /srv/canari/infrastructure/docker-compose.prod.yml /srv/canari-dev/infrastructure/docker-compose.dev.yml'
```

The third is the dry run (nothing deleted, no ledger line); the fourth is the first real pass and
prints nothing on success. Then the cron entry, installed with `ssh <production-host> crontab -e`:

```cron
# Docker hygiene (05:30) - see infrastructure/docker-prune/README.md in the canari repository
30 5 * * * CANARI_PRUNE_DIR=$HOME/docker-prune python3 $HOME/docker-prune/prune.py --remove-releases --keep 3 --compose /srv/canari/infrastructure/docker-compose.prod.yml /srv/canari-dev/infrastructure/docker-compose.dev.yml >> $HOME/docker-prune/prune.log 2>&1
```

**Expected after the first pass** (from the 2026-10-08 census): Canari's share of the 6.5 GB of
dangling images reclaimed, the build cache untouched, no release image removed (24 kept under
`--keep 3`), `/` lower by that share. Read the slope with `tail -3 ~/docker-prune/passes.ndjson` on the host.

The dangling-image prune is filtered by Canari's image source label, because the daemon is shared:
another tenant's layers and build cache are theirs (2026-12-03). The census numbers above predate
that scope, so the build cache they counted is NOT reclaimed by this script.

## Reading the slope

```sh
ssh <production-host> 'tail -5 <prune-dir>/passes.ndjson' | python3 -m json.tool
```

The number to watch is not the reclaimed bytes - those are noise around a deploy cadence. It is
`dangling_volumes[]` growing without a name being added to `docker-compose.prod.yml`, which means
something is creating anonymous volumes on every restart.
