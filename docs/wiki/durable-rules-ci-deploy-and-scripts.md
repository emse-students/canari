# Deploy scripts, environments and shell traps

This page covers the shell scripts, workflow steps and environment rendering that deploy the two estates (production and the fictional-data dev estate), plus the shell and Git habits that fail silently. Read it before you edit a deploy script, a workflow `run:` block, `render-env.sh` or anything that writes a repository file from a script. The common theme: these failures print nothing, so the rule is to test the outcome, never the text of the script.

## Where the code is

- `infrastructure/deploy/deploy-environment.sh`, `infrastructure/deploy/render-env.sh`, `infrastructure/.env.example`
- `infrastructure/lib/migrations.sh` (the migration ledger loop and its precondition), `infrastructure/lib/rolling.sh`
- `infrastructure/dev/reset-dev-to-seed.sh`, `tools/dev-seed/`, `infrastructure/docker-compose.dev.yml`
- `.github/workflows/serve-dev.yml`, `serve-prod.yml`, `scheduled.yml`; `scripts/bump-app-version.sh`
- Tests: `.github/scripts/tests/` (`deploy-migrations.test.sh`, `deploy-env.test.sh`, `dev-reset-guards.test.sh`, `line-endings.test.mjs`, `pipefail-early-reader.test.mjs`, `compose-wiring.test.sh`)

## Rules

### Data and secrets

- **The dev estate holds fictional data, never a copy of production rows.** Because dev runs unreleased code on a publicly resolvable name, and stripping columns from a copy still moves members' names, profiles and posts onto it. Its data is the committed seed (`tools/dev-seed/`, every table and column checked against the entity files), loaded by a reset that empties every `public` table except the migration ledger (the table list is read from `pg_tables`, never typed) in the same transaction as the seed. A lost dev schema is rebuilt by a schema-only restore, never by a row. Enforced by: `dev-reset-guards.test.sh` fails if the copy, or a workflow invoking it, returns.
- **`gh secret set NAME --body -` stores a literal dash.** Because `--body` takes the value as its argument; it is the absence of `--body` that makes gh read stdin. Write secrets as `printf '%s' "$value" | gh secret set NAME`. A telltale: GitHub masks every occurrence of a secret's value in logs, so a one-character secret mangles every log line containing that character. When a log looks corrupted in a way no code explains, suspect a masked secret before the build.
- **A dry run must not run the gate that asserts what it deliberately did not do.** Because the gate then reports the estate's pre-existing state as the run's own failure. In `scheduled.yml` the "dev still answers `/api/version`" step is gated on `inputs.dry_run != true`. A step that measures an outcome belongs behind the condition that produces the outcome.

### Migrations and schema

- **A loop that reads a list must not run a command that drains stdin.** Because `docker compose exec -T` (and `ssh`, `docker exec`, `psql`, `ffmpeg`) attach and drain stdin whatever arguments follow, so the first iteration swallows the rest of the list and the loop ends early with a "successful" short count and a schema-less database. Give the loop its own descriptor (`read ... <&3` with `done 3<<<`), which fixes the class; `</dev/null` on each inner call fixes only the instance. Enforced by: `deploy-migrations.test.sh`, which extracts the real function and stubs `psql` to drain stdin (test the outcome "all N files applied", never the text "reads on fd 3").
- **A set of migration files is not a schema, and a second estate is seeded, not migrated.** Because the migrations are deltas: no migration creates the tables TypeORM builds through `synchronize`, which every service disables when `NODE_ENV=production`. No ordering of deltas builds a table no delta creates. State the precondition where it is knowable: `infrastructure/lib/migrations.sh` checks one sentinel table (`ORM_SENTINEL_TABLE`, via `to_regclass`) before the loop and refuses with the remedy for the estate it runs on. Pin the sentinel by deriving the set it must belong to (tables referenced but never created), so the day a migration creates it the test fails and forces a new sentinel. Enforced by: `deploy-migrations.test.sh`.

### Environment rendering and CI conditions

- **An "add if missing" default cannot fire for a key something else always declares.** Because `render-env.sh` builds `.env` by copying `infrastructure/.env.example` and upserting manifest rows, so a `grep -q '^KEY=' .env || echo KEY=...` default never runs. Before writing a conditional default, ask what already wrote that key; a per-environment value belongs in a `computed` manifest row.
- **Agreement among declarations is not evidence about the outcome.** Because the compose files, the script and the workflow all agreed on a port while the deciding value lived in a fifth file. Render both environments and assert the rendered value: the two estates never produce the same host port, dev's differs from the template's, and each declaration matches the render. Then mutate the computation and watch the test fail. Enforced by: `deploy-env.test.sh`.
- **`result == 'skipped'` is only safe with a `needs:` edge behind it.** Because GitHub reports a job whose dependency failed as `skipped`, so a condition of the form `success || skipped` lets a deploy run after a failed build when that build is not in `needs:`. Whenever a condition accepts a skip, name the job whose failure would produce the same skip and check it is listed.

