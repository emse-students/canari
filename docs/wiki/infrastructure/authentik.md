# Authentik (MiConnect, the OIDC provider)

Purpose: Authentik is Canari's OpenID Connect identity provider, called MiConnect, and also serves the
ecosystem's other sites. This page is the index and holds the sign-in basics, the sign-in and sign-out rules
and the database. It is not the release procedure, the configuration or the per-application detail, which
have their own pages below.

## Where it lives

| What | Where |
| --- | --- |
| The stack (Docker Compose, project `miconnect`; test stack `miconnect-test`) | `infrastructure/authentik/compose.yml`, [README](../../../infrastructure/authentik/README.md) |
| Containers | `miconnect-server-1`, `miconnect-worker-1`, `miconnect-postgresql-1`, on the production host ([estate-migration](estate-migration.md)) |
| The version, deployed by the release | [authentik-release-deploy](authentik-release-deploy.md) |
| The configuration (flows, providers, brand), code applied by every stable | [authentik-blueprints](authentik-blueprints.md) |
| Providers, redirect URIs, the Reseau console, Jeu BDE | [authentik-applications](authentik-applications.md) |
| The Alumni source, the cotisant and per-app gates, the closed refresh grant | [authentik-alumni-and-gates](authentik-alumni-and-gates.md) |
| The terms of use stage | [authentik-terms-of-use](authentik-terms-of-use.md) |
| What each source sends, the sign-in routes | [identity-sources](identity-sources.md), [miconnect-sign-in-paths](miconnect-sign-in-paths.md) |

The old application VM does not run Authentik: a log or shell read there is the WRONG instance. The
rest of the stack (compose file, `.env` but for its release-managed lines) is deployed by hand: a change
reaches production only when someone copies the file onto the host and runs `docker compose up -d`.

## How it works today

Authentik is the OIDC **Provider**; Canari's [core-service](../services/core-service.md) is the **Relying Party**:

```
Browser -> Authentik /authorize (PKCE S256 + state)
  -> user authenticates (CAS, Alumni, password flows)
  -> redirect to /auth/callback?code=...&state=...
  -> browser POSTs code + PKCE verifier to core-service
  -> core-service exchanges code + verifier for tokens (server-side)
  -> core-service upserts the user (sub = userId)
  -> returns { access_token (JWT HS256, 15 min), refresh (HttpOnly cookie, 30 d) }
```

