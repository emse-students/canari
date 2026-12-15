## Infrastructure: image pins, root images, advisories and dated shims

target: 1.11.0

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### The server images keep themselves up to date: pinned digests, Dependabot, a server-only release and a weekly scan


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

**Owner, 2026-11-19:** the weekly scan of the deployed images TRIGGERS the server-only release by itself for a digest bump (a rebuilt image of the same version, with its health check and automatic rollback); anything larger opens an issue ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

Decided by the owner on 2026-11-16, after the image scan blocked a release on base-image findings
nobody had been told about ([cicd](../cicd.md)). The goal: a vulnerable base image is replaced without
a human noticing it first, and without shipping the stores for a server-only change.

- **Every `FROM` and every compose `image:` pinned by digest** (`name:tag@sha256:...`), so what runs is
  exactly what was scanned, and **Dependabot** (the `docker` and `docker-compose` ecosystems) opens the
  digest bumps, armed for **auto-merge** like any pull request once `CI passed` is green.
- **A server-only release kind**: the server images rebuilt and deployed WITHOUT a store build or a
  version bump of the apps, behind a **health check** after the deploy and an automatic **rollback** to
  the previous images when it fails - one more kind in `release_kind()`
  (`.github/scripts/lib/release-preconditions.sh`), never a second release workflow.
- **A weekly scan of the DEPLOYED images in `scheduled.yml`** (no fifth visible workflow): a finding
  with a fixed version either triggers the server-only release (the fix is a digest bump already
  merged) or opens ONE deduplicated issue (one per image and finding, updated rather than reopened).
- **Every scan exception carries a re-check date**, and an exception past its date fails the scan
  until it is renewed or removed.

