## P2 - Lydia credentials: remove the env lines, measure the private token check, tell the admins by bell

target: 1.12.3

_2026-12-23: filed with the PR that built the screen ([decision](../decisions/2026-12-23/lydia-credentials-in-platform-admin.md))._

**Built:** Admin > Plateforme manages the Provider pair and the Business key of every association account
(active, standby, historical), checked against Lydia before it is taken, shown masked, checked daily;
the association's payments panel carries an alert when Lydia refuses its key. Migration 244 (additive).

**Also built:** the per-account journal (`lydia_account_events`) shown on the screen, webhooks folded per token and event (one row with a count), and the daily check claimed once a day from durable state (`lydia_check_runs`).

**Remains:**
1. After production AND dev show both Provider tokens "set" on the screen (the one-shot seed ran),
   delete `LydiaCredentialsService.seedFromEnv`, the `LYDIA_PROVIDER_TOKEN` / `LYDIA_PROVIDER_PRIVATE_TOKEN`
   (and `DEV_`) rows of `infrastructure/deploy/env-manifest.tsv`, `docker-compose.{dev,prod}.yml`,
   `serve-prod.yml`, `serve-dev.yml`, `.env.example`, the `infrastructure/MIGRATION.md` rows, the tests
   in `.github/scripts/tests/deploy-env.test.sh` and `env-from-prod.test.sh`, and the GitHub secrets. The
   owner-only files (`deploy-environment.sh`, `release-preflight.sh`, ...) are checked for the names and
   the PR body lists any line they need.
2. **Measure on homologation** whether `business/addcashier` with a good signature over an UNKNOWN
   `vendor_token` answers 102 and a wrong signature 444 (the signature checked before the vendor):
   if so the Provider private token gets a side-effect-free check. Until then the screen says "non
   verifiable".
3. A bell row and a hub badge for the platform admins when a check is refused (a new notification type:
   push category, client floor, bell gate).

**Readings owed** (take them on dev, then on production after the stable): the screen lists every
association Lydia account with its key status; "Tout verifier maintenant" ends with the real counts;
replacing the public token with itself is accepted, a made-up one is refused and the previous stays;
payments still go through after the seed.
