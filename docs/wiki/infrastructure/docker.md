# Docker and services

**Purpose.** The compose files, the service graph, ports, images and volumes of every estate. It is
not the deploy procedure ([cicd](../cicd.md)) nor the dev estate's isolation
([dev-environment](dev-environment.md)).

**Where it lives**: `infrastructure/local/docker-compose.yml`, `infrastructure/docker-compose.dev.yml`,
`infrastructure/docker-compose.prod.yml`, `infrastructure/garage/garage.toml`, `infrastructure/edge/mesh.conf`.

## Compose files

| File | Purpose | Host ports |
|---|---|---|
| `local/docker-compose.yml` | **Local development and CI.** Builds from source, plain HTTP; the only place `ALLOW_INSECURE_COOKIES=true` belongs | all of them |
| `docker-compose.prod.yml` | **Production**, compose project `infrastructure` | only the `edge` (`FRONTEND_HOST_PORT`, so the frontend can run two replicas during a release, [cicd](../cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)) and Garage tooling |
| `docker-compose.dev.yml` | **`dev.canari-emse.fr`**, compose project `canari-dev`, same host as production ([dev-environment](dev-environment.md)) | only the `edge` (`3080`) and Garage tooling |

`docker-compose.dev.yml` is the DEPLOYED second estate, not the local stack: it requires an immutable
`TAG` and a full set of dev secrets, so running it on a workstation fails at once.

## Service graph

```
frontend (Nginx:80)
  |-- chat-gateway:3000         <- redis
  |-- call-service:3004         <- Cloudflare TURN
  |-- chat-delivery-service:3010 <- postgres, redis, core-service (an owner's device delete ends
  |                                 that device's sessions there, INTERNAL_SECRET; 503 if core is unreachable)
  |-- media-service:3011        <- garage
  |-- core-service:3012         <- postgres
  |-- social-service:3014       <- postgres, core-service, media-service

postgres:5432  auth_db (core, chat-delivery, social)   redis:6379  presence, pub/sub, history streams
garage:3900/3903  media blobs (S3 API / admin API)     mesh:3010/3012/3014  service-to-service calls
```

## Rules in force

