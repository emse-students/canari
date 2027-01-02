## P2 - Login provider: finish the sign-in screens, and bring the test and dev stacks up to the production setup

target: 1.12.6

### P2 - Sign-in screens: one hand copy left

Every stage is now read at 360 / 768 / 1280 px by the MiConnect job and the defects it found are fixed
([authentik](../infrastructure/authentik-blueprints.md#login-page-branding)); MiConnect has no recovery flow.
**Left, lead, on both stacks** (the release does not copy it; without it the 404 title stays English):

1. Copy `infrastructure/authentik/custom-templates/if/error.html` to `custom-templates/if/error.html` beside the
   stack's compose file.
2. `docker compose restart server`.
3. A request for a missing page with `Accept-Language: fr` answers `Page introuvable`.

Steps 1 and 2 are reported by the daily `drift` job
([hand-copied files](../infrastructure/authentik-release-deploy.md#the-daily-drift-report)): a copy without the restart
reads `copied, not restarted` (red), a copy and restart `ok`. **It does not report this page yet:** neither the
dev-deployed nor the prod-released tree carries `error.html`, so both stacks print `skip`. The test stack is compared from
the next pre-release, production from the next stable; until the copy each then reads `KNOWN ... absent`, red after
2027-01-31. Delete the stack's row of `image-drift-known.txt` with the copy.

No host or account detail belongs here.

### P3 - one-off: let the runner write each stack's compose file

The release now takes the other services' pins from the repository and writes a moved one on the host's `image:`
line ([release deploy](../infrastructure/authentik-release-deploy.md#what-one-run-does)), so a hand
`docker compose up -d` keeps it. **Left, on the host, per stack** ([MIGRATION](../../../infrastructure/MIGRATION.md)): the
same group write the `.env` has, on the compose file; until then each deploy warns with the line to set by hand.
**Lead reading, after the first stable that carries it:** its MiConnect log recreates `gate` on the repository's pin.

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
owner-held change to `deploy-stack.sh`; then the `.env` line and its interpolation can go.

**The test stack's move to 18, by hand in its directory** (the old volume `database` stays untouched, so it is the
rollback):

1. `docker compose stop server worker`.
2. `docker compose exec -T postgresql pg_dump -U authentik -Fc authentik > <private dir>/test-16.dump`, and read it
   back with `pg_restore --list`. Keep the row count of `django_migrations`.
3. Keep a copy of the compose file; give `postgresql` the repository's `image:` line (18, with its digest) and the
   mount `database_18:/var/lib/postgresql`, and declare `database_18` under `volumes:`.
4. `docker compose up -d --no-deps postgresql`; ready means three `pg_isready -h 127.0.0.1` in a row, and `\dt` shows
   no table.
5. `docker compose exec -T postgresql pg_restore --exit-on-error -U authentik -d authentik < <private dir>/test-16.dump`,
   then the same migration count.
6. `docker compose up -d --no-deps server worker`, then `deploy-stack.sh health --project miconnect-test`.
   Rollback: put the copy back and `docker compose up -d`.

Before the repository's file is ever copied whole to the test stack, its `.env` needs `MICONNECT_PROJECT`,
`AUTHENTIK_URL_DOMAIN` and every variable the file requires, `MICONNECT_READER_TOKEN` included (any value: dev has
no reader), and `database_18` must exist. Then delete the `postgresql` row of `image-drift-known.txt`.

**Why the two rows of `image-drift-known.txt` are still there (read 2027-01-02):** no repository change can
remove them. The release writes one file of the stack (`.env`; the runner cannot write the directory), never
creates a service that is not running (the `gate`) and never recreates a database (PostgreSQL 16). Each takes a
hand step on the test stack, by the lead or the owner: the move to 18 below, then
[the gate](#p3---the-dev-and-test-miconnect-stacks-run-the-in-app-browser-gate). **Deadline 2027-01-31**, the day the rows turn
the daily `drift` job red (set 2026-12-27, not moved since).

Mechanism: [authentik](../infrastructure/authentik-release-deploy.md).

### P3 - The dev and test MiConnect stacks run the in-app-browser gate

The gate ([leaving-in-app-browsers](../frontend/leaving-in-app-browsers.md), owner decision of 2026-11-25) is live
in production. **Left, lead:** on the test stack, [the hand step](../frontend/leaving-in-app-browsers.md#miconnect-in-production---the-hand-step)
(copy `leave-in-app-browser/`, add the `gate` service and the `server` publish change, `up -d --no-deps server`
then `up -d gate`, `deploy-stack.sh health`), after its precondition on the sibling sites is checked for the sites
that sign in there; then delete the `miconnect-test gate absent` row of `image-drift-known.txt` (until 2027-01-31,
moved only with a reason written here). Delete this entry when the rows are gone.

### P3 - MiConnect's unused Docker service connection (BUILT 2026-12-28, one reading owed)

`apply-blueprints.py` now deletes a Docker connection no outpost uses ([authentik-blueprints](../infrastructure/authentik-blueprints.md)),
proven on a test instance. **Read from the public release logs on 2027-01-02:** the 1.12.5 stable's apply printed neither `DELETED  docker
connection` nor `kept` (1 change, a redirect URI), and the dry run of 1.12.5-alpha.3 read 0 changes, so production
held no Docker connection by then. **Lead reading left** (read-only, on the production worker through the usual remote
shell): `docker logs --since 1h miconnect-worker-1 2>&1 | grep -c DockerException` prints `0`. Delete this section then.

### P3 - the admin's overwrite notice is built and unseen

The notice is CSS in the brand ([authentik](../infrastructure/authentik-blueprints.md#login-page-branding)), applied by
the next stable. **Left:** nobody has seen it drawn (a test instance showed the sheet reaches the sidebar's shadow
root; the screenshot of it was refused to the session that built it). After that stable, an admin looks at the foot of
the admin's sidebar: the sentence is there and hides no menu entry. Delete this entry then.
