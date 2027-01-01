## P2 - Login provider: check the remaining sign-in screens, and bring the test and dev stacks up to the production setup

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - Audit every authentik (MiConnect) screen: clear, readable and consistent at every screen size (2026-12-13)

Owner request, 2026-12-13. The public stages (identification, password, fallback refusal, enrolment refusal, 404)
were read at 360 / 768 / 1280 px and the clipped source buttons, double padding and edge-to-edge divider are fixed
in `70-brand.yaml` ([authentik](../infrastructure/authentik-blueprints.md#login-page-branding)). Defects are in the brand
theme, not in delivery. **Left:**

1. The stages behind a sign-in (consent, MFA, source selection after a first sign-in, recovery), read at the three
   widths on a dev test account.
2. A screenshot check over those stages that guards the layout.
3. (needs a dev measurement) The language selector floats beside the card at 768 px but sits at the page corner at 1280 px.
4. (needs a dev measurement and a template) The 404 page is in English ("Not Found") and its grey cross icon is decorative only.

The description under the title is now centred by its own bare rule (written 2026-12-24, guarded by
`brand-css-alignment.test.mjs`); it still has to be READ on the next pre-release's dev flow page at 360 and 1280 px.
Items 3 and 4 need the live markup: the locale selector's class and the 404 template are not in the repo (no
`custom-templates` file is tracked), so measure them on dev first.

No host or account detail belongs here.

### P3 - the release deploys MiConnect's version, not its compose file; the test stack is on PostgreSQL 16

The release puts each MiConnect stack on the authentik image `compose.yml` pins (`deploy-stack.sh`, via the
`AUTHENTIK_TAG` line of the stack's `.env`); the rest of the file is still copied by hand and both host copies
differ from it: production's lacks the `MICONNECT_READER_TOKEN` line and the logging block; the test stack has
its own project name and domain and runs **PostgreSQL 16 on the volume `database`** where the file pins 18 on
`database_18`. The daily `drift` job reports it as one dated `KNOWN` warning
(`infrastructure/deploy/image-drift-known.txt`, until 2027-01-31) and goes red after that date.

**Built (2026-12-25):** the compose file takes the project name (`MICONNECT_PROJECT`) and the public domain
(`AUTHENTIK_URL_DOMAIN`) as parameters whose defaults are production's values, pinned by
`authentik-compose-params.test.sh` (volume names do not move). **Left:** the test stack on 18 (the 2026-10-31
procedure, [authentik](../infrastructure/authentik.md#database-and-backup)); the release copying that file and
refusing a named volume that does not exist yet (a new volume is a data migration, never a deploy), an
owner-held change to `deploy-stack.sh`; then the `.env` line and its interpolation can go; and moving the
`2027-01-31` dates of `image-drift-known.txt` WITH a reason if the stacks are not done by then.
**Date moved 2026-12-27 (2026-12-31 to 2027-01-31):** both rows need lead work on the live test and dev stacks (the
PostgreSQL 18 procedure, the gate deploy) that no repo change can do, and the stacks were not reached before the
deadline; the warning stays visible, the row stays an exact-image match.
Mechanism: [authentik](../infrastructure/authentik-release-deploy.md).

### P3 - The dev and test MiConnect stacks run the in-app-browser gate

The gate ([leaving-in-app-browsers](../frontend/leaving-in-app-browsers.md), owner decision of 2026-11-25) is live
in production. **Left:** the dev and test stacks' `gate absent` rows of `infrastructure/deploy/image-drift-known.txt`
(until 2027-01-31) leave when those stacks run the gate; the date moves only with a reason written here. Delete this
entry when the rows are gone.

### P3 - MiConnect's unused Docker service connection (BUILT 2026-12-28, one reading owed)

`apply-blueprints.py` now deletes a Docker connection no outpost uses ([authentik-blueprints](../infrastructure/authentik-blueprints.md)),
proven on a test instance. **Lead reading, after the first stable that carries it** (read-only, on the production worker
through the usual remote shell): the apply output of that stable holds `DELETED  docker connection 'Local Docker connection'`,
and `docker logs --since 1h miconnect-worker-1 2>&1 | grep -c DockerException` prints `0`. Delete this entry then.

### P3 - authentik's admin says that a hand edit is overwritten at the next stable

The owner asked (2026-11-23) for something visible INSIDE authentik's admin saying that a hand edit to MiConnect's
configuration is overwritten at the next stable (the stable re-applies the blueprints, the daily drift job reports
differences, [authentik](../infrastructure/authentik-blueprints.md)).
Candidates, each to be MEASURED on the current authentik: the brand's custom CSS or a banner shown in the admin;
the blueprint's description or managed metadata as the admin displays it; a notice in each managed object's name
or description. If one is cheap and clearly correct, build it directly and delete this entry.
**Measured 2026-12-28 on a test instance:** a superuser signs in only through a recovery link there (the password guard
refuses a password), and a recovery session DISABLES custom branding ("Custom branding is disabled"), so the brand CSS
cannot be measured in the admin from it. The measurement needs a real admin session on dev (the browser's inspector,
looking for the admin page's header and sidebar roots, as the in-shadow-root measurements of the source buttons did).
