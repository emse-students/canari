## Infrastructure: image pins, root images, advisories and dated shims

target: 1.12.5

### The server images keep themselves up to date: pinned digests, Dependabot, a server-only release and a weekly scan

Goal (owner, 2026-11-16 and 2026-11-19): a vulnerable base image is replaced without a human noticing it first and without shipping the stores for a server-only change. The weekly scan of the deployed images TRIGGERS the server-only release by itself for a digest bump; anything larger opens an issue ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

Read 2026-12-25: every repository-side half is built and asserted. `image-digest-pins.test.mjs` pins every Dockerfile `FROM`, compose image and CI workflow image by digest (the authentik server line is its only `EXEMPT` row), `dependabot.yml` covers every directory that holds one, and `image-user.test.mjs` has an EMPTY `ROOT_ALLOWED`, so no service image runs as root. Dependabot moves the pins. What is left needs an owner-held file or a host, and nothing else in this entry is a repository-only change.

Left:

- **The server-only release is built (2026-12-26)** ([cicd](../cicd.md#server-only-releases-vxyz-servern-2026-12-26)): kind `vX.Y.Z-server.N`, a digest bump and nothing larger (a larger change is a stable), the gates, the `release.yml` arm and the weekly trigger, off until the repository variable `SERVER_RELEASE_AUTO_TRIGGER` is set. No release-level rollback exists: a failed server release is answered by a corrected one.
- **The authentik server image is the one unpinned digest**: the release gate (`ak_pin_image` / `ak_decide`) reads `infrastructure/authentik/compose.yml` as one literal orderable version. Teaching it a `tag@digest` line is NOT a repository-only change (read 2026-12-22): the host's own compose file builds the reference from `${AUTHENTIK_IMAGE}:${AUTHENTIK_TAG}` alone, `deploy-stack.sh` writes only the tag into the stack's `.env` and checks `compose config --images` against the pin, and the gate's reader sits in `release-preconditions.sh` (owner-held). It closes in this order: (a) the host's compose line takes a digest (a host action, the school IT department's agreement first), (b) `ak_pin_image`, `ak_tag_of` and the `config --images` check in `deploy-stack.sh` accept `tag@digest`, with `authentik-release.test.sh` flipping its "a digest pin is refused" case, (c) the owner (or the lead on his files) lets the gate call the new reader, (d) the `EXEMPT` row of `image-digest-pins.test.mjs` goes.

Check: a merged digest bump on `main`, once a pre-release carries it, produces a server-only release with no store build, and a failing health check rolls back (the deploy's own rolling replacement; `prod-released` moves last).

### P3 - nginx root and the two dev checks (the media-service, the trixie base shipped, MiConnect impersonation merged and applied by the 1.12.2 stable)

(1) `Dockerfile.frontend` (nginx) runs as `nginx` (2026-12-21), still on port 80, with NO file capability: the compose `sysctls` `net.ipv4.ip_unprivileged_port_start: 0` (prod, dev, local) lets uid 101 bind it, and the pid file sits under `/tmp`. **A first version put `setcap cap_net_bind_service` on the binary and broke the dev deploy of 1.12.1-alpha.7**: every worker then held `CapPrm` 0x400, the rolling read runs `docker exec -u 101` with an empty permitted set, the kernel's ptrace check refused it, `readlink` on each fd returned nothing and the pairing check read `?` until it gave up (the old replica stayed up, dev stayed on alpha.6). The rolling fixture's frontend now runs non-root like the real image, so `deploy-rolling.test.sh` meets that read; `image-user.test.mjs` requires no capability and the sysctl. **Check on dev once the next alpha is deployed:** the frontend is healthy, `docker top` shows a non-root master and workers, and a release replaces it with overlap (the pairing read prints a number, never `?`). Rolling target files are written mode 644 so the non-root nginx reads them.

(2) Dev now runs `1.12.3-alpha.2` (`/api/version`, 2026-12-23) and answers; the container-level checks need the dev host and stay the lead's. Check on dev: `media-service` reads uid 1000 (`id`), the one-time legacy import still reads `media_meta`, one upload and one live segment pass; `chat-gateway` and `call-service` answer their healthchecks on the trixie base.
