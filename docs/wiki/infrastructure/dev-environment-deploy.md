# The dev environment: deployment and fixtures

**Purpose.** How `dev.canari-emse.fr` is deployed and bootstrapped, and the accounts its readings use.
What the estate is and how it stays apart from production is on [dev-environment](dev-environment.md).

## What deploys it

One workflow, `.github/workflows/serve-dev.yml`, and `scheduled.yml`'s `dev-reset`. Both are gated on
`vars.DEV_ENVIRONMENT_ENABLED == 'true'`, a repository VARIABLE rather than a secret, because whether a
second estate is deployed is not secret and a silent gate cannot be debugged.

| Job | Where | What it does |
|---|---|---|
| `build-frontend` | GitHub runner | builds the frontend from the secrets of the `development` environment (`BASE_URL`, `AUTHENTIK_*`, `ANDROID_APP_LINK_SHA256`) for a PRE-RELEASE, with `VITE_DEPLOY_ENVIRONMENT=development` |
| `build-docker-images` | GitHub runner | pushes every changed image, moving `:dev` rather than `:latest` |
| `deploy-dev` | the server | renders `.env`, then runs `infrastructure/deploy/deploy-environment.sh` |
| `dev-reset` | the server | on demand, empties dev and loads the fictional seed |

**One release deploys exactly one estate**: a `X.Y.Z-alpha.N` pre-release deploys dev (and feeds the
Play internal track and TestFlight), a stable deploys production, a push deploys neither. The deploy
files (`build.yml`, `serve-dev.yml`, `serve-prod.yml`) are `workflow_call` libraries with no
`workflow_dispatch`, deliberately: a dispatch is a second door onto one machine. A merge deploys
nothing, which is also what holds off a stateful major bump auto-merging into production.

## Rules in force

- **Two images are dev's own, every other one follows the same Dockerfiles.** SvelteKit inlines
  `import.meta.env.*` at BUILD time (API origins, Authentik client id, the environment badge), so the dev
  compose reads `${FRONTEND_TAG:-dev}` for its two frontends and `${TAG}` for the rest; backend images
  read their whole configuration from `.env` at runtime. Both tags are `dev`, because a pre-release and a
  stable are different commits and `latest` belongs to whichever stable shipped last.
- **`dev` is a mutable tag, so the deploy PULLS before `up -d`**, which sees no reason to recreate a
  container whose tag is unchanged. A service a release does not rebuild keeps its image, so the change
  detector's baseline is the previous PRE-RELEASE ([cicd](../cicd.md#build-and-deploy-an-estate-buildyml-serve-devyml-serve-prodyml)).
- **`render-env.sh` runs first and resolves every key before writing anything**, so a missing required
  secret fails with the previous deployment still up; only then does `deploy-environment.sh` touch a
  container.
- **The isolation is an indirection**: a manifest row says `secret:JWT_SECRET`; production reads
  `JWT_SECRET`, dev reads `DEV_JWT_SECRET` and never the bare name, so a dev secret nobody created is
  EMPTY and a `required` row refuses the deploy. Environment-scoped secrets would fail OPEN (a forgotten
  one resolving to the repo-level production value).
- **The required-service gate is derived from the compose file** and exempts only `NON_CRITICAL`
  (`adminer`), because a hand-named list omitted the datastores and `frontend-ssr`.
- **It health-checks `/api/version`**, because it reads the database: every other check passes with the
  database on the floor (nginx answers `/`, the liveness routes are anonymous).
- **A registry that does not answer is not a broken change.** Login and pull go through
  `with_registry_retry`: three re-attempts (5, 15, 45 s), then an annotation `Registry unreachable - not a
  broken change` and exit code **75**; everything the deploy OWNS (a migration, a container, a health
  check) exits 1. `deploy-registry-retry.test.sh` drives the real function against stubs.
- **`psql` in the migration loop is `docker compose exec -T postgres psql`, which attaches and drains
  stdin**, so the loop reads its file list on fd 3; `deploy-migrations.test.sh` asserts the OUTCOME against
  a stdin-draining stub. `up -d` starts services BEFORE the migrations, so a virgin database always
  produces a burst of crash-looping application containers; the readiness gate tells "catching up" from
  "never coming up".
- **The estate deploys from its own checkout** (a separate clone, created by `deploy-dev` if absent),
  because a `git reset --hard` for one estate would rewrite the compose file the other is deployed from.
- **`dev-deployed` is a tag recording which commit runs here** and `prod-released` is production's; neither
  is the change detector's input.
- **Both estates deploy through `deploy-environment.sh`** (`--environment dev` or `--environment prod`, run by
  `serve-dev.yml` and `serve-prod.yml`), because one implementation is proven on both.

## A virgin dev estate is seeded, not migrated

