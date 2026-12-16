## P2 - Authentik and identity provider operations: admin screens, pins, drift and gates

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - Audit every authentik (MiConnect) screen: clear, readable and consistent at every screen size (2026-12-13)


Owner request, 2026-12-13. Observed on the source-selection stage: the title is offset from the body,
the divider runs to the card edge while the content keeps its padding, and the card is clipped on the
right. The assets load fine (the CSS answers 200), so the defect is in the brand theme, not in delivery.

Done when every screen the sign-in flow can show (identification, password, source selection, MFA,
consent, error and recovery stages) has been read at phone, tablet and desktop widths, each defect is
fixed in the theme, and a screenshot check over those stages guards the layout. The theme source and
its deployment are described in the authentik wiki page; no host or account detail belongs here.

_2026-12-13, first pass (this entry stays): the public stages (identification, password, fallback refusal, enrolment refusal, 404) were read at 360 / 768 / 1280 px and the clipped source buttons, the double padding and the edge-to-edge divider are fixed in `70-brand.yaml` ([authentik](../infrastructure/authentik.md#login-page-branding)). Remaining: (1) the stages behind a sign-in (consent, MFA, source selection after a first sign-in, recovery) on a dev test account; (2) the screenshot check that guards the layout; (3) the language selector floats beside the card at 768 px but sits at the page corner at 1280 px; (4) the 404 page is in English ("Not Found") and its grey cross icon is decorative only; (5) the description under the title is left-aligned while the title is centred._

### P3 - the release deploys MiConnect's version, not its compose file; the test stack is on PostgreSQL 16


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

Since 2026-11-13 the release puts each MiConnect stack on the authentik image `compose.yml` pins
(`deploy-stack.sh`), through the `AUTHENTIK_TAG` line of the stack's `.env`. The rest of the file is
still copied by hand, and both host copies differ from it (measured 2026-11-13): production's lacks
the `MICONNECT_READER_TOKEN` line and the logging block; the test stack's has its own project name and
domain, and runs **PostgreSQL 16 on the volume `database`** where this file pins 18 on `database_18` -
the daily `drift` job reports it as one dated `KNOWN` warning, green, until 2026-12-31
(`infrastructure/deploy/image-drift-known.txt`), and red after that date if it has not moved.

**Done when** the test stack is on 18 (the 2026-10-31 procedure, [authentik](../infrastructure/authentik.md#postgresql-16---18-2026-10-31)),
the domain and project name are parameters of ONE compose file, and the release copies that file,
refusing a named volume that does not exist yet (a new volume is a data migration, never a deploy).
Then the `.env` line and its interpolation can go. Mechanism: [authentik](../infrastructure/authentik.md#the-release-deploys-miconnects-version-2026-11-13).

### P3 - The dev and test MiConnect stacks run the in-app-browser gate


The in-app-browser gate (owner decision of 2026-11-25, [decisions](../decisions/owner-decisions-of-2026-11-25.md),
mechanism: [leaving-in-app-browsers](../frontend/leaving-in-app-browsers.md)) is built, shipped in all
six sites and live in production. The production gate's log route was recopied and reloaded on
2026-12-13 (10:57Z, no outage), and the log line now reads `[leave-iab] interstitial served
site=miconnect app=instagram route=/application`.

**What is left:** the dev and test stacks' `gate absent` rows of
`infrastructure/deploy/image-drift-known.txt` (until 2026-12-31) leave when those stacks run the gate;
the date moves only with a reason written here. Delete this entry when the rows are gone.

### P3 - Bump authentik when a release ships Debian's libbrotli1 1.1.0-2+deb13u1 (2026-10-24)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner: Master. The authentik image (`ghcr.io/goauthentik/server`, pinned in
`infrastructure/authentik/compose.yml`, which this repository does not build) carries findings that
`.github/image-scan-allowlist.yaml` allowlists by purl, each retiring itself through the image scan
([cicd](../cicd.md#container-images-are-scanned-2026-10-23)); the bump pull request that moves the pin
to a release without them deletes them (Dependabot opens it). Done when none is left.

**What still reports (read 2026-12-05, authentik 2026.11.0, #4228):** setuptools 70.3.0
(`CVE-2025-47273`) and the Debian OpenSSL `3.5.7-1~deb13u3` pair (`CVE-2026-107494`,
`CVE-2026-124709`, fixed in `3.5.10-1~deb13u1`; QUIC-only code paths) on `openssl`,
`openssl-provider-legacy`, `libssl3t64` and `libssl-dev`. Every earlier entry (libbrotli1, dnspython,
msgpack, oauthlib, aiohttp, krb5, zstd) was retired by a release bump.

### P3 - MiConnect's unused Docker service connection fails its monitor every few minutes (owner decided 2026-10-31: delete it; the lead does it)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

Authentik keeps a "Local Docker connection" object although the Docker socket was removed from the
worker on 2026-09-24 ([authentik compose](../../../infrastructure/authentik/compose.yml), the comment on
the worker's volumes). Its periodic monitor task fails each time with `DockerException` (no such
socket) - about one failure line every two minutes in the worker log, the only error line it writes.
**Nothing references it**: the only outpost is the embedded one, which has no service connection,
and no Kubernetes connection exists (read 2026-10-31). The owner decided to delete it.

**Lead work (reclassified 2026-12-07, it is no longer owed to the owner):** the line still fires, so it
is noise under the NOISE rule ([CLAUDE.md](../../../CLAUDE.md)). The lead reaches the identity-provider
host over SSH and deletes the unused object through the application's own shell or admin API, under the
[host-updates](../infrastructure/host-updates.md) rule (a removal of an object of ours, no host
setting). Afterwards, the worker log must show no new `service_connection` / `DockerException` line,
and the connection must not come back at the next worker start (Authentik recreates a local Docker
connection only when it finds the socket).

### P3 - authentik's admin says that a hand edit is overwritten at the next stable


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-26: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

The owner asked on 2026-11-23 for something visible INSIDE authentik's admin saying that any hand
edit to MiConnect's configuration is overwritten at the next stable: the stable re-applies the
blueprints, and the daily drift job reports the differences
([authentik](../infrastructure/authentik.md#the-configuration-is-code-infrastructureauthentikblueprints-2026-09-30)).

Candidate mechanisms, each to be MEASURED on authentik 2026.8 before one is chosen:

- the brand's custom CSS or a banner text shown in the admin interface;
- the blueprint's own description or managed metadata, as the admin displays it;
- a notice in the name or description of each managed object.

If one is cheap and clearly correct it is built directly, and this entry is deleted the day it ships.

### P3 - the identity provider's PostgreSQL pin moves by hand, in its own window


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

**What changed (2026-11-13).** Canari's three compose files and CI moved `postgres:18-alpine` from
`sha256:898c60cb...` (PostgreSQL 18.6, built 2026-10-21) to `sha256:10187334...` (18.7, pushed
2026-11-12). `infrastructure/authentik/compose.yml` was deliberately NOT moved: it kept
`sha256:898c60cb...`, and its comment no longer claims the host holds that image because Canari pins
it too.

**2026-12-16:** Canari's pin moved again, to `sha256:5a7b763f...` (18.7 on Alpine 3.25, krb5 1.22.4-r0).
That digest, or a newer one, is what this move should take.

**Why not in the same change.** A Canari release never deploys the identity provider: its compose
file is brought up by hand on the shared host ([authentik](../infrastructure/authentik.md)), so a
digest moved there would be a line saying something nothing ran. Moving it is a stop and a start of
the sign-in database - every sign-in, Canari's and the other sites', waits for it.

**What the move is, when it is taken.** Same major (18), so no dump and restore: the cluster on
`miconnect_database_18` is reused as it is. Pull the new digest first (so the gap is only the
restart), change the one `image:` line, `up -d postgresql`, then the checks the 16 -> 18 cut-over
named for a served instance: health, OIDC discovery and JWKS, one real sign-in
([authentik](../infrastructure/authentik.md#postgresql-16---18-2026-10-31)). Until then the image
scan keeps reading the old digest through this file, so the postgres-scoped allowlist entries that
the old build alone still needs retire only with this move.

**Owed.** The window, chosen by the owner (it touches the sign-in of every site), and the one-line
pull request that records the digest it ran.
