# Container logs: the ceiling, and what outlives a deploy

**Source**: `x-logging` in `infrastructure/docker-compose.prod.yml`, `docker-compose.dev.yml` and `authentik/compose.yml`; `infrastructure/lib/archive-logs.sh`, called by `infrastructure/deploy/deploy-environment.sh`; `infrastructure/lib/log-retention.sh` and `infrastructure/deploy/log-retention-report.sh`, run daily by the `log-retention` job of `scheduled.yml`. Asserted by `.github/scripts/tests/compose-logging.test.sh` and `log-retention.test.sh`.

## Three problems, three mechanisms

| Problem | Mechanism | Where |
|---|---|---|
| A container log grows without a ceiling | `json-file`, `max-size: 10m`, `max-file: "3"` on every service through one `x-logging` anchor (at most about 30 MB a container) | the three compose files |
| A container log dies with its container, and `up -d` recreates containers | `archive_logs` copies the last 30 days of every container's log of the project to `~/deploy-log-archive/<project>/<UTC stamp>/<container>.log.gz` just before the first `up -d`; the newest 10 deploys are kept, none older than 30 days | `infrastructure/lib/archive-logs.sh` |
| The privacy policy promises IP logs are kept 90 days at most, and a size cap is no bound in time | archives pruned by age at every deploy and daily; a live log holding a line older than 60 days turns the daily run red | [below](#the-90-day-ceiling) |

**Rotation alone fixes only the first**: recreating a container deletes its log. The archive is what keeps evidence across a release, because reports arrive hours to days after the fact and deploys are frequent.

## Reading an archive

```sh
# on the production host
zcat <archive-root>/canari-prod/<stamp>/canari-prod-social-service-1.log.gz | grep 'POST /api/posts'
```

The stamp is the moment the deploy started replacing the estate; the archive holds what ran BEFORE it, with `docker logs --timestamps` lines. The live log is read with `docker logs`. **Check a container's `StartedAt` before concluding a request never happened**: nothing earlier than the last recreation exists in its live log. The archive belongs to the runner account (the operator's own account cannot list it).

## Rules

- A service added to a compose file must carry `logging: *logging`; the self-test derives the service list from the file, so a service without it fails CI.
- A container whose log cannot be read is reported (`::warning::`) and skipped. Retention is a count of deploys AND an age: the count is what evidence needs, the age is what the privacy policy allows, and the stricter wins. The dev estate is archived the same way under its own project name.
- `max-size` is a property of the container, applied when `up -d` recreates it, so a change takes effect at the next deploy. Authentik's compose is hand-run ([authentik](authentik.md)): bounded when next recreated, not archived by the deploy.
- **No unattended container recreation for log retention** (owner): a log bound reaches a container at its next ordinary recreation. No job, cron or agent recreates one for that alone, because a recreation is a short outage on a host this project does not own.
- **Third-party services are told to be quiet only where their own code says it is the ordinary path**: Garage runs `RUST_LOG: warn` (it wrote every S3 request and health check at INFO, each already visible in media-service and nginx) and Postgres `-c log_checkpoints=off` (a routine event several times an hour; the official entrypoint keeps initialising the cluster because `postgres` is the first word). `compose-logging.test.sh` asserts both in all three compose files; they reach a container at the next ordinary deploy.
- Disk is tight on the shared host: the figure to watch is build cache and unused images ([backlog](../backlog.md), `docker-prune`), not these logs.

## The 90-day ceiling

**The promise**, `frontend/src/routes/legal/privacy/+page.svelte`: technical logs (IP, timestamp) are kept at most 90 days for security, then deleted automatically.

**What carries a client address**: only the frontend container's nginx, in its access log (`canari_redacted`, `infrastructure/local/Dockerfile.frontend`, real client address through `real_ip`) and error log (`client: <ip>`). Both go to stdout/stderr (the stock image symlinks `/var/log/nginx/*.log`), so no log file is written inside a container; they live in the container log and its archives. No NestJS or Rust service logs an address. Other services' logs carry user ids, and third-party containers log peer addresses of their own (garage, adminer, postgres with `log_connections`), today container-network addresses, so the ceiling applies to every container.

### The access log diagnostic fields

