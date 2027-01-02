# Server migration / cloning Canari to a new host

Complete procedure to bring up Canari on a fresh machine. Most of it is
automated by the CD pipeline; this document covers the manual bootstrap that
cannot live in the CD itself (chicken-and-egg: the CD needs a server that is
already reachable).

Overview:

```
Manual bootstrap (this doc)        CD (automatic)               Data
─────────────────────────────       ─────────────────────       ──────────────────
Docker + runner + clone repo   ->   generates .env files    ->   restore.sh
SSH to the offsite backup host      deploys Canari               (from offsite)
GitHub secrets present              deploys Authentik
```

## 0. Machine prerequisites

- Up-to-date Debian/Ubuntu, root/sudo access, domain DNS pointing to the server.
- Docker Engine + `docker compose` plugin:
  ```bash
  curl -fsSL https://get.docker.com | sh
  sudo usermod -aG docker "$USER"   # re-login afterwards
  ```
- An application user `canari` (the deployment lives in `/home/canari`).

## 1. Self-hosted GitHub Actions runner

The `deploy-to-server` job runs on a self-hosted runner (label `self-hosted`).

1. GitHub → repo → Settings → Actions → Runners → New self-hosted runner.
2. Follow the provided commands (download + `config.sh` with the token).
3. Install as a service so it survives reboots:
   ```bash
   sudo ./svc.sh install canari
   sudo ./svc.sh start
   ```

### The two CI test runners were removed (2026-12-24)

