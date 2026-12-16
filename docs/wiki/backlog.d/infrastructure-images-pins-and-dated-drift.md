## Infrastructure: image pins, root images, advisories and dated shims

target: 1.11.1

### The server images keep themselves up to date: pinned digests, Dependabot, a server-only release and a weekly scan

Goal (owner, 2026-11-16 and 2026-11-19): a vulnerable base image is replaced without a human noticing it first and without shipping the stores for a server-only change. The weekly scan of the deployed images TRIGGERS the server-only release by itself for a digest bump; anything larger opens an issue ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

Left:

- **The server-only release kind does not exist** in `release_kind()` (`.github/scripts/lib/release-preconditions.sh`). A label such as `-server.N` is already a valid pre-release, so the kind needs its own tag shape, and `release.yml` must skip the stores and the version bump behind a health check and an automatic rollback to the previous images. Until then the scan (`scheduled.yml` `deployed-images`, `deployed-image-issues.sh`) only opens the issue and cannot trigger a release for a digest bump already merged on `main`.
- **The authentik server image is the one unpinned digest**: the release gate (`ak_pin_image` / `ak_decide`) reads `infrastructure/authentik/compose.yml` as one literal orderable version. Teach the gate a `tag@digest` line, then delete its `EXEMPT` row in `.github/scripts/tests/image-digest-pins.test.mjs`.

Check: a merged digest bump on `main` produces a server-only release with no store build, and a failing health check rolls back.

### P3 - Bump the four Alpine pins when upstream rebuilds with brotli 1.2.1 (2026-10-24)

`.github/image-scan-allowlist.yaml` still carries `CVE-2026-111497` (`brotli-libs` 1.2.0-r1), `CVE-2026-92392` (curl 8.22.0-r0, fixed in 8.23.0-r0) and `CVE-2026-86144` (`libxml2` 2.13.9-r2, fixed in r3), because the official `adminer`, `postgres:18-alpine` (and, for libxml2, edge `nginx:1.31.8-alpine`) builds still carry them. The nginx pin already moved past the libexpat entries.

Done when the digest pins (production and dev compose, the local compose for postgres, adminer) move to a rebuild carrying brotli 1.2.1-r0, curl 8.23.0-r0 and libxml2 2.13.9-r3 (postgres within major 18), and the allowlist entries are deleted in the same pull request: the scan's retirement check fails until they are ([cicd](../cicd.md#container-images-are-scanned-2026-10-23)). The `apk upgrade` lines in `Dockerfile.adminer` and `Dockerfile.frontend` go the day the upstream image carries r3. The scheduled image scan names the day a rebuild exists.

### P3 - the Debian trixie base for the two Rust runtimes, and one MiConnect hardening still to do

(1) `Dockerfile.chat-gateway` and `Dockerfile.call-service` still build `FROM debian:bookworm-slim`; the target is the trixie base. (2) Under MiConnect, impersonation is to be disabled; it is not set anywhere in `infrastructure/authentik/`, so the first step is to state where it is set ([decisions](../decisions/decided-by-the-user-on-2026-10-23-bookings-redesign-sharing-reels-calls.md)).

### P3 - two service images still run as root: the nginx frontend and media-service (Trivy DS-0002, 2026-10-23, narrowed 2026-11-11)

Both are in `ROOT_ALLOWED` of `.github/scripts/tests/image-user.test.mjs`; the test fails the day one gains a `USER`, until its row is deleted.

- **`Dockerfile.frontend` (nginx).** It binds port 80 and writes its pid and temp files under root-owned paths. The move: listen above 1024 (`nginx-unprivileged` does 8080) and change that port together in the edge's upstream lists, both compose files, the rolling-replace scripts and their fixture.
- **`Dockerfile.media-service`.** Since slice 5 the service mounts no writable volume: `live_segments` and `upload_sessions` are gone and `media_meta` is read-only (`docker-compose.prod.yml`, `docker-compose.dev.yml`). The re-own plan this entry once carried is obsolete: root-owned 755 directories stay readable by uid 1000, so the move is a `USER bun` line at the end of `infrastructure/local/Dockerfile.media-service` plus deleting its `ROOT_ALLOWED` row. Check on dev: `id` reads uid 1000, the one-time legacy import still reads `media_meta`, one upload and one live segment pass. Removing the legacy import (see the media entry) makes it moot.

### Watch - two dev chunk URLs answered 522 at the Cloudflare edge for a while (2026-12-14)

Not open work until it recurs (owner, 2026-12-15). On the dev estate two `/_app/immutable/chunks/*.js` URLs answered 522 after about 20 s through the edge, in every encoding and after a purge, while the same URL with a query string answered 200 and the origin served the file; production was not affected, and both answered 200 a few hours later with no change on our side. A next occurrence needs the `cf-ray` of a failing request, whether a query-string variant answers, and the origin's access log for that path at the same minute.
