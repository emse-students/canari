# Rules: migrations, object storage and deleting infrastructure

Each NestJS service owns a database schema built from a frozen baseline plus numbered migration files. Media blobs live in an S3-compatible store (Garage) and the stack runs under Docker Compose on a few shared boxes. Most rules here are about not deleting or trusting the wrong thing: a green check that measured nothing, a name that looked like debris, a default that swapped an identity.

## Where the code is

- `apps/*/src/baseline/baseline.sql`, `apps/*/src/migrations/` - the schema; tests `.github/scripts/tests/migration-baseline-postgres.test.sh` and `migration-baseline-runner.test.sh`.
- `infrastructure/local/docker-compose.yml`, `infrastructure/docker-compose.dev.yml`, `infrastructure/authentik/compose.yml`, `infrastructure/deploy/`, `infrastructure/backup/backup.sh`, `Makefile` (`garage-reset`).
- `.github/scripts/tests/compose-wiring.test.sh` - the compose wiring gate.

## Rules

### Migrations

- **A baseline is generated and frozen at a stable tag and proven on a real server.** Never hand-edit `apps/*/src/baseline/baseline.sql`; regenerate it from the tag's entities and files (a baseline built from HEAD is circular). The cut is frozen by commit as well as name (`canari:cut-commit`), since stable tags are moved onto the shipped alpha commit. A new migration is a new file, never folded into a baseline. A stub `psql` or in-process Postgres does not prove the SQL a runner sends: the fresh path is run on the CI `postgres:18` service. A state of "tables and no replaced file in the ledger" is decided by the baseline's own row, or the next deploy replays the chain over a finished schema; in production it is refused, not run. Enforced by: `migration-baseline-postgres.test.sh`. See [migration-baseline](infrastructure/migration-baseline.md).
- **Check the highest migration number on `main` before naming a file.** A duplicate number is loud (the runner exits 1 before applying anything) but only once both branches have merged.
- **The Cercle repo's contract is its own `AGENTS.md`** (per-action guard, 403 not redirect, empty signing key, date model, `bun:sqlite` and migration traps, run-time config rule). Read it there; do not copy it here. Its CI pipeline is described in [ecosystem-convergence](ecosystem-convergence.md#proving-a-pipeline-runs-without-the-api-that-would-have-said-so).

### Deleting and reclaiming

- **A destructive control takes an allowlist.** The media sweep takes `ephemeral` objects and nothing else, so a document whose upload named no class is not swept. See [media-retention](services/media-retention.md#the-classes).
- **A count is not a comparison.** Compare the key sets in both directions.
- **A rollback window on an object store keeps deleted user content readable.** Weigh that against what the window buys.
- **The database cannot say what references a media object.** An attachment id travels inside the ciphertext, so "is this blob still needed" is answered from the migration record, never a query.
- **Before deleting a volume, mount it and ask it.** A throwaway container is the only measurement that postdates the decision.
- **A volume outlives the compose file that named it.** Every deleted service owes an explicit `docker volume rm`, often more than one.
- **A name that looks like debris is not evidence.** Enumerate with `ls -l` and resolve every link first (a runner's `bin` is a symlink into the newest numbered `bin.*` directory).
- **Before reclaiming anything that holds a checkout, ask upstream whether its commit still exists.** If not, the directory is an archive and its disposal belongs to its owners.
- **A repository outlives the packages it shipped.** Ask "which installed package still comes from here" (join the repository's `Packages` index against `dpkg-query`), not "what is installed".
- **`deluser` does not sweep supplementary groups.** `getent group docker` naming a uid that no longer resolves is the diagnostic.
- **A redirect URI is removed on the identity provider's own record of who came back to it.** Each `authorize_application` event carries the redirect URI it ended on; one `ak shell` loop tells which client still lands where. A loopback origin lives on the local client (`miconnect-canari-local`) only; production and dev carry their web origin and `fr.emse.canari://`. See [authentik](infrastructure/authentik.md#the-three-canari-providers-and-what-each-one-lets-a-client-come-back-to).
- **A key id can be tombstoned, and then only the volume can go.** Garage refuses to re-create a deleted access key id (`KeyAlreadyExists (409)`), so deleting a key to reset it is irreversible; `make garage-reset` is the supported path.

### Compose, proxies and probes

- **Declare the compose project name (`name:`).** Without it Compose uses the directory name, and a restore into a differently named directory comes up healthy on a blank database. Verify with `docker compose up -d --dry-run` (`Running`/`Healthy`, not `Recreate`). `infrastructure/authentik/compose.yml` declares `name: miconnect`. See [estate-migration](infrastructure/estate-migration.md).
- **A fresh Postgres volume is not ready when the socket says so.** The entrypoint's temporary server listens on the unix socket only; probe over TCP (`-h 127.0.0.1`), several times in a row, and refuse to restore into a database that already holds tables. See [authentik](infrastructure/authentik.md#postgresql-16---18-2026-10-31).
- **A host-side port offset never appears in a container-to-container address.** Peers use the port a service listens on, not the number left of the colon in `ports:`. Enforced by: `compose-wiring.test.sh`, which derives each service's listening ports from the file. Check whether the thing being avoided is published at all before offsetting.
- **A gate aimed at one member of a class asserts nothing about the others.** Two deployed estates are two members; prefer one assertion taking the member as a parameter. Where members legitimately differ, the differences are a denylist of named exceptions with reasons, never an allowlist of what to inspect. Enforced by: `compose-wiring.test.sh` (see [dev-environment](infrastructure/dev-environment.md) and [development](development.md)).
- **Adding a proxy hop makes a server parse its own output.** Response headers are read into `proxy_buffer_size` (one page by default); a generated header such as the ~1.5 kB CSP is measured only when something reads it back, so a second hop can answer `502`. Size the buffer where hops are added.
- **A health check fetches what a user fetches.** A probe on `/api/version` (no CSP, cheap) stayed healthy while every page was broken; fetch a real page too.
- **A default that substitutes a different credential is not a degraded mode.** A missing credential must refuse to interpolate (`${VAR:?message}`, as in `infrastructure/local/docker-compose.yml`), because `.env` generation already writes it and an absence is a broken `.env`.
- **A container keeps the environment it was created with.** `docker compose restart` proves nothing about `.env`; only `up -d --force-recreate` re-reads it.
- **Read the container's own log before writing the missing step.** `garage server --single-node --default-bucket` already provisions layout, key and bucket on an empty volume; a Makefile step doing the same is a second implementation.
- **An inability to measure is never reported as a failing measurement.** A probe either names why it could not run or is replaced by one that works on every member (`.Config.Env` from `docker inspect` needs no shell; a distroless image has none). When a check passes, prove it can fail with one falsified value on a copy.
- **A loop body that runs `docker` eats the loop's stdin.** Read input on fd 3 (`done 3<file`, `read <&3`); one implementation, not a better comment.
- **A source that is configured and unreachable is a failure; only an unconfigured one is an exclusion.** In `backup.sh`, only the gesture that declares a source unwanted may skip it; never `WARN absent - ignore` followed by exit 0.
- **A manifest is derived from what was produced, never written as a literal.** `MANIFEST.txt` is what is read to find a gap; an undescribed member says so rather than being omitted.

## See also

- [infrastructure/docker](infrastructure/docker.md), [infrastructure/migration-baseline](infrastructure/migration-baseline.md), [infrastructure/authentik](infrastructure/authentik.md), [infrastructure/estate-migration](infrastructure/estate-migration.md)
- [services/media-retention](services/media-retention.md), [cicd](cicd.md), [infrastructure/dev-environment](infrastructure/dev-environment.md)