- The `sub` claim becomes the canonical `userId` across all Canari services (`findOrCreateFromOidc`).
- core-service forwards the `code_verifier` when the client sends one and still publishes `oidcPkce: true` in
  `GET /api/version` for apps older than 1.12.2 (no current client reads it)
  ([legacy-compatibility](../legacy-compatibility.md#the-sweep-of-2026-12-29-nothing-written-for-an-app-older-than-1124-stays-owner-2026-12-29)).
  A challenged code redeemed without its verifier, or with a wrong one, is `400 invalid_grant`; a verifier
  sent for an unchallenged code is too (`test-pkce.py`). core-service turns any refusal into a `401` with a
  typed `code` (`oidcTokenRefusal`): `OIDC_PKCE_REFUSED` (a 400; the verifier is mandatory since 2026-12-29, a callback without one is a 400 before MiConnect is asked),
  `OIDC_TOKEN_EXCHANGE_FAILED` (other status). A wrong verifier and a spent code both answer `invalid_grant`,
  so no finer code is true; the provider's body is logged, never returned.
- **Nginx `auth_request /internal/auth/verify`** protects every route: Nginx calls core-service
  (`:3012/api/auth/verify`, internal only), which validates the `Authorization: Bearer` JWT; on success Nginx
  injects `X-User-Id`, `X-Logged-In`, `X-Global-Admin`, and strips client-supplied copies on all public
  locations ([nginx](nginx.md)).
- **GitHub secrets**: `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET`, `AUTHENTIK_URL`/`AUTHENTIK_ISSUER`,
  `MICONNECT_PG_PASS`, `MICONNECT_AUTHENTIK_SECRET_KEY`, plus the release's `MICONNECT_BASE_URL` and
  `DEV_MICONNECT_BASE_URL` (list in [MIGRATION](../../../infrastructure/MIGRATION.md#3-github-secrets)).
- Users are managed in Authentik and synced to Canari's `users` table at each sign-in. The user count is a
  live population, never evidence: compare identities, not totals, and quote the instant with any total.

## Rules in force

- **Signing in without the CAS is guarded** (`test-password-guard.py`). Two flows take a password and are
  reachable by URL: `password-login` (the test campaign, the dev smoke sign-in, the store review account) and
  authentik's `default-authentication-flow`. A deny stage `miconnect-password-refused` sits BETWEEN the
  identification and the password on both (`policy_engine_mode: any`): `miconnect-password-reputation` (the
  address or username fell to `-5`: five wrong passwords lock the account out of the password flows for a
  day; a username's rows are summed across addresses) and `miconnect-password-superuser` (an admin signs in
  through the CAS `miconnect-auth`, never with a password alone). It is BEFORE the password stage because
  after it, it would answer only a right password and tell a guesser the password was right.
  `password-login` asks the second factor of an account that has one. `miconnect-enrollment` plans only when
  a source handed it an identity (`ak_is_sso_flow`); opened directly it answers access denied. A flow's
  policy binding is found by its `policybindingmodel` row, or the second apply fails on a duplicate.
- **Accounts are `external` except administrators** (`internal`), because authentik redirects only external
  and service accounts to the brand's default application (Canari, `meta_launch_url` the canari.emse.fr
  origin), and `miconnect-enrollment-write.user_type` is `external` so new sign-ups land on Canari too. An
  external account cannot open authentik's own user interface. Anything that grants admin goes through a
  superuser GROUP, since group membership is what keeps an account `internal`.
- **Signing out of Canari ends the MiConnect session.** Canari's chosen sign-out does OIDC RP-initiated
  logout (client half `leaveSignedOut`, [auth](../frontend/modules/auth.md)); otherwise the next "Se connecter"
  is answered silently by the account that just left. What authentik 2026.8 does (read in its source):
  - `/application/o/<slug>/end-session/` runs the PROVIDER's `invalidation_flow`, then redirects to
    `post_logout_redirect_uri` if accepted. `default-provider-invalidation-flow` is stageless (the MiConnect
    session SURVIVES), so the Canari providers run `miconnect-invalidation-signout`, binding authentik's
    `default-invalidation-logout` (`user_logout`).
  - `canari-passing-leave` binds the same logout, then a redirect to the school CAS's logout; no provider
    names it, only a passing computer's sign-out reaches it by URL
    ([visitor-sign-in](../visitor-sign-in.md)). `test-end-session.py` drives it.
  - **The brand names its logout flow `default-invalidation-flow`** (`70-brand.yaml`), because unset,
    `/flows/-/default/invalidation/` takes the first invalidation flow by slug the request may run, which
    would be `canari-passing-leave` and would sign everyone out of the CAS. Naming it is also the fallback of
    a provider with NO invalidation flow (`provider.invalidation_flow or brand.flow_invalidation`): it would run
    a full MiConnect sign-out. Every blueprint provider names its own, so none is affected.
  - **A `post_logout_redirect_uri` needs an `id_token_hint`** once the provider lists any `logout` URI, and must
    match one exactly (strict); the hint's expiry is not checked. Hence core-service returns MiConnect's
    id_token from `/api/auth/oidc/callback` and the client keeps it for that one use
    ([sessions](../sessions.md)). The `logout` URIs are `<origin>/login` per web origin and
    `fr.emse.canari://signed-out` on the three Canari providers (its own host, so the callback handler never
    reads it as a failed login); `oidcSignOutRegistration.test.ts` fails if a provider loses either or the
    flow loses its logout stage.
  - An unauthenticated end-session is a valid no-op. Without a `logout` URI authentik stops on its "logged
    out" page in the Custom Tab and the session is not ended, so the blueprints must be applied before a
    client that calls it ships.
  - **Ending MiConnect ends it for every application in that browser**; the school CAS keeps ITS OWN session,
    so the next sign-in may pass the CAS with no password as the same account. A passing-computer ending also
    calls the CAS logout; the Alumni (SAML) session is not ended.
- **One language, French, in the "tu" register**, as Sky and Le Cercle. Flow titles and prompt labels are rows
  in authentik's database, not locale strings, so the French locale never translates them: they are written in
  the blueprints. `miconnect-auth.denied_action` is `continue`, so opening the flow signed in does not stop on
  "the flow does not apply". "Go back" on access-denied is authentik's own untranslated UI string. The value
  `"Elève"` (missing accent) is only a VALUE `miconnect-enrollment-merge-status` writes into `school_status`
  for the legacy claim and must not change. A static prompt is rendered from its `initial_value`, so whoever
  binds one rewrites the text in "tu" first.
- **`AUTHENTIK_LOG_LEVEL` is `info`** (debug wrote user e-mail addresses into the log).
- **A CAS callback that returns with no `code` and no `state`** is the CAS's, not ours:
  [cas-callback-state](cas-callback-state.md). The CAS source sends no PKCE although the CAS advertises
  `S256`.
- **Every `authorize` against a provider with a hand-made object is verified by probe**
  ([applications](authentik-applications.md#diagnosing-a-provider)).

## Database and backup

The PostgreSQL database (volume `miconnect_database_18`) holds all configuration, users and client secrets.
It is backed up daily by `infrastructure/backup/backup.sh` as `authentik_db.sql.gz` ([backup](backup.md));
restore with `./infrastructure/backup/restore.sh --latest-from-mitv --yes` (destructive: it restores postgres, garage and media as well as `authentik_db`, overwriting the current data). A restore also loses any change made by hand since the backup that the blueprints have not
re-applied; the next stable re-applies them. PostgreSQL 18 since a logical-dump cut-over; the method is the
rehearsed major-crossing procedure of [databases](databases.md#crossing-a-major-version---the-rehearsed-procedure).

- **A major moves by a person's pull request carrying the operation, never by the bump alone**, because an
  18 image refuses a mount at `/var/lib/postgresql/data` and a 16 cluster, and the ceiling refuses majors
  ([cicd](../cicd.md#a-major-bump-of-a-data-store-is-refused-and-which-images-may-cross-a-major-is-an-allowlist-2742-2026-10-31)).
  The method: a logical dump of the stopped estate restored onto a NEW volume, so the old volume is the
  rollback and the new engine never opens a directory the old one wrote.
- **The cut-over checks, and refuses on**: identical row counts of every table, sequence values, extensions,
  collation, index and constraint counts before and after (the one accepted difference: PostgreSQL 17+
  catalogues NOT NULL constraints as `contype = 'n'`); `pg_restore --exit-on-error` (else a failed restore
  exits 0); 0 tables in the new database before the restore; health, discovery and JWKS of every application,
  flow executors, outpost and providers, no unknown error line; one real sign-in with PKCE to a Canari token.
- **Readiness is read over TCP** (`pg_isready -h 127.0.0.1`, three in a row): on a FRESH volume the entrypoint's
  temporary server answers over the unix socket, then rejects as it shuts down, which once made a cut-over
  roll itself back. The compose healthcheck probes the socket and is safe only because its first probe is 30 s
  after start ([durable-rules](../durable-rules-services-migrations-storage-infra.md)).
- A retired volume goes BY NAME after: no container references it, `PG_VERSION` matches the old major, a
  checksummed copy of the cut-over dump is confirmed kept off the host.

### Moving the PostgreSQL build (same major)

No release deploys this container: a hand step in a window the owner picks; sign-in is cut about 5 seconds.

1. Pull the new digest and run `postgres --version` from it: the major must be the one in the volume.
2. `pg_dump -Fc` to a private folder, read back with `pg_restore --list`.
3. Copy `compose.yml` aside, change the one `image:` line, `docker compose config -q`, then
   `docker compose up -d --no-deps --dry-run postgresql`: it must name `postgresql` alone.
4. The same without `--dry-run`. Ready means three `pg_isready -h 127.0.0.1` in a row; if not, put the copy back.
5. Check health, discovery and JWKS of the applications and ONE real sign-in to its token. The worker logs one
   `OperationalError` at the cut and none after.
6. The digest goes into `infrastructure/authentik/compose.yml` by pull request, with the image-scan allowlist
   entries only the old build needed.

## How to verify

`docker logs miconnect-server-1` (an ACCESS LOG: every `/application/o/authorize/` with its status,
`redirect_uri` and the client's `user_agent`); `bash infrastructure/authentik/test-blueprints.sh`; the
`drift` job; the probe in [applications](authentik-applications.md#diagnosing-a-provider).

## See also

[core-service](../services/core-service.md) · [architecture](../architecture.md) · [nginx](nginx.md) ·
[backup](backup.md) · [cas-callback-state](cas-callback-state.md) ·
[MIGRATION](../../../infrastructure/MIGRATION.md)