Five fields trail the `canari_redacted` line: `rt=` total request time, `urt=` upstream response time, `ust=` upstream status (`-` when nginx answered from disk), `ce=` the response's `Content-Encoding`, `deg=` the `X-Canari-Degraded` header (`1` degraded head, `ssr-unavailable` app-shell fallback). No address, cookie or query is added, so the ceiling and the policy are unchanged. `access-log-redaction.test.mjs` asserts the five are present and that no cookie or authorization variable enters the format. Reading: `deg=1` on a crawler hit is the SSR admitting a degraded head; `urt` near 1.5 s with `deg=-` is a slow enrichment that still answered; `ust=502` with `deg=ssr-unavailable` is the container down.

### The error log of a WebSocket location

**The error log must not record a WebSocket request line: the access log's redaction does not reach it.** `/api/ws` and `/api/call` carry a short-lived credential in their query, and nginx's error log prints the raw request line beside any error (an upstream reset of an upgraded connection among them). Both locations declare their own `error_log /var/log/nginx/error.log crit;` (same destination, the container's stderr). Cost: a socket's upstream errors leave the error log; the access log still writes one redacted line per socket with `status`, `urt=`, `ust=`. `access-log-redaction.test.mjs` fails a location that forwards `Upgrade` without that level and fails if it finds neither socket. The calendar feed (`/api/associations/calendar/feed.ics?token=...`, the URL being all a calendar app can carry, [profiles-and-access](../profiles-and-access.md#d40-re-decided-2026-11-14---the-link-is-its-holders)) is the same case without the upgrade: same `crit` level, same test; its upstream errors are in the social-service log and `ust=`. Moving the credential out of the URL would make the level moot ([backlog](../backlog.d/auth-refresh-sign-out-and-sessions.md#p3---the-websocket-credential-moves-out-of-the-url-design-improvement-2026-11-13)).

### A size cap is not an age cap

`max-size`/`max-file` bound bytes: a busy container rolls over in minutes, a quiet one (postgres, redis, garage, the dev estate) holds months, a deploy recreates only the services whose image changed, and Docker has no time-based rotation. So there is no proof from the size cap, and none is claimed.

| Where | Bound | Mechanism |
| --- | --- | --- |
| The deploy-log archive | an archive holds at most the 30 days before its deploy (`docker logs --since 720h`) and is deleted at 30 days, so a line lives at most 60 days plus the gap between prunes | `prune_log_archive`, at every deploy and daily (`log-retention-report.sh`); allowlist: only a directory named like a stamp it writes is removed, anything else is reported |
| A live container log | **reported, not enforced**: a line older than 60 days turns the daily run red naming the container and date; older than 90 days is reported as the promise broken | `report_live_log_age` asks each log `docker logs --until 1440h` (the log is the evidence, so a rotated busy container is not reported) |
| `auth_sessions."lastIp"` / `"userAgent"` | at most 30 days + 1 hour | every write of `lastIp` moves `expiresAt` `SESSION_TTL_SECONDS` later in the same statement; the hourly sweep deletes the row past it (`auth-sessions.service.spec.ts`) |
| The nightly backup archive (holds `auth_sessions`) | about 16 days offsite and about 9 days locally, plus the 30-day row bound | `backup.sh` ([backup](backup.md)); restic holds only object volumes, no log and no IP |

**Why the live half is a report**: the only operation deleting a live line is recreating its container, which on production is an unwatched restart; automating it is an owner decision ([backlog](../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)). Until taken, a red `log-retention` run is acted on by hand, after archiving as a deploy would (`. infrastructure/lib/archive-logs.sh && archive_logs docker canari-prod "$LOG_ARCHIVE_ROOT" 10`):

```sh
# on the production host, in the deploy path (dev: docker-compose.dev.yml)
TAG=<the tag the estate runs> docker compose -f infrastructure/docker-compose.prod.yml \
  --env-file infrastructure/.env up -d --no-deps --force-recreate <service>
```

**The bound, honestly**: the archive's 60 days plus the prune gap; the prune runs at every deploy and daily on a GitHub schedule that delays and drops slots (up to about 12 h late), so the 30 days between 60 and 90 are slack, not a guarantee. Live logs are bounded only once a human acts on the red run. **Nothing on the shared host is bounded by this repository** (its journal, reverse proxy, intrusion-prevention and endpoint agents are the host owner's): [dsi-log-retention-request](dsi-log-retention-request.md).

**Verify**:

```sh
gh run list --workflow scheduled.yml --limit 5          # the log-retention job, daily
gh workflow run scheduled.yml -f job=log-retention      # by hand
ls <archive-root>/canari-prod/   # on the production host: no stamp older than 30 days
```
