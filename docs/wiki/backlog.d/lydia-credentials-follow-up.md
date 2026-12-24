## P2 - Lydia credentials: remove the env lines, measure the private token check

target: 1.12.4

What is left waits on the `1.12.3` deploy: the vault is on neither estate before it, so the seed runs there; the env removal follows once both estates are read seeded (the core-service WARN "env values are read by nothing" is the reading), together with the private-token homologation call.

_2026-12-23: filed with the PR that built the screen ([decision](../decisions/2026-12-23/lydia-credentials-in-platform-admin.md))._

**Built:** Admin > Plateforme manages the Provider pair and the Business key of every association account
(active, standby, historical), checked against Lydia before it is taken, shown masked, checked daily;
the association's payments panel carries an alert when Lydia refuses its key. Migration 244 (additive).

**Also built:** the per-account journal (`lydia_account_events`) shown on the screen, webhooks folded per token and event (one row with a count), and the daily check claimed once a day from durable state (`lydia_check_runs`).

**Also built (2026-12-24):** the bell row for the platform admins when a check turns refused (`admin_lydia_credential_refused`, bell only, floor `1.12.3`, once per transition, [posts](../frontend/modules/posts.md)); the boot read of the env pair now logs its case (vault holds the pair: WARN that the env is read by nothing; vault empty and env set: ERROR, legacy seed; both empty: ERROR, payments off).

**Also built (2026-12-24):** dev's seed FAILED on `1.12.3-alpha.3` (core booted before the new social-service replica, the old one answered 404 on `provider-pair`, the single boot call gave up; the vault stayed empty and Lydia payments were off there). Every read of the pair now seeds when the vault answers empty, a 404 or transport error is never read as empty and the next read retries ([decision](../decisions/2026-12-23/lydia-credentials-in-platform-admin.md#the-seed-decides-from-a-vault-answer-never-from-the-boot-2026-12-24)). The reading "set" on dev is now reached by the first payment, daily check or admin screen load after the deploy.

**Remains:**
1. After production AND dev show both Provider tokens "set" on the screen (the one-shot seed ran),
   delete `LydiaCredentialsService.seedFromEnv` and the vault route `provider-seed` it alone calls,
   the `LYDIA_PROVIDER_TOKEN` / `LYDIA_PROVIDER_PRIVATE_TOKEN`
   (and `DEV_`) rows of `infrastructure/deploy/env-manifest.tsv`, `docker-compose.{dev,prod}.yml`,
   `serve-prod.yml`, `serve-dev.yml`, `.env.example`, the `infrastructure/MIGRATION.md` rows, the tests
   in `.github/scripts/tests/deploy-env.test.sh` and `env-from-prod.test.sh`, and the GitHub secrets. The
   owner-only files (`deploy-environment.sh`, `release-preflight.sh`, ...) hold none of the names (checked
   2026-12-24). NOT done earlier because the line to read is a screen on each estate: removing the env
   before it says "set" would turn payments off on an estate the seed never reached.
2. **Measure on homologation** whether `business/addcashier` with a good signature over an UNKNOWN
   `vendor_token` answers 102 and a wrong signature 444 (the signature checked before the vendor):
   if so the Provider private token gets a side-effect-free check. Until then the screen says "non
   verifiable". NOT measurable from code or tests: it needs one live call with the homologation Provider
   pair; the refund path already shows the pattern (signature first, then the object, `lydia-api.md`).

**Readings owed** (take them on dev, then on production after the stable): the screen lists every
association Lydia account with its key status; "Tout verifier maintenant" ends with the real counts;
replacing the public token with itself is accepted, a made-up one is refused and the previous stays;
payments still go through after the seed.