### Shell and Git behaviour

- **A tool's line endings are part of its output, and `text=auto eol=lf` hides the damage.** Because `jq` under Git Bash on Windows emits CRLF while `awk` emits LF, and Git normalises the blob, so `git status` and `git diff` stay clean. Fix it at the writer (`strip_cr` in `scripts/bump-app-version.sh`; safe on JSON, which cannot hold a raw carriage return in a string). Never write a repository file in text mode on Windows, and when a whole-file diff appears from nowhere, ask which tool wrote it. Enforced by: `line-endings.test.mjs`.
- **`set -o pipefail` plus an early-exiting reader reports failure exactly when the match succeeds.** Because `grep -q` (also `grep -m`, `head`, `sed 1q`, an `awk` that exits) stops reading, the producer dies of SIGPIPE (141) and `pipefail` takes that as the pipeline status. It depends on pipe size, timing and platform (green on Windows MSYS, red on Ubuntu), so it looks like a flaky test. Capture the producer into a variable and use a here-string (`grep -q ... <<<"$V"`), or use `sed -n 1p` / `awk 'NR==1'`, which read to the end. A pipeline that accepts 141 on purpose carries `# pipefail-early-reader: ok - <reason>`. Enforced by: `pipefail-early-reader.test.mjs` (exempt: the frozen `rolling-fixture/` copies and `.husky/pre-commit`).
- **A push made with `GITHUB_TOKEN` triggers nothing.** Because GitHub's anti-recursion rule silently drops the `on: push`, so any automation that writes to `main` must reach CD explicitly (`workflow_dispatch` is the documented exception; `workflow_run` is the wrong instrument because it also fires on completions where nothing merged). Otherwise `main` and production drift with nothing saying so.

### Image contents and runtime

- **A test file the build does not exclude ships inside the production image.** Because `nest build` falls back to `tsconfig.json` when `tsconfig.build.json` is missing and compiles every spec. All four NestJS services carry the same `tsconfig.build.json` excluding `**/*spec.ts`.
- **The build of a dependency your runtime resolves is part of your configuration, and no manifest names it.** Because `bun dist/main.js` matches the `worker` export condition and loads stripe-node's web build, whose `SubtleCryptoProvider` has no synchronous digest and throws in `constructEvent`; Jest resolves the node build and passes. A test cannot catch a defect the test runtime resolves away. Pin the fact (assert the throw under the provider production gets) and prefer an API correct on either build.
- **The refresh cookie's `Secure` and `SameSite` come from explicit configuration, never from a header the caller wrote.** Because deciding from `Origin`/`Referer` hands a caller claiming localhost an unprotected credential, and makes a second HTTPS environment unrepresentable. `apps/core-service/src/auth/auth.controller.ts` reads `ALLOW_INSECURE_COOKIES` once with no default (unset outside production is a startup error; `true` with `NODE_ENV=production` is a startup error). Every deployed NestJS service declares `NODE_ENV`, with the service list read from `apps/*/package.json`. Enforced by: `compose-wiring.test.sh`.
- **A signing `.p12` made by OpenSSL 3 with its defaults is refused by macOS `security import`; build it with `openssl pkcs12 -export -legacy` (3DES, SHA1).** Because OpenSSL 3 writes AES-256, PBKDF2 and a SHA-256 MAC, none of which `security import` reads, and the refusal ("failed to import the signing certificate as a PKCS#12") comes only after a full build: it failed the first signed macOS builds of `1.12.5-alpha.4` and of the `1.12.5` stable. Check the file with `security import` on a Mac, or test the flags, BEFORE the certificate goes into a secret ([desktop-app](desktop-app.md#signing)).

## See also

- [dev-environment](infrastructure/dev-environment.md#the-data-a-fictional-seed-and-nothing-from-production)
- [cicd](cicd.md)
- [development](development.md)
- [sessions](sessions.md#the-cookies-own-attributes-are-a-deployment-fact-not-a-per-request-one)
- [payments](stripe-archive.md#what-it-did)