**State, read on 2026-12-07.** Done: Dependabot's `docker` and `docker-compose` ecosystems are configured
(`.github/dependabot.yml`) and cover every directory holding a Dockerfile or a compose file; every
Dockerfile `FROM` and compose `image:` is `tag@sha256:digest` (garage and coturn included), asserted by
`.github/scripts/tests/image-digest-pins.test.mjs`, whose explicit `EXEMPT` list (each with a reason) holds
the images this repository builds, the fixture and the archive. **One deliberate exception stays:** the
authentik server image in `infrastructure/authentik/compose.yml`, because the release gate
(`ak_pin_image` / `ak_decide`) reads that line as one literal orderable version; teaching it a
`tag@digest` line lets the exemption go, and that pull request deletes the `EXEMPT` row in `image-digest-pins.test.mjs` (nothing else would notice it outliving its reason). The CI service containers and `docker run` images in `.github/workflows/` are outside Dependabot but INSIDE that test since 2026-12-15: each must carry a digest, and one the deployed compose files also name must carry the same digest (garage `v2.6.0`, redis, postgres); coturn is CI-only, so it needs only its digest ([cicd](../cicd.md#container-images-are-scanned-2026-10-23)). **Weekly scan of the deployed images, issue half: done 2026-12-07.** `scheduled.yml`'s `deployed-images` job scans the tree the tag `prod-released` names and files one issue per image and finding (`deployed-image-issues.sh`, [cicd](../cicd.md#the-images-production-runs-are-scanned-weekly-and-each-finding-is-one-issue-2026-12-07)). **Still owed:** the server-only release kind does not exist in `release_kind()` (the design question: a label such as `-server.N` is already a valid pre-release, so the kind needs its own tag shape and `release.yml` must skip the stores and the version bump behind a health check and rollback), and so the scan cannot yet TRIGGER it for a digest bump already merged on `main`; it only opens the issue. **The scan-exception re-check date is dropped, not owed:** the allowlist retires an entry on evidence (the rescan without it), `image-scan-allowlist.test.mjs` refuses `expired_at` deliberately, and a clock would contradict that; the owner may overrule.

### P3 - audit advisories are suppressed because they cannot be reached, and retire themselves


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

Five advisories (`GHSA-vcc3-ghjq-m6fr`, `GHSA-qr28-fpjm-wq7f`, `GHSA-528h-pc64-c93x`, `GHSA-hqr4-qq8f-hg3x`,
`GHSA-mjw6-4jj6-33hc`) are ignored on the `minio > ...` edge of media-service; minio 8.0.7 is still the
latest (2026-10-10). **Nothing is polled by hand any more (2026-10-10):** the premises step of
`code-analysis.yml` audits the tree WITHOUT the ignores (`ignored-advisories-still-reported.sh`, self-tested)
and FAILS the day an ignored id is no longer reported, naming the ignore, its premise assertion
(`.github/scripts/stream-json-premise.sh`) and this entry as what to delete. The reasoning is in
[cicd](../cicd.md#five-audit-advisories-are-suppressed-on-one-edge-of-media-service-and-why-each-is-unreachable).

`RUSTSEC-2026-0387` (crypto-bigint 0.5.5) is ignored in the Rust trees that still reach it since
2026-10-24, each with its statement in `.cargo/audit.toml`; chat-gateway's left with jsonwebtoken 12
(elliptic-curve 0.14, 2026-11-18). REACHABLE IN CODE in call-service's DTLS only. Lifted by the
webrtc 0.21 port and p256 0.14 reaching openmls_rust_crypto; the cargo retirement
step fails when it is gone ([cicd](../cicd.md#the-rust-ignores-live-in-cargoaudittoml-and-retire-themselves-too-2026-10-24)).

### P3 - Bump the four Alpine pins when upstream rebuilds with brotli 1.2.1 (2026-10-24)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner: Master. `CVE-2026-92392` (curl 8.22.0-r0, fixed in 8.23.0-r0) joined it on 2026-10-26 under the same conditions, so the rebuild must carry BOTH fixes and both entries go together. `CVE-2026-117610` and `CVE-2026-118370` (libexpat 2.9.0-r0, fixed in 2.10.0-r0, nginx pins only) joined on 2026-11-03: the rebuild must carry all three, and those two entries go with it. **The nginx half is done (2026-11-06):** the edge pin moved to a build carrying all three fixes and the libexpat entries were deleted; adminer and postgres are what is left. `CVE-2026-111497` (`brotli-libs` 1.2.0-r1) is allowlisted in
`.github/image-scan-allowlist.yaml` because no patched image existed: Alpine fixed it on 2026-10-22
and the official `adminer`, `nginx:1.31.8-alpine`, `nginx:stable-alpine` and `postgres:18-alpine`
builds of that day still carry 1.2.0. Done when the three digest pins (production and dev compose,
the local compose for postgres) move to a rebuild carrying 1.2.1-r0, postgres within major 18. The
floating `nginx:stable-alpine` follows on its own, and the allowlist entry is deleted in the same pull
request - the image scan's retirement check fails until it is
([cicd](../cicd.md#container-images-are-scanned-2026-10-23)). Re-read 2026-11-11: the allowlist still
carries the entries, so no rebuild has been taken; the scheduled image scan names the day one exists.

**2026-11-20: `CVE-2026-86144` (`libxml2` 2.13.9-r2, fixed in 2.13.9-r3) joined it** for the edge `nginx:1.31.8-alpine` and both `postgres:18-alpine` pins, whose newest builds still carry r2. The images built here ship r3 already (`apk upgrade` in `Dockerfile.adminer` and `Dockerfile.frontend`). The rebuild the pins move to must carry r3 too, and that entry is deleted with them; the frontend's `apk upgrade` line goes the day `nginx:stable-alpine` itself carries r3, and adminer's `libxml2` with the rest of that Dockerfile ([legacy-compatibility](../legacy-compatibility.md#removal-once-upstream-adminer-ships-libpq--187-r0---the-adminer-image-this-repository-builds-owner-2026-11-13)).

### P3 - the Debian trixie base for the two Rust runtimes, and one MiConnect hardening still to do


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Left open by the owner's answers of 2026-10-23 ([decisions](../decisions/decided-by-the-user-on-2026-10-23-bookings-redesign-sharing-reels-calls.md)): (1) the two Rust runtimes still build `FROM debian:bookworm-slim`; the target is the Debian trixie base (the non-root half of the containers lot is done, [backlog](infrastructure-images-pins-and-dated-drift.md#p3---two-service-images-still-run-as-root-the-nginx-frontend-and-media-service-trivy-ds-0002-2026-10-23-narrowed-2026-11-11)). (2) Under MiConnect, impersonation is to be disabled; it is not visible in `infrastructure/authentik/`, so the first step is to state where it is set. (The profile-editor token's half - restricted to non-admin accounts - is built for `1.8.1`: its one write path refuses a superuser account, [authentik](../infrastructure/authentik.md#the-profile-editors-one-write-path-181).)

### P3 - two service images still run as root: the nginx frontend and media-service (Trivy DS-0002, 2026-10-23, narrowed 2026-11-11)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Six of the eight images run as a non-root user since 2026-11-11, asserted by
`.github/scripts/tests/image-user.test.mjs` ([cicd](../cicd.md#container-images-are-scanned-2026-10-23)).
The two left are in that test's `ROOT_ALLOWED`, each blocked by something a `USER` line cannot fix:

- **`Dockerfile.frontend` (nginx).** It listens on port 80, which a non-root process cannot bind,
  and nginx writes its pid and temp files under root-owned paths. The move: listen above 1024
  (`nginx-unprivileged` does 8080), and change that port in the edge's upstream lists, both compose
  files, the rolling-replace scripts and their fixture together; the `edge/targets` mount is
  read-only and is not the obstacle.
- **`Dockerfile.media-service`.** Its three named volumes (`media_meta`, `live_segments`,
  `upload_sessions`) hold files written by root on production and dev; a `USER bun` would make every
  write there fail until they are re-owned. The move: re-own each volume to uid 1000 on each estate
  (a one-off on the shared host, so the owner's, or an entrypoint step that does it), then the
  `USER`.

  **Measured 2026-11-14, read-only, both estates** (`docker exec` into each `media-service`): the
  container runs as `uid=0`; each of the three mount points is `0:0 755` and EVERY entry under them
  is root's (production: `media_meta` 2 entries / 304 KB, `live_segments` 3, `upload_sessions` 12;
  dev: 2 / 3 / 1); the image's `bun` user is `1000:1000`. Small, so the re-own is seconds; but
  `media_meta` holds the metadata index (`media_metadata.json`), so it is production data and the
  step is planned, not improvised.

  **The plan, in order (one pull request, then one deploy per estate):**
  1. `Dockerfile.media-service` creates `/app/media_meta`, `/app/live_segments` and
     `/app/upload_sessions` owned by `bun` and ends on `USER bun` - a NEW empty volume then takes its
     owner from the image, so a fresh estate is born right.
  2. `deploy-environment.sh`, before the media-service is recreated: for each of the THREE named
     volumes of its own compose project - an allowlist, never a pattern - a `docker run --rm --user 0`
     of the release's media image that re-owns it to `1000:1000` ONLY when `find ! -uid 1000` finds
     an entry (gated on the state being wrong, idempotent from the volume itself), logging the count it
     changed. Nothing is deleted or moved. Safe in both directions: a deploy that fails after it leaves
     the old root image running, and root writes uid-1000 files.
  3. `restore.sh` restores `media_meta` as root with `tar xzf`, which keeps the archived owners - so a
     backup taken after step 2 restores as `1000`; one taken before restores as root, and step 2's
     check is what re-owns it at the next deploy. The restore page says so.
  4. `image-user.test.mjs` loses the `Dockerfile.media-service` line of `ROOT_ALLOWED`.
  5. The reading: on dev after the pre-release, then production - `id` reads `uid=1000`, 0 `EACCES`,
     one upload (`upload_sessions`), one live segment, and the metadata index rewritten
     (`media_metadata.json` mtime moves).

Done when both images carry a non-root `USER` and leave `ROOT_ALLOWED`; the test fails until the
entry is deleted.

### Watch - two dev chunk URLs answered 522 at the Cloudflare edge for a while (2026-12-14)

Not open work until it recurs (owner, 2026-12-15: an isolated observation is watched inside its chantier). On `dev.canari-emse.fr`, the exact URLs of two `/_app/immutable/chunks/*.js` files answered 522 after about 20 s through the edge, in every encoding and after a purge, while the same URL with a query string answered 200 at once and the origin container served the file. Production was not affected. A few hours later both answered 200 from the edge cache, with no change on our side; the cause is unknown. What the next occurrence needs: the `cf-ray` of a failing request, whether a query-string variant answers, and the origin's access log for that path at the same minute (did the request reach the origin at all).
