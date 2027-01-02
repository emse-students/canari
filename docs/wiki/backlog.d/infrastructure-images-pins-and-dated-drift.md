## P3 - Server images: a server-only release and two dev readings are left

target: 1.12.6

### The server images keep themselves up to date: pinned digests, Dependabot, a server-only release and a weekly scan

Goal (owner, 2026-11-16 and 2026-11-19): a vulnerable base image is replaced without a human noticing it first and without shipping the stores for a server-only change. The weekly scan of the deployed images TRIGGERS the server-only release by itself for a digest bump; anything larger opens an issue ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).

Every image is pinned by digest and asserted (`image-digest-pins.test.mjs`, the authentik server line
included: [how its digest is deployed](../infrastructure/authentik-release-deploy.md#what-one-run-does)),
`dependabot.yml` covers every directory that holds one, no service image runs as root
(`image-user.test.mjs`), and the server-only release is built
([cicd](../cicd.md#server-only-releases-vxyz-servern-2026-12-26-redesigned-2026-12-27); `SERVER_RELEASE_AUTO_TRIGGER=true`
was set on 2027-01-02 under the owner's decision, so the scan may release the server by itself). Nothing is left to build. Left: the overlap pairing number a dev release prints (never '?'), one upload plus one live segment through `media-service`, and the first real digest bump becoming a server-only release with no store build.
The two dated rows of `image-drift-known.txt` are tracked in
[the identity provider entry](authentik-and-identity-provider-operations.md).

The first pre-release carrying the authentik digest recreates the test stack's `server` and `worker` on the
same version (dump first, sign-in down about a minute), and the first stable does the same on production.

Check: a merged digest bump on `main`, once a pre-release carries it, produces a server-only release with no store build, and a failing health check rolls back (the deploy's own rolling replacement; `prod-released` moves last).

### P3 - nginx root and the two dev checks (the media-service, the trixie base shipped, MiConnect impersonation merged and applied by the 1.12.2 stable)

(1) `Dockerfile.frontend` (nginx) runs as `nginx` (2026-12-21), still on port 80, with NO file capability: the compose `sysctls` `net.ipv4.ip_unprivileged_port_start: 0` (prod, dev, local) lets uid 101 bind it, and the pid file sits under `/tmp`. **A first version put `setcap cap_net_bind_service` on the binary and broke the dev deploy of 1.12.1-alpha.7**: every worker then held `CapPrm` 0x400, the rolling read runs `docker exec -u 101` with an empty permitted set, the kernel's ptrace check refused it, `readlink` on each fd returned nothing and the pairing check read `?` until it gave up (the old replica stayed up, dev stayed on alpha.6). The rolling fixture's frontend now runs non-root like the real image, so `deploy-rolling.test.sh` meets that read; `image-user.test.mjs` requires no capability and the sysctl. **Check on dev once the next alpha is deployed:** the frontend is healthy, `docker top` shows a non-root master and workers, and a release replaces it with overlap (the pairing read prints a number, never `?`). Rolling target files are written mode 644 so the non-root nginx reads them.

(2) The container-level checks need the dev host and stay the lead's (dev's version is read from `/api/version` on the day, never from this line). Check on dev: `media-service` reads uid 1000 (`id`), the one-time legacy import still reads `media_meta`, one upload and one live segment pass; `chat-gateway` and `call-service` answer their healthchecks on the trixie base.

**Dev reading, 2026-12-28 (lead, read-only, 1.12.4-alpha.6 deployed):** frontend healthy, nginx master and every worker uid 101 (non-root); `media-service` uid 1000, healthy; `chat-gateway` and `call-service` uid 65534, healthy on the trixie base. Still owed from (1) and (2): the overlap pairing number printed by a dev release, and one upload plus one live segment through `media-service`.
