# Core Service

NestJS microservice for authentication, user management, and Lydia payments. Runs on port **3012**.

## Domains

### Authentication (OIDC)

Handles the full OIDC login flow via Authentik:

- **Code exchange**: `POST /api/auth/oidc/callback` - exchanges Authentik authorization code for JWT access token + HttpOnly refresh cookie. Upserts the local user and opens a session row on first login.
- **Refresh rotation**: `POST /api/auth/refresh` - rotates the session's `jti`, issues a new access token, and revokes the session on a replayed token.
- **Logout**: `POST /api/auth/logout` - deletes the session row, then clears the refresh cookie.
- **Session management**: `GET /api/auth/sessions`, `DELETE /api/auth/sessions` (all but the current one), `DELETE /api/auth/sessions/:id`.
- **Account restore (Android)**: `POST /api/auth/restore/{registration,assertion}[/options]` - a WebAuthn restore key bound to the session that registered it; a verified restore moves that session to the new phone ([account-restore](../../docs/wiki/account-restore.md)).
- **Nginx verification**: `GET /api/auth/verify` - validates the JWT Bearer token for Nginx `auth_request`. Injects `X-User-Id`, `X-Logged-In`, `X-Global-Admin` headers on success.

**Token model**:

| Token | Location | TTL | Rotation |
|---|---|---|---|
| Access token | In-memory only (never localStorage) | 1 hour | - (stateless) |
| Refresh token | HttpOnly cookie, backed by an `auth_sessions` row | 30 days idle | Rotated on each use |
| WebSocket auth | Cookie `canari_ws_token` | 1 hour | - |

The access token is ES256, signed with the private key only this service holds; the refresh token is HS256 under `JWT_SECRET` ([access token keys](../../docs/wiki/access-token-keys.md)).

The refresh cookie carries `sid` (the session row) and `jti` (the only token that row accepts), so
a valid signature is no longer sufficient - the token must also name a live session and be the one
it expects. That is what lets `logout` actually revoke, lets a user sign one device out from
another, and turns a replayed refresh token into a destroyed session rather than a log line. The
access token deliberately stays stateless: making it a row would put a database round trip in front
of every service and the nginx `auth_request`, so revoking a session stops it renewing itself at
once while an access token already issued survives until it expires (≤ 1 h).

See [`docs/wiki/services/core-service.md`](../../docs/wiki/services/core-service.md) for the
rotation grace window, replay handling and the legacy-token adoption path.

### Users

User profiles, search, and directory:

- **Profile**: public profile with `displayName`, `promo`, `formation`, `bio`, avatar. `GET /api/users/:id` (use `me` for caller).
- **Edit profile**: `PATCH /api/users/me`.
- **Account deletion**: `DELETE /api/users/me` - deactivates the account at once and queues a guaranteed, retried erasure in every service ([account-erasure](../../docs/wiki/account-erasure.md)).
- **Avatar**: fetched from an external service, proxied through `GET /api/users/:id/avatar`.
- **Private notepad**: Markdown notes per user (`GET/PUT /api/users/me/notes`).
- **Search**: `GET /api/users/search?q=...` - autocomplete, accent- and case-insensitive, typo-tolerant via `pg_trgm` trigram similarity. Excludes accounts a block stands between, in either direction.
- **Blocking**: `GET/POST /api/users/me/blocks`, `DELETE /api/users/me/blocks/:blockedId`, and `GET /api/users/:otherUserId/block-status`. A block closes the 1-to-1, group-add and salon-invitation paths between two people and leaves everything already shared untouched; it is enforced at the mutations in chat-delivery and social-service, never by the search exclusion alone. Nothing about a block reaches a moderator. See [moderation-and-blocking](../../docs/wiki/moderation-and-blocking.md).
- **Directory**: `GET /api/users/directory` - paginated, filterable by promo, formation, association. Reuses the same fuzzy name search as the autocomplete endpoint.
- **Admin people** (global admin): `GET /api/users/admin/people` - one keyset page of accounts with their admin status, searched (`q`), filtered (`admins=true`) and keyed by `source` on the server; `GET /api/users/admin/people-summary` - the counts; `POST /api/users/admin/people/names` - names by id (at most 100); `GET /api/users/admin/people/:id/profile-changes` - which profile fields changed, never the values.
- **Admin toggle**: `PATCH /api/users/:id/admin` - set or clear the global admin flag (cannot self-revoke).

