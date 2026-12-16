## P2 - Authentik and identity provider operations: admin screens, pins, drift and gates

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - Audit every authentik (MiConnect) screen: clear, readable and consistent at every screen size (2026-12-13)

Owner request, 2026-12-13. The public stages (identification, password, fallback refusal, enrolment refusal, 404)
were read at 360 / 768 / 1280 px and the clipped source buttons, double padding and edge-to-edge divider are fixed
in `70-brand.yaml` ([authentik](../infrastructure/authentik.md#login-page-branding)). Defects are in the brand
theme, not in delivery. **Left:**

1. The stages behind a sign-in (consent, MFA, source selection after a first sign-in, recovery), read at the three
   widths on a dev test account.
2. A screenshot check over those stages that guards the layout.
3. The language selector floats beside the card at 768 px but sits at the page corner at 1280 px.
4. The 404 page is in English ("Not Found") and its grey cross icon is decorative only.
5. The description under the title is left-aligned while the title is centred.

No host or account detail belongs here.

### P3 - the release deploys MiConnect's version, not its compose file; the test stack is on PostgreSQL 16

The release puts each MiConnect stack on the authentik image `compose.yml` pins (`deploy-stack.sh`, via the
`AUTHENTIK_TAG` line of the stack's `.env`); the rest of the file is still copied by hand and both host copies
differ from it: production's lacks the `MICONNECT_READER_TOKEN` line and the logging block; the test stack has
its own project name and domain and runs **PostgreSQL 16 on the volume `database`** where the file pins 18 on
`database_18`. The daily `drift` job reports it as one dated `KNOWN` warning
(`infrastructure/deploy/image-drift-known.txt`, until 2026-12-31) and goes red after that date.

**Done when** the test stack is on 18 (the 2026-10-31 procedure,
[authentik](../infrastructure/authentik.md#postgresql-16---18-2026-10-31)), the domain and project name are
parameters of ONE compose file, and the release copies that file, refusing a named volume that does not exist
yet (a new volume is a data migration, never a deploy). Then the `.env` line and its interpolation can go.
Mechanism: [authentik](../infrastructure/authentik.md#the-release-deploys-miconnects-version-2026-11-13).

### P3 - The dev and test MiConnect stacks run the in-app-browser gate

The gate ([leaving-in-app-browsers](../frontend/leaving-in-app-browsers.md), owner decision of 2026-11-25) is live
in production. **Left:** the dev and test stacks' `gate absent` rows of `infrastructure/deploy/image-drift-known.txt`
(until 2026-12-31) leave when those stacks run the gate; the date moves only with a reason written here. Delete this
entry when the rows are gone.

### P3 - Bump authentik when a release ships Debian's libbrotli1 1.1.0-2+deb13u1 (2026-10-24)

The authentik image (`infrastructure/authentik/compose.yml`, pinned at 2026.11.0, not built here) carries findings
that `.github/image-scan-allowlist.yaml` allowlists by purl, each retiring itself through the image scan
([cicd](../cicd.md#container-images-are-scanned-2026-10-23)); the Dependabot bump to a release without them deletes
them. Done when none is left. **Still reporting (read 2026-12-05):** setuptools 70.3.0 (`CVE-2025-47273`, vendored
by the system pip) and the Debian OpenSSL `3.5.7-1~deb13u3` pair (`CVE-2026-107494`, `CVE-2026-124709`, fixed in
`3.5.10-1~deb13u1`) on `openssl`, `openssl-provider-legacy`, `libssl3t64`, `libssl-dev`. The libbrotli1 finding of
the title is retired already.

### P3 - MiConnect's unused Docker service connection fails its monitor every few minutes (owner decided 2026-10-31: delete it; the lead does it)

Authentik keeps a "Local Docker connection" object although the Docker socket left the worker on 2026-09-24
([compose](../../../infrastructure/authentik/compose.yml)); its monitor task fails with `DockerException` about
every two minutes, the only error line the worker writes (noise under the NOISE rule). Nothing references it
(the only outpost is the embedded one). **Lead work:** over SSH, delete the object through the application's own
shell or admin API, under [host-updates](../infrastructure/host-updates.md) (an object of ours, no host setting).
Check: the worker log shows no new `service_connection` / `DockerException` line, and none after the next worker
start (Authentik recreates the connection only when it finds the socket).

### P3 - authentik's admin says that a hand edit is overwritten at the next stable

The owner asked (2026-11-23) for something visible INSIDE authentik's admin saying that a hand edit to MiConnect's
configuration is overwritten at the next stable (the stable re-applies the blueprints, the daily drift job reports
differences, [authentik](../infrastructure/authentik.md#the-configuration-is-code-infrastructureauthentikblueprints-2026-09-30)).
Candidates, each to be MEASURED on the current authentik: the brand's custom CSS or a banner shown in the admin;
the blueprint's description or managed metadata as the admin displays it; a notice in each managed object's name
or description. If one is cheap and clearly correct, build it directly and delete this entry.

### P3 - the identity provider's PostgreSQL pin moves by hand, in its own window

`infrastructure/authentik/compose.yml` still pins `postgres:18-alpine@sha256:898c60cb...` (18.6) while Canari's
compose files and CI moved on (latest: `sha256:5a7b763f...`, 18.7 on Alpine 3.25, 2026-12-16; that digest or a
newer one is what this move takes). A Canari release never deploys the identity provider: its compose is brought
up by hand on the shared host ([authentik](../infrastructure/authentik.md)), and the move is a stop and start of
the sign-in database that every site waits for.

**The move:** same major, so no dump and restore (the cluster on `miconnect_database_18` is reused). Pull the new
digest first, change the one `image:` line, `up -d postgresql`, then the checks the 16 -> 18 cut-over named:
health, OIDC discovery and JWKS, one real sign-in
([authentik](../infrastructure/authentik.md#postgresql-16---18-2026-10-31)). The postgres-scoped image-scan
allowlist entries that only the old build needs retire with this move. **Owed:** the window, chosen by the owner,
and the one-line pull request recording the digest it ran.
