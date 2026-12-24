## Infrastructure: image pins, root images, advisories and dated shims

target: 1.12.4

### The server images keep themselves up to date: pinned digests, Dependabot, a server-only release and a weekly scan

Goal (owner, 2026-11-16 and 2026-11-19): a vulnerable base image is replaced without a human noticing it first and without shipping the stores for a server-only change. The weekly scan of the deployed images TRIGGERS the server-only release by itself for a digest bump; anything larger opens an issue ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

Left:

- **The server-only release kind does not exist** in `release_kind()` (`.github/scripts/lib/release-preconditions.sh`). A label such as `-server.N` is already a valid pre-release, so the kind needs its own tag shape, and `release.yml` must skip the stores and the version bump behind a health check and an automatic rollback to the previous images. Until then the scan (`scheduled.yml` `deployed-images`, `deployed-image-issues.sh`) only opens the issue and cannot trigger a release for a digest bump already merged on `main`.
- **The authentik server image is the one unpinned digest**: the release gate (`ak_pin_image` / `ak_decide`) reads `infrastructure/authentik/compose.yml` as one literal orderable version. Teaching it a `tag@digest` line is NOT a repository-only change (read 2026-12-22): the host's own compose file builds the reference from `${AUTHENTIK_IMAGE}:${AUTHENTIK_TAG}` alone, `deploy-stack.sh` writes only the tag into the stack's `.env` and checks `compose config --images` against the pin, and the gate's reader sits in `release-preconditions.sh` (owner-held). It closes in this order: (a) the host's compose line takes a digest (a host action, the school IT department's agreement first), (b) `ak_pin_image`, `ak_tag_of` and the `config --images` check in `deploy-stack.sh` accept `tag@digest`, with `authentik-release.test.sh` flipping its "a digest pin is refused" case, (c) the owner (or the lead on his files) lets the gate call the new reader, (d) the `EXEMPT` row of `image-digest-pins.test.mjs` goes.

Check: a merged digest bump on `main` produces a server-only release with no store build, and a failing health check rolls back.

### P3 - nginx root and the two dev checks (the media-service, the trixie base shipped, MiConnect impersonation merged and applied by the 1.12.2 stable)

(1) `Dockerfile.frontend` (nginx) runs as `nginx` (2026-12-21), still on port 80, with NO file capability: the compose `sysctls` `net.ipv4.ip_unprivileged_port_start: 0` (prod, dev, local) lets uid 101 bind it, and the pid file sits under `/tmp`. **A first version put `setcap cap_net_bind_service` on the binary and broke the dev deploy of 1.12.1-alpha.7**: every worker then held `CapPrm` 0x400, the rolling read runs `docker exec -u 101` with an empty permitted set, the kernel's ptrace check refused it, `readlink` on each fd returned nothing and the pairing check read `?` until it gave up (the old replica stayed up, dev stayed on alpha.6). The rolling fixture's frontend now runs non-root like the real image, so `deploy-rolling.test.sh` meets that read; `image-user.test.mjs` requires no capability and the sysctl. **Check on dev once the next alpha is deployed:** the frontend is healthy, `docker top` shows a non-root master and workers, and a release replaces it with overlap (the pairing read prints a number, never `?`). Rolling target files are written mode 644 so the non-root nginx reads them.

(2) Dev now runs `1.12.3-alpha.2` (`/api/version`, 2026-12-23) and answers; the container-level checks need the dev host and stay the lead's. Check on dev: `media-service` reads uid 1000 (`id`), the one-time legacy import still reads `media_meta`, one upload and one live segment pass; `chat-gateway` and `call-service` answer their healthchecks on the trixie base.

### Watch - two dev chunk URLs answered 522 at the Cloudflare edge for a while (2026-12-14)

Not open work until it recurs (owner, 2026-12-15). On the dev estate two `/_app/immutable/chunks/*.js` URLs answered 522 after about 20 s through the edge, in every encoding and after a purge, while the same URL with a query string answered 200 and the origin served the file; production was not affected, and both answered 200 a few hours later with no change on our side. A next occurrence needs the `cf-ray` of a failing request, whether a query-string variant answers, and the origin's access log for that path at the same minute.
