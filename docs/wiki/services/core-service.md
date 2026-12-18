# core-service

**Stack**: NestJS  
**Port**: 3012  
**Source**: `apps/core-service/`

## Responsibilities

The core-service is the authentication and user management hub. It:

- Implements OIDC login via Authentik (code exchange, JWT issuance, refresh rotation).
- Validates JWT tokens for Nginx `auth_request` (`GET /api/auth/verify`).
- Manages user profiles, search, and directory.
- Handles online payments through Lydia ("Paiement Canari"): onboarding, checkout, callback. Stripe left on 2026-10-07 ([stripe-archive](../stripe-archive.md)).
- Exposes platform configuration (maintenance mode, minimum client version).

## Auth model

- **Access token**: JWT HS256, 1-hour TTL, stateless, stored in memory only (never localStorage). It
  carries `sid`, the session it was minted for - a label, not an authorisation: a push registration
  is bound to it ([sessions](../sessions.md#a-session-that-ends-takes-its-devices-push-registration-with-it-2026-10-22)).
- **Refresh token**: HttpOnly cookie, 30-day idle TTL, **backed by a row in `auth_sessions`** and
  rotated on each use.
- **WebSocket auth**: cookie `canari_ws_token` carrying the access token.
- **Nginx verification**: `GET /api/auth/verify` injects `X-User-Id`, `X-Logged-In`, `X-Global-Admin` and `X-Session-Id` on success.

### Sessions (`auth_sessions`)

One row per long-lived login - one browser, one phone, one desktop app. The row is what makes
revocation possible at all: before it existed the refresh token was a self-describing 7-day bearer
credential, `logout` only cleared the cookie (revoking nothing), a stolen cookie minted a fresh
7 days on every use in parallel with the real user, and the single lever available was rotating
`JWT_SECRET` - which signs every user out of all six services at once.

**The access token is never looked up by the services.** Making it a row would add a database round
trip to every service. So the row backs the **refresh** token, and `/api/auth/verify` - nginx's
`auth_request` - reads it by the token's `sid`, as do this service's own session routes
(`requireAccessToken`): an access token whose session has ended is answered anonymous there, so
revoking a session cuts its access through every `auth_request` location at once, not at the token's
expiry. The three families that verify the token themselves - media-service's check, call-service's
claim decoding and the gateway socket - do not read the session; the settings UI says so in as many
words. Exact coverage, the pre-deploy token without `sid`, and the internal route
chat-delivery calls to end a revoked device's sessions (`InternalSessionsController`) are in
[sessions](../sessions.md#an-access-token-is-only-as-alive-as-its-session-2026-10-25).

**The row also names the MLS device it belongs to** (`deviceId`, nullable), written once per app
start after the client unlocks MLS - the first moment it can say which device it is. It is the only
join between a login, which lives here, and a device, which lives in the delivery service; without it
the security settings could list both and never say which row on one was which row on the other.
Binding also enforces **at most one live session per device**: see
[sessions](../sessions.md#one-session-per-device-enforced-where-the-device-becomes-known) for why a
second claim is unreachable by construction, and why the login endpoint cannot be the place that
supersedes it.

The refresh JWT carries two new claims:

| Claim | Meaning |
|---|---|
| `sid` | The session row. Stable for the life of the login. |
| `jti` | The **only** refresh token that row currently accepts. Rotated on every refresh. |

Verifying the signature is therefore no longer enough to be let in - the token must also name a
live session **and** be the one that session expects.

#### Replay detection, and the grace that keeps it honest

A `jti` that is neither current nor freshly rotated has already been spent, which means the cookie
exists in two places. The session is **destroyed**, not merely refused: logging the event and
letting the rotation proceed hands the rotation to whoever presented the token, so the theft
succeeds and the alarm is decorative. Le Cercle shipped that weaker version and was corrected on
2026-08-18 - it now revokes the session too.

That rule cannot be applied naively. Two tabs of the same browser share one cookie, so a
double refresh is routine: exactly one wins, and the loser presents a token one generation old
through no fault of anyone, and a phone whose rotation answer was lost comes back hours later with
the token it sent. `previousTokenId` keeps the replaced token answerable - the server hands back the
**current** token without rotating again - until `tokenReceivedAt` records that the current one was
RECEIVED: the first use of an access token whose `rti` claim names it (migration 038, since
2026-12-02; a 60 s clock until then, and still for a refresh that does not declare `receipt=1` - an
old web bundle or native build). Only a token two rotations old, or the previous one after that
receipt, counts as theft ([sessions](../sessions.md#the-previous-token-is-answered-until-the-current-one-is-proven-received-2026-12-02)).

The rotation itself is a single conditional `UPDATE ... WHERE "tokenId" = :presented`, so the race
is settled by the database rather than by a read-then-write in the service.

#### Adopting pre-WP-SESS-2 tokens

A refresh token issued before this table existed carries no `sid`. Refusing it would sign every
logged-in user out on the deploy, so `POST /api/auth/refresh` opens a session for it instead. The
branch grants nothing new - the token is still signature-valid and unexpired, i.e. worth exactly
what it was worth the day before - and no legacy token can exist more than one refresh TTL (7 days)
after the release. **Safe to delete after 2026-08-12.**

#### A refresh token is not an access token

Both are signed with the same key, so a refresh token verifies anywhere an access token is checked.
Two explicit `type === 'refresh'` guards stop it being spent as one: in `/api/auth/verify` (which
would otherwise hand a 30-day credential the reach of a 1-hour one) and in the session-management
routes.

Those routes authenticate their caller from the Bearer token **in the controller**, not through
`NginxAuthGuard`: nginx serves `/api/auth` unauthenticated and deliberately blanks `X-User-Id`
there, so the guard would refuse every request. The refresh cookie rides along too (its path is
`/api/auth`) and is read for one purpose only - flagging which row is the caller's own.

## Routes

### Path parameters are declared (2026-11-14)

The mechanism is social-service's ([there](social-service.md#path-parameters-are-declared-and-one-global-guard-reads-the-declaration-2026-11-14), with the reasons): each
controller says what its path parameters are with `@RouteParams`, a global guard answers `400`
naming the parameter when a `uuid` is not one, before any other guard, and
`src/route-params.coverage.spec.ts` fails on a parameter no declaration names.

**What is a uuid here, and what is not.** A user id is NOT a uuid (`users.id` is the login), so
`id`, `userId`, `otherUserId`, `blockedId` and an external `sub` are `opaque`, like a device id and a
help id (checked against the help contract by its handler). Four names are uuids: a session
(`auth_sessions.id`), an announcement, a profile-correction request, and an association or a Lydia
cashier named in a payments path. **A name means one thing in the whole service**, which the
coverage spec holds: the session route's parameter is `sessionId`, not `id`, because `id` is a user
everywhere else.

**What changed for a caller.** A session id or an announcement id that is not a uuid is answered
`400` before the handler runs (`announcement.route-params.http.spec.ts` shows it over HTTP: the
service is not called, and the session guard has not run). A malformed profile-correction request
id was a `404` written by the service's own check; it is a `400` now, like the others. The payments
routes already refused a malformed association or cashier id with a `400` written by hand in each
handler; the declaration replaces those copies, and the message now names the parameter. The one
check left in a handler is on an id that arrives in a BODY, which the guard does not read; it uses
the guard's own `isUuidShaped`. As in social-service, the `400` comes before the session and admin
guards: a malformed path is refused whoever asks.

### Auth

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/auth/oidc/callback` | none | Exchange Authentik auth code for JWT + refresh cookie; upsert local user |
| POST | `/api/auth/refresh` | cookie | Rotate the session's `jti`, return a new access token; revokes the session on a replay; a session an owner's DEVICE REVOCATION ended is refused `401 DEVICE_REVOKED_BY_OWNER` ([sessions](../sessions.md#a-refresh-refused-because-the-device-was-revoked-says-so-2026-10-25)) |
| POST | `/api/auth/logout` | cookie | Delete the session row, then clear the cookie |
| GET | `/api/auth/sessions` | Bearer (+ cookie) | List the caller's live sessions, flagging the current one and naming each one's device |
| PUT | `/api/auth/sessions/current/device` | Bearer (+ cookie) | Bind the calling session to an MLS device, destroying any other session claiming it |
| DELETE | `/api/auth/sessions` | Bearer (+ cookie) | Revoke every session except the current one |
| DELETE | `/api/auth/sessions/:sessionId` | Bearer | Revoke one of the caller's sessions (scoped to the caller) |
| POST | `/api/auth/restore/registration/options` | Bearer + the CURRENT refresh credential, app `Origin`; 10/min per account | WebAuthn creation options for the calling session's restore key, and the id of the key it holds ([account-restore](../account-restore.md)) |
| POST | `/api/auth/restore/registration` | same | Verify and store THE restore key of the calling session |
| POST | `/api/auth/restore/assertion/options` | none | A stateless HMAC challenge for a restore |
| POST | `/api/auth/restore/assertion` | none | Verify a restore key, then consume it WITH the old session and its push ending (`session_push_endings`, cause `restored`) in one transaction, then mint the new phone's session (a transfer) |
| GET | `/api/auth/verify` | Bearer | Validate JWT for Nginx auth_request |
| HEAD | `/api/auth/verify` | Bearer | Same as GET (Nginx HEAD probe) |

### Users

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/users/search?q=...` | JWT | Search users by id/displayName for autocomplete |
| GET | `/api/users/directory` | JWT | Paginated directory with filters (promo, formation, association) |
| GET | `/api/users/batch?ids=a,b,c` | JWT | Public profiles for up to 100 ids in ONE query ([why](#one-request-for-a-list-the-client-already-holds)) |
| GET | `/api/users/:id/avatar` | avatar token (`?t=`) or internal secret ([sessions](../sessions.md#the-avatar-token)) | Proxy the user's MiGallery photo ([three outcomes](#the-avatar-proxy)) |
| POST | `/api/users` | global admin | Create user manually; an id that has a row, or whose erasure is running, is a `409` |
| GET | `/api/users/me/notepad-held` | JWT | `{ held: boolean }`, always `200`; the move reads it before `me/notes` so a device with no notepad never meets the `410` |
| GET | `/api/users/me/notes` | JWT | Get caller's notepad ciphertext (+ `legacyNotes` once, pre-encryption); `410 NOTEPAD_MOVED` when none is held |
| PUT | `/api/users/me/notes` | JWT | Store caller's notepad ciphertext over a notepad still held; clears the legacy plaintext; `410 NOTEPAD_MOVED` otherwise |
| GET | `/api/users/me/notes-key` | JWT | Caller's notepad key (32 bytes hex), generated on first use; `410 NOTEPAD_MOVED` when no notepad is held |
| POST | `/api/users/me/notes/moved` | JWT | Delete the notepad of `{ digest }` once moved into "Mes notes" (`410 NOTEPAD_MOVED` none held, `409 NOTEPAD_CHANGED` another one held) |
| GET | `/api/users/:id` | JWT | Get public profile (`me` resolves to caller) |
| PATCH | `/api/users/me` | JWT | Update caller's profile |
| DELETE | `/api/users/me` | JWT | Deactivate at once and queue a guaranteed erasure in every service ([account-erasure](../account-erasure.md)) |
| GET | `/api/users/admin/people` | global admin | One keyset page of users with admin status, see [the people list](#the-admin-people-list-s5-2026-12-08) |
| GET | `/api/users/admin/people-summary` | global admin | `{ total, admins }` |
| POST | `/api/users/admin/people/names` | global admin | Names for at most 100 ids |
| GET | `/api/users/admin/people/:id/profile-changes` | global admin | Profile edit history (fields only) |
| PATCH | `/api/users/:id/admin` | global admin | Set/clear admin flag (`{ admin: boolean }`, else `400`); never one's own (`ADMIN_SELF_DEMOTE`/`ADMIN_SELF_CHANGE`, `403`); a removal ends every session of the person |

#### One request for a list the client already holds

`GET /api/users/batch?ids=<a>,<b>,<c>` answers the public profile of each id, and it exists because
the client knew all of them at once and still asked one at a time. Measured on production
2026-09-15, from the web client's own console on an ordinary reload: **20 `GET /api/users/:id` for
20 distinct ids**, 140-253 ms each (median 235). Every one of those ids was already readable, singly,
by the same caller under the same guard - the route adds no reach, only a plural.

Three properties carry it, and each is asserted in `users.batch.spec.ts`:

- **It is declared before `@Get(':id')`.** Nest matches in declaration order, so the other order
  routes `batch` as `id = "batch"` and answers 404 - a routing mistake wearing the face of a missing
  user.
- **An unknown id is NAMED in `deleted`, never an error and never a name** (decided 2026-10-18,
  WP-MENTION-DELETED). One deleted account may not refuse the nineteen live ones beside it, and the
  answer is `{ users, deleted: string[] }`: a typed "no such account" carrying no name, because the
  name is kept nowhere once the account is erased (an id that never existed answers the same). The
  store rejects it with `DeletedAccountError` (a `UserProfileFetchError(404)`, so `isAbsentUserError`
  and the display-name cache needed no change) and the resolver renders the Paraglide
  `user_deleted_label`. An answer with NO `deleted` field is an older server's (rolling deploy,
  rollback, a store build live before production): absence is the plain 404 it always was, cached
  and quiet - a dated shim in [legacy-compatibility](../legacy-compatibility.md#no-date-yet---the-profile-batch-answered-without-deleted-by-a-server-older-than-2026-10-18).
  **ONLY A WELL-FORMED ID CAN BE DELETED** (2026-11-14): the answer is `{ users, deleted, malformed }`.
  An id that breaks the one mint rule (`user-id.ts`: visible ASCII, no colon - a name, a sentence) is a
  DEFECT of the asker, never an account: it is not queried, it is named in `malformed`, logged at warn
  (count and lengths, never the strings), and the store rejects it with `MalformedUserIdError`
  (`UserProfileFetchError(400)`: not absent, not cached as an answer, the resolver's ordinary failure
  warn). It used to be listed in `deleted` and rendered "Compte supprimé" for the whole session. A
  server older than this has no `malformed` field and a client treats the missing field as an empty
  list - harmless, since such a server never named one.
  Only an id in NEITHER list from a server that SENDS `deleted` is a contract breach: it rejects
  502, is logged, never cached, never rendered as deleted. `GET /api/users/:id` still answers 404.

  **A KNOWN COST, ACCEPTED (2026-10-18): an id that never existed reads "Compte supprimé" for the
  session** - an id from the other estate, or a malformed one in a mention. The server keeps no
  tombstone, so "erased" and "never existed" are the same absence, and telling them apart would
  mean keeping a trace of every erased account, which the erasure exists to avoid. **Letter case
  cannot put one id in both lists**: `users.id` is `varchar(255)` under the deterministic default
  collation, so `IN (...)` matches byte-exact (checked on `postgres:18-alpine`: `IN ('ABC','abc')`
  returns only `abc`), the controller computes `deleted` from the ids it got back, and every
  requested string lands in exactly one list. What case CAN do is the client's `normalizeUserId`
  lowercasing before it asks: a stored id carrying an upper-case letter would read deleted. The
  identity provider's subjects are lower-case hex, so none exists today.
- **A list longer than `MAX_PROFILE_BATCH` (100) is REFUSED, not truncated.** A silently shortened
  answer is indistinguishable from a page of deleted accounts. 100 is above every shape that exists
  (production 2026-09-15: 421 accounts, largest association roster 27, largest DM group 2), so the
  refusal is unreachable today and the client chunks to the same number to keep it that way.

**The client side is a coalescing WINDOW, not a timer** (`enqueueProfileFetch` in
`frontend/src/lib/stores/user.ts`): everything asked for in one turn of the event loop leaves in one
request, and the next turn is the next request. Nothing waits on a duration anybody could get wrong,
and no call site changed - `fetchUserProfile` keeps its 30 s cache and its signature. What it is
worth is bounded by how the callers actually mount: the same trace shows the 19 conversation tiles
arriving in six bursts roughly 450 ms apart, each tile appearing as its own history replay finishes,
so today this is 19 requests becoming 6. It becomes 1 when the tiles mount together, and needs no
revisiting when they do.

#### Which faces exist, asked once per list (2026-10-14)

**Measured on the Mi 9T, 2026-10-13**: a salon open requested every member's avatar and collected 25
`404`s (37 in the walk), one `Failed to load resource` line each - the client learned "no photo" by being
refused ([community-open-slowness](../frontend/community-open-slowness-mi9t-2026-10-13.md#finding-6---noise-met-on-the-way)).

- **MiGallery** answers `GET /api/users/avatar-presence?ids=` with `{ withPhoto }`: the ids whose row has
  a `photos_id`, i.e. those its avatar route does not 404 (MiGallery `docs/wiki/api-reference.md`).
- **Core** proxies it as `GET /api/users/avatar-presence?ids=` (`NginxAuthGuard`, 100 ids like `batch`,
  each id held to `AVATAR_SUBJECT_ID`, the avatar route's own shape). No key on the estate answers an
  empty list (nobody has a photo here, what every avatar would have said); a gallery that cannot say -
  unreachable, key refused, or a build without the route - answers `withPhoto: null`, logged at warn.
- **The client** (`utils/avatarPresence.ts`) asks once per turn of the event loop for every face it has
  not seen, remembers the answer for the reader's session, and `userAvatarCache.ts` requests only a face
  that is not `false`. `null` is never remembered and requests the avatar as before.
- **The cost**: a face never seen this session waits one round trip before its own request (initials
  are drawn meanwhile). A photo added in MiGallery shows on the next app load, the cost the absence set
  already accepts.
- **Not on `users/batch`, deliberately**: names would wait on MiGallery's health (4 s budget per batch
  during an outage). A separate list question costs the same one request and couples nothing.

**The version in the address (2026-12-17).** The presence answer also carries `versions: { id: v }` - MiGallery
states, per face, 16 hex of a SHA-256 over the CROP key its avatar ETag is keyed on (asset, face index and stored
box: a re-detected face is a new image; hashed, so the asset id never leaves it). Core forwards it beside `withPhoto` (dropping any version that is not 16 hex or whose id
has no photo; a member who chose "no photo" loses it with the photo), and the client puts it in the address
as `?v=`. Core serves a versioned address `private, max-age=31536000, immutable` (in practice **no revalidation within a day**: the daily token is part
of the address) ONLY after proving the body
IS that version (the body's own ETag hashed the same way); on a mismatch it drops its held copy (an hour
old at most), asks MiGallery once more, and if the body still differs answers `public, no-cache` like an
unversioned address and says so at warn (`[AVATAR_VERSION]`). Only a well-formed `v` (16 hex) counts: any
other `?v=` is an unversioned request and never drops the copy. NEVER AN OLD PHOTO FOR EVER: the client forgets a face's version with its bytes (idle
past `AVATAR_WARM_MS`), so the next mount asks presence again - one batched request replacing one 304 per
face - and a changed photo is a new address; a removed one is absent from presence and never requested.
No request is added: the version rides on the request that already existed. Without a version (older
MiGallery or core, or a dev account) everything is as before.
**The avatar token stays in the address**: an `<img>` or a cross-origin native `fetch` cannot carry a
header, and a cookie would be ambient (sent by any page) where the token proves THIS session; so the
browser cache is per UTC day, and a version spares the revalidation within that day. **Deploy order is
free**: an old client ignores `versions`, a new client with an old core or gallery gets none and
revalidates. Pinned by `avatar-version.spec.ts` (core), `avatarVersioning.test.ts`, `avatarUrl.test.ts`
(client) and `tests/avatar-presence.test.ts` (MiGallery, same hash vector).

Pinned by `avatar-presence.spec.ts` (core), `avatarPresence.test.ts` and `userAvatarCache.test.ts`
(client), `tests/avatar-presence.test.ts` (MiGallery).

#### The avatar proxy

`avatar.service.ts` fetches `gallery.mitv.fr/api/users/<id>/avatar` with `x-api-key` and answers one
of **three** outcomes. The distinction exists for one reason: **only an ANSWER may be cached.**

**Who may ask is decided first** (`users/avatar-access.ts`, [sessions](../sessions.md#the-avatar-token)):
a viewer whose `?t=` avatar token verifies against a live session, or a service proving
`x-internal-secret`. A wrong credential is a bodyless `403` (`no-store`) before any answer about the
id, so a refusal never says whether there is a photo. Every `[AVATAR]` line carries
`access=internal|signed|unsigned|refused` (and the refusal's `reason`: `malformed`,
`bad-signature`, `stale`, `session-ended`, `unconfigured`, `bad-internal-secret`); a request with no
token at all adds `via=<nginx|direct> origin=<native|web|none>` for the rollout. The edge never
forwards `x-internal-secret` ([nginx](../infrastructure/nginx.md)): a service proves it on the
Docker network only.

| outcome | when | response | cached |
| --- | --- | --- | --- |
| `image` | upstream 200 | the bytes, upstream `Content-Type` **and upstream `ETag`** | 1 h in process (then REVALIDATED, not re-fetched); `Cache-Control: public, no-cache` + ETag, `304` on a matching `If-None-Match` (2026-10-08) |
| `absent` | upstream **404** - this user has no photo | `404`, no body | 10 min in process, 10 min in the browser (the web client itself remembers it for the session) |
| `unavailable` | timeout, transport failure, upstream 5xx/429, our key refused, or no key configured | `502`, no body, `Cache-Control: no-store` | never, at any layer |

- **ONE KEY PER PURPOSE.** This fetch reads `MIGALLERY_AVATAR_API_KEY` (reach `avatars`); chat-delivery reads
  `MIGALLERY_PREVIEW_API_KEY` (reach `preview`, [chat-delivery](chat-delivery.md)). Until 2026-12-06 both read
  the shared `MIGALLERY_API_KEY`, and narrowing it to `preview` without checking the avatar use answered 595
  avatar fetches `403` (the `unavailable` row above, a `502` to clients) for 18 minutes until it was reverted.
  A `403` is never cached, so recovery was immediate. **Transition:** while `MIGALLERY_AVATAR_API_KEY` is unset
  the service uses the legacy shared key and says so at WARN once at boot; never narrow a key before the
  service holding it reads its own variable ([legacy-compatibility](../legacy-compatibility.md#the-shared-migallery-key-2026-12-06),
  order of operations in `infrastructure/MIGRATION.md`; [backlog](../backlog.d/avatars-and-media-credentials.md#p2---canari-uses-one-migallery-key-per-purpose)).
- **The budget is 4 000 ms**, the number Le Cercle justified for the same endpoint. The four proxies
  of this one URL state the same budget rather than each inventing one.
- **An absence is the common case, not the edge one** (the campaign's two accounts measure 40/40
  upstream 404s), and it used to be re-asked on every render of every face, for ever. That is the
  amplification that turns one transient network fault into a burst of 502s instead of one line -
  measured on the portal as 479 recorded 502s from a single outbound failure.
- **`unavailable` is never disguised as a 404.** A 404 says "this user has no photo", which we do not
  know; and being cached, the lie would outlive the outage. This is the link-preview defect
  ([backlog](../backlog.md)) in another service, and it is refused here by construction.
- **An upstream 401/403 never reaches the browser as a 401.** This service's credentials are not the
  user's, and a 401 crossing that boundary is how an unrelated upstream fault becomes a logout. It is
  the one cause logged at `error` - a human must rotate a key - while a transient blip is a `warn`.
- **No response carries a body except the image.** A JSON error body on a request an `<img>` made is
  what produced three console lines per benign miss: `404`, then `ERR_BLOCKED_BY_ORB` (Chrome
  refusing a JSON body to an image destination), then `ERR_ABORTED`.

The client half is `frontend/src/lib/utils/userAvatarCache.ts`. **It is keyed by USER ID, never by
URL** (2026-11-02): the URL is built at the request by the one helper `avatarUrl(userId)` and carries
the viewer's avatar token, which rotates daily and at every sign-in, so a URL key would split one face
- and one known absence - across tokens. It answers a KIND rather than a nullable URL: `blob` (bytes held locally), `direct` (nothing cached, let the element fetch it), or
`none` (the server answered and there is nothing to draw). `none` is what stops the second request -
the element used to be handed back the same URL and ask the server again for the answer just given.
`direct` is what keeps the native clients working, where the API is a different origin and `fetch`
can be refused while an `<img>` is not.

**The edge caches it since 2026-09-16, and batching the avatars is REFUTED.** Cloudflare decides
default caching by file extension, so this extensionless path answered `DYNAMIC` - twenty-four round
trips to Saint-Etienne per cold load, 846-946 ms each - until a Cache Rule covered it; a real avatar
now answers `HIT` with an `Age` (re-read 2026-09-22), an absent one `404` + `max-age=600`. Measured
over one reused connection: 17-37 ms each, multiplexed over HTTP/3 in a browser. **Batching would now
be a REGRESSION**: twenty images in one JSON answer means base64 and one cache entry keyed on twenty
ids that almost no two renders share, where twenty stable URLs are twenty entries every render hits.
"Twenty requests" was a proxy for "twenty round trips", and the rule cut the thing it stood for.

#### The avatar choice (owner, 2026-12-06)

**A member's photo is chosen at MiGallery, with MiGallery's own picker; Canari adds one word, "Aucune photo".**
Until then a member whose only match was unflattering seemed unable to change it. They could: MiGallery
already has a picker (its lot A6: `PUT /api/users/me/profile-photo`, the member's own face-matched photos,
a crop around their face), and its avatar route serves the choice, which Canari proxies unchanged. What
nobody could do was show no photo, and nobody was told the picker existed.

**Why Canari does not list the photos itself (owner, 2026-12-06, after review).** A first design had
Canari's server key list a member's face-matched photos through new MiGallery routes. With that key the
id could be changed, so Canari would have held a capability to list ANY member's face-matched photos: new
biometric reach in a service that has none. **Only the member can list their own matches**, in MiGallery,
under their own session. Charter principle 1 ([principes](../../principes.md): what is yours stays yours)
decides it; no Canari route names a photo, a crop or another member, and a spec fails if one appears.

| Question | Decision |
| --- | --- |
| Where the photo is chosen and cropped | MiGallery's own picker ("Mes photos"), opened by "Choisir sur MiGallery" (`openProfilePhotoPage`: a browser tab on the web, the system browser in the apps, signed in through the handoff). The pixels always come from MiGallery, already moderated: nothing a member uploads reaches Canari, nothing new to moderate. |
| What Canari stores | `avatar_choices` (migration 044): a row means "none". The account id and a date; no photo id, no crop, no image. Erased with the account (`erasure-policy.ts`). |
| "Aucune photo" | A row: initials, and **the gallery is not even asked**, so MiGallery's automatic pick never returns for that member. The proxy reads it before any cache; the presence list drops the id. "Reprendre la photo de MiGallery" deletes the row. A choice that cannot be read answers `502` (retried), never the gallery's photo overriding it. |
| Members who chose nothing | No row: **MiGallery's own choice or automatic pick is served exactly as before** (reversible decision: nobody's photo changes overnight). |
| No face matching for that person | MiGallery has no candidates for them and the initials remain. The nudge below says how to get a photo (enable recognition in MiGallery's settings), not a dead end. |
| After picking at MiGallery | Canari's proxy keeps an image 1 h (then revalidates by ETag) and an absence 10 min, and the edge/browser an absence 10 min. **"Choisir sur MiGallery" arms a one-shot listener (`watchReturnFromGallery`): when the member comes back (the page visible again, or the window refocused - an event, not a timer) the client calls `POST /users/me/avatar-refresh`, which drops the member's entry in this process's cache, forgets its own copy, replaces the BROWSER's cached answer for the own avatar URL (`fetch` with `cache: 'reload'`, so a cached 404 cannot hide the photo for ten minutes) and redraws the own header.** Delay for OTHER viewers: up to 1 h for a photo they already hold in a replica's cache before it revalidates, and up to 10 min where an absence was cached. |
| Cost of the choice read | Every avatar request reads `avatar_choices` by primary key before the cache: one indexed lookup of a table that holds only the members who chose none, cheap beside the gallery request it can spare. It is NOT memoised by time (a clock would decide whether a member's "none" holds); the edge revalidates avatars anyway, so core sees few. A presence list whose choices cannot be read is answered `null` (unanswered), never a list that says "has a photo" for a member who chose none. |
| `avatar-refresh` has no throttle | It only drops the CALLER's own cache entry (nothing of anyone else), and the refetch it provokes is one gallery request bounded by `UpstreamHealth` (a known-down gallery is probed, not asked per call); a client calls it once per return event. A loop of calls costs the caller their own cache hits, nothing more. |
| The nudge | The existing profile-photo prompt (`prompt-profile-photo`, then one reminder 30 days later, [guided-help](../frontend/guided-help.md)) is the nudge: shown to an account whose avatar is initials, **never once it was shown (its dismissal is the account's server-side `help_seen`), never once a photo exists, and never to a member who chose "Aucune photo"** (`ownProfilePhoto.settled`). One card on the engine's ordering and cap, no badge count, no streak, no third showing. Charter principle 3 ([principes](../../principes.md): your attention is not for sale). Its action is "Choisir sur MiGallery" and its body tells a member with no recognised photo to turn recognition on in MiGallery's settings. |

Routes (`avatar-choice.controller.ts`, behind the nginx guard, all `me/...`): `GET`, `PUT` and `DELETE
/users/me/avatar-choice` and `POST /users/me/avatar-refresh`. The screen is `AvatarChoiceModal.svelte`,
opened by the camera on the own profile.

Privacy: the register ([C1](../compliance/register-of-processing.md#2-canari)) states the one stored fact,
and the privacy policy the choice. Canari reads no new data from MiGallery.

##### One lifetime, and the server states it (2026-08-17)

**The `max-age` above is honoured by the browser's HTTP cache and by nothing else.** The client used
to copy every avatar into a Cache Storage bucket (`canari-user-avatars-v1`) keyed by
`/api/users/<id>/avatar`, and **Cache Storage ignores `Cache-Control` entirely** - it is a plain
key/value store, and `cache.match()` performs no freshness check. So the 24 h the server sends
governed a cache that was never consulted again, and the first photo a device ever drew for a face
was the photo it kept for ever; the only eviction was the Settings "clear media cache" button. One
person therefore had one face per device, indefinitely - reported, and not reproducible by whoever
had only ever drawn them once.

- **A KEY NAMING A CONTENT MAY BE CACHED FOR EVER; A KEY NAMING AN IDENTITY MAY NOT.** This URL
  names a person and the photo behind it is MiGallery's to change. The same test tells the two other
  buckets apart: `mediaBlobCache` (an encrypted media id) and `associationLogoCache`
  (`/api/media/public/<mediaId>?v=<updatedAt>`, a NEW id on every upload) are content-addressed and
  were right to keep theirs.
- The module now holds a blob only for the mounts currently displaying that face, so a directory
  listing the same person twenty times costs **one** request and one decode. Requests in flight are
  coalesced, which the HTTP cache cannot do for itself.
- **The retired bucket is deleted at start-up** (`purgeRetiredAvatarCache`, called from the root
  layout). It is idempotent by construction: the absence of the bucket IS the durable state, so no
  flag records that it ran.
- **The native notification paths were never affected** and needed no change: Android
  (`CanariFirebaseMessagingService.kt`, `AVATAR_CACHE_MAX_AGE_MS`) and iOS
  (`NotificationService.swift`, `fetchAvatar`) both cache the face on disk with an explicit 24 h
  age check, matching this endpoint's `max-age`.
- Guarded by `userAvatarCache.test.ts`: reintroducing any store without an expiry makes "asks the
  server again once the window has passed" fail.

##### The warm window: a remount costs nothing for three minutes (2026-10-16)

**Reported: a face drew its initials, then the photo, on every remount in a chat or a list.** The
pool revoked a blob with its last holder, so each remount paid the presence wait and a conditional
request (`no-cache` + ETag, a `304` is still a round trip). The pool now keeps a released blob for
`AVATAR_WARM_MS` (3 min, in memory only) under a 300-entry cap (idlest first), and a remount inside
the window resolves from the pool on the first frame: no presence call, no request, no initials.
Revoke-on-eviction is unchanged (`BlobUrlPool`), and `dropIdle()` empties the idle ones when the
signed-in reader changes. Pinned by the "warm window" block of `userAvatarCache.test.ts` (one fetch
and one presence call across a remount inside the window; two after it).

- **Staleness is bounded by that window, not abolished**: a changed photo shows once its blob has
  been idle 3 min, or on the next app load. A face some mount holds continuously is not revalidated
  (true before too). Not a persistent store and not a longer `max-age`: both are the defect above.
- **There is no in-session invalidation to hook**: the photo is changed in MiGallery, outside
  Canari, and nothing here is told. The reader-change hook is the only event this client sees.
- **STEP 2, NOT DONE, and what it needs**: a versioned URL (`/avatar?v=<version>`, served
  `public, max-age=31536000, immutable`) would remove both the window and the round trip. It needs a
  per-user photo version in the `avatar-presence` answer, which carries ids only (`withPhoto`);
  MiGallery's asset-keyed ETag is the natural source, as `avatar-presence` would have to ask it for
  every id. A clock-based TTL on the server is not an acceptable substitute.

##### The version comes from MiGallery, and until 2026-09-16 we threw it away

**There was no invalidation of an avatar at any layer, and the upstream had already solved it.**
MiGallery's `api/users/[username]/avatar` keys its ETag on the **asset id** - the thing that changes
when a user changes their photo - and answers `no-cache` unbusted. `AvatarService` read
`content-type` off the response and discarded the rest, never sent `If-None-Match`, and the
controller replaced that `no-cache` with `public, max-age=86400`. Four layers, four independent
timers, ~25 h of staleness, and not one of them able to ask whether the photo had changed.

**THE ETAG A CLIENT SAW WAS EXPRESS'S OWN, AND THAT HALF WAS NEVER THE DEFECT.** It is computed over
the bytes going out, so it discriminates a changed photo exactly as well as the upstream token does.
What made the ETag irrelevant downstream was `max-age=86400`: a validator nobody is allowed to ask
about for a day settles nothing. Recording this because the first draft of this page claimed
otherwise - a synthesised validator is a provenance problem, not a correctness one.

What shipped, and what deliberately did not:

- **The cache has three states, not two.** An expired entry is `stale` rather than `miss` **when and
  only when it carries a version**: an entry with no validator can do nothing but be re-downloaded,
  so keeping it would pin a payload for a key nobody may ask for again, and `maxEntries` bounds the
  rest. An absence is never stale - there is no version of a photo that does not exist.
- **A lapsed hour now costs a conditional request, not a download.** `If-None-Match` carries the
  upstream token whole - weak marker and quotes included, because re-deriving or re-quoting an
  opaque validator is how it stops matching what issued it.
- **`validateStatus` accepts 304 only while a conditional request is in flight.** axios rejects 304
  by default, which would classify "unchanged" as an outage; accepting it unconditionally would let
  an unsolicited one store an empty body. The predicate closes over whether we asked.
- **Forwarding the ETag downstream is one line and changes no behaviour**, because `res.send`
  generates a weak ETag only when none is set and 304s only against the one that IS
  (`express/lib/response.js` 169 and 199 on 5.2.1). It is done for provenance - a proxy synthesising
  a validator for content it did not author claims something it cannot support, and MiGallery's
  token stays meaningful if these bytes are ever re-encoded in transit. **It is not the fix for
  staleness and must not be filed as one.**
- **The 24 h was NOT shortened on 2026-09-16, and that was the point**: the saving was upstream, and
  a smaller `max-age` chosen as a compromise would be the same defect at a different rate. The
  response shape followed on 2026-10-08, below.

##### `no-cache` + the upstream ETag, and the busted URL it did not need (2026-10-08)

**The decision, taken because it needs nothing from MiGallery**: the controller answers
`Cache-Control: public, no-cache` with MiGallery's asset-keyed ETag, and a matching `If-None-Match`
(weak comparison, lists and `*` included - `etagMatches`) is a bodyless `304` that repeats the
validator and the `Cache-Control`. `no-cache` means "store it, ask before every reuse", so a changed
photo shows on the next render at the browser and at the edge, not up to 24 h later. The 304 is
decided in the controller rather than left to Express so it is explicit; a response with no upstream
ETag keeps Express's own weak one. Pinned by `users.avatar-log.spec.ts`, which reads the headers the
response is given (no `max-age`, the ETag, the 304 and its `[AVATAR] outcome=not-modified` line).

Cost, accepted: one conditional request per face per render goes back on the wire. It is answered
from `AvatarService`'s in-process entry (itself revalidated upstream hourly), so it costs a
round trip and no MiGallery traffic, and HTTP/3 multiplexing measured 17-37 ms each. Layers:

| layer | now |
| --- | --- |
| browser HTTP cache | stores, revalidates each use (`fetch` in `userAvatarCache.ts` sets no cache mode and keeps no lifetime of its own; no service worker exists) |
| nginx (`infrastructure/local/Dockerfile.frontend`) | no avatar rule; passes the headers |
| Cloudflare | edge TTL follows the origin's `Cache-Control` ("use cache-control if present"); **read 2026-11-14**: through the old name (the only one still behind Cloudflare) a face answers `MISS` then `REVALIDATED`, never a `HIT` with an `Age`, so the avatar Cache Rule does not override the origin; `canari.emse.fr` is served by the school host with no Cloudflare in front (no `cf-cache-status` at all) |
| Android/iOS notification disk copies | unchanged: their own 24 h age check, no conditional request |
| `chat-delivery` `/api/mls/push/avatar/:id` | unchanged: `max-age=3600`, native readers only |

**The alternative, still available**: a busted URL (`/api/users/<id>/avatar?v=<version>` answered
`immutable`) would drop even the conditional request, but its version must reach the client WITHOUT
fetching the avatar first. MiGallery exposes `photos_asset_id` only in `/api/users/[userId]/photo-access`
(one call per person, own scope), so there is no batch carrier; and self-priming `/api/users/batch`
from core's cache is REFUTED because that cache is per replica - one photo would come back busted
from one replica and unbusted from another and the client would thrash between two entries. Revisit
only if MiGallery adds a cheap batch carrier.

Guarded by `avatar.service.spec.ts` (6 cases, including the `validateStatus` predicate read back and
exercised directly, since axios is mocked and never applies it) and `avatar.cache.spec.ts` - five
tests fail when the ETag capture is removed, verified by removing it.

`chat-delivery-service` re-exposes the same image at `/api/mls/push/avatar/:targetUserId` for the
Android background service, and forwards core's status unchanged. **It was deliberately left alone
by the 2026-09-16 pass and is not a half-finished half of it**: it holds no cache of its own, so
there is no lapsed TTL to revalidate, and the weak ETag Express derives from the bytes it forwards
discriminates a changed photo correctly. Its readers - Android's `AVATAR_CACHE_MAX_AGE_MS` and iOS's
`fetchAvatar` - keep a disk copy behind an explicit age check and send no conditional request at
all, so there is nothing on that hop for a forwarded validator to do.

#### Name search (search + directory)

Both `/users/search` (autocomplete, top 10) and the name query of `/users/directory` share one
matcher (`applyFuzzyNameSearch` in `users/userSearch.ts`), so they behave identically:

- **Accent- and case-insensitive** via the `unaccent` extension.
- **Word-order-insensitive**: the query is split into whitespace terms AND-ed together, each matching
  anywhere in the display name (so "dupont jean" finds "Jean Dupont").
- **Typo-tolerant**: a term of >= 3 chars matches either as a substring OR by trigram
  `word_similarity` (>= 0.4) via the `pg_trgm` extension, so a single-character typo still finds the
  person. Terms of 1-2 chars match by substring only (too few trigrams to be meaningful).
- **Relevance-ranked**: results are ordered by a `search_score` (exact whole-query substring boost +
  trigram `similarity` of the whole name), closest first, then alphabetically. The directory keeps
  its alphabetical order when browsing by filters only (no name query).

Both `unaccent` and `pg_trgm` are enabled on boot in `UsersService.onModuleInit`.

### Platform admin

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/users/admin/platform` | global admin | Get platform config (maintenance, min version) |
| PATCH | `/api/users/admin/platform` | global admin | Update platform config |
| GET | `/api/users/admin/platform/announcement` | global admin | The live announcement + how many accounts have seen it |
| PUT | `/api/users/admin/platform/announcement` | global admin | Publish one, retiring whatever was live |
| DELETE | `/api/users/admin/platform/announcement` | global admin | Retire the live one (keeps the row and its readership) |
| GET | `/api/users/me/announcement?clientVersion=` | session | The announcement this account has not seen, or `null` |
| POST | `/api/users/me/announcement/:id/seen` | session | Record that this account has read it |
| GET | `/api/users/me/help-seen` | session, 30/min per account on this route | The first-time helps this account has seen (`{ seen }`) - [guided-help](../frontend/guided-help.md) |
| POST | `/api/users/me/help-seen/:helpId` | session, 30/min per account on this route | Record one, idempotent; `400 HELP_ID_UNKNOWN` outside `HELP_IDS` |
| GET | `/api/version` | none | Latest app version + platform gates, and `calls: { mode }` - the calls kill switch clients read to hide what chat-delivery-service would refuse ([calls](../frontend/modules/calls.md#the-servers-kill-switch-and-the-metered-turn-budget-b12-b7-2026-10-21)) |

### The admin people list (S5, 2026-12-08)

`/admin/people` never loads every account. `GET /api/users/admin/people` returns one **keyset page**
ordered by `(COALESCE(displayName, ''), id)` - the exact expression of the index
`IDX_users_name_key_id` (migration 046) - with the search (`q`: every whitespace term is a
case- and accent-folded substring of the name OR a prefix of the id; at most 8 terms), the
administrators filter (`admins=true`) and the cursor all applied by the server. The `next` cursor is
opaque (base64url JSON of the last row's `id` and its **source**; the sort key is re-read from that row, so a display name of any length never outgrows the cursor, and a cursor whose row has since been deleted is a logged 400); a cursor this server did not
write, or one written for another source, is a 400 (`decodePeopleCursor`), never a query.

**The `source` key is the extension point.** `PEOPLE_SOURCES` (`users/admin-people.ts`) maps a source
name to the narrowing it applies to the user query; today only `members` (every account). The MiConnect
console ([miconnect-console](../miconnect-console.md)) adds "people who never signed in" as one more key
there, and the route, the cursor and the paging stay as they are.

No fuzzy ranking: a ranking by closeness cannot be a keyset, so the search narrows while the ordered index
is walked, bounded by `limit` (1 to 200, 50 by default). The unaccented name match cannot use a btree or
trigram index, and the `%term%` leading wildcard makes the search a sequential scan of `users` filtered row by row. Size assumption: a few thousand accounts, where this is milliseconds; revisit (a trigram index on the folded name) near ~100k accounts, after measuring.

`GET /api/users/admin/people-summary` answers `{ total, admins }` over every account (not the filtered
page). `POST /api/users/admin/people/names` resolves at most 100 ids to names, for the journals that name
an actor or a target (an erased account is simply absent). `GET /api/users/admin/people/:id/profile-changes`
pages the `profile_changes` history newest first on `(at, id)` and answers WHICH fields changed
(`firstName`, `lastName`, `campus`, `cursus`, `posts`), never the values (charter principle 1; register
C1). All four are global admin only; the former `GET /api/users/admin/list` is gone.

### Payments (Stripe + Lydia)

Only the Lydia pair of columns on `associations` (`lydiaAccountId`/`lydiaOnboardingComplete`,
migration 037) exists now; the `stripe*` pair and `users."stripeCustomerId"` are dropped by the held
migrations social 177 and core 027 ([stripe-archive](../stripe-archive.md)).
`/api/payments/onboarding` writes to whichever pair matches the platform's currently active
provider (`PaymentService.getActiveProviderId()`), read at persist time right after the same call
created the account, so the two always agree on which provider actually issued the id.
**2026-08-19: checkout routing is now provider-aware too.** `resolvePaymentTarget`
(social-service's `payment-delegation.util.ts`) takes the active provider as a parameter and reads
whichever column pair matches it; `AssociationsService`/`ProductsService` fetch it from
`GET /api/payments/provider` before resolving and let a failure propagate rather than guess. **That
fetch is a direct Docker-network call** (`http://core-service:3012/...`), never through nginx, so it
can never carry an `X-User-Id` - `NginxAuthGuard` was mistakenly added to this route at some point
and 401'd every one of those calls in production (2026-09-14) until it was removed; the route needs
none, per the table below, because the value is global config with no per-user meaning. A
Lydia `request/do` payment is also confirmed server-side: `POST /api/payments/lydia-request-callback`
verifies the signed `confirm_url`/`cancel_url`/`expire_url` callback with the BUSINESS private token
of the association its `vendor_token` names (read from social-service's internal
`POST /api/internal/associations/lydia-callback-key`, never the Provider token - see
[payments](../frontend/modules/payments.md#what-confirms-a-payment-2026-10-16)) and fans out to the
fulfillment as a trigger, via an `order_ref` Canari encodes itself
(`lydia-order-ref.ts`) - a form only: a `product:` confirm fulfils nothing until a boutique checkout
is a stored row (lot B3); a confirm, a cancel and an expiry alike only make social-service read the row's own request at Lydia before anything moves, and a failure to apply a verified callback (that read included) is a retryable 503. The route is rate-limited at nginx (`lydia_callback`, 5 r/s burst 50 per address). **Still blocking an actual switch to Lydia** (tracked in
[backlog](../frontend/modules/payments.md), owed before a GUEST can pay; Lydia itself is live in production since 2026-11-06): nothing resolves the `payerRecipient` `request/do`
requires. The `business/create` webhook is described in
[payments](../frontend/modules/payments.md).

**How core-service reads an association's payment account (2026-10-05).** the Lydia manual
validation reads social-service's INTERNAL route
`GET /api/internal/associations/:id/payment-account` (X-Internal-Secret, the payment id and
flag fields only). They used to call `GET /api/associations/:id`, which answers 401 without an
`X-User-Id` since 2026-08-05, so each reported "Association not found" - invisible because
`BadRequestException` is not logged and the client shows one generic message.

#### How a failed call is logged, and how a provider refusal is answered

Found on dev 2026-10-07 (prod logs clean). **No path may log an axios error, config, headers or a
provider token object wholesale**: an `AxiosError` carries `config.headers['x-internal-secret']`, and
Nest's exception filter prints whatever is left uncaught. `common/http-error-log.ts` (byte-identical
in core-service and social-service, declared in `declared-duplicates.mjs`) renders
`METHOD url-without-query -> status: provider message` and nothing else; its spec feeds it an
`AxiosError` carrying a secret header and an `api_token`. Lydia's `business/create` response is logged
with `api_token` and `api_token_id` redacted.

A Lydia refusal (`request/do` error 5, "lieu d'activite bloque") is an ANSWER about the request:
`postForm` throws a typed 400 `{ code: 'PAYMENT_PROVIDER_REFUSED', message: <Lydia's text> }`, and
social-service's `mapCorePaymentError` answers the SAME 400 on the product checkout and the paid form
submit (a core 5xx or no answer is a 502, never the raw error). The shop toast shows the reason. Deleting
an association deletes its forms in the same transaction as its events and members (`forms.associationId`
has no foreign key; the orphan rendered as "Personnel"). Submissions stay, as with a form's own delete.

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/payments/provider` | none | Active provider (`lydia` or `disabled`), for the frontend to render the matching onboarding UI |
| POST | `/api/payments/onboarding` | JWT | Start/resume Connect-style onboarding for an association, with the active provider |
| POST | `/api/payments/disconnect-lydia-account/:associationId` | JWT + global admin | Unlink the association's Lydia Business (local unlink only - the Lydia account itself is untouched) |
| POST | `/api/payments/create-checkout-session` | InternalSecret | Create a checkout session (called by social-service, never by a browser) |
| POST | `/api/payments/cancel-request` | InternalSecret | Cancel a payment request a retry replaced (Lydia `request/cancel`, numeric `request_id`; social-service only) |
| POST | `/api/payments/request-state` | InternalSecret | Read a payment request's state (Lydia `request/state`, `request_uuid` - 32 hex digits - + `vendor_token`; social-service only): after a cancel answered "already processed", and for `forms/submissions/:id/confirm-payment` on the payer's return. `verify-session` / `cancel-session` were deleted 2026-10-15: `request/state` echoes no `order_ref`, so they could never name a submission ([payments](../frontend/modules/payments.md#what-requeststate-answers-and-what-it-does-not-2026-10-15)). With `expectedAmountCents` the answer is VERIFIED - Lydia's signature checked with the Business key over that amount - and carries `verification` (`verified`, `mismatch`, `unsigned`, or `no-key` without asking Lydia); the reconciliation sweep's read ([lydia-api](../lydia-api.md#7-reconciliation---the-sweep-lydias-documentation-asks-for)) |
| POST | `/api/payments/lydia-request-callback?outcome=confirm\|cancel\|expire` | Lydia signature (`sig`, the association's Business key) | `request/do` payment confirmation - the authoritative fulfillment path for Lydia, since the buyer returning to the success redirect is not guaranteed |
| POST | `/api/payments/lydia-business-webhook` | none - UNSIGNED by Lydia, so it writes nothing | `business/create`'s `webhook`: `BUSINESS_VALIDATED` / `BUSINESS_UNVALIDATED` logged with the association holding the `vendor_token`, for a global admin who still validates by hand ([payments](../frontend/modules/payments.md#the-key-is-captured-at-businesscreate-enrolment-lot-1)) |

### Health

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/` | none | Root hello-world (basic health check) |

## Database

PostgreSQL (`auth_db`). Main tables:

| Table | Key columns |
|---|---|
| `users` | `id` (OIDC sub), `displayName`, `promo`, `formation`, `bio`, `admin`, `notesCiphertext`, `notesKey`, `notes` (legacy) |
| `auth_sessions` | `id` (= `sid`), `userId` (FK CASCADE), `tokenId` (= current `jti`), `previousTokenId`, `rotatedAt`, `createdAt`, `lastUsedAt`, `expiresAt`, `userAgent`, `lastIp`, `deviceId` |
| `restore_credentials` | `id` (credential id), `userId` (FK CASCADE), `sessionId` (UNIQUE, FK `auth_sessions` CASCADE), `publicKey`, `counter`, `cloudBackup`, `createdAt` - [account-restore](../account-restore.md) |
| `restore_challenges_spent` | `nonce`, `expiresAt` - written only after a verified assertion, swept hourly |
| `platform_config` | `maintenanceEnabled`, `maintenanceMessage`, `minClientVersion`, `paymentProvider`, `callsMode` (`calls_mode`, migration 014: `off` / `audio` / `audio_video`, default `off`, enforced by chat-delivery-service on every call request), `livesMode` (`lives_mode`, migration 015: `off` / `on`, default `off`, enforced by social-service on every live route and relayed to media-service's segment routes - [lives](lives.md#the-two-switches-live_enabled-and-lives_mode)), `checkpointSkipMode` (`checkpoint_skip_mode`, migration 020: `off` / `on`, default `off`, enforced by no service - published by `/api/version` as `checkpointSkip.mode` and obeyed by the client's MLS state persister, [the decision](../open-questions.md#decided-2026-11-07-lead-owners-delegation-build-with-k100-behind-checkpoint_skip_mode-off-flip-after-the-dev-readings-below))), `liveReplaysMode` (`live_replays_mode`, migration 021: `off` / `on`, default `off`, read by social-service at a live's START and fixed on the live row - [live-replays](../live-replays.md); published as `liveReplays.mode`), `mailMode` (`mail_mode`, migration 033: `off` / `on`, default `off`, a DISPLAY switch for the Mail tab, published as `mail.mode`; it does NOT gate the web relay, which is chat-gateway's `MAIL_RELAY_ENABLED`), `groupCallsMode` (`group_calls_mode`, migration 022: `off` / `mesh`, default `off`, read by chat-delivery-service at a group call's `initiate` - [calls](../frontend/modules/calls.md#group-calls---the-mesh-server-half-wp-gc2-2026-11-13); published as `calls.groupMode`), `callRelay` (`call_relay`, migration 023: `none` / `call-service`, `cloudflare` added by 026 ([WP-GC3](../frontend/modules/calls.md#the-cloudflare-relay-wp-gc3-server-half-2026-11-16)), default `none`, read by chat-delivery-service at a group call's `initiate` - [calls](../frontend/modules/calls.md#the-relay-leg-wp-gc4-2026-11-13); published as `calls.relay`) |
| `platform_announcements` | `title_fr/en`, `body_fr/en`, `min_client_version`, `max_client_version`, `active`, `created_by` |
| `platform_announcement_seen` | `announcement_id` (FK CASCADE), `user_id` - PK is the pair |
| `help_seen` | `user_id` (varchar 255), `help_id` (one of `libs/contracts/help-ids.json`), `seen_at` - PK is the pair; migration 019, erased with the account |

`auth_sessions` rows are swept hourly, and any row past `expiresAt` is refused before it is swept -
the sweep is housekeeping, never a security boundary. `userAgent` and `lastIp` exist so the owner
can recognise a session that is not theirs; they are shown to nobody else, never used for
authorization, and die with the row. The IP is taken from the **last** `X-Forwarded-For` entry, not
the first: nginx appends the connecting address to whatever the client sent, so the head of that
list is attacker-controlled and only the tail is what nginx actually saw.

### A user write updates columns, never saves the row it read (2026-10-25)

**A write to an existing `users` row is ONE column-scoped `UPDATE` keyed by its id**
(`updateUserColumns`, `users/user-write.ts`), and `affected !== 1` throws the typed
`UserRowGoneError` (a 404): nothing written, nothing inserted. A TypeORM `save` of a `User` read
earlier is not that: it diffs the stale copy against the row as it stands and writes back every
column a concurrent writer changed since the read, and it inserts the row again, every column
included, when it was deleted in between. The sites: the notepad save, the profile `PATCH`, the admin
flag (one `UPDATE` of `admin` and no read at all), the sign-in's refresh of its claims, and an admin
profile edit (inside its audit transaction, so a row gone rolls the audit back).

- **The notepad key** is minted by `UPDATE ... SET "notesKey" = COALESCE("notesKey", $key) ...
  RETURNING "notesKey"`: PostgreSQL makes the second of two concurrent first calls wait and re-read
  the row, so both answer the first key, and a note is never encrypted under a key a later write
  replaced.
- **The sign-in** keeps its insert for a subject with no row. Only an account erasure deletes a user
  row, so a row read and gone before the update is answered with the erasure's own refusal
  (`ACCOUNT_ERASURE_PENDING`/`_BLOCKED`, read again on `UserRowGoneError`) and is never re-created.
- **A role change ends the sessions that carried it.** The admin flag travels in each access token
  (`/api/auth/verify` hands it on as `X-Global-Admin`), so removing it ends every session of the
  person (`revokeOthers(id, null)`): each token is answered anonymous at `/api/auth/verify` from that
  moment (the three self-verifying families are on [sessions](../sessions.md)), and the next sign-in
  mints tokens from the row as it stands. The revoke runs on EVERY removal, a removal of a flag
  already off included, so a retry after a failure between the update and the revoke still ends the
  sessions. A sign-in reads the flag AFTER its session exists (`isUserAdmin`) and signs that value,
  never the row it read before: a role change committed in between is either read there or ends
  that session too. Nobody writes their own flag, either way. The session store is its own
  `SessionsModule`, imported by the auth and the user routes alike.
- **An administrator's `create` is an insert**, `ON CONFLICT DO NOTHING`: an id that has a row is a
  `409` (`UserIdTakenError`), as is one whose erasure is running; a save would overwrite the row.
- **`save` stays for a row the call itself creates** (the first sign-in, a session, a block).
- **An empty set writes nothing**: `updateUserColumns` answers at once rather than handing TypeORM an
  `UPDATE` with no column.

Proven on PostgreSQL by `users/user-write-gone.integration.spec.ts` (CI step "User writes against
PostgreSQL"): every write above, with an admin revoke or an erasure committed between its read and its
write from inside the service's own repository call, plus two first key calls, a flag removal read
back at `verify`, and a `create` over an existing id. The same rule holds in social-service for
memberships
([social-service](social-service.md#a-member-write-updates-columns-never-saves-the-row-it-read-2026-10-25)), a tag's renewal
([cotisations](../cotisations.md#a-grant-or-renewal-is-one-statement-never-a-save-of-the-tag-it-read-2026-10-25)),
a mute and an unmute, a report's review and a role history edit
([social-service](social-service.md#a-member-write-updates-columns-never-saves-the-row-it-read-2026-10-25)),
proven by `users/user-grant-write-gone.integration.spec.ts` there.

**The platform config is the same rule on its one row.** `updateConfig` reads the row for its guards
and its "from -> to" lines, then writes ONE `UPDATE` of the columns the request names and answers
the row re-read: two administrators editing different settings keep both, where a save of the row
read wrote back the other's setting (a kill switch included). The row is never deleted, so 0 rows
updated is an estate error, logged at error and thrown. Proven by
`platform/platform-config-write.integration.spec.ts` (CI step "Platform config writes against
PostgreSQL").

### The admin announcement, shown once per account

Published from `/admin/platform` as a ROW, never a deploy - exactly as `minClientVersion` is. An
announcement that needs a release to go out arrives after the thing it announces.

**Once per ACCOUNT, not per device**, which is what forces the "seen" state server-side: local state
is wiped by a reinstall, and an announcement that reappears after one is worse than none. The row in
`platform_announcement_seen` answers exactly one question - *has this account seen announcement X* -
and must not be borrowed for a second. Two questions that differ only in lifetime sharing one row is
how a durable-state trigger gets silenced.

**Both languages are columns and both are sent.** The server is the only layer that does not know
the reader's language, so it stores both halves and the client picks with the locale chosen inside
Canari. A `locale` column here would be the same mistake the server-composed notification bodies
still carry.

**The version range is a FILTER, never a gate.** A client outside `[min, max]` is not told an
announcement exists and refused - `getForUser` simply returns `null`, indistinguishably from "none
published" and "already seen". The three reasons are deliberately the same answer.

**With NO bound the version is not read at all**, and that case is load-bearing rather than a
shortcut: every client already deployed sends no `clientVersion`, so a range-free announcement has
to reach them or the feature ships addressed at nobody. A unit test pins it, because the first
implementation got it wrong in exactly that direction.

#### The route was unreachable from the day it shipped - found 2026-08-19, on prod

`@Controller('users/announcement')` mapped a route Express never reached. Registration order is the
module import list, `UsersModule` comes first in `AppModule`, so `{/api/users/:id, GET}` was mapped
ahead of it and matched `/api/users/announcement` with `id = "announcement"`; the users service then
answered 404 for an account that does not exist. `/api/users/admin/platform` was never affected -
three segments cannot collide with a two-segment `:id` - which is exactly why the admin half worked
and made the feature look alive.

**The evidence is the callee's own routing table, not the caller's status.** A 404 at the caller is
compatible with a dozen causes; `docker logs infrastructure-core-service-1 | grep Mapped` shows both
routes and their order, and settles it in one command. `core-service` had written **zero** lines
during the whole window, which is the other half of the tell: the request never reached the handler
that would have logged.

**The route being reachable was not enough, and the third fault was behind the first two.** With the
200 restored, the ordinary case still failed: the handler returned `null`, Nest sends an EMPTY BODY
for that, and `res.json()` threw `Unexpected end of JSON input` on every opening with nothing to
show. Both member and admin GETs now answer `{ announcement: ... | null }` - an envelope always
parses, and `null` inside it is a STATEMENT where an empty body is an absence indistinguishable from
a truncated response.

**It went unseen for a second reason, and that one is the transferable half.** The client reported a
non-200 at `console.debug`, in the same shape as the ordinary "nothing to show" case - so a route
that had NEVER worked was indistinguishable from a quiet week, on every app opening, for as long as
it had existed. "No announcement" is a 200 carrying `null`; anything else means the ASK failed, and
it is now accused at `console.error`. Pinned by `announcement.test.ts` and by
`announcement.controller.spec.ts`, which asserts the path has more than two segments rather than
asserting its spelling.

**One active row at a time, held by a partial unique index** (`WHERE active`) rather than by the
service that happens to write next; publish retires and inserts in ONE transaction so the index has
nothing to reject and no window exists with zero announcements. Publishing writes a NEW row rather
than editing the old one - "seen" is keyed by announcement id, so an edit in place would show new
text to nobody who had read the old.

Retiring keeps the row and its readership: they are the record of who was told what, and deleting
them would make a re-publication reappear for people who had already read it.

The modal is `dismissible={false}` on the shared `Modal`, so only its button closes it - a banner
was rejected on purpose, being a line its reader learns to skip, which would make "seen" stop
meaning seen. It stands down entirely while a platform gate is up (below minimum version, or
maintenance), since covering the instruction someone needs to get out of a gate helps nobody.

**Never verified against production** - the user's decision of 2026-08-19: publishing a real
announcement to test it would show a modal to every real member. Unit tests and the admin panel
only.

### Personal notepad

**RETIRED INTO "MES NOTES" (2026-11-26, `1.8.2`).** Each client moves its account's notepad into the
end-to-end conversation with itself and then deletes it here (`users/notepad.ts`, `moveNotes`); no
notepad is created any more. The order, the idempotence and the routes' `410` are in
[chat](../frontend/modules/chat.md#mes-notes---the-conversation-with-oneself-2026-11-22); what
follows describes the storage while a notepad has not moved yet.

Stored as opaque AES-256-GCM ciphertext (base64) under a per-user key, the same envelope an
association's `notesCiphertext` uses - `encryptVaultNote`/`decryptVaultNote` are shared, not copied.
The key lives in `users.notesKey`, is generated on first use and is served only to its owner, so a
database dump alone cannot read a notepad.

Deliberately **not** zero-knowledge: the key is chosen so a forgotten PIN, a new device or a
reinstall never costs the user their notes. The service can decrypt if it decides to; the threat
this addresses is a readable database, not a hostile operator.

`users.notes` held the old plaintext and is kept only as a one-shot migration path: the server hands
it back as `legacyNotes` while no ciphertext exists, the client re-saves it encrypted, and the save
nulls the column. Only the client can encrypt, so the conversion cannot happen in SQL.

## Open design questions: the version of each device, and three unsigned-caller guards

### Nothing records which BUILD each device runs (2026-08-27)

Asked while debugging the iOS session: is there one place naming the version of every device? There is not. `/admin/platform` WRITES `minClientVersion` (a policy, not an observation) and `/admin/status` reads live presence from the gateway (no version). Two mechanisms already receive the value: `GET /users/me/announcement?clientVersion=` (every client, every launch; used only for an announcement's audience, then discarded) and `POST /auth/refresh?clientVersion=` (since 2026-08-27, for the refusal log). `push_token` already holds one row per `(userId, deviceId)` with a `platform` and an `updatedAt`, so recording the version is a column and a write. The cheap version is cheap; the useful version is a decision: which table owns it, whether a web session counts as a device, and what a dashboard shows (distribution by version, or laggards below `minClientVersion`). `key_package.deviceAppVersion` has been written on every platform since #613 (2026-09-14); devices enrolled before it re-report only when they next publish a key package, and it is the column `minClientVersion` decisions must be measured against ([durable-rules](../durable-rules.md#release-and-ci---cicd)).

**THE REPORT EXISTS (2026-10-18, WP-VERSION-REPORT).** `bun tools/version-report/report.mjs` reads `key_package.deviceAppVersion` (no new column) and `platform_config.min_client_version` of the same database through `docker exec` on the compose project `canari-dev`, and prints the version distribution, the devices below the floor grouped by OS and version, and the devices with no stored version (counted apart: nothing says what they run, and the floor lets them through). `--devices` adds one line per laggard, `--input rows.txt --floor X.Y.Z` runs the same grouping on rows from a file. The project allowlist holds `canari-dev` only, so the script cannot be pointed at production; a production read is an operator action through the private notes. A pre-release suffix is ignored, as the server floor does. Exit 1 when anyone is below the floor, 2 when it could not look. Pure logic and its test: `tools/version-report/lib.mjs`, `lib.test.mjs` (in `make test-ci-scripts`). It reports what each device last PUBLISHED, so a device that has not republished since an upgrade still shows its older version.

### Three services refuse an unsigned caller three different ways

Merging them is a policy decision: picking one guard as "the" guard silently changes what the other two refuse. The HMAC they share is already one declared file (`internal-token.ts`).

| Where | Refuses on |
| --- | --- |
| `core-service/.../nginx-auth.guard.ts` | empty `x-user-id`, an unset `INTERNAL_SHARED_SECRET` or an invalid token, in EVERY environment (2026-10-17) |
| `social-service/.../nginx-auth.guard.ts` | the same three, in EVERY environment (2026-10-17); `NODE_ENV` no longer matters |
| `chat-delivery-service/.../header-auth.guard.ts` | `x-user-logged-in !== 'true'` (logs a denial on `/push/` routes) |
| `chat-gateway/src/presence.rs` | empty `x-user-id` - Rust, stays where it is |

**CodeQL 2547 (`js/user-controlled-bypass`, 2026-10-09) WAS REAL, AND IS CLOSED FOR `chat-delivery-service` ONLY.** Its guard skipped the HMAC when `INTERNAL_SHARED_SECRET` was unset and `NODE_ENV` was not `production`, so `x-user-logged-in: true` alone was the credential (proved by a failing test first). nginx clears and re-sets that header, and prod/dev pin `NODE_ENV=production` with the secret, so no estate was exposed; a bare local run was. The guard now requires the secret, a non-empty `x-user-id` and a valid token in EVERY environment, and the only callers of its routes are nginx-fronted. core and social followed on 2026-10-17: the secret and the token are required whatever `NODE_ENV` says, and a test that wants the guard supplies a secret (every estate already did: deploy manifest, local compose, CI boot job).

That decision is taken for all three services (2026-10-17). Presence about an arbitrary user id is not an access-rule question; it is parked in `presence.rs`'s docblock.

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `JWT_SECRET` | yes | HS256 secret (shared with all services) |
| `AUTHENTIK_CLIENT_ID` | yes | OIDC client ID |
| `AUTHENTIK_CLIENT_SECRET` | yes | OIDC client secret |
| `AUTHENTIK_ISSUER` | yes | Authentik issuer URL |
| `FRONTEND_URL` | yes | OIDC redirect URI base |
| `INTERNAL_SECRET` | yes | Shared secret for service-to-service calls |
| `ANDROID_APP_LINK_SHA256` | no | The APK signing-certificate SHA-256 fingerprint(s) a restore key's origin is computed from; empty, every `/api/auth/restore` route answers 503 ([account-restore](../account-restore.md)) |

##### An absence is remembered, and a group photo is stored (2026-10-05)

A HAR of the web client (443 requests, 22 s) showed 110 `GET /api/users/:id/avatar` for 37 URLs: 80 were
404s for 7 users, 11-12 times each. The server's `max-age=600` on an absence was not reused by the browser
and `userAvatarCache.ts` forgot `none` with the mount.

- **A has-avatar flag in `/api/users/batch` is REFUTED**: the photo lives in MiGallery, core holds no
  column for it, so the flag would cost one upstream call per profile, which is the request it replaces.
  **What replaced the first ask instead (2026-10-14)** is a LIST question with its own route, so a slow
  gallery never delays a name: [which faces exist, asked once per list](#which-faces-exist-asked-once-per-list-2026-10-14).
- **A 404 is kept per URL for the rest of the session, with NO timer** (user, 2026-10-06; the 10-minute
  lifetime of 2026-10-05 was a clock deciding traffic, and prod 1.0.3 - which predates it - logged 5121
  404s in 6587 avatar requests over 30 h) - cleared only when the signed-in reader changes. **Only a
  404**: a 502 `unavailable` is not an answer. **What would make it wrong**: the user adds a photo, in
  MiGallery, which no Canari screen does and nothing here is told; initials stay until the app reloads,
  the accepted cost. Guarded by `userAvatarCache.test.ts` ("a known absence").
- **A 5xx is remembered per user for the life of the OUTAGE, never as an absence, and with no clock** (2026-11-25;
  one client sent ~446 requests in a minute during a 6 s gallery outage: 95 faces, ~4.7 asks each, all 502).
  The ledger (`unavailableUsers`) makes every later mount draw the fallback without asking. It ends on an
  EVENT: any avatar the source answered (photo, 404 or 403, from any user), the browser's `online`, the app
  returning to the foreground, a navigation boundary (root layout), or the reader changing. **Only a 200 or
  a 404 counts as the source answering** (a 401/403 is core-service's own auth). One `warn` per outage: ids
  already warned for are kept across the clear (`warnedUsers`), emptied per id by that id's own 200/404, so a
  face failing for ever beside answering faces warns once. **What would make it wrong**: a page that stays
  visible with no navigation, `online`, foreground event or other answering face keeps the initials of a
  ledgered face. A probe on every remount would lift it and IS the defect, so it is refused; the test that
  would lift it is a live gallery-health signal (the presence answer is cached per id and cannot serve).
  A conversation switch inside `/chat` is page-local state, not a navigation. Guarded by `userAvatarCache.test.ts`.
- **Group photos came late for another reason**: `ConversationMeta` did not hold `imageMediaId`, so a
  restored sidebar row had no photo id until the server's group list arrived after the connection (the
  per-group `GET /api/mls/groups/:id` is NOT what feeds it). The id is now persisted (IndexedDB row, SQLite
  `image_media_id`, schema v12) and discovery saves it when it changes. People's avatars need no id.
  Guarded by `db/conversationImage.test.ts`. Communities come from the workspace list DTO, a network
  call with no local copy: unchanged, and not measured in a browser.
- **`groups/:id` and `user-members`**: `MlsDeliveryApi` joins simultaneous identical reads (entry lives
  only as long as the request, no clock). `getGroupMeta` and `getGroupServerStatus` share one request.
  Guarded by `mlsDeliveryApi.inFlight.test.ts`. **The stray sweep no longer reads one roster per
  group** (2026-10-13): it reads every held group's roster in ONE `POST /api/mls/group-rosters` - see
  [chat-delivery](chat-delivery.md#many-rosters-in-one-read---post-apimlsgroup-rosters-2026-10-13).
  The membership guards still read one group at a time, deliberately: each needs one fresh roster.