Both `unaccent` and `pg_trgm` PostgreSQL extensions are enabled on boot.

### Platform admin

Global platform configuration:

- **Get config**: `GET /api/users/admin/platform` - maintenance mode, minimum client version.
- **Update config**: `PATCH /api/users/admin/platform` - set maintenance message, toggle maintenance, bump minimum version.
- **Version endpoint**: `GET /api/version` - public, returns the latest app version and platform gates (used by clients for forced-update checks).

### Payments (Lydia)

Online payments run on Lydia ("Paiement Canari"); Stripe left on 2026-10-07 ([archive](../../docs/wiki/stripe-archive.md)).

- **Onboarding**: `POST /api/payments/onboarding` - collect and post the association's legal profile to Lydia.
- **Checkout**: `POST /api/payments/create-checkout-session` - create a payment request for a product or form submission.
- **Session verification**: `POST /api/payments/verify-session` - verify a completed checkout and mark the form submission as paid.
- **Cancel session**: `POST /api/payments/cancel-session` - cancel an unpaid checkout.
- **Callback**: `POST /api/payments/lydia-request-callback` - Lydia's signed confirmation.
- **Business webhook**: `POST /api/payments/lydia-business-webhook` - Lydia's UNSIGNED validation event; logged, writes nothing.

### Health

- `GET /` - basic health check (returns "Hello World!").

## Database

| Store | Purpose |
|---|---|
| PostgreSQL (`auth_db`) | Users, platform config, user notes |

Main tables:

| Table | Key columns |
|---|---|
| `users` | `id` (OIDC sub), `displayName`, `promo`, `formation`, `bio`, `admin`, `notesCiphertext`, `notesKey` |
| `auth_sessions` | `id` (= `sid`), `userId` (FK CASCADE), `tokenId` (= current `jti`), `previousTokenId`, `rotatedAt`, `createdAt`, `lastUsedAt`, `expiresAt`, `userAgent`, `lastIp` |
| `restore_credentials` | `id`, `userId` (FK CASCADE), `sessionId` (UNIQUE, FK `auth_sessions` CASCADE), `publicKey`, `counter`, `cloudBackup`, `createdAt` |
| `restore_challenges_spent` | `nonce`, `expiresAt` |
| `platform_config` | `maintenanceEnabled`, `maintenanceMessage`, `minClientVersion` |

Migrations are numbered `.sql` files in `src/migrations/`, replayed by the CD workflow against
`auth_db` and recorded in `schema_migrations`. TypeORM `synchronize` only runs outside production,
so a schema change needs the migration file to reach the server at all.

## Startup

```bash
cd apps/core-service
bun run start:dev
```

Requires a running PostgreSQL instance, Authentik OIDC provider, and Lydia (optional, for payments).

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `JWT_SECRET` | yes | HS256 secret of the refresh token and of the legacy access-token window |
| `ACCESS_TOKEN_SIGNING_KEY` | no (until the rollout step 2) | ES256 private key, PKCS#8 DER base64; unset, access tokens are still signed HS256 |
| `ACCESS_TOKEN_PUBLIC_KEY` | yes once the window is closed | its public half (SPKI DER base64), what every verifier holds |
| `ACCESS_TOKEN_LEGACY_HS256_UNTIL` | no | `open`, or unix seconds until which an HS256 access token is still verified |
| `AUTHENTIK_CLIENT_ID` | yes | OIDC client ID |
| `AUTHENTIK_CLIENT_SECRET` | yes | OIDC client secret |
| `AUTHENTIK_ISSUER` | yes | Authentik issuer URL |
| `FRONTEND_URL` | yes | OIDC redirect URI base |
| `INTERNAL_SECRET` | yes | Shared secret for service-to-service calls |
| `ANDROID_APP_LINK_SHA256` | no | APK signing-certificate fingerprint(s) for the restore key's origin; empty, the restore routes answer 503 |

## See also

- [Wiki: core-service](../../docs/wiki/services/core-service.md) - Full API table, auth model, name search algorithm
- [Wiki: Authentik (OIDC)](../../docs/wiki/infrastructure/authentik.md) - Identity provider setup
- [Wiki: Architecture](../../docs/wiki/architecture.md) - Service topology and Nginx routing
- [Wiki: Payments module](../../docs/wiki/frontend/modules/payments.md) - Frontend payment flow