- **On the two deployed estates a service never calls another by its name; it calls `mesh` on the
  peer's own port** (`http://mesh:3012`), because the mesh is a pinned nginx the release takes a
  retiring replica out of before it stops ([cicd](../cicd.md#service-to-service-calls-go-through-the-mesh)).
  `replace-modes.py` refuses a compose value naming a rotated service directly. The workstation stack
  has no mesh and no rolling deploy.
- **Object storage is [Garage](https://garagehq.deuxfleurs.fr/)**, reached by `media-service` through
  the generic `minio` npm S3 client (the package name only; our variables are `GARAGE_*`:
  `GARAGE_ENDPOINT`, `GARAGE_PORT`, `GARAGE_USE_SSL`, `GARAGE_BUCKET`, `GARAGE_REGION`).
- **`GARAGE_REGION` is required and must equal `s3_region` in `garage.toml`**, because Garage signs
  with that region while the client defaults to `us-east-1`; a mismatch fails in `bucketExists` during
  `onModuleInit`, so the service never finishes booting.
- **Garage needs an access key id of at least 8 characters and a secret of at least 16**, because it
  refuses shorter ones at start. The container runs `--single-node --default-bucket` with
  `GARAGE_DEFAULT_ACCESS_KEY/SECRET_KEY/BUCKET` taken from `GARAGE_ACCESS_KEY_ID`,
  `GARAGE_SECRET_ACCESS_KEY`, `GARAGE_BUCKET`: on an empty `garage_meta` it writes the layout, imports
  the key and creates the bucket, idempotently. **That key is the only S3 identity in the stack.**
  `GARAGE_RPC_SECRET` and `GARAGE_ADMIN_TOKEN` are separate secrets (cluster RPC, admin API).
- **Nothing in the `Makefile` provisions Garage, and nothing should**, because a second
  implementation of a step the server already performs hides the real defect (a wrong diagnosis once
  produced a `garage-provision` target whose every step said "already present").
- **The six `GARAGE_*` credentials in `local/docker-compose.yml` use `${VAR:?...}` with no
  fallback**, because a default that substitutes a different credential authenticates as somebody who
  does not exist while every container reports itself started. `make local-env` writes all six.
- **A container keeps the environment it was created with**: `docker compose restart` does not re-read
  `.env`; only `up -d --force-recreate` does. Any target that hands a container new environment must
  recreate it.
- **A Garage key whose secret drifted from `.env` cannot be repaired in place**: Garage keeps a
  tombstone for a deleted key id and refuses to re-create it (`KeyAlreadyExists`). `make garage-reset`
  wipes `garage_meta` and `garage_data`, lets Garage self-provision from `.env`, and force-recreates
  `media-service`; local blobs are test data.
- **A frozen copy of an object store keeps deleted user content readable**, so no old volume is kept
  "as a rollback net" past the cutover that replaced it; restic snapshots expire on the
  repository's own schedule ([backup](backup.md)).
- **The Garage health check is `/garage status`**, because the image is distroless (no shell, no
  curl) and `/garage status` talks to the node over its RPC socket.
- **`ALLOW_INSECURE_COOKIES` is read by `core-service` only**; the compose file says it once.
- **The deploy account is in the `docker` group, which is root on the host** (a container that
  bind-mounts `/` writes any file), and it must be, because that account deploys. So a password
  prompt on `sudo` is no boundary in front of that door, and **a destructive control carries its own
  allowlist**: the copy and restore scripts name the compose project they may touch instead of
  trusting the caller's privileges ([durable-rules](../durable-rules.md)).
- **`.env` is regenerated from `.env.example` on every deploy** and drops keys no longer in it, so a
  retired variable disappears by itself rather than needing a hand edit.

## Memory limits in production

Every service of `docker-compose.prod.yml` has `deploy.resources.limits.memory` (the mechanism of
`docker-compose.dev.yml`), because the host is shared with MiConnect and other sites and one leaking
container could take all of it. `compose-memory-limits.test.mjs` fails CI for a service without one.
A limit is a ceiling, not a reservation, and it is set far above the measured use: an OOM kill in
production is worse than no limit.

| Service | Limit | Why |
|---|---|---|
| `postgres` | 3G | 471 MiB used |
| `redis` | 4G | 85 MiB used, but `--maxmemory 2gb`: a lower ceiling would kill it before it evicts, and an append-only rewrite forks and can copy every page once under writes, hence twice `--maxmemory` |
| `social-service`, `chat-delivery-service` | 1G | 176 and 128 MiB used |
| `chat-gateway`, `call-service`, `media-service`, `core-service`, `frontend-ssr`, `frontend` | 1G | not measured; the floor for an app service (dev runs them at 768M) |
| `garage` | 2G | not measured; holds the media volume (dev: 1G) |
| `garage-live` | 1G | not measured (dev: 256M) |
| `edge`, `mesh`, `adminer` | 512M | not measured; proxies and a database console |

Measured with `docker stats` on 2027-01-02, on a 12 GB host with about 6.5 GB available. The
limits add up to more than the host: they bound what ONE runaway service can take (4G at worst), not
all of them at once, and an overlap replacement runs two replicas for a moment, each with its own. No
`memswap_limit` is set, so swap is never capped below memory. MiConnect
(`infrastructure/authentik/compose.yml`) is not limited here.

The first stable carrying this recreates the `pinned` services too, because their definition changed:
`postgres` stop-first, before the migrations, then `redis`, both Garage nodes, `edge` and `mesh` in
place (`adminer` too). Expect a few seconds of errors, once
([cicd](../cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)).

## Images

`ghcr.io/emse-students/canari/<service>:<tag>`. `TAG` defaults to `dev`. **`:latest` is moved by a
stable release and by nothing else; `:dev` by an `X.Y.Z-alpha.N` pre-release and by nothing else; a
push moves neither**, because a deploy resolves a tag for every service in the compose file,
including the ones not rebuilt, so one shared moving tag would hand an estate the other's images.
Each image also carries its commit sha and its `vX.Y.Z`: pin those to name an exact build.

## Starting the local estate

```bash
make run-services      # up -d
make reload-services   # restart
make reset-services    # restart + clear DBs (drops volumes)
docker compose -p canari-local -f infrastructure/local/docker-compose.yml --env-file infrastructure/.env up -d
```

**`-p canari-local` is part of the command**: compose derives the project name from the file's
directory, so without it a stale `local` project from another checkout could be driven instead, with
conflicting ports. The name lives once, as `LOCAL_PROJECT` in the `Makefile`; every target goes
through `$(LOCAL_COMPOSE)`.

### The local estate is plain HTTP (`http://localhost:8081`) and cannot be TLS

A Tauri app has two HTTP stacks: the WebView (honours the Android network security config) and the
Tauri http plugin, Rust `reqwest`, which carries `webpki-roots` and neither `rustls-native-certs` nor
`rustls-platform-verifier` (`frontend/src-tauri/Cargo.lock`). It trusts the bundled Mozilla roots and
nothing else, so no private certificate can be trusted by the app's `fetch` without changing the app.
The Android `SameSite=Lax` cookie problem TLS was meant to solve is fixed in the client
([sessions](../sessions.md#the-credential-a-client-carries-itself)).

- **A second proxy hop makes a server parse headers it only generated**, in their own buffer
  (`proxy_buffering off` covers the body only); this estate's CSP is about 1.5 kB, so a TLS listener in
  front of `:80` answers every page `502`.
- **A health probe must resemble the traffic**: `/api/version` sets no CSP and stayed healthy through
  that 502, so the probe also fetches `/chat`.

### Putting the current frontend on the local estate

```bash
make local-frontend    # BUILD_WEB=1 build + assert the shape + rebuild BOTH frontend images
```

- **A bare `bun run build` produces the wrong artefact and the failure is a success**: `kit.config.js`
  picks adapter-static unless `BUILD_WEB` is set (so Tauri builds by default), while
  `Dockerfile.frontend-ssr` (`COPY frontend/build ./`, `node index.js`) and `Dockerfile.frontend`
  (nginx, `build/client` and `build/prerendered`) want the web shape; the image builds and the
  container dies on `Cannot find module '/app/index.js'`.
- **Rebuild both frontend images**, because nginx holds its own copy of the assets and a reloaded
  client would take old JS with a new shell. `make local-frontend` asserts `index.js`, `client/`,
  `prerendered/` exist and waits for the containers to survive. An open browser keeps old code until
  it reloads (`bundle.mjs` in the harness compares and fixes that).

## Dev host ports

Each service is offset from its canonical port in dev.

| Service | Canonical | Dev host |
|---|---|---|
| chat-gateway | 3000 | 3100 |
| call-service | 3004 | 3104 |
| chat-delivery-service | 3010 | 3110 |
| media-service | 3011 | 3111 |
| core-service | 3012 | 3112 |
| social-service | 3014 | 3114 |
| frontend (Nginx) | 80 | 3080 |
| Redis | 6379 | 6380 |
| PostgreSQL | 5432 | 5433 |
| Garage S3 API | 3900 | `GARAGE_API_HOST_PORT` (default 19010 prod / 19100 dev) |

## Health checks and volumes

chat-delivery-service, Garage and Redis have health checks; the others wait on `service_started`.

| Volume | Contents |
|---|---|
| `postgres_data` | PostgreSQL data directory |
| `garage_meta`, `garage_data` | Garage metadata (LMDB) and media blobs |
| `media_meta` | REMOVED 2026-12-26 (legacy JSON index, long imported); the orphan volume on a host is deleted by hand, see [media-state-postgres](../services/media-state-postgres.md) |
| `media_upload_sessions` | no longer written (sessions are Postgres rows and their parts objects, [media-service](../services/media-streaming-upload.md)); not backed up |
| `garage_live_meta`, `garage_live_data` | the `garage-live` node (bucket `canari-live`, no published port): live segments that become a replay. **Never backed up** (owner decision D2, [live-replays](../live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)), asserted by `backup-sources.test.sh` |

## How to verify

`docker compose -p canari-local ps` lists the estate the harness talks to; the Garage boot log shows
`Created initial layout`, `Creating default access key`, `Creating default bucket`.

## See also

[dev-environment](dev-environment.md), [storage-and-retention](storage-and-retention.md), [backup](backup.md), [cicd](../cicd.md).
