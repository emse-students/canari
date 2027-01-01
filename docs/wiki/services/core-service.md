# core-service

## Purpose

The authentication, account and platform-settings service (NestJS, port 3012, database `auth_db`). It
signs people in through the identity provider, issues and revokes sessions, answers nginx's
`auth_request`, holds user profiles, the platform configuration and Lydia payment accounts. It does not
hold chat, media or community data (other services), and never stores a photo.

Pages of this area: [users and the admin people list](core-service-users.md),
[avatars](core-service-avatars.md). Sessions in every app: [sessions](../sessions.md).

## Where it lives

| What | Where |
| --- | --- |
| Boot, global prefix, CORS | `apps/core-service/src/main.ts`, `app.module.ts`, `cors-origins.ts` |
| Sign-in, refresh, logout, verify, session and restore routes, handoff | `src/auth/auth.controller.ts`, `auth-sessions.service.ts`, `refresh-transport.ts`, `token-lifetimes.ts`, `restore/`, `handoff/` |
| Service-to-service session routes | `src/auth/internal-sessions.controller.ts` |
| Users, avatars | `src/users/` ([users](core-service-users.md), [avatars](core-service-avatars.md)) |
| Platform config, announcement, help-seen, app logs | `src/platform/`, `src/version/` |
| Payments (Lydia) | `src/payment/` |
| Erasure, internal and external routes | `src/account-erasure/`, `src/internal/`, `src/external/` |
| Guards | `src/common/guards/` (`nginx-auth.guard.ts`, `global-admin.guard.ts`, `internal-token.ts`, throttlers) |
| Migrations | `src/migrations/*.sql` (`src/baseline/baseline.sql` is the schema floor) |

## How it works today

### Tokens and sessions

- **Access token**: ES256 JWT signed with the private key only this service holds (`ACCESS_TOKEN_SIGNING_KEY`; HS256 until the rollout reaches it), verified by every service with the public key, [access tokens](../access-token-keys.md). 1 hour (`ACCESS_TOKEN_TTL_SECONDS`), stateless, held in memory only. It
  carries `sub`, `admin`, `type: 'access'`, `sid` (its session) and `rti` (the `jti` of the refresh token
  minted in the same response). The same number bounds the account erasure's final pass.
