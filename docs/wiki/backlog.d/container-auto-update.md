## The server images keep themselves up to date: pinned digests, Dependabot, a server-only release and a weekly scan

target: 1.10.2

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
`tag@digest` line lets the exemption go, and that pull request deletes the `EXEMPT` row in `image-digest-pins.test.mjs` (nothing else would notice it outliving its reason). The CI service containers in `ci.yml` (`docker run` lines) are outside that test and outside Dependabot: they are pinned by hand to the same tag and digest as production (garage `v2.6.0`, coturn `4.7.0`). **Weekly scan of the deployed images, issue half: done 2026-12-07.** `scheduled.yml`'s `deployed-images` job scans the tree the tag `prod-released` names and files one issue per image and finding (`deployed-image-issues.sh`, [cicd](../cicd.md#the-images-production-runs-are-scanned-weekly-and-each-finding-is-one-issue-2026-12-07)). **Still owed:** the server-only release kind does not exist in `release_kind()` (the design question: a label such as `-server.N` is already a valid pre-release, so the kind needs its own tag shape and `release.yml` must skip the stores and the version bump behind a health check and rollback), and so the scan cannot yet TRIGGER it for a digest bump already merged on `main`; it only opens the issue. **The scan-exception re-check date is dropped, not owed:** the allowlist retires an entry on evidence (the rescan without it), `image-scan-allowlist.test.mjs` refuses `expired_at` deliberately, and a clock would contradict that; the owner may overrule.