The two `canari-pve` runners no longer exist as far as this repository goes: every CI job runs on a GitHub-hosted runner, and nothing here registers, routes to or cleans a test box ([cicd](../docs/wiki/cicd.md#self-hosted-runners-removed-2026-12-24)). The deploy runner above is untouched.

## 2. Clone the repository

```bash
sudo -u canari git clone https://github.com/emse-students/canari.git /home/canari/canari
```

The CD then hard-resets this checkout to **the released commit** on each deployment - not to
`origin/main`, which moves for the whole length of a release; the initial clone is sufficient.

## 3. GitHub Secrets

The CD generates all `.env` files from the GitHub secrets. On a new repo/fork, recreate them
(Settings -> Secrets and variables -> Actions), **each at the level the table below gives it**.

### Where each secret lives (2026-11-13)

GitHub holds at most 100 secrets per repository, and as many per environment; Canari reached the
repository cap on 2026-11-13. A secret lives at one of three levels, chosen by WHO reads it - the
reasons, and the order in which a secret moves, are in
[cicd](../docs/wiki/cicd.md#where-a-secret-lives-and-why):

- **`repo`**: read by a job that declares no environment (signing, store keys, the GitHub App, the
  preflight's `LYDIA_ENV`). The exception, not the default.
- **`production`** or **`development`**: read only by that estate's deploy job. **A new secret read
  only by a deploy job is born in its environment, never at repository level.** Dev's deploy reads
  the `DEV_`-prefixed name inside `development` (`render-env.sh`'s indirection, kept on purpose).
- **`production, development`**: the same name in BOTH environments, each estate its own value -
  the build-time names of the three build jobs, which declare the environment of their estate. These
  must NEVER exist at repository level: an environment lacking one would fall back to that copy, and
  `release.yml`'s preflight refuses the release while one does.

`set` it with `gh secret set NAME --env production` (or `--env development`). The table is read by
`.github/scripts/tests/secret-levels.test.mjs`: a workflow reading a secret absent from it, or an
environment secret read by a job that does not declare that environment, fails `make test-ci-scripts`.

**A token roll is complete only once the secret that carries it is rewritten and the consumer is redeployed**: until then the consumer holds the revoked value (dev's TURN budget meter did, 2026-11-19 to 2026-11-20).

<!-- secret-levels:start -->
| Secret | Level | Read by |
|---|---|---|
| `AGENDA_SIGNING_KEY` | production | serve-prod :: deploy-to-server |
| `ANDROID_APP_LINK_SHA256` | production, development | build :: build-frontend, serve-prod :: deploy-to-server |
| `ANDROID_KEY_ALIAS` | repo | android :: build-android |
| `ANDROID_KEY_PASSWORD` | repo | android :: build-android |
| `ANDROID_KEYSTORE_BASE64` | repo | android :: build-android |
| `ANDROID_STORE_PASSWORD` | repo | android :: build-android |
| `APNS_VOIP_KEY_ID` | production | serve-prod :: deploy-to-server |
| `APNS_VOIP_KEY_P8` | production | serve-prod :: deploy-to-server |
| `APNS_VOIP_TEAM_ID` | production | serve-prod :: deploy-to-server |
| `APP_STORE_CONNECT_API_KEY_P8` | repo | desktop :: build-desktop, ios :: build-ios, scheduled :: stores |
| `APP_STORE_CONNECT_EXPORT_COMPLIANCE_CODE` | repo | ios :: build-ios |
| `APP_STORE_CONNECT_ISSUER_ID` | repo | desktop :: build-desktop, ios :: build-ios, scheduled :: stores |
| `ACCESS_TOKEN_LEGACY_HS256_UNTIL` | production | serve-prod :: deploy-to-server |
| `ACCESS_TOKEN_PUBLIC_KEY` | production | serve-prod :: deploy-to-server |
| `ACCESS_TOKEN_SIGNING_KEY` | production | serve-prod :: deploy-to-server |
| `VSS_WORK_SECRET` | production | serve-prod :: deploy-to-server |
| `USAGE_KEY_SECRET` | production | serve-prod :: deploy-to-server |
| `MEDIA_ERASED_OWNER_SECRET` | production | serve-prod :: deploy-to-server |
| `CANAQUIZ_GUEST_TOKEN_SECRET` | production | serve-prod :: deploy-to-server |
| `APP_STORE_CONNECT_KEY_ID` | repo | desktop :: build-desktop, ios :: build-ios, scheduled :: stores |
| `APPLE_CERTIFICATE_BASE64` | repo | ios :: build-ios |
| `APPLE_CERTIFICATE_PASSWORD` | repo | ios :: build-ios |
| `APPLE_PROVISIONING_PROFILE` | repo | ios :: build-ios |
| `APPLE_PROVISIONING_PROFILE_NSE` | repo | ios :: build-ios |
| `APPLE_PROVISIONING_PROFILE_SHARE` | repo | ios :: build-ios |
| `APPLE_SIGNING_IDENTITY` | repo | ios :: build-ios |
| `APPLE_TEAM_ID` | repo | ios :: build-ios, build :: build-frontend |
| `AUTHENTIK_CLIENT_ID` | production, development | build :: build-frontend, android :: build-android, ios :: build-ios, serve-prod :: deploy-to-server |
| `AUTHENTIK_CLIENT_SECRET` | production | serve-prod :: deploy-to-server |
| `AUTHENTIK_URL` | production, development | build :: build-frontend, android :: build-android, ios :: build-ios, serve-prod :: deploy-to-server |
| `AUTOMERGE_APP_CLIENT_ID` | automerge-app | arm-auto-merge :: arm, release :: bump/land/notes, scheduled :: cargo-lock-refresh/arming-bypass |
| `AUTOMERGE_APP_PRIVATE_KEY` | automerge-app | arm-auto-merge :: arm, release :: bump/land/notes, scheduled :: cargo-lock-refresh/arming-bypass |
| `AVATAR_TOKEN_SECRET` | production | serve-prod :: deploy-to-server |
| `BASE_URL` | production, development | build :: build-frontend, android :: build-android, ios :: build-ios, serve-prod :: deploy-to-server |
| `CALL_ROOM_SECRET` | production | serve-prod :: deploy-to-server |
| `CERCLE_API_KEY` | production | serve-prod :: deploy-to-server |
| `CHANNELS_ENCRYPTION_SECRET` | production | serve-prod :: deploy-to-server |
| `CLOUDFLARE_ACCOUNT_ID` | production | serve-prod :: deploy-to-server |
| `CLOUDFLARE_CACHE_PURGE_TOKEN` | production | serve-prod :: deploy-to-server |
| `CLOUDFLARE_CALLS_API_TOKEN` | production | serve-prod :: deploy-to-server |
| `CLOUDFLARE_SFU_APP_ID` | production | serve-prod :: deploy-to-server |
| `CLOUDFLARE_SFU_APP_SECRET` | production | serve-prod :: deploy-to-server |
| `CLOUDFLARE_TURN_ANALYTICS_TOKEN` | production | serve-prod :: deploy-to-server |
| `CLOUDFLARE_TURN_KEY_ID` | production | serve-prod :: deploy-to-server |
| `CLOUDFLARE_TURN_MONTHLY_BUDGET_GB` | production | serve-prod :: deploy-to-server |
| `DEPENDABOT_ALERTS_TOKEN` | repo | scheduled :: alerts |
| `DEV_AGENDA_SIGNING_KEY` | development | serve-dev :: deploy-dev |
| `DEV_ANDROID_APP_LINK_SHA256` | development | serve-dev :: deploy-dev |
| `DEV_ANDROID_UPLOAD_KEY_SHA256` | development | serve-dev :: deploy-dev |
| `DEV_APNS_VOIP_KEY_ID` | development | serve-dev :: deploy-dev |
| `DEV_APNS_VOIP_KEY_P8` | development | serve-dev :: deploy-dev |
| `DEV_APNS_VOIP_TEAM_ID` | development | serve-dev :: deploy-dev |
| `DEV_AUTHENTIK_CLIENT_ID` | development | serve-dev :: deploy-dev |
| `DEV_AUTHENTIK_CLIENT_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_AUTHENTIK_URL` | development | serve-dev :: deploy-dev |
| `DEV_AVATAR_OVERRIDE_EXTRA` | development | serve-dev :: deploy-dev |
| `DEV_AVATAR_TOKEN_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_BASE_URL` | development | serve-dev :: deploy-dev |
| `DEV_CALL_ROOM_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_CHANNELS_ENCRYPTION_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_CLOUDFLARE_ACCOUNT_ID` | development | serve-dev :: deploy-dev |
| `DEV_CLOUDFLARE_CALLS_API_TOKEN` | development | serve-dev :: deploy-dev |
| `DEV_CLOUDFLARE_SFU_APP_ID` | development | serve-dev :: deploy-dev, scheduled :: sfu-probe |
| `DEV_ACCESS_TOKEN_LEGACY_HS256_UNTIL` | development | serve-dev :: deploy-dev |
| `DEV_ACCESS_TOKEN_PUBLIC_KEY` | development | serve-dev :: deploy-dev |
| `DEV_ACCESS_TOKEN_SIGNING_KEY` | development | serve-dev :: deploy-dev |
| `DEV_VSS_WORK_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_USAGE_KEY_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_MEDIA_ERASED_OWNER_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_CANAQUIZ_GUEST_TOKEN_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_CLOUDFLARE_SFU_APP_SECRET` | development | serve-dev :: deploy-dev, scheduled :: sfu-probe |
| `DEV_CLOUDFLARE_TURN_ANALYTICS_TOKEN` | development | serve-dev :: deploy-dev |
| `DEV_CLOUDFLARE_TURN_KEY_ID` | development | serve-dev :: deploy-dev |
| `DEV_CLOUDFLARE_TURN_MONTHLY_BUDGET_GB` | development | serve-dev :: deploy-dev |
| `DEV_EXTERNAL_API_KEY` | development | serve-dev :: deploy-dev |
| `DEV_FIREBASE_SERVICE_ACCOUNT_JSON` | development | serve-dev :: deploy-dev |
| `DEV_GARAGE_ACCESS_KEY_ID` | development | serve-dev :: deploy-dev |
| `DEV_GARAGE_ADMIN_TOKEN` | development | serve-dev :: deploy-dev |
| `DEV_GARAGE_RPC_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_GARAGE_SECRET_ACCESS_KEY` | development | serve-dev :: deploy-dev |
| `DEV_GOOGLE_SAFE_BROWSING_API_KEY` | development | serve-dev :: deploy-dev |
| `DEV_HANDOFF_SIGNING_KEY` | development | serve-dev :: deploy-dev |
| `DEV_MIGALLERY_NOTICE_KEY` | development | serve-dev :: deploy-dev |
| `DEV_INTERNAL_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_INTERNAL_SHARED_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_JWT_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_KLIPY_API_KEY` | development | serve-dev :: deploy-dev |
| `DEV_CAMPUS_TREND_THRESHOLD` | development | serve-dev :: deploy-dev |
| `DEV_LIVE_KEY_ENCRYPTION_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_LIVE_REPLAY_TOTAL_MAX_GB` | development | serve-dev :: deploy-dev |
| `DEV_LIVE_REPORT_SIGNING_KEY` | development | serve-dev :: deploy-dev |
| `DEV_LYDIA_KEY_ENCRYPTION_SECRET` | development | serve-dev :: deploy-dev |
| `DEV_MIGALLERY_API_KEY` | development | serve-dev :: deploy-dev |
| `DEV_MIGALLERY_AVATAR_API_KEY` | development | serve-dev :: deploy-dev |
| `DEV_PIN_VERIFIER_PEPPER` | development | serve-dev :: deploy-dev |
| `DEV_POSTGRES_PASSWORD` | development | serve-dev :: deploy-dev |
| `DEV_POSTGRES_USER` | development | serve-dev :: deploy-dev |
| `DEV_SCHOOL_MAIL_DIGEST_KEY` | development | serve-dev :: deploy-dev |
| `DEV_SERVICE_ACCOUNT_USER_ID` | development | serve-dev :: deploy-dev |
| `DEV_SKY_API_KEY` | development | serve-dev :: deploy-dev |
| `DEV_SMOKE_PASSWORD` | development | serve-dev :: deploy-dev |
| `DEV_SMOKE_USERNAME` | development | serve-dev :: deploy-dev |
| `DEV_TIMETABLE_KEY_ENCRYPTION_SECRET` | development | serve-dev :: deploy-dev |
| `EXTERNAL_API_KEY` | production | serve-prod :: deploy-to-server |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | production | serve-prod :: deploy-to-server |
| `GARAGE_ACCESS_KEY_ID` | production | serve-prod :: deploy-to-server |
| `GARAGE_ADMIN_TOKEN` | production | serve-prod :: deploy-to-server |
| `GARAGE_RPC_SECRET` | production | serve-prod :: deploy-to-server |
| `GARAGE_SECRET_ACCESS_KEY` | production | serve-prod :: deploy-to-server |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | repo | android :: build-android, scheduled :: stores |
| `GOOGLE_SAFE_BROWSING_API_KEY` | production | serve-prod :: deploy-to-server |
| `GOOGLE_SERVICE_INFO_PLIST` | repo | ios :: build-ios |
| `GOOGLE_SERVICES_JSON` | repo | android :: build-android |
| `HANDOFF_SIGNING_KEY` | production | serve-prod :: deploy-to-server |
| `MIGALLERY_NOTICE_KEY` | production | serve-prod :: deploy-to-server |
| `PIN_VERIFIER_PEPPER` | production | serve-prod :: deploy-to-server |
| `INTERNAL_SECRET` | production | serve-prod :: deploy-to-server |
| `INTERNAL_SHARED_SECRET` | production | serve-prod :: deploy-to-server |
| `JWT_SECRET` | production | serve-prod :: deploy-to-server |
| `CAMPUS_TREND_THRESHOLD` | production | serve-prod :: deploy-to-server |
| `KLIPY_API_KEY` | production | serve-prod :: deploy-to-server |
| `LIVE_KEY_ENCRYPTION_SECRET` | production | serve-prod :: deploy-to-server |
| `LIVE_REPLAY_TOTAL_MAX_GB` | production | serve-prod :: deploy-to-server |
| `LIVE_REPORT_SIGNING_KEY` | production | serve-prod :: deploy-to-server |
| `LYDIA_ENV` | repo | release :: preflight (no environment: a stable is refused before the stores take it), serve-prod :: deploy-to-server |
| `LYDIA_KEY_ENCRYPTION_SECRET` | production | serve-prod :: deploy-to-server |
| `MICONNECT_AUTHENTIK_SECRET_KEY` | repo | none - a backup of a value the identity host holds, supplied there by hand |
| `MICONNECT_EDITOR_TOKEN` | production | serve-prod :: deploy-to-server |
| `MICONNECT_PG_PASS` | repo | none - a backup of a value the identity host holds, supplied there by hand |
| `MICONNECT_READER_TOKEN` | production | serve-prod :: deploy-to-server |
| `MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET` | production | serve-prod :: deploy-to-server |
| `MICONNECT_BASE_URL` | repo | serve-prod :: deploy-to-server, scheduled :: miconnect-preflight |
| `DEV_MICONNECT_BASE_URL` | repo | serve-dev :: deploy-dev, scheduled :: drift |
| `MIGALLERY_API_KEY` | production | serve-prod :: deploy-to-server |
| `MIGALLERY_AVATAR_API_KEY` | production | serve-prod :: deploy-to-server |
| `MIGALLERY_PREVIEW_API_KEY` | production | serve-prod :: deploy-to-server |
| `POSTGRES_PASSWORD` | production | serve-prod :: deploy-to-server |
| `POSTGRES_USER` | production | serve-prod :: deploy-to-server |
| `SCHOOL_MAIL_DIGEST_KEY` | production | serve-prod :: deploy-to-server |
| `SERVICE_ACCOUNT_USER_ID` | production | serve-prod :: deploy-to-server |
| `SKY_API_KEY` | production | serve-prod :: deploy-to-server |
| `MACOS_DEVID_CERTIFICATE_BASE64` | repo | desktop :: build-desktop |
| `MACOS_DEVID_CERTIFICATE_PASSWORD` | repo | desktop :: build-desktop |
| `MACOS_DEVID_SIGNING_IDENTITY` | repo | desktop :: build-desktop |
| `SIGNPATH_API_TOKEN` | repo | desktop :: build-desktop |
| `SIGNPATH_ORGANIZATION_ID` | repo | desktop :: build-desktop |
| `TAURI_SIGNING_PRIVATE_KEY` | repo | desktop :: build-desktop |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | repo | desktop :: build-desktop |
| `TIMETABLE_KEY_ENCRYPTION_SECRET` | production | serve-prod :: deploy-to-server |
<!-- secret-levels:end -->

**The `automerge-app` level** (the arming App's client id and key): an environment restricted to `main`, `release/v*`
and `v*`. That holds only together with a branch ruleset on `release/v*` and a tag ruleset on `v*`, creation
restricted to the admin role and the App: the policy matches names, so only admins and the App may create those
names. Steps in order, and the repository-level copies are deleted AFTER the pull request that moves them merges:
[decision](../docs/wiki/decisions/2026-12-19/admins-arm-their-own-pull-requests.md).

**The Cloudflare SFU pair** (`CLOUDFLARE_SFU_APP_ID`, `CLOUDFLARE_SFU_APP_SECRET`, the group-call
media server's app id and secret) is wired: production's deploy reads the bare pair in `production`;
dev reads `DEV_CLOUDFLARE_SFU_APP_ID` / `DEV_CLOUDFLARE_SFU_APP_SECRET` in `development` (its deploy
through `render-env.sh`'s `DEV_` indirection, the `sfu-probe` job of `scheduled.yml` mapped onto the
bare names the probe reads). The bare pair also created in `development` on 2026-11-13 is read by
nothing and goes; the name unification of [cicd](../docs/wiki/cicd.md#where-a-secret-lives-and-why)
would later fold the `DEV_` pair back into the bare names.

What each secret is for, by area (server deployment):

| Category | Secrets |
|---|---|
| Core | `JWT_SECRET`, `INTERNAL_SECRET`, `INTERNAL_SHARED_SECRET`, `CHANNELS_ENCRYPTION_SECRET`, `CALL_ROOM_SECRET`, `AGENDA_SIGNING_KEY` (social-service; signs the calendar subscription URLs AND, since 2026-11-02, each validated event's single-event `.ics` link, served with every agenda read - so without it EVERY agenda read answers 503; 32+ characters, `openssl rand -hex 32`, REQUIRED with no default in both estates, dev's is the GitHub secret `DEV_AGENDA_SIGNING_KEY`; the local compose carries a local-only default, which the render refuses on both estates, and `env-from-prod.sh` regenerates one; **rotating it ends every saved subscription URL and single-event link at once**; since 2026-11-14 a reader also revokes their OWN subscription links alone (`DELETE /api/associations/calendar/subscriptions`, the subscribe modal's button), so a rotation is only for a leaked key - [profiles-and-access D40 re-decided](../docs/wiki/agenda-access.md)), `LIVE_REPORT_SIGNING_KEY` (social-service; signs a reported live chat line kept for staff, 32+ characters, `openssl rand -hex 32`, REQUIRED with no default in both estates, dev's is the GitHub secret `DEV_LIVE_REPORT_SIGNING_KEY`; unset, every chat-line report answers 503; rotating it makes the lines already kept read `key-rotated`, so rotate it when no chat-line report is pending - [lives](../docs/wiki/services/lives.md)), `LIVE_KEY_ENCRYPTION_SECRET` (social-service; seals each live's key at rest, migration 110, so a database copy alone opens no live chat or segment; 32+ characters, `openssl rand -hex 32`, REQUIRED with no default in both estates, each estate its OWN value, dev's is the GitHub secret `DEV_LIVE_KEY_ENCRYPTION_SECRET`; the render refuses a deploy without it or under 32 characters, so create both secrets BEFORE the deploy that carries migration 110; unset at runtime, every live start answers 503; rotated in place, every open live answers 503 until it ends, so rotate with no live on air - [lives](../docs/wiki/services/lives.md#the-live-key-at-rest)), `AVATAR_TOKEN_SECRET` (core-service; signs the viewer-bound avatar token every avatar URL carries as `?t=`, 32+ characters, `openssl rand -hex 32`, REQUIRED with no default in both estates, each estate its OWN value, dev's is the GitHub secret `DEV_AVATAR_TOKEN_SECRET`; the render refuses a deploy without it or under 32 characters, so create both secrets BEFORE the first release carrying signed avatar URLs; rotating it is harmless - every client is handed a new token at its next refresh, within the hour - [sessions](../docs/wiki/sessions.md#the-avatar-token)) |
| Database | `POSTGRES_USER`, `POSTGRES_PASSWORD` |
| PIN verifiers (2027-01-01) | `PIN_VERIFIER_PEPPER` (production) and `DEV_PIN_VERIFIER_PEPPER` (development), environment secrets, each estate ITS OWN value, 32+ characters (`openssl rand -hex 32`), read by chat-delivery-service only: the Argon2id secret input of every stored PIN verifier ([the PIN verifier at rest](../docs/wiki/services/chat-delivery-security-and-link-preview.md#the-pin-verifier-at-rest-2027-01-01)). **CREATE BOTH BEFORE THE RELEASE THAT CARRIES MIGRATION 276**: the render refuses a deploy without it, and the service refuses to start. `gh secret set PIN_VERIFIER_PEPPER --env production` and `gh secret set DEV_PIN_VERIFIER_PEPPER --env development`. A readable escrow copy of each value exists outside GitHub, whose secrets cannot be read back. **NEVER ROTATE OR LOSE IT**: every hashed PIN would answer `mismatch`, and a member's only way back is a PIN reset, which loses their history. A database backup restored elsewhere needs the same value. |
| Admin routes (not a secret) | `ADMINER_ENABLED=true` on core-service, production's compose only, opens the gated `/adminer/` route and needs `INTERNAL_SHARED_SECRET` of 32+ characters - [databases](../docs/wiki/infrastructure/databases.md#the-adminer-route---the-database-in-a-browser-for-global-admins) |
| Media storage (Garage, formerly MinIO) | `GARAGE_RPC_SECRET`, `GARAGE_ADMIN_TOKEN`, `GARAGE_ACCESS_KEY_ID` (>= 8 chars), `GARAGE_SECRET_ACCESS_KEY` (>= 16 chars) - Garage's own minimums, which is why this is a dedicated key rather than reusing `MINIO_ROOT_USER`/`PASSWORD` |
| Auth (Authentik) | `AUTHENTIK_URL`, `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET`, `MICONNECT_PG_PASS`, `MICONNECT_AUTHENTIK_SECRET_KEY`. The MiConnect stack's own `.env` on its host also holds `MIGALLERY_AVATAR_SIGNING_KEY`, `MICONNECT_CAS_CONSUMER_SECRET` and `MICONNECT_EDITOR_TOKEN`, written by hand ([authentik/README](authentik/README.md#secrets)) |
| App / frontend | `BASE_URL`, `ANDROID_APP_LINK_SHA256`, `APPLE_TEAM_ID`. `ANDROID_APP_LINK_SHA256` is ALSO read by core-service since WP-RESTORE-1: it names the APK origin a restore key is bound to, and unset every `/api/auth/restore` route answers 503 (dev: `DEV_ANDROID_APP_LINK_SHA256`, the same value - one signing key) ([account-restore](../docs/wiki/account-restore.md)) |
| Connection pool (chat-delivery-service, optional) | `DB_POOL_MAX` (default 20: keep the sum of every service's pool under Postgres `max_connections`), `DB_ACQUIRE_TIMEOUT_MS` (default 10000: also the only refusal of the named sends' own pool, a third of `DB_POOL_MAX`; past it a request is answered 503 `db_pool_exhausted` with one `[DB_POOL]` line naming the pool size). Read straight from the environment, not rendered by `render-env.sh`: unset on both estates, the defaults are the intended values ([sealed group pictures](../docs/wiki/protocols/sealed-group-pictures.md)) |
| GIF search (chat-delivery-service) | `KLIPY_API_KEY` (dev: `DEV_KLIPY_API_KEY`) - read by the SERVER since 2026-10-16, no longer baked into any frontend build: `GET /api/mls/gifs` asks KLIPY so a reader's query, IP and identifier never reach it. Unset, the picker says GIF search is not configured ([chat](../docs/wiki/frontend/modules/chat-gif.md)) |
| Payments | **The Provider pair lives in the DATABASE and is managed on Admin > Plateforme** (the vault of social-service, sealed with `LYDIA_KEY_ENCRYPTION_SECRET`): no `LYDIA_PROVIDER_*` secret exists since 2026-12-25 (the GitHub secrets of those names, and their `DEV_` twins, are dead and can be deleted). Whether payments are live is `platform_config.paymentProvider`, an admin setting at `/admin/platform`, not an env var. `LYDIA_ENV` (production only, REQUIRED since 2026-10-23 and ONLY `production` is accepted there, naming the Lydia that production's Provider pair belongs to - the render refuses a deploy without it or with any other word; dev pins `homologation` in its compose and has no `DEV_LYDIA_ENV`). **`LYDIA_PROVIDER_PRIVATE_TOKEN` signs `business/addcashier` since enrolment lot 2** (core-service, the Responsable step; never sent to Lydia) and is REQUIRED in production (the render refuses a deploy without it; dev keeps `warn` on `DEV_LYDIA_PROVIDER_PRIVATE_TOKEN`). It verifies no callback - that is each Business's own key, below. `LYDIA_KEY_ENCRYPTION_SECRET` (dev: `DEV_LYDIA_KEY_ENCRYPTION_SECRET`; social-service; 32+ characters, `openssl rand -hex 32`; each estate its OWN value) encrypts each association's Lydia Business private token at rest, the key its callbacks are verified with - REQUIRED on both estates (the render refuses a deploy without it or under 32 characters; create both secrets BEFORE the deploy that carries migration 100); rotated, every stored key must be re-entered ([payments](../docs/wiki/frontend/modules/payments.md#what-confirms-a-payment-2026-10-16)). |
| Calendrier | `TIMETABLE_KEY_ENCRYPTION_SECRET` (dev: `DEV_TIMETABLE_KEY_ENCRYPTION_SECRET`; social-service; 32+ characters, `openssl rand -hex 32`; each estate its OWN value; owner, 2026-12-18) encrypts each user's Calendrier ICS links at rest, independently of the Lydia key - REQUIRED on both estates (the render refuses a deploy without it or under 32 characters; create both secrets BEFORE the deploy that carries migration 232); rotated, every stored link must be re-entered ([timetable](../docs/wiki/timetable.md#the-secret)). |
| MiConnect version, deployed by the release (2026-11-13) | **No secret, one file permission per stack.** `deploy-stack.sh` runs as the self-hosted runner account and must READ and WRITE each MiConnect stack's `.env` (`miconnect` and `miconnect-test`): compose reads the stack's secrets from it, and the release owns its `AUTHENTIK_TAG` line. The stack's directory is read from the running containers' compose labels, so no path is configured anywhere. One-off, on the host, for each stack's `.env`: `sudo chgrp <runner account> .env && sudo chmod 0660 .env` (owner kept; the runner rewrites the file IN PLACE, so the directory needs no write). The same grant on the stack's compose file lets the release write a moved image pin there (2027-01-02; without it the deploy warns and names the line to set by hand). **Done for `.env` on both stacks on 2026-11-13** (owner's yes); on a rebuilt host, without it every pre-release fails at "Put the test MiConnect on the pinned authentik version" and every stable at "Put MiConnect on the pinned authentik version", naming this command - refused, never skipped - and the daily `drift` job says so every morning (`deploy-stack.sh access`). The dumps, `.env` backups and pg and compose logs it writes before a change are in the runner account's home, `authentik-release-dumps/<project>/` (0700, files 0600): 3 copies of each kind and 30 days at most per stack (owner, 2026-11-19), expired by every release and by the daily `drift` job ([authentik](../docs/wiki/infrastructure/authentik-release-deploy.md)) |
| MiConnect client "Jeu BDE" (made by hand on production 2026-11-29, kept by the owner 2026-11-30) | **No GitHub secret and no `.env` line.** `50-providers.yaml` / `60-applications.yaml` describe `miconnect-jeu-bde` and `jeu-bde` as they run, WITHOUT a `client_secret`: the one authentik generated on production stays in MiConnect's database alone, restored with it, and no apply rotates or blanks it (the rig's `test-secrets-kept.py` sets every provider's secret before its second apply and checks each survives). Its holder has it already; nothing to deliver. On a FRESH MiConnect a new secret is generated and must be handed to that client's owner by the same never-printing pipe as the Reseau console's row |
| MiConnect base URL (authentik 2026.11, 2026-12-05) | `MICONNECT_BASE_URL` (production) and `DEV_MICONNECT_BASE_URL` (the test stack) - each stack's public `https://` address, no trailing slash, at REPOSITORY level (the morning preflights declare no environment). The release writes it into the stack's `.env` as `AUTHENTIK_WEB__BASE_URL` with the version line, and authentik 2026.11 fills its Base URL setting from it at its first start; `deploy-stack.sh` refuses every deploy and preflight while it is unset or not an http(s) URL. **After that first start the secret is no longer what authentik reads**: a later change of the base URL goes through a blueprint or the admin interface, and changing the secret alone changes nothing (each preflight warns when the setting and the secret differ). The value is never printed and never written in this repository ([authentik](../docs/wiki/infrastructure/authentik-release-deploy.md#rules-in-force)) |
| MiConnect stack variables: ONE declared list (2026-11-30) | **A variable of the MiConnect stack's `.env` exists in `infrastructure/authentik/.env.example` FIRST**, in a pull request, then on the host. A release recreates server or worker on a staged environment only when every name that differs from what it runs is declared there, is not marked `# never-carried:` (the security settings), and has the value the OTHER container already runs, healthy (`deploy-stack.sh`, `refuse_unseen_changes`; names logged, values never). Anything else - an undeclared name, a rotated secret, a security setting - stops the stable at its MiConnect steps and is applied BY HAND (`docker compose up -d --no-deps server worker` in the stack's directory, then a check), and the morning `MiConnect production preflight` says so the day before. The 2026-11-28 `MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET`, which only the worker took, is carried by the next stable's recreate of the server ([authentik](../docs/wiki/infrastructure/authentik-release-deploy.md)) |
| MiConnect cache timeouts, written by the stable (2026-11-30) | **No secret, no hand step: two lines of the production stack's `.env`.** `AUTHENTIK_CACHE__TIMEOUT_FLOWS=0` and `AUTHENTIK_CACHE__TIMEOUT_POLICIES=0`: the authorization flow decides at plan time whether the terms or the Alumni step is owed, and a cached plan could omit one ([authentik](../docs/wiki/infrastructure/authentik-terms-of-use.md)). A stable writes them (`deploy-stack.sh set-caches`, after the version and before the blueprints: the `.env` backed up to `authentik-release-dumps/miconnect/` first, then server and worker recreated, sign-in down about a minute, ONCE) and refuses its blueprints unless `docker inspect` shows both at `0` in both containers (`deploy-stack.sh caches`). It needs only the `.env` permission of the row above; the host's compose file, root's, is not touched, and its `env_file: .env` already feeds server and worker (and postgres, which ignores them; nothing restarts postgres). On a rebuilt host the next stable writes them again; by hand, the same two lines and `docker compose up -d --no-deps server worker`. The morning preflight warns while they are missing; the daily `drift` job fails once a released stable carries the step and they are gone |
| MiConnect profile editor (WP4, production only) | `MICONNECT_EDITOR_TOKEN` - the API token of the authentik service account `miconnect-canari-editor` (RBAC role: view users and their source connections - nothing else; its one write path is the flow `miconnect-profile-write`, which writes `name`, `attributes.profile` and the Alumni merge mark of a person, non-superuser account), read by core-service to write a profile and to mark an Alumni duplicate (D48). **The SAME value on both sides**: a GitHub secret of that name for Canari, and `MICONNECT_EDITOR_TOKEN` in the MiConnect stack's `<miconnect-dir>/.env`, which `blueprints/80-profile-editor.yaml` reads (`!Env`) when a release applies it. No dev counterpart: dev shares production's MiConnect and refuses the edit ([profiles-and-access](../docs/wiki/profiles-and-access.md)) |
| Alumni merge push (D54, 1.8.3) | `MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET` - the shared secret MiConnect's webhook transport `miconnect-alumni-merge-push` (`blueprints/85-alumni-merge-push.yaml`) sends in `X-MiConnect-Alumni-Merge-Secret` when a merge completes at a sign-in, and core-service's `POST /api/hooks/miconnect/alumni-merge` compares in constant time (and, since 2026-12-09, the new-account push `miconnect-alumni-account-created-push` to `POST /api/hooks/miconnect/alumni-account-created`: same secret, same header, same check). **The SAME value in two places**: the GitHub secret `MICONNECT_ALUMNI_MERGE_WEBHOOK_SECRET` (production ONLY, `openssl rand -base64 48`) and the same name in the MiConnect stack's `<miconnect-dir>/.env`, which the WORKER reads at each send (`os.environ`, never `!Env`: the value is never written into authentik's database). **Dev holds none**: production MiConnect pushes to production Canari only. Manifest `warn` (production) / `skip` (dev). Unset on either side, no push lands (a 401 at Canari, or the worker's send error) and the admin page's reading completes the merge, logged at warning as the reconciler - [profiles-and-access](../docs/wiki/alumni-merge.md) |
| Mail sender faces (D13, 2026-11-30) | `SCHOOL_MAIL_DIGEST_KEY` (production) and `DEV_SCHOOL_MAIL_DIGEST_KEY` (development), environment secrets, each estate ITS OWN value, 32+ characters (`openssl rand -hex 32`), read by core-service only: the HMAC key of `users."schoolMailDigest"` (migration 040, `school-mail-digest.ts`), the keyed digest of a member's school address that lets the Mail tab show a sender's Canari face without Canari keeping any address. **TO PROVISION** (owed, a one-off): `gh secret set SCHOOL_MAIL_DIGEST_KEY --env production` and `gh secret set DEV_SCHOOL_MAIL_DIGEST_KEY --env development`, each from its own `openssl rand -hex 32`. Manifest `warn` on both: unset, no sender is matched (initials everywhere), no sign-in writes a digest, and core-service says so once (`[MAIL_SENDER] SCHOOL_MAIL_DIGEST_KEY is unset`). **Never rotate it without a reason that outweighs losing every face for months**: the digest is written ONLY at a full MiConnect sign-in (the OIDC callback), never at a session refresh, and a member stays signed in for months, so after a rotation every stored digest stops matching and comes back only account by account, as each signs in from scratch (nothing else breaks). Measure what is lost first: `SELECT count(*) FILTER (WHERE "schoolMailDigest" IS NOT NULL), count(*) FILTER (WHERE "mailClass" IS NOT NULL) FROM users` - [mail-client](../docs/wiki/mail-client.md#d13---a-senders-canari-face-lead-2026-11-30) |
| Handoff reader (F3-bound, 2026-11-11) | `MICONNECT_READER_TOKEN` - the API token of the READ-ONLY authentik service account `miconnect-canari-handoff-reader` (`blueprints/55-handoff-reader.yaml`: view users, view the three handoff applications, view policy bindings, view the tenant settings - nothing that writes), read by core-service at every handoff mint to ask whether MiConnect would let the person into the site. **The SAME value in two places**: the GitHub secret `MICONNECT_READER_TOKEN` (production ONLY) and `MICONNECT_READER_TOKEN` in the MiConnect stack's `<miconnect-dir>/.env`, which the blueprint reads (`!Env`) and `compose.yml` declares with `:?`. **Dev holds NONE, by decision** (lead, 2026-11-11): the key reads every MiConnect user, and dev mints nothing (no `DEV_HANDOFF_SIGNING_KEY`, and no site trusts dev's issuer), so it would be a read-all-users credential on a test estate for no use. Dev's mint refuses `miconnect_not_configured`, and its boot says so once (`[HANDOFF_ACCESS] MICONNECT_READER_TOKEN is unset`) - expected there, not a defect. **Order: the stack's `.env` and a worker recreation FIRST, then the merge** - the applier refuses an unset `!Env`, so a release carrying the blueprint without it fails at `Apply MiConnect's blueprints` (and dev's dry run with it). Manifest `warn` (production) / `skip` (dev, never written): unset, every mint is refused `HANDOFF_MICONNECT_UNAVAILABLE` and the site opens plainly - [sessions](../docs/wiki/sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08) |
| MiConnect client of the Reseau console (Rootz, 2026-11-25) | **No GitHub secret and no `.env` line: MiGallery's path exactly.** `50-providers.yaml` declares `miconnect-reseau` WITHOUT a `client_secret`, so authentik GENERATES it when the first stable carrying the provider applies the blueprints (`Apply MiConnect's blueprints`; a pre-release only dry-runs against production), and no later apply touches it. It then lives in MiConnect's database alone, restored with it ([authentik](../docs/wiki/infrastructure/authentik-applications.md#the-reseau-console-of-the-mde-network)). **Delivered once, by a pipe that never prints it** (the console reads it from a root-owned file, `0640 root:console-reseau`, as named in its own configuration): `echo 'from authentik.providers.oauth2.models import OAuth2Provider as P; print("SECRET=" + P.objects.get(name="miconnect-reseau").client_secret)' \| ssh <identity-host> docker exec -i miconnect-server-1 ak shell -c "'import sys; exec(sys.stdin.read())'" \| sed -n 's/^SECRET=//p' \| tr -d '\r\n' \| ssh <hypervisor-host> "pct exec <console-ct> -- sh -c 'umask 0177; f=/etc/console-reseau/oidc.secret; cat > \$f.tmp && chown root:console-reseau \$f.tmp && chmod 0640 \$f.tmp && mv \$f.tmp \$f'"` (through Bash, never PowerShell, which re-encodes a pipe; `ak shell` may print log lines, so only the marked line is kept). The console runs in a container reached through its hypervisor, which needs no new `sudo` rule: `install ... /dev/stdin` is REFUSED there (`Permission denied` on the inherited stdin, measured at the delivery of 2026-11-27), so the file is written by `cat` under a `umask` that never lets it be readable, then given its group and mode, then moved into place. Check its size without reading it (`stat -c %s` gives 128, mode `0640 root:console-reseau`) and restart the console. The host names and the access routes are in the private operations notes. **A rotation** is a new value written on the provider (admin UI or `ak shell`; the blueprint does not name the field, so a release keeps it), then the same pipe. On a rebuilt MiConnect restored from its backup, nothing to do; on a FRESH one, a new secret is generated and the pipe is run again |
| MiGallery's notices (N1) | `MIGALLERY_NOTICE_KEY` (GitHub secret, production; `DEV_MIGALLERY_NOTICE_KEY` on dev, left unset), read by social-service only: the value MiGallery presents in `x-api-key` on `POST /api/external/gallery/notices` (MiGallery's `CANARI_NOTICE_KEY`; `openssl rand -hex 32`, the SAME value on both sides). **Unset IS the switch-off**: the route answers 404 (MiGallery reads 404 as blocked without loss, nothing dropped). Manifest `silent` on both estates, written empty locally. **NOT TO BE SET before the owner's C1 step** (register, privacy policy, MiGallery `/cgu`, DPIA rows) - [migallery-notices](../docs/wiki/migallery-notices.md) |
| Access tokens signed with a private key (2026-12-24) | `ACCESS_TOKEN_SIGNING_KEY` (GitHub **environment** secret, production and, separately, `DEV_ACCESS_TOKEN_SIGNING_KEY`; dev's OWN pair, never production's), read by **core-service only**: an ES256 (P-256) private key, PKCS#8 DER in base64 on one line; and `ACCESS_TOKEN_PUBLIC_KEY` (`DEV_` on dev), read by media-service, chat-gateway, call-service and core-service: its public half, SubjectPublicKeyInfo DER in base64 on one line. `ACCESS_TOKEN_LEGACY_HS256_UNTIL` (`DEV_` on dev, unix seconds, not secret) is the rolling migration's window: `open` (no deadline) at step 1 while no signing key exists, the deploy plus two hours at step 2, cleared after step 3. **One-off, by the lead, per estate** (the pair is never generated or committed by an agent): `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out access.pem`, then `openssl pkcs8 -topk8 -nocrypt -outform DER -in access.pem \| base64 -w0` (the signing key) and `openssl pkey -in access.pem -pubout -outform DER \| base64 -w0` (the public key), delete `access.pem` once the secrets are stored: **step 1 stores ONLY the public key and `ACCESS_TOKEN_LEGACY_HS256_UNTIL=open`, the signing key is stored at step 2**, and no estate deploys this change until the public key and `open` exist on BOTH environments (production: `ACCESS_TOKEN_PUBLIC_KEY`, `ACCESS_TOKEN_LEGACY_HS256_UNTIL`; dev: `DEV_ACCESS_TOKEN_PUBLIC_KEY`, `DEV_ACCESS_TOKEN_LEGACY_HS256_UNTIL`). The three-step rollout (verifiers, then the signer, then closing the window) is in [sessions](../docs/wiki/sessions.md#access-tokens-are-signed-with-a-private-key-2026-12-24); the shim and its removal date in [legacy-compatibility](../docs/wiki/legacy-compatibility.md). A rotation of the pair signs out nobody for more than an hour: the refresh token mints a new access token. |
| Derived-key secrets (2026-12-26) | `CANAQUIZ_GUEST_TOKEN_SECRET` (read by social-service, which mints the CanaQuiz guest pass, and chat-gateway, which verifies it), `MEDIA_ERASED_OWNER_SECRET` (media-service: the pseudonym of an erased owner), `USAGE_KEY_SECRET` (chat-gateway: the usage dashboard's distinct-people key), `VSS_WORK_SECRET` (social-service: the anonymous-deposit challenge MAC). Each GitHub **environment** secret, production and, separately, `DEV_<NAME>` on dev (each estate its OWN value), `openssl rand -hex 32`, never printed or committed. Each is a `required` row of `env-manifest.tsv` and a `:?` line of both compose files: **a deploy without them fails BEFORE any container is touched, so create all four on BOTH environments before the deploy that carries them.** They replace keys that were HKDF-derived from `JWT_SECRET`, so a first value is NEW: a rotation of a derived key costs what [access-token-keys](../docs/wiki/access-token-keys.md#the-derived-keys-have-their-own-secrets-2026-12-26) lists (guest passes end, the usage census counts a person twice once, an erased-owner record is forgotten, a pending deposit challenge fails). `JWT_SECRET` is no longer read by social-service. |
| Sign-in handoff to the MiConnect sites (2026-11-08) | `HANDOFF_SIGNING_KEY` (GitHub secret, production, **PROVISIONED 2026-11-08** by the lead with the owner's approval, PKCS#8 verified; `DEV_HANDOFF_SIGNING_KEY` on dev, left unset until a site test instance trusts dev's issuer), read by core-service only: an ES256 P-256 private key, PKCS#8 DER in base64 on one line (`openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 | openssl pkcs8 -topk8 -nocrypt -outform DER | base64 -w0\| base64 -w0`). Its public half is served at `GET /api/auth/handoff/jwks`, which each site reads. Manifest disposition `warn` (production) / `silent` (dev): unset, no handoff is minted and every site opens plainly. A rotation is a hard cut that refuses at most the tokens of the last 60 s. **Not to be confused** with the read-only MiConnect service account of WP-H0 (F3-bound), whose token is the separate secret `MICONNECT_READER_TOKEN` (row above) - [sessions](../docs/wiki/sessions.md#the-sign-in-handoff-to-the-miconnect-sites-2026-11-08) |
| Push / calls / avatars | `FIREBASE_SERVICE_ACCOUNT_JSON`, `CLOUDFLARE_CALLS_API_TOKEN`, `CLOUDFLARE_TURN_KEY_ID`. Dev's calls (lot 1, 2026-10-17) read `DEV_CLOUDFLARE_CALLS_API_TOKEN` + `DEV_CLOUDFLARE_TURN_KEY_ID` into chat-delivery-service only - both GitHub secrets EXIST since 2026-10-17. On a rebuilt estate, recreate them (a dev-only TURN KEY, so dev's relay is told apart from production's in Cloudflare's per-key analytics - but the two keys are on ONE Cloudflare account, the same `CLOUDFLARE_ACCOUNT_ID` on both estates, so dev's relay spends the same free allowance, and the account-wide budget meter counts it against production's budget too); unset, `/api/calls/ice-servers` answers 503 and no dev call connects ([calls](../docs/wiki/frontend/modules/calls-p2p-flow.md#the-flow)). **The TURN budget's meter** (B7, 2026-10-21): `CLOUDFLARE_ACCOUNT_ID` (the account's 32-hex id) and `CLOUDFLARE_TURN_ANALYTICS_TOKEN` (an API token with Account Analytics read, nothing else), and their `DEV_` twins, all four GitHub secrets, into chat-delivery-service only; unset, `ice-servers` answers STUN only with `TURN_METER_UNAVAILABLE` and an error line - no TURN credential without a budget behind it, and no call refused that needs no relay ([calls](../docs/wiki/frontend/modules/calls-kill-switch-and-turn-budget.md#the-kill-switch-platform_configcalls_mode)). **The budget** `CLOUDFLARE_TURN_MONTHLY_BUDGET_GB` (+ `DEV_` twin) is an OPTIONAL secret: unset means 950 GB, `0` means calls stay open but are STUN only |
| Group calls - Cloudflare Realtime SFU (WP-GC3, optional) | `CLOUDFLARE_SFU_APP_ID`, `CLOUDFLARE_SFU_APP_SECRET` - the Realtime SFU app's id and secret, **GitHub ENVIRONMENT secrets, never repository ones** (the repository is at GitHub's 100-secret cap). `production` holds the bare pair, read by `serve-prod.yml :: deploy-to-server`. `development` holds the dev app's pair as `DEV_CLOUDFLARE_SFU_APP_ID` / `DEV_CLOUDFLARE_SFU_APP_SECRET` ONLY (the name `serve-dev.yml :: deploy-dev` reads through `render-env.sh`'s `DEV_` indirection), and the `sfu-probe` job of `scheduled.yml` (`environment: development`, the Q4 probe, [calls-revival-plan](../docs/wiki/frontend/modules/calls-revival-plan.md#14-probes-of-2026-10-16-clients)) maps it onto the bare names the probe reads; the bare pair created in `development` on 2026-11-13 is read by nothing and goes. The secret-levels table above gives the bare pair level `production` and the `DEV_` pair level `development` (the name unification of [cicd](../docs/wiki/cicd.md) would later fold the `DEV_` pair back into the bare names). Rendered into chat-delivery-service only, which proxies the sessions/tracks API (`/api/calls/sfu/*`, `services/cloudflare-sfu.service.ts`, read from the environment at each request, never logged, never sent to a client); `warn` in `env-manifest.tsv` since that proxy reads them (WP-GC3, 2026-11-16): unset, nothing fails at boot and `call_relay = none | call-service` is unaffected, but with `call_relay = cloudflare` every group call is refused `GROUP_CALL_RELAY_UNAVAILABLE` (never carried on the mesh instead), and `initiate` logs which half is missing at ERROR. A local stack gets them EMPTY (`env-from-prod.sh` BLANK) |
| MiGallery keys, ONE PER PURPOSE (2026-12-06) | `MIGALLERY_AVATAR_API_KEY` (core-service only: the avatar proxy) and `MIGALLERY_PREVIEW_API_KEY` (chat-delivery only: album previews), production GitHub secrets; dev has `DEV_MIGALLERY_AVATAR_API_KEY` (dev has no MiGallery, so no preview key). **Each key's reach in MiGallery's `/admin/api-keys` is ONLY its own purpose**: the avatar key `avatars`, the preview key `preview` (MiGallery v2.34.0 or later; a guard test there proves an `avatars` key opens only the two avatar routes). **Order, and it matters:** (1) create the two keys in `/admin/api-keys`; (2) set the GitHub secrets (`MIGALLERY_AVATAR_API_KEY`, `MIGALLERY_PREVIEW_API_KEY`, and `DEV_MIGALLERY_AVATAR_API_KEY`); (3) deploy and read the boot logs: no `using the shared legacy MIGALLERY_API_KEY` WARN from core-service or chat-delivery; (4) check avatars and an album card answer; (5) only then delete the old shared `MIGALLERY_API_KEY` in MiGallery and its GitHub secrets (`MIGALLERY_API_KEY`, `DEV_MIGALLERY_API_KEY`), and the fallback is removed in code ([legacy-compatibility](../docs/wiki/legacy-compatibility.md#the-shared-migallery-key-2026-12-06)). Never narrow a key before its service reads its own variable (the 2026-12-06 incident: [core-service](../docs/wiki/services/core-service-avatars.md#the-proxy)) |
| Dev avatars (dev only, not a credential) | `DEV_AVATAR_OVERRIDE_EXTRA`: the bench accounts' `<user-id>=<file>.png,...` list for core-service's explicit dev avatars; written as `AVATAR_OVERRIDE_EXTRA`, `skip` on production, optional on dev (a deploy warning when unset, no extra account) ([dev-environment](../docs/wiki/infrastructure/dev-environment.md#explicit-dev-avatars-the-only-face-dev-has)) |
| Dev fault seam (dev only, not a credential) | `DEV_FAULT_HOLD_DEPARTURE`: a literal `"true"` in `docker-compose.dev.yml` on social-service, never a secret and never in a manifest or `.env`; it lets a request hold a community departure open for the cross-client rig. Production's compose never names it; the service refuses to boot with it on any estate whose `FRONTEND_URL` is not the dev host alone. |
| iOS calls (CallKit, optional) | `APNS_VOIP_KEY_P8` (APNs .p8 key, raw PEM or base64), `APNS_VOIP_KEY_ID`, `APNS_VOIP_TEAM_ID` (`4CLNB8SR6L`) - direct VoIP push to APNs to ring CallKit when the app is killed; without these, iOS falls back to an FCM banner. Dev reads `DEV_APNS_VOIP_KEY_P8`, `DEV_APNS_VOIP_KEY_ID`, `DEV_APNS_VOIP_TEAM_ID` and forwards them to chat-delivery-service in `docker-compose.dev.yml` (unset, a locked iPhone on dev is never rung). `APNS_VOIP_SANDBOX` and `APNS_VOIP_TOPIC` are set on NEITHER estate: TestFlight builds are production-signed, so both use the production APNs gateway |
| iOS provisioning profiles (`ios.yml`, signed builds) | One base64 App Store distribution profile per signed bundle, each REQUIRED by the "Validate iOS release secrets" step: `APPLE_PROVISIONING_PROFILE` (the app `fr.emse.canari`, profile `Canari`), `APPLE_PROVISIONING_PROFILE_NSE` (`fr.emse.canari.notifications`, `CanariNotifications`), `APPLE_PROVISIONING_PROFILE_SHARE` (the Share Extension `fr.emse.canari.share`, `CanariShare`, App Groups only - [sharing](../docs/wiki/frontend/sharing.md)) |
| External API (Sky) | `EXTERNAL_API_KEY` (key for `/api/external/*`, public profile; must match `CANARI_API_KEY` on Sky's side); `SKY_API_KEY` (key for reading the Sky sponsorship tree displayed on profiles; must match `SKY_API_KEY` on Sky's side) |
| External API (Le Cercle) | `CERCLE_API_KEY` (key for `/api/public/cotisant-status`, consumed by Le Cercle before it lets a member drink; must match `CANARI_API_KEY` on the Cercle's side). Empty rejects every request. The other half of the link, the `balance_topup` webhook secret, is per-product data in the database, not an environment variable - see [`docs/wiki/cercle-link.md`](../docs/wiki/cercle-link.md) |
| Link safety (WP-SAFELINK-1, optional) | `GOOGLE_SAFE_BROWSING_API_KEY` (Google Cloud Safe Browsing API key, restricted to the deploy server's outbound IP; fails OPEN when unset - no lookup, no warning shown, no link ever blocked) |

Secret: `SERVICE_ACCOUNT_USER_ID` (dev: `DEV_SERVICE_ACCOUNT_USER_ID`) names the **review cohort**,
the Google/Apple reviewers' accounts: a COMMA-SEPARATED list of user ids (the user-id grammar:
visible ASCII, no `:`, read lower-cased; one id is a one-member cohort). The cohort is a space of its own -
nothing crosses its boundary, in either direction ([profiles-and-access](../docs/wiki/review-cohort.md)).
Rendered into core-service, social-service and chat-delivery-service. An entry that is not a user id
stops each of the three at boot (the deploy keeps the previous replica and fails), rather than leaving
that account visible. If not defined, the deploy warns and there is no restriction: the ids are
real accounts', so this public repository does not carry them as a template default.
**Changing the list is three steps, in order:** ship the code with the current value, then change the
secret, then redeploy the same release - the reason, and the seconds-long window it accepts, are on
[profiles-and-access](../docs/wiki/review-cohort.md).


**TWO SECRETS ABOVE ARE NOT DEPLOYMENT SECRETS, AND THEY WERE MISSING FROM THIS INVENTORY UNTIL
2026-09-03.** `AUTOMERGE_APP_CLIENT_ID` and `AUTOMERGE_APP_PRIVATE_KEY` identify the
`canari-auto-merge` GitHub App, and nothing in a `.env` ever sees them - they exist because two
workflows need an identity the branch ruleset on `main` accepts, which `GITHUB_TOKEN` is not:

| Secret | Value | Why it cannot be something simpler |
|---|---|---|
| `AUTOMERGE_APP_CLIENT_ID` | the App's `Iv23li...` client id | what `actions/create-github-app-token@v3` asks for |
| `AUTOMERGE_APP_PRIVATE_KEY` | the App's private key, PEM | the only one of the two that is genuinely secret |
| `DEPENDABOT_ALERTS_TOKEN` | a fine-grained token with **"Dependabot alerts: read"** on this repository | **NOT SET, and the nightly alerts job has therefore never passed.** Dependabot alerts have no `permissions:` key at all, so `GITHUB_TOKEN` cannot read them at any setting - `security-events: read`, which the job used to declare, is code scanning. Only a PAT or a GitHub App holding that fine-grained permission can. The job reads this secret when it exists and FAILS LOUDLY when it does not, deliberately: an alert list nobody reads looks exactly like an empty one |

**A third workflow reads the same two since 2026-10-19**: `scheduled.yml`'s `cargo-lock-refresh` job
pushes a branch and opens a pull request with them, the token narrowed to Contents and Pull requests
write. The App's installation must keep both (the arming and the bump already need them); it needs no Issues permission,
because that job's report is written by `GITHUB_TOKEN` ([cicd](../docs/wiki/cicd.md#a-dependabot-cargo-bump-that-is-incomplete-by-construction-is-completed-and-merged-wp-rust-lock-automerge-2026-10-18)).

**The client id is not confidential** - an App's ids are readable by anyone who can see the
installation (`gh api orgs/<org>/installations`). It is stored as a secret for consistency with the
key, not for secrecy.

**`AUTOMERGE_APP_ID` WAS A THIRD ONE, AND IT IS DELETED FROM ALL FOUR REPOSITORIES (2026-09-04).**
It held the numeric app id `4791068` and fed `actions/create-github-app-token@v3`'s `app-id` input,
which that version deprecated: every run using it printed `Input 'app-id' has been deprecated` as a
warning annotation, on a job that fires for every single pull request. This repository moved to
`client-id`; the three siblings did so on 2026-09-04, and the secret then had no reader anywhere.
The two inputs take **DIFFERENT VALUES** - a number against an `Iv23li...` string - so restoring it
is not a rename: `gh secret set AUTOMERGE_APP_ID --repo <repo> --body 4791068`, and the number is
public in `gh api orgs/emse-students/installations`.

**ON A NEW REPO OR FORK, THE APP IS THE PART THAT DOES NOT COPY.** A GitHub App is installed in an
ORGANISATION, and a repository ruleset will only accept a bypass actor from its own owner
organisation - which is why the Actions app itself cannot be exempted and returns
`422 Actor GitHub Actions integration must be part of the ruleset source or owner organization`. So
a fork needs its own App, installed on its own org, added to the ruleset's `bypass_actors`, with the
three secrets recreated. Without it, `release.yml`'s bump job cannot push to `main` and **publishing
a release deploys nothing at all** - fail-safe, and silent unless somebody reads the run. See
[`docs/wiki/cicd.md`](../docs/wiki/cicd.md#the-push-this-workflow-makes-is-the-one-push-to-main-that-is-not-a-pull-request-and-the-ruleset-refused-it-measured-2026-09-03).

**THREE MORE ARE STORE CREDENTIALS RATHER THAN DEPLOYMENT SECRETS**, and they were missing from this
inventory for the same reason: nothing in a `.env` ever reads them. They identify one App Store
Connect API key, and since 2026-09-03 they carry the iOS half of a release all the way to review
rather than only as far as TestFlight:

| Secret | Value | What breaks without it |
|---|---|---|
| `APP_STORE_CONNECT_KEY_ID` | the key's 10-character id | `altool` cannot find the `.p8` it auto-discovers by this name, and no JWT can be minted |
| `APP_STORE_CONNECT_ISSUER_ID` | the team's issuer UUID | every API call answers 401 |
| `APP_STORE_CONNECT_API_KEY_P8` | the `.p8` private key, base64-encoded | the only genuinely secret one of the three |

**DESKTOP SIGNING SECRETS (2026-12-30, all optional: a missing one is a warning in `desktop.yml`, never a silent fallback;
[desktop-app](../docs/wiki/desktop-app.md#signing), step by step in
[what the lead and the owner do by hand](../docs/wiki/desktop-app.md#what-the-lead-and-the-owner-do-by-hand)).**
`MACOS_DEVID_CERTIFICATE_BASE64` (a Developer ID Application `.p12`, base64), `MACOS_DEVID_CERTIFICATE_PASSWORD`,
`MACOS_DEVID_SIGNING_IDENTITY`; the macOS notarization reuses the three `APP_STORE_CONNECT_*` secrets above.
`SIGNPATH_API_TOKEN` and `SIGNPATH_ORGANIZATION_ID` sign a stable's Windows setup through SignPath Foundation.

**THE KEY'S ROLE IS NOT MEASURED AND THE FIRST STABLE RELEASE IS WHAT MEASURES IT.** Uploading a
build needs only Developer rights, which is all the key has ever been asked for; Apple documents
managing an App Store version and submitting it for review as App Manager work. So a key that has
uploaded to TestFlight faultlessly for months may still be refused at the create call, as a 403
rather than at authentication. If that is what the first `vX.Y.Z` reports, the fix is the key's role
in App Store Connect and nothing in this repository - and it is a decision owed to the USER, since
only the account holder can change it.

**ALL THREE ABSENT IS A DELIBERATE SKIP, NOT A FAILURE.** `ios.yml` warns and leaves the binary
unuploaded so that a fork with no Apple account still gets a green release; the submission step then
does not run at all, because it is gated on the upload having happened. That is the one place in
this chain where a missing credential is tolerated, and it is tolerated because the alternative is a
repository nobody else can release from.

Generate strong values: `openssl rand -hex 32` (secrets), `openssl rand -base64 60`
(`MICONNECT_AUTHENTIK_SECRET_KEY`).

> **The dev environment needs its OWN value for every secret above, not a copy of production's, and
> it reads them under a `DEV_` PREFIX.** A row in
> [`infrastructure/deploy/env-manifest.tsv`](deploy/env-manifest.tsv) says `secret:JWT_SECRET`;
> production reads `JWT_SECRET`, dev reads `DEV_JWT_SECRET` **and never the bare name**. That
> indirection is the isolation: a dev secret nobody created is EMPTY rather than production's value,
> and the deploy then refuses. GitHub environment-scoped secrets would fail OPEN here - a forgotten
> dev secret resolving silently to the repo-level production value - which is exactly what the deleted
> `cd-dev.yml` did.
>
> `JWT_SECRET` is the one that must differ on principle rather than on hygiene: sharing it would make
> a token minted by either environment valid in the other, which is the whole isolation gone. The same
> holds for the Garage keys and the Authentik client.
>
> **Which `DEV_*` secrets to create, and what each absence costs, is the manifest itself** - every row
> whose DEV column is not `skip`, prefixed `DEV_`. Fourteen are `required` and the deploy refuses
> without them; eleven are `warn` (the two `DEV_LYDIA_*` homologation tokens included) and each degrades one named feature; three are `silent` because a
> default answers for them. Rows marked `skip` must NOT be created: `CERCLE_API_KEY` is deliberately absent from dev
> (decided with the user), so that a copy of production's database can never be answered as
> production by Le Cercle.
> **Push is NOT among them** - dev holds no production row (a fictional seed since 2026-10-16), so it has no real
> device to reach, and both halves of push (FCM and the three APNs values) are ordinary optional
> credentials.

**One optional value that is not a secret, read from `infrastructure/.env` on each estate:**
`MEDIA_MEMBER_DAILY_UPLOAD_BYTES`, what one member may upload per rolling 24 hours, in bytes. Unset
(the state of both estates), media-service uses its default, 2 GB
([media-service](../docs/wiki/services/media-service.md)). The three compose files forward it.

**Four switches, all unset (off) on both estates until their dry-run report has been read. Their values are
PERSISTED across deploys (2026-12-15):** each is a `host:` row of `infrastructure/deploy/env-manifest.tsv`
with an empty key in `.env.example`, so `render-env.sh` keeps the value an operator set in the host's
`infrastructure/.env` (it must match `[A-Za-z0-9._:/-]{0,64}`, anything else is dropped with a note) instead of
dropping the key on the next deploy. Switching one on is a host edit followed by a restart of the service, in the
order of [the runbook](../docs/wiki/runbooks/media-reclaim-switch-on.md).
`MEDIA_RECLAIM_APPLY` (social-service: lets the daily public-image reclaim QUEUE the unreferenced old
images for deletion; unset it only counts), `MEDIA_DELETE_OUTBOX_APPLY` (social-service: lets the delete
queue act; unset it only reports what it would delete), `MEDIA_CLASSIFY_APPLY` (social-service: lets the
one-off classification pass write classes; unset, an `apply` request runs as a dry run) and
`MEDIA_ORPHAN_RECLAIM_APPLY` (media-service: lets the orphan reconciler register and delete). Set to `1`
to turn one on ([storage-and-retention](../docs/wiki/infrastructure/storage-and-retention.md)).
No new secret and no migration for the delete ordering: the reservation lives in media-service's generic
index JSON (`deleteReservation`), and the new internal route `public-asset-reservation` uses the existing
internal secret. Deploy media-service and social-service together; every switch stays off.

**Two more of the same kind, read by chat-gateway:** `WS_MAX_FRAME_BYTES` and
`WS_MAX_FRAMES_PER_MINUTE`, the largest frame and the most frames per minute one socket may send.
Unset (the state of both estates), the gateway uses 4096 and 240; a value under 256 or 60 is refused
([chat-gateway](../docs/wiki/services/chat-gateway.md#frame-size-and-rate)).

**chat-gateway also reads `CORE_SERVICE_URL` and `INTERNAL_SECRET` for the suspension catch-up** (the compose files of both estates and the local one set `CORE_SERVICE_URL`; `INTERNAL_SECRET` is the shared one): when it re-subscribes to `chat:account_suspended` it asks core-service which held accounts are suspended; a missing one is logged at ERROR at boot ([account-suspension](../docs/wiki/services/account-suspension.md)).

**Two more read by chat-gateway, for the mail relay:** `MAIL_RELAY_ENABLED` (unset means OFF and
`/api/mail/relay` answers 404; `1` switches it on; the deploy computes `true` on both estates) and `MAIL_RELAY_UPSTREAM`
(the relay's one destination, `partage.emse.fr:443` by default in the compose files). ON, the gateway
also needs `CORE_SERVICE_URL` (set by the compose files) and `INTERNAL_SECRET`, which both estates
already hold: core-service answers the account's mail CLASS from its own `users` row, learnt at
sign-in from MiConnect's `school_mail` claim, so the relay needs NO new secret on either estate. A switch
that is not readable, or an upstream that is not exactly one `host:port`, stops the gateway at boot
([mail-client-transport](../docs/wiki/mail-client-transport.md#the-relay)).

## 3bis. Repository settings that are not secrets, and that no file in the tree carries

**A SETTING NO FILE CARRIES IS REPRODUCED FROM NOWHERE ON A FORK OR A REBUILD**, and these three
are load-bearing for the delivery chain. None appears in any workflow, so they are listed here or
they are lost. Values below were read off the live repository on 2026-09-03
(`gh api repos/emse-students/canari`), not remembered.

| Setting | Value | What breaks without it |
|---|---|---|
| **Allow auto-merge** (`allow_auto_merge`) | `true` | `gh pr merge --auto` is refused outright, so `arm-auto-merge` fails on every pull request and nothing merges itself. This is the switch that makes package 1 a package at all |
| **Automatically delete head branches** (`delete_branch_on_merge`) | `true` | Every merged branch survives its merge. **`--delete-branch` does NOT cover this**: `gh` deletes after a merge IT made, and `--auto` makes none - it arms and exits. #329 and #330 both left branches behind while that flag sat in the arming command appearing to remove them, which is why it is no longer passed |
| **Branch ruleset on `main`** | id `22152902`, `active` | No direct push, no force-push, no delete, and one required check: `CI passed`. This is what makes a pull request the only route to the trunk, and therefore what makes gate 3 of `release-preflight.sh` mean anything. Its `bypass_actors` is where the App below is granted |

**`allow_merge_commit` and `allow_rebase_merge` are also `true`, and that is not a defect.** The
arming command passes `--squash` explicitly, so the merge method is decided by the workflow rather
than by what the repository happens to permit - a human merging by hand can still pick another, and
the history says squash because that is what the automation does.

**THE APP IS A FOURTH THING OF THIS KIND, AND IT IS DOCUMENTED IN SECTION 3** with its three
secrets: `canari-auto-merge` must be installed on the owning organisation and listed in the
ruleset's `bypass_actors`. It is not repeated here.

## 4. SSH access for offsite backup

Backups push to the offsite LAN backup server via SSH. On the new server:

```bash
# Server key (if missing)
sudo -u canari ssh-keygen -t ed25519 -N "" -f /home/canari/.ssh/id_ed25519

# Trust the offsite host
sudo -u canari ssh-keyscan -H <offsite-host> >> /home/canari/.ssh/known_hosts
```

On the offsite host (once only), authorize the server's public key for a dedicated, unprivileged
backup user whose home holds only the backup directory (mode `700`, `authorized_keys` mode `600`).
The user name, the directory and the host are kept in the operators' private notes.

Test: `sudo -u canari ssh <backup-user>@<offsite-host> 'echo ok'`.

### The offsite copy is encrypted: a public key on the host (owner, 2026-12-24)

`backup.sh` encrypts the archive to a gpg PUBLIC key BEFORE it leaves the host and refuses the offsite
copy (the run fails, nothing is sent) when that key is missing; there is no plain fallback. The
private key is held off the host and is needed only to restore.

| Item | Where | Notes |
| --- | --- | --- |
| `BACKUP_GPG_RECIPIENT_FILE` | the backup account's environment or crontab line; default `$HOME/.config/canari/backup-recipient.pub` (the deploy account's home) | the PUBLIC key only, armored; a file holding a private key is refused |
| `BACKUP_GPG_RECIPIENT_PUB` | GitHub repository VARIABLE (not a secret), the armored public key | written to the path above by the `Install the backup encryption public key` step of `serve-prod.yml` on every production deploy (refused when empty, not a public key block, or naming a private one; rewritten only on a change). Rotation: replace the variable, then deploy |
| `SKY_BACKUP_DIR`, `SKY_BACKUP_SSH_PATH`, `SKY_BACKUP_SSH_HOST` | crontab-wide lines of the deploy account (optional) | read by the daily backup report only: Sky's local archive directory, its offsite directory and, when not `BACKUP_SSH_HOST`, its offsite host; unset = not checked, with a NOTICE ([backup](../docs/wiki/infrastructure/backup.md#skys-archive-and-its-offsite-copy-2027-01-02)) |
| the key pair | generated OFF the host by the owner | public half set as the variable above; private half stored in two off-host places, never in the repository or a GitHub secret |
|  `canari-backup-gpg:<hash>` image | built on the host by `docker build` (stdin) from `infrastructure/backup/Dockerfile.gpg`, tag = hash of that file, automatically on first use and after a change | needs registry access once for `alpine` and its `gnupg` package; no host package |
| `RESTORE_GPG_KEY_FILE`, `RESTORE_GPG_PASSPHRASE_FILE` | exported at restore time only, deleted after | the private key (and its passphrase) for `restore.sh` |

Procedure and key lifecycle: [backup](../docs/wiki/infrastructure/backup.md#encrypted-offsite-copy-2026-12-24).

## 5. First deployment

**Publish a GitHub Release.** That is the only thing that starts a deploy: `deploy.yml` has no
`on: push` and no `workflow_dispatch`, deliberately, a dispatch being a second door. A stable
`vX.Y.Z` reaches production; a `vX.Y.Z-alpha.N` pre-release reaches `dev.canari-emse.fr` instead, so
the first bootstrap of a production box wants a stable one. The run will:

1. generate `infrastructure/.env` from secrets (regenerated from the template);
2. write the proxies' replica lists, `infrastructure/edge/targets/{frontend,edge,mesh}.conf` (each
   service by its DNS name), BEFORE any container starts - then deploy the Canari stack through
   `infrastructure/deploy/deploy-environment.sh`, one service at a time
   ([cicd](../docs/wiki/cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)). The frontend, the
   edge and the `mesh` (the nginx every service calls another one through,
   [cicd](../docs/wiki/cicd.md#service-to-service-calls-go-through-the-mesh)) include their list
   unconditionally, so on a fresh checkout **a hand-run
   `docker compose -f infrastructure/docker-compose.prod.yml up -d` before the first deploy leaves
   all three unable to start** (`open() ".../targets/frontend.conf" failed`): let the release run it,
   and if the directory is ever lost, the next deploy writes the lists again;
3. put the running MiConnect on the authentik version `infrastructure/authentik/compose.yml` pins
   (`deploy-stack.sh`, since 2026-11-13: a pre-release the test stack `miconnect-test`, a stable
   production `miconnect`), then apply its configuration (`infrastructure/authentik/blueprints/`) -
   the rest of each stack, its compose file and its `.env` but for the `AUTHENTIK_TAG` line, is still
   written BY HAND (see [authentik/](authentik/));
4. apply SQL migrations (see below) and verify service health.

   **A BRAND-NEW estate owes one explicit step here (2026-12-26).** media-service refuses to boot on a
   database with no `import` mark in `media_index_marks` (the legacy JSON import is gone, and
   `TYPEORM_SYNCHRONIZE` is banned on estates), so the first deploy of an estate that never had the
   legacy file stops at media-service's health check, by design. Once the migrations are applied, run ONCE:

   ```sh
   docker compose -f infrastructure/docker-compose.prod.yml run --rm --no-deps media-service \
     bun dist/cli/mark-fresh-index.js
   ```

   It prints the number of objects in the media bucket and writes the mark only if the index tables are
   empty AND the bucket is empty; a non-empty bucket needs `--acknowledge-bucket-objects=N` (the printed
   count) because an empty index would name none of those objects: they answer 404, and with
   `MEDIA_ORPHAN_RECLAIM_APPLY` on the reconciler re-registers each as an unclassified private entry (never deleted
   at that step), after which the classification pass and the class's idle or reclaim rules CAN delete it
   (media-state-postgres, "unindexed objects"). Rows without a mark are always
   refused (a lost import: restore a database that carries it). Idempotent, every decision logged
   (`[INDEX] mark-fresh-index`). Then rerun the deploy (`gh run rerun`, no new tag).

### SQL migrations

Production runs TypeORM with `synchronize: false`, so **an entity change without a matching SQL file
never reaches production**. The CD step "Run database migrations" collects
`apps/*/src/migrations/*.sql`, sorts by path, and applies every file not yet listed in the
`schema_migrations` ledger (`filename`, `checksum`, `applied_at`) with `ON_ERROR_STOP=1`. A file
carrying `-- canari:hold-for-owner`, or a statement that is not plainly additive, is REFUSED - the
release preflight refuses the tag, and the deploy fails before applying anything - until
`infrastructure/migration-approvals.txt` names it with its sha256 (a line the owner merges by hand);
the deploy then dumps the database into `<backup dir>/pre-migration/` right before applying it, the
directory read from the `BACKUP_DIR=` line of the DEPLOY ACCOUNT's crontab, with no default (section 7)
([cicd](../docs/wiki/cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)).

Writing one: idempotent statements only (`IF NOT EXISTS` / `IF EXISTS`, or a `DO $$ ... $$` guard),
camelCase columns double-quoted, a fresh number in that service's directory, and no edits to a file
that has already been applied - the checksum mismatch only warns, production keeps the old version.
Full rationale in [`docs/wiki/infrastructure/databases.md`](../docs/wiki/infrastructure/databases.md).

On a **fresh** host the schema comes from the baselines (`apps/*/src/baseline/baseline.sql`, see
[migration-baseline](../docs/wiki/infrastructure/migration-baseline.md)): the first deploy on an EMPTY
database applies them, then the newer migrations. The old files alone are a patch set on a schema TypeORM
created long ago (migration 001 opens with `ALTER TABLE users`) and cannot build one. An EMPTY production
database is refused (`BASELINE_FRESH_IN_PRODUCTION`) unless `CANARI_ALLOW_FRESH_BASELINE=1`; a restore
(step 6) brings its own ledger and the baselines are then only recorded. **The host-bootstrap order is the
restore FIRST**, then the first deploy. `CANARI_ALLOW_FRESH_BASELINE=1` is never set before a restore: a
restore over a baseline-built database collides (tables exist, and the seeded `spaces` and
`mail_check_round` rows would be inserted twice). Set it only for a deliberately new, empty estate.

## 6. Data restore

From the latest offsite backup (encrypted since 2026-12-24: export `RESTORE_GPG_KEY_FILE`, the
off-host private key, first, see section 4):

```bash
cd /home/canari/canari
RESTORE_GPG_KEY_FILE=<private key file> ./infrastructure/backup/restore.sh --latest-from-mitv --yes
```

Restores PostgreSQL (`auth_db`), Garage (media, in `garage_data`/`garage_meta`),
and the Authentik database (a `media_meta.tar.gz` member in an older archive is ignored, with a log line). No separate bucket/key bootstrap is needed afterwards: Garage's
`--default-bucket` startup flag (see `infrastructure/docker-compose.prod.yml`) re-provisions
the bucket/key from `GARAGE_ACCESS_KEY_ID`/`GARAGE_SECRET_ACCESS_KEY` on every boot, and is a no-op when
the restored volumes already contain them. See [backup/README.md](backup/README.md).

**The media index is in `auth_db` since 2026-12-05** (three tables, media-service migration 001; it
reads the same `DB_*` as core-service, no new secret). Since 2026-12-26 the legacy `media_meta` volume is neither
mounted, archived nor read: the restored database IS the index. media-service refuses to boot when the restored
`media_index_marks` has no `import` row (a database older than the import): restore a newer one or run the previous
release once ([media-service](../docs/wiki/services/media-state-postgres.md#moving-the-state-to-postgres-owner-2026-12-05)).

**Live segments and replays are NOT restored, by design** (owner decision D2, 2026-11-09): they sit
on the volumes of the `garage-live` node (`garage_live_meta`, `garage_live_data`, bucket `canari-live`),
which no backup reads, so a restored host starts with none. Nothing to bootstrap: `docker compose`
creates the volumes empty at the first deploy, the node reuses the media node's `GARAGE_*` secrets and
media-service creates the bucket at boot (the old `live_segments` volume is no longer mounted). What that loses is the lives on air
and the replays of the last 3 days; their post rows come back with the database and are dropped by
the reel worker at their `expiresAt`, and the live sweep purges their (empty) prefixes
([live-replays](../docs/wiki/live-replays.md#wp-r3-as-built-the-segments-outside-the-backup)).

## 7. Enable recurring backups

```bash
sudo -u canari crontab -e
# Add:
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
# Required, no default in the repository: <user>@<offsite-host>, or empty for no offsite copy.
BACKUP_SSH_HOST=<backup-user>@<offsite-host>
# Optional, so the daily report also checks Sky's backups (its own crontab line writes them).
SKY_BACKUP_DIR=<sky-backup-dir>
SKY_BACKUP_SSH_PATH=<sky-offsite-dir>
30 3 * * * cd /home/canari/canari && ./infrastructure/backup/backup.sh >> /home/canari/backups/backup.log 2>&1
0 4 * * * cd /home/canari/canari && ./infrastructure/backup/backup-objects.sh >> /home/canari/backups/backup-objects.log 2>&1
# Egress ledger, one sample a minute - see egress-probe/README.md
* * * * * cd /home/canari/canari && ./infrastructure/egress-probe/probe.sh >> /home/canari/egress/probe.err 2>&1
```

(Alternative via root: systemd timer, see [backup/README.md](backup/README.md).)

**THE CRONTAB MUST BE THE DEPLOY ACCOUNT'S, AND IT MUST SET `BACKUP_DIR=`** (an absolute directory
that account can write). The deploy reads that line, and only that line, to place the dump it takes
right before a migration the owner approved; without it such a migration is refused with an
`::error::`, never dumped somewhere guessed ([cicd](../docs/wiki/cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01),
[backup](../docs/wiki/infrastructure/backup.md#retention)).

The egress probe is a MEASUREMENT, not a backup: it answers whether outbound stalls arrive together
or independently, which no one-shot probe can. It writes timings only - the repository is public -
and caps its own ledger at 30 days. `/home/canari/egress/probe.err` must stay empty; anything in it
is the probe failing, which is not the same as an upstream failing.
See [egress-probe/README.md](egress-probe/README.md).

### The restic repository password is a bootstrap step, and it is NOT a GitHub secret

`backup-objects.sh` keeps the media volumes in a deduplicated restic repository. Its
password must exist before the first run, and it deliberately lives OUTSIDE the deployment
cycle - the CD regenerates `infrastructure/.env` from the repo secrets on every deploy, and
a restic repository whose password changes is unreadable forever:

```bash
sudo -u canari mkdir -p /home/canari/.config/canari
sudo -u canari sh -c 'umask 077; openssl rand -base64 48 > /home/canari/.config/canari/restic-password'
```

**Copy that file off the machine and keep it with the disaster-recovery material.** Without
it, both the local repository and its offsite mirror are unreadable - the mirror is a copy
of an encrypted repository, not a second chance. The script aborts when the file is missing
rather than generating one, because generating one would silently start a SECOND repository
while every run kept reporting success.

## 8. Network / reverse proxy

The `frontend` container embeds Nginx and publishes the host port `FRONTEND_HOST_PORT`
(8080 by default). Place a reverse proxy / TLS (Caddy, Traefik, host Nginx, or
Cloudflare) in front, pointing the domain to this port. API routes are resolved
internally by the container's Nginx (see `infrastructure/local/Dockerfile.frontend`).

The web front is **two containers over one build artifact**:

| Container | Role | Published |
|---|---|---|
| `frontend` | Nginx: the only public entry point. Serves `build/client` + `build/prerendered` and proxies every `/api/*` | yes, `FRONTEND_HOST_PORT` |
| `frontend-ssr` | SvelteKit `adapter-node`. Answers HTML navigations only, writing each page's Open Graph head into the shell | no, Docker network only |

`frontend-ssr` needs **`INTERNAL_SECRET`** (already required by core, social,
chat-delivery and media) to read post/association/invite metadata straight from the
services. Without it the site still works - previews just stay generic.

There is **no static `index.html` fallback any more**: `adapter-node` does not emit one, so
Nginx answers a navigation with 502 if `frontend-ssr` is down. Both images must be deployed
from the same build; the CD rebuilds them together for exactly that reason.

## 9. The dev environment (`dev.canari-emse.fr`)

**Nothing here is required to bring production up, and on a fresh host there is nothing to do.** The
second estate is optional. Since 2026-09-01 the pipeline that deploys it exists - three jobs in
`deploy.yml` plus a data job (now `scheduled.yml`'s `dev-reset`) - all gated on the repository variable `DEV_ENVIRONMENT_ENABLED`.
**On THIS repository that variable is `true` since 2026-09-02, with all 14 `required` `DEV_*`
secrets present and the `canari-dev` Authentik client created; on a fresh host it is absent and
every dev job skips.** It is recorded here because turning that switch on is a bootstrap concern,
and because its prerequisites are credentials only a human can create. **Two traps that cost a
bootstrap each:** `gh secret set --body -` stores a literal dash instead of reading stdin (use
`printf '%s' "$v" | gh secret set NAME`), and the ingress rule below is the LAST step, never the
first - pointed at `3080` before dev answers there, it 502s a name that was serving production.

How it is put together, what its data copy strips, and why a green dev deploy is NOT evidence for a
PostgreSQL major upgrade are on
[`docs/wiki/infrastructure/dev-environment.md`](../docs/wiki/infrastructure/dev-environment.md), the
only copy. What a bootstrap owes:

| | |
|---|---|
| Compose file | [`infrastructure/docker-compose.dev.yml`](docker-compose.dev.yml), deployed as the compose project **`canari-dev`** - the project name is what keeps the two estates apart, since compose gives each its own network and volumes |
| Host ports | `3080` for the frontend (production uses `8080`) and `19100`/`19101` for Garage tooling (production `19010`/`19011`). **Both of dev's are bound to `127.0.0.1`** - stricter than production, whose frontend port is published on every interface - and these are the only two bindings that differ, since production publishes no host port for any internal service |
| Reverse proxy | one cloudflared ingress rule pointing `dev.canari-emse.fr` at `http://localhost:3080`. GET the tunnel config, save the original, change the single rule, PUT |
| Secrets | its own value for everything in [section 3](#3-github-secrets) - see the note there |
| Authentik | its own OIDC client, creatable on the box: `docker exec miconnect-server-1 ak shell -c ...` |
| Data | a FICTIONAL seed, never production's rows (owner, 2026-10-16): `infrastructure/dev/reset-dev-to-seed.sh`, run by `scheduled.yml`'s `dev-reset` job on demand. Supports `--dry-run`, which changes nothing and reports what it would do. It refuses to write anywhere but the `canari-dev` compose project, and that refusal is a re-read Docker label rather than a flag. A virgin dev database first needs the owner's SCHEMA-ONLY restore ([dev-environment](../docs/wiki/infrastructure/dev-environment.md#a-virgin-or-damaged-dev-database)) |
| Deployed from | `/home/canari/canari-dev`, a SEPARATE clone - two estates sharing one working tree would race, a `git reset --hard` for one rewriting the compose file the other is deployed from. `deploy-dev` creates it if absent, so there is nothing to do by hand |
| Images | the two frontends are dev's own (`frontend:dev`, `frontend-ssr:dev`), because SvelteKit bakes `import.meta.env.*` in at build time; **every backend image is shared with production**, which is deliberate - it means a behavioural difference between the estates can never be blamed on a different build |
| Feature switches | `AVATAR_REFUSE_UNSIGNED` (core-service, manifest source `var:`, a GitHub VARIABLE of the deploying environment, default off, no secret): only `1` refuses an avatar request carrying no token; flip it once the unsigned share is under 1 % for 7 days ([the avatar token](../docs/wiki/sessions.md#the-avatar-token)). `PIN_VERIFIER_WRITE_HASHED` (chat-delivery, manifest source `var:`, a GitHub VARIABLE of the deploying environment, default off): only `1` writes PIN rows hashed and upgrades raw ones; both forms are read whatever it says. **Flip it only once a release carrying the read path is live on all replicas and will not be rolled back** ([the PIN verifier at rest](../docs/wiki/services/chat-delivery-security-and-link-preview.md#the-pin-verifier-at-rest-2027-01-01)). `PROFILE_PHOTO_PROMPT_SPACES` (core-service) is a LITERAL `ICM:saint-etienne` on both estates, TEMPORARY (owner, 2026-11-10): the `FORMATION:campus` spaces offered the profile-photo prompt - empty means nobody, a value that does not parse means nobody and an error at boot; no secret, changed by a commit to its `env-manifest.tsv` row ([guided-help](../docs/wiki/frontend/guided-help.md#the-profile-photo-prompt-owner-2026-11-07)). `COMMUNITY_OWNED_MAX` (social-service) is a LITERAL `20` on both estates: the communities one account may hold as their creator - no secret, changed by a commit to its `env-manifest.tsv` row; a value that is not a positive integer stops social-service at boot ([social-service](../docs/wiki/services/social-service.md)). `LIVE_ENABLED` (the live routes of social-service and media-service) is a LITERAL `true` on both estates since the production flip of 2026-10-30 - nothing to set, and no secret; lives are closed at runtime by `platform_config.lives_mode` at `/admin/platform` ([lives](../docs/wiki/services/lives.md)). `CAMPUS_TREND_THRESHOLD` (social-service, + `DEV_` twin) is an OPTIONAL GitHub secret: unset means 10, production's value (the distinct accounts that make a post a campus trend); dev sets it lower so the bench's four accounts can stage a crossing; a value that is not a positive integer stops social-service at boot, and the effective value is logged as `[TREND_THRESHOLD]` ([engagement](../docs/wiki/engagement.md#r1---the-trend-threshold)). `LIVE_REPLAY_TOTAL_MAX_GB` (social-service, + `DEV_` twin) is an OPTIONAL GitHub secret: unset means 20 GB, the total the live replays may hold before the sweep ends the oldest one early and logs `[LIVE_REPLAY_CAP]`; a value that is not a positive number stops social-service at boot. Replays have no platform switch any more (always on since 2026-11-19, the switch removed 2026-12-24; [live-replays](../docs/wiki/live-replays.md)). `LYDIA_RECONCILE_ENABLED` (social-service's Lydia reconciliation sweep) is COMPUTED by `render-env.sh`: `true` on both estates (production since the amount format Lydia signs in a `request/state` answer was measured on real requests, 2026-12-17) - nothing to set; turned off by reverting `compute_lydia_reconcile_enabled` in a commit ([lydia-api](../docs/wiki/lydia-api.md#7-reconciliation---the-sweep-lydias-documentation-asks-for)). `MAIL_RELAY_ENABLED` (chat-gateway's blind mail relay) is COMPUTED by `render-env.sh`: `true` on dev since 2026-11-29 and on production since 1.9.1 (owner, 2026-12-05; the RENATER limits re-measure was dropped) - nothing to set, no GitHub variable; it is turned off by reverting `compute_mail_relay_enabled` in a commit, or `mail_mode` off at /admin/platform closes every client without a deploy ([mail-client](../docs/wiki/mail-client.md), D12). `QUEUED_PAYLOAD_SHARED_WRITES` (chat-delivery's key-group shared-payload writer) is COMPUTED by `render-env.sh`: dev on, production after the GAP-4 row passes with the writer on - nothing to set ([chat-delivery](../docs/wiki/services/chat-delivery-mls-key-group-frames.md#how-it-works-today)). `LYDIA_CASHIER_PRECHECK` (core-service) is a GitHub VARIABLE per environment (`var:` row): `1` reads a number's rights at Lydia before a new cashier add, anything else does not; unset until the getpermission probe has answered ([payments](../docs/wiki/frontend/modules/payments.md#the-cashiers-enrolment-lot-3)) |
| Deploy order | dev deploys BEFORE production, and a failed dev deploy stops production's. Setting `DEV_ENVIRONMENT_ENABLED` to anything but `true` is the escape hatch |
| Turning it on | (1) the ingress rule above, (2) the `DEV_*` secrets - see [section 3](#3-github-secrets), (3) set `DEV_ENVIRONMENT_ENABLED` to `true` in `Settings -> Secrets and variables -> Actions -> Variables` |
| Owed by a human, but NOT blocking | a dev Firebase project (push), a dev Android keystore and its backup location, and a Cloudflare Access service token for the test harness |

## Quick checklist

- [ ] Docker + compose installed
- [ ] Self-hosted runner registered and active
- [ ] Repository cloned at `/home/canari/canari`
- [ ] GitHub secrets created
- [ ] SSH to the offsite backup host working
- [ ] CD passed green (Canari + Authentik)
- [ ] Data restored from the offsite backup
- [ ] NOT the `garage_live_*` volumes: they are never backed up, and start empty (section 6)
- [ ] Backup cron installed
- [ ] Egress probe cron installed (`/home/canari/egress/samples.ndjson` growing by one line a minute)
- [ ] Reverse proxy / DNS / TLS in place
- [ ] `frontend-ssr` running and `INTERNAL_SECRET` set (otherwise link previews stay generic)