- **Refresh token**: HttpOnly cookie `canari_refresh` (`X-Canari-Refresh` header where the engine keeps
  no cookie, [sessions](../sessions.md#the-credential-a-client-carries-itself)), 30 days
  (`SESSION_TTL_SECONDS`), a row in `auth_sessions`, rotated on each use. Claims `sid` and `jti`: the
  token must name a live session AND be the one that session expects. `type: 'refresh'` marks it.
- **WebSocket auth** reads cookie `canari_ws_token` ([chat-gateway](chat-gateway.md), [call-service](call-service.md)).
- **`GET`/`HEAD /api/auth/verify`** (nginx `auth_request`) answers `200` always. Authenticated, it sets
  `X-User-Id`, `X-Logged-In: true`, `X-Global-Admin`, `X-Session-Id` and `X-Internal-Token` (a per-minute
  HMAC of `sub:epochMinute` under `INTERNAL_SHARED_SECRET`, which backend guards verify); anonymous
  (no token, bad signature, a non-access `type`, or a session that ended) it sets them empty or false.
  When maintenance is on and the caller is not an admin it answers `503` with `X-Maintenance-Mode`.
- **Rotation** is one conditional `UPDATE ... WHERE "tokenId" = :presented` (the database settles the
  race). A `jti` that is neither current nor the previous one is a replay: the session is destroyed. The
  previous `jti` (`previousTokenId`) is answered with the CURRENT token, unrotated, until
  `tokenReceivedAt` records that the current one was received (the first use of an access token whose
  `rti` names it, `isPreviousTokenAnswerable`), and always for 60 s after the rotation
  (`LEGACY_ROTATION_GRACE_SECONDS`); a client declares the receipt protocol with `?receipt=1`, and one
  rule judges every client. Detail: [sessions](../sessions.md).
- **A refresh token without `sid` or `jti` is refused** (`401`, cookie cleared), never adopted.
- **A device revoked by its owner** is refused `401 DEVICE_REVOKED_BY_OWNER` naming user and device.
- **A session row names its MLS device** (`deviceId`, written once per app start by
  `PUT /api/auth/sessions/current/device`); at most one live session per device
  ([sessions](../sessions.md#one-session-per-device-enforced-where-the-device-becomes-known)).
- **`auth_sessions` rows past `expiresAt` are refused before they are swept**; the sweep runs hourly
  (`SWEEP_INTERVAL_MS`) and also deletes `lastIp` and `userAgent`. `lastIp` is the LAST
  `X-Forwarded-For` entry, because nginx appends the connecting address and the head is the client's.
- **Session-management routes authenticate in the controller** (`requireAccessToken`: Bearer token and
  its session's liveness), not through `NginxAuthGuard`, because nginx serves `/api/auth` unauthenticated
  and blanks `X-User-Id` there. The refresh cookie is read only to flag the caller's own row.

### Routes

Auth (`@Controller('auth')`, global prefix `/api`):

| Method | Path | Auth | Meaning |
| --- | --- | --- | --- |
| POST | `/auth/oidc/callback` | none | Exchange the identity provider's code (PKCE) for tokens, upsert the local user |
| POST | `/auth/refresh` | refresh credential | Rotate; replay revokes the session |
| POST | `/auth/logout` | cookie | Delete the session row, clear the cookie |
| GET | `/auth/sessions` | Bearer (+ cookie) | The caller's live sessions, current one flagged, each naming its device |
| PUT | `/auth/sessions/current/device` | Bearer | Bind the session to an MLS device, ending any other session claiming it |
| DELETE | `/auth/sessions`, `/auth/sessions/:sessionId` | Bearer | Revoke all but the current one / one session of the caller |
| POST | `/auth/restore/registration/options`, `/restore/registration`, `/restore/assertion/options`, `/restore/assertion` | see [account-restore](../account-restore.md) | The WebAuthn restore key |
| POST | `/auth/handoff`, GET `/auth/handoff/jwks` | | Sign-in handoff to the school's sites ([sessions](../sessions.md)) |
| POST/GET | `/auth/adminer-session`, `/auth/adminer-verify` | | Database admin console access; closed unless `ADMINER_ENABLED` |
| GET/HEAD | `/auth/verify` | Bearer | nginx `auth_request` |

Others: `GET /api/version` (no auth; the deployed version, build, `minClientVersion`, maintenance and the
published switches below), `GET /health` (`{ status: 'ok' }`, no auth), `GET /` (hello), `@Controller('internal')`
and `internal/...` routes (header `x-internal-secret`: sessions of a revoked device, public profiles,
mail class, account-erasure journal, Lydia cashier revoke), `GET /external/profile/:sub` (`x-api-key`
against `EXTERNAL_API_KEY`), `GET /users/:sub/parrainage` (Sky). Users and avatars:
[core-service-users](core-service-users.md), [core-service-avatars](core-service-avatars.md).

### Platform configuration

One row, `platform_config` (`id = 1`, defaults written on first read), read and written through
`PlatformService`.

| Column | Values (default) | Read by |
| --- | --- | --- |
| `maintenance_enabled`, `maintenance_message` | bool (false), text | `/auth/verify` (non-admins get `503`), `/api/version` |
| `min_client_version` | `major.minor.patch` (`0.0.0`) | clients, via `/api/version` |
| `payment_provider` | `lydia` or `disabled` (`disabled`) | core payments, social-service via `GET /api/payments/provider` |
| `calls_mode` | `off`, `audio`, `audio_video` (`off`) | chat-delivery on every call request; `calls.mode` |
| `group_calls_mode` | `off`, `mesh` | **INERT since 2026-12-27** (always `mesh`): nothing reads or writes it, and the entity no longer maps it (`platform-config-group-calls-unmapped.spec.ts`); `/api/version` no longer publishes `calls.groupMode`; held migration `060_drop_platform_config_group_calls_mode.sql` drops the column, with its CHECK ([backlog](../backlog.d/drop-group-calls-mode-column.md)) |
| `call_relay` | `none`, `call-service`, `cloudflare` (`none`) | chat-delivery at a group call's `initiate`; `calls.relay` |
| `call_answer_unlock_mode` | `off`, `on` | **INERT since 2026-12-26** (always on): nothing reads or writes it; `callAnswerUnlock.mode` is the constant `on`; a held migration drops the column ([backlog](../backlog.d/drop-answer-unlock-checkpoint-skip-columns.md)) |
| `lives_mode` | `off`, `on` | social-service on every live route ([lives](lives.md)); `lives.mode` |
| `checkpoint_skip_mode` | `off`, `on` | **INERT since 2026-12-26** (always on, native mobile): nothing reads or writes it; `checkpointSkip.mode` is the constant `on`; same held drop |
| `mail_mode` | `off`, `on` | display switch of the Mail tab; `mail.mode` (not the web relay) |
| `push_mode` | `full`, `wake` (`wake`) | **INERT since 2026-12-25** (every push is a wake, no switch): nothing reads or writes it; `push.mode` is the constant `wake`; a held migration drops the column ([content-free-push](../protocols/content-free-push-2026-12.md#13-the-switch-is-gone-2026-12-25)) |
| `lydia_contract_anniversary`, `lydia_contract` | date, jsonb | `LydiaContractService` only, never published |
| `retention_*_days`, `media_max_mb` | ints (365, 3, 30, 90; 200, bounds 10-1000) | retention and media limits |

Admin routes (global admin, `@Controller('users/admin/platform')`): `GET`/`PATCH` the config, `GET
journal` (who changed what), `GET`/`PUT lydia-contract`, `GET retention-applied`, `POST
retention-applied/resend`, `POST release-withheld-products`, and the announcement routes below.

- **A write is ONE `UPDATE` of the columns the request names**, then the row re-read; the row is never
  deleted, so 0 rows updated is an estate error logged at error. A field sent with the value it holds
  writes nothing and is not journaled (`platform_config_changes`).
- **`minClientVersion` above the server's own deployed version is refused (`400`)**, and every raise,
  calls and lives switch move is logged at warn with the actor shortened to 8 characters.

### The admin announcement, shown once per account

Published from `/admin/platform` as a row, never a deploy: `PUT /api/users/admin/platform/announcement`
(retires whatever was live and inserts the new row in ONE transaction), `GET` (with `seenCount`), `DELETE`
(retires, keeping the row and its readership). Members: `GET /api/users/me/announcement?clientVersion=`
answers `{ announcement: {id, titleFr, titleEn, bodyFr, bodyEn} | null }`, and `POST
/api/users/me/announcement/:announcementId/seen` records the reading (idempotent).

- **One active row**, held by a partial unique index (`IDX_platform_announcements_one_active`,
  `WHERE active`), not by the writer. Publishing writes a NEW row: "seen" is keyed by announcement id.
- **`platform_announcement_seen(announcement_id, user_id)`** answers one question: has this account seen
  it. Once per ACCOUNT, because a reinstall wipes local state and an announcement that reappears is worse
  than none.
- **Both languages are columns and both are sent**; the client picks by its chosen locale.
- **The version range is a filter, never a gate**: outside `[min, max]` the answer is `null`, the same as
  "none published" and "already seen". With no bound the version is not read at all (`versionInRange`),
  so a client that sends no `clientVersion` still receives a range-free announcement.
- The answer is an envelope (`{ announcement: ... | null }`) because a bare `null` is an empty body that
  `res.json()` cannot parse. The route has more than two path segments so `users/:id` cannot shadow it.
- The modal is not dismissible except by its button and stands down while a platform gate is up.

Also in `src/platform/`: `help-seen` (`GET /users/me/help-seen`, `POST /users/me/help-seen/:helpId`, 30
per minute per account, `400 HELP_ID_UNKNOWN` outside `libs/contracts/help-ids.json`; table `help_seen`),
`app-log` and `client-anomaly` submissions (`/users/me/app-log`, `/users/me/client-anomaly`,
`/users/admin/app-logs`), `GET /payments/lydia-fee-schedule`.

### Payments (Lydia)

Only the Lydia pair `lydiaAccountId` / `lydiaOnboardingComplete` of `associations` is live; the former
Stripe columns are being dropped ([stripe-archive](../stripe-archive.md)). The client side and the flows:
[payments](../frontend/modules/payments.md), [lydia-api](../lydia-api.md).

| Method | Path | Auth | Meaning |
| --- | --- | --- | --- |
| GET | `/api/payments/provider` | none | `{ provider }`: `lydia` or `disabled` |
| POST | `/api/payments/onboarding` | JWT | Start or resume onboarding for an association with the active provider |
| POST | `/api/payments/disconnect-lydia-account/:associationId` | global admin | Local unlink only |
| POST | `/api/payments/create-checkout-session`, `cancel-request`, `request-state`, `refund` | internal secret | Called by social-service, never a browser. `request-state` with `expectedAmountCents` is VERIFIED (signature checked with the Business key) and carries `verification` |
| POST | `/api/payments/lydia-request-callback?outcome=confirm\|cancel\|expire` | Lydia signature | Authoritative confirmation of a `request/do` payment |
| POST | `/api/payments/lydia-business-webhook` | none (unsigned by Lydia) | Logs `BUSINESS_VALIDATED` / `BUSINESS_UNVALIDATED`; writes nothing |
| POST | `/api/payments/lydia-cashiers/...`, `lydia-enrolment-clear`, `lydia-responsable`, `complete-lydia-account` | JWT / global admin | Cashier roles and enrolment |

- **Onboarding writes to the column pair of the active provider**, read right after the call that created
  the account.
- **`GET /payments/provider` has no guard** because social-service calls it directly over the Docker
  network (never nginx), where no `X-User-Id` can exist, and the value is global config.
- **A Lydia callback is verified with the BUSINESS private token of the association its `vendor_token`
  names** (read from social-service's internal route), over every received field but `sig`. Every
  verification failure is the SAME `400 Invalid signature`; failing to read the key or to apply a verified
  callback is a `503` Lydia may retry. The route is public, so its multipart parser is bounded
  (`LYDIA_CALLBACK_BODY_LIMITS`) and nginx rate-limits it (zone `lydia_callback`, 5 r/s, burst 50).
- **A confirm, a cancel and an expiry only make social-service read the row's own request at Lydia**
  before anything moves, because the callback is a trigger, not a source of truth.
- **A provider refusal is an answer**: `postForm` throws a typed `400 { code: 'PAYMENT_PROVIDER_REFUSED',
  message }`, which social-service maps to the same `400`; a core 5xx or no answer is a `502`.
- **No path logs an axios error, config, headers or a provider token object wholesale**
  (`common/http-error-log.ts` renders `METHOD url-without-query -> status: message`; `api_token` and
  `api_token_id` are redacted) because an `AxiosError` carries `x-internal-secret` in its headers.
- core reads an association's payment account from social-service's internal route
  `GET /api/internal/associations/:id/payment-account` (`X-Internal-Secret`), never the user route.

## Database

| Table | Key columns |
| --- | --- |
| `users` | `id` (identity provider subject), `displayName`, `promo`, `formation`, `bio`, `admin`, `notesCiphertext`, `notesKey`, `notes` (legacy), `schoolMailDigest` |
| `auth_sessions` | `id` (= `sid`), `userId` (FK CASCADE), `tokenId` (= current `jti`), `previousTokenId`, `rotatedAt`, `tokenReceivedAt`, `createdAt`, `lastUsedAt`, `expiresAt`, `userAgent`, `lastIp`, `deviceId`, `visitor` |
| `device_revoked_sessions`, `session_push_endings` | sessions ended by a device revocation; the push-ending outbox |
| `restore_credentials`, `restore_challenges_spent` | [account-restore](../account-restore.md) |
| `platform_config`, `platform_config_changes` | the one config row and its journal |
| `platform_announcements`, `platform_announcement_seen` | announcement and readership (PK is the pair) |
| `help_seen` | `user_id`, `help_id`, `seen_at` (PK is the pair), erased with the account |
| `avatar_choices`, `profile_changes`, `account_erasure_jobs` | see [avatars](core-service-avatars.md), [users](core-service-users.md), [account-erasure](../account-erasure.md) |

## Rules in force

- **A refresh token is never accepted as an access token** (`isAccessTokenType` allowlist in
  `/auth/verify`, the `type` check in session routes) because both are signed with one key and a 30-day
  credential would get the reach of a 1-hour one.
- **A replayed refresh token destroys the session**, with the previous-token answer as the only grace,
  because letting the rotation proceed hands it to whoever presented the token.
- **The grace ends on a fact (the current token was received), never on a clock alone** because a lost
  rotation answer must not sign a client out hours later; the 60 s floor is never stricter than before.
- **The access token is not looked up by the other services**, but `/auth/verify` and the session routes
  read its session by `sid`, so revoking a session cuts its access through every `auth_request`
  location at once. The families that verify the token themselves (media-service, call-service, the
  gateway socket) do not read the session.
- **Rotation is settled by one conditional `UPDATE`** because a read-then-write in the service races.
- **`NginxAuthGuard` fails closed in every environment** (see [users](core-service-users.md)).
- **`GlobalAdminGuard` reads `x-global-admin`, which nginx injects from the JWT `admin` claim**, never
  from the client.
- **Service-to-service routes require `x-internal-secret`**, which the edge never forwards (a service
  proves it on the Docker network only).
- **A config write names its columns** because a save of the row read writes back another administrator's
  setting, a kill switch included.
- **The announcement range is a filter** so a client outside it learns nothing was withheld.
- **No payments log carries a secret** (see above).

## Environment variables

Read from `process.env` / `ConfigService`; the estate manifests render them. The ones that decide
behaviour:

| Variable | Meaning |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD` (required), `DB_DATABASE` (`auth_db`) | PostgreSQL |
| `JWT_SECRET` | HS256 secret of the refresh token (this service only reads it) and of the legacy access-token window; derived keys elsewhere |
| `ACCESS_TOKEN_SIGNING_KEY` / `ACCESS_TOKEN_PUBLIC_KEY` / `ACCESS_TOKEN_LEGACY_HS256_UNTIL` | the access token's ES256 pair and the rolling window's deadline ([access tokens](../access-token-keys.md)) |
| `INTERNAL_SHARED_SECRET` | Key of the per-minute `X-Internal-Token` HMAC; the guard refuses everything without it |
| `INTERNAL_SECRET` | Value of `x-internal-secret` between services |
| `AUTHENTIK_BASE_URL`, `AUTHENTIK_CLIENT_ID`, `AUTHENTIK_CLIENT_SECRET` | OIDC against the identity provider |
| `FRONTEND_URL`, `ALLOW_ORIGIN` | CORS origins (comma-separated; `*` segments dropped) and redirect base |
| `PORT` | listen port (3012) |
| `ALLOW_INSECURE_COOKIES` | `true` or `false`, required whenever `NODE_ENV` is not production; `true` with production refuses to boot; cookies are `Secure` unless `true` |
| `AVATAR_TOKEN_SECRET`, `MIGALLERY_API_URL`, `MIGALLERY_AVATAR_API_KEY` | [avatars](core-service-avatars.md) |
| `HANDOFF_SIGNING_KEY` | base64 PKCS#8 P-256 key signing the handoff tokens |
| `ANDROID_APP_LINK_SHA256` | APK certificate fingerprint(s) a restore key's origin is computed from; empty, every `/auth/restore` route answers 503 |
| `SERVICE_ACCOUNT_USER_ID` | ids of the review cohort |
| `SCHOOL_MAIL_DIGEST_KEY` | key of the school-mail digest |
| `LYDIA_*`, `EXTERNAL_API_KEY`, `SKY_API_KEY`, `MICONNECT_*`, `ADMINER_ENABLED`, `DEPLOY_BUILD` | provider, external callers, identity-provider tokens, admin console, deployed build |

`infrastructure/MIGRATION.md` and the env manifest own the secret values and rotation.

## How to verify

- `cd apps/core-service && bun run test` (jest). Integration specs need `CORE_IT_DATABASE_URL`: CI steps
  "User writes against PostgreSQL" and "Platform config writes against PostgreSQL" run them.
- `curl -i http://localhost:3012/health` and `/api/version`.
- Boot log: `Mapped {...}` lines show route order; `unaccent + pg_trgm extensions ready`.

## See also

- [core-service-users](core-service-users.md), [core-service-avatars](core-service-avatars.md)
- [sessions](../sessions.md), [account-restore](../account-restore.md), [account-erasure](../account-erasure.md), [payments](../frontend/modules/payments.md), [lydia-api](../lydia-api.md), [nginx](../infrastructure/nginx.md)

## Where the sections went

Migration files cite sections of this page by their old names and cannot be edited (the ledger checksums the whole file). Each moved:

| Old section | Now in |
| --- | --- |
| The avatar choice | [avatars](core-service-avatars.md) |