The migration FILES alone cannot build a schema: TypeORM creates the base tables (`synchronize` is off on
both estates), and only 14 of the files contain a `CREATE TABLE`. So:

1. **Deploy** (`render-env.sh`, then `up -d`). Postgres, Redis and Garage come up; the application
   services crash-loop on the empty database, which is expected.
2. **`apply_migrations` builds the schema from the baselines on an EMPTY database** (each in one
   transaction with its ledger row, [migration-baseline](migration-baseline.md)), or refuses and names the
   remedy: `require_orm_schema` asks `to_regclass('public.dm_group_members')` once, before any file, and on
   dev names the empty-and-redeploy remedy; on production the same absence says the schema is GONE and not
   to deploy. The discriminator is known before the loop, so it belongs before the loop.
   `deploy-migrations.test.sh` pins that sentinel by DERIVATION (tables the migrations reference and never
   create) and fails if it ever leaves the set.
3. **A damaged database only**: the [schema-only restore](dev-environment.md#a-virgin-or-damaged-dev-database), owner-run.
4. **Run `dev-reset`**: it applies what production has not seen, loads the seed, restarts the containers and
   proves `/api/version`. It reads its tree at `dev-deployed`, which a deploy refused at step 2 never
   moved: tag the commit that deploy used first (`git tag dev-deployed <sha> && git push origin
   dev-deployed`); the job says so otherwise.

## The dev OIDC client, and the secrets

- **Authentik has one Canari application; dev uses a sibling client** with
  `https://dev.canari-emse.fr/auth/callback` and its own `client_id`/`client_secret`. Create it in the
  admin UI: writing to the identity provider's database is not an unattended agent's action.
- **The `DEV_*` secrets live in the `development` GitHub environment**
  ([cicd](../cicd.md#where-a-secret-lives-and-why)). Generated ones use `openssl rand` and are never
  copied from production; they exist in GitHub Secrets and in the dev estate's `.env` on the box, nowhere
  else. The full list, with what each absence costs, is `infrastructure/deploy/env-manifest.tsv` (every
  row whose DEV column is not `skip`, prefixed `DEV_`).
- **Order when moving the public name between estates**: point it at dev LAST, after a green deploy read
  as `build: dev.<sha7>` on the loopback port, because the name otherwise turns a name serving production
  into a `502`. The name resolves straight to the school host ([cloudflare-edge](cloudflare-edge.md#topology)).

## How to verify

`/api/version` on dev answers `build: dev.<sha7>`; production answers `build: null`; every container of
project `canari-dev` is up; the test badge renders on dev and not on production.

## The reading fixtures on dev

Readings need accounts in given roles. Everything is a fictional-seed account or a reversible
`association_members` row; no id lives in this repository (the ids are on the private allowlist next to
the harness state). A reset drops the WRITTEN rows; undo one by deleting its `association_members` row.

| Fixture | Status | Account or seat |
| --- | --- | --- |
| Non-admin institution manager | WRITTEN | Canari Test Delta, role "ZZ bench institution manager" (POST_AS_ASSO; the admin step grants MANAGE_MEMBERS) in "Institution Banc Evenements" |
| Second institution member | WRITTEN | Canari Test Zeta, plain "Membre", same institution |
| BDE moderator, non-admin | EXISTS | Delta, "ZZ bench moderator" (MODERATE) in BDE Fictif |
| Association manager | EXISTS | Beta (Club photo); Delta (Club d'Echecs Fictif, Club randonnee) |
| MANAGE_FORMS-only holder | WRITTEN | Beta, perm 17 in Club d'Echecs Fictif |
| Creator without the forms flag | WRITTEN | Zeta, perm 3 in Club d'Echecs Fictif |
| Cash-option form with a seat cap | MADE BY THE PROCEDURE | an organiser creates it in the app |
| Lydia sandbox Business | CANNOT | needs the owner's Lydia console |
| Salon 502 backoff | NO FIXTURE | `fault.mjs status-unsent 502` on a web seat, or stop and start dev's social-service |
| Fake-media seat for calls | NO FIXTURE | `launch.mjs start w2 --fake-media --launch` |
| A replay of a few minutes | MADE BY THE PROCEDURE | a broadcast from a fake-media seat with the replay kept |

Five distinct fictional accounts (Alpha the platform admin, Beta, Gamma, Delta, Zeta) are claimed by
seats W1 to W9 through the `clients` entries of the harness accounts file
([claiming a seat](../../../tools/cross-client-harness/README.md#claiming-a-seat-reading-the-dev-database-writing-a-reversible-dev-fixture)).
Gamma is BDE staff (a moderator of its members' comments): a reading needing a non-moderator publisher
uses Zeta. Five distinct reporters: insert four `content_reports` rows with fictional reporter ids and
file the fifth through a seat; undo by deleting the rows by `contentId`.

