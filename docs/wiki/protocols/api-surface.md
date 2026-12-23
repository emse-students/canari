# API surface

Full endpoint inventory across all services. The Nginx routing table in `docs/wiki/infrastructure/nginx.md` is the public surface; this page lists the service-level endpoints.

Auth on all protected routes is injected by Nginx (`auth_request`): services receive `X-User-Id`, `X-Logged-In`, `X-Global-Admin` headers.

## Internal cross-service calls

**AN INTERNAL CALL CARRIES THE CALLEE'S GLOBAL PREFIX, OR IT IS A 404 NOBODY READS.** Every Nest
service mounts `setGlobalPrefix('api')`, while the internal base URLs are configured without it.
Six of seven internal callers omitted it, and because all six were `.catch(warn)` the platform ran
that way indefinitely: channel push never delivered on any device, `userHasMlsDevices` reduced to a
constant `true` (not a degraded guard - none at all), and account deletion left MLS keys, devices,
messages, posts, follows and memberships in place.

Fixed at the seam rather than at the call sites: one `internal/service-urls.ts` per service. The
failure mode is the lesson - a `.catch(warn)` written for a transient fault met a permanent one and
turned it into silence. Found by reading the server logs (`srvlog.mjs`), invisible to every client.

**AND A PREFIX IS ONLY HALF OF AN ADDRESS: THE GUARD IS THE OTHER HALF.** With the prefix corrected,
`fetchUserDeviceCount` still called `GET /api/mls/devices/:userId`, which is a USER route behind
`HeaderAuthGuard` - it wants `x-user-logged-in` and a per-minute HMAC that only Nginx mints, and a
container-to-container call carries `X-Internal-Secret` and nothing else. The route answered 401 to
every one of them. It went unseen while `userHasMlsDevices` failed open, and became a 503 on every
DIRECT community invitation the day it stopped (2026-08-19); COMM-4 asked for one on 2026-08-20 and
the check reported VACUOUS, which is what located it. The internal counterpart below is now the one
called. **A route addressed to users is not an internal API with a longer path**, and a caller that
guesses a callee's route guesses its guard with it.

### WHO MAY NAME AN INTERNAL BASE URL, AND THE TEST THAT SAYS SO (2026-09-22)

The seam was `internal/service-urls.ts` per service, and on 2026-09-20 a fourth social-service
caller addressed media-service by hand anyway - because that file offered `deliveryUrl` and nothing
else. **11 of 11 association posts carrying an image previewed blank in every unfurler** until the
URL, rather than the status, was read; the story is in
[seo](../frontend/seo.md#the-api-prefix-is-not-in-the-environment-variable-and-that-cost-the-whole-feature-2026-09-22).

The sweep taken afterwards declared social-service clean. It was not. It had grepped
`process.env.*_URL`, and **four more call sites reached core-service** - `associations.service.ts`,
`products.service.ts`, `forms.service.ts` and `pricing-facts.service.ts` - two of them reading the
base through `ConfigService.get` rather than `process.env`, which is why the grep could not see
them. All four spelled `/api` correctly, so nothing was broken; what was broken was the belief that
the convention held.

So the convention is now a test rather than a habit. Each service's `service-urls.spec.ts` walks
every production `.ts` under its own `src/` and fails if any of them so much as CONTAINS the name of
an internal base URL - matching the NAME, not the reader, so `ConfigService`, `process.env` and any
future third way are all caught. The list in each spec is every base that service names:

| Service               | Seam                                       | Bases the guard refuses elsewhere                                                                            |
| --------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| social-service        | `deliveryUrl`, `mediaUrl`, `coreUrl`       | `DELIVERY_INTERNAL_URL`, `MEDIA_SERVICE_URL`, `PAYMENT_SERVICE_URL`, `USER_SERVICE_URL`                      |
| chat-delivery-service | `mediaUrl`, `coreUrl`                      | `MEDIA_SERVICE_URL`, `CORE_SERVICE_INTERNAL_URL`                                                             |
| core-service          | `chatDeliveryUrl`, `socialUrl`, `mediaUrl` | `CHAT_DELIVERY_URL`, `SOCIAL_URL`, `FORM_URL`, `FORM_SERVICE_URL`, `SOCIAL_SERVICE_URL`, `MEDIA_SERVICE_URL` |
| media-service         | none                                       | it calls no other service                                                                                    |

**core-service was the one still half-done, and closed the same day.** It reached social-service two
ways - `socialUrl()` and `getSocialServiceBase()` in `payment/social-internal-client.ts` - and its
Stripe and Lydia fulfilment paths read a third name, `SOCIAL_SERVICE_URL`, which **production has
never set for core-service**: measured on the box 2026-09-22, where only `FORM_URL`,
`FORM_SERVICE_URL` and `MEDIA_SERVICE_URL` exist. Every one of those calls took the literal default
beside it, which happens to be the same hostname. **A knob an operator can turn that changes
nothing is worse than no knob**, because it answers a question wrongly.

Twelve call sites moved onto the seam, and nine of them were never in the original sweep at all -
they spelled `${socialBase}/api/associations/...` inline rather than going through a helper, so a
grep for the helper's name could not see them either. Because this is the money path, every one was
built both ways against production's own values before the change landed - **all twelve
byte-identical**. The helpers in `social-internal-client.ts` now return whole URLs rather than
`/api/internal/...` fragments: a helper that returns a PATH is what kept the second address alive,
since every call site had to paste an origin in front of it.

`parseSafeServiceOrigin` was NOT deleted with the two call sites it guarded. It moved into the seam
as `assertUsableBase` and now runs on every internal URL this service builds, refusing a base that
is not a URL, one whose scheme is neither http nor https (which is where `media-service:3011` with
the scheme left off lands), and one carrying credentials the URL would then be logged with. **Its
third check did not survive**: it refused a base with a path, because it fed `new URL(path,
origin)`, which silently drops one - while this seam is documented to TOLERATE a base already
ending in `/api`, so an operator who "fixes" a 404 by appending the prefix does not get
`/api/api/...`. The two rules contradict each other, the construction the third protected is gone,
and keeping the rule the file is built around was the only coherent choice.

**ONE SERVICE, FOUR ENVIRONMENT NAMES.** core-service is reached as `PAYMENT_SERVICE_URL` and
`USER_SERVICE_URL` from social-service and as `CORE_SERVICE_INTERNAL_URL` from
chat-delivery-service; social-service is reached as `SOCIAL_URL`, `FORM_URL`, `FORM_SERVICE_URL`
and `SOCIAL_SERVICE_URL`. Every one of them is set to the same Docker hostname, which is exactly
why the duplication survived - and why `docker-compose.dev.yml` setting `USER_SERVICE_URL` but not
`PAYMENT_SERVICE_URL` broke nothing and told nobody. The seams read the alternatives in order so
the three estates behave identically while the compose files disagree. **Unifying the NAMES is a
deployment change and is deliberately not bundled with a correctness fix.**

---

## chat-gateway (port 3000)

| Method | Path                          | Auth               | Description                                                                                                                                                                                                                                                                                                        |
| ------ | ----------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/ws`                     | yes (JWT cookie)   | WebSocket upgrade                                                                                                                                                                                                                                                                                                  |
| POST   | `/api/presence`               | yes                | Online presence of the asked users (`{ users: [...] }`, at most 1000 per request) the caller shares a conversation or a community with ([audience](../services/chat-gateway-presence.md#who-may-see-whose-presence), [why a body](../services/chat-gateway-presence.md#the-ids-travel-in-a-body-never-in-the-url)) |
| GET    | `/api/presence?users=`        | yes                | LEGACY, same answer, for clients installed before the POST ([legacy-compatibility](../legacy-compatibility.md#no-date-yet---the-presence-ids-in-a-url))                                                                                                                                                            |
| GET    | `/api/admin/presence`         | yes (global admin) | Counts of connected people and devices, by platform and app version - no id ([census](../services/chat-gateway-presence.md#the-anonymous-census))                                                                                                                                                                  |
| GET    | `/api/admin/presence/history` | yes (global admin) | The same counts, one sample a minute for the last 24 h                                                                                                                                                                                                                                                             |
| GET    | `/api/health`                 | no                 | Liveness probe                                                                                                                                                                                                                                                                                                     |

WebSocket frames: see `docs/wiki/services/chat-gateway.md`.

---

## chat-delivery-service (port 3010)

### Device management

| Method | Path                                                | Description                                         |
| ------ | --------------------------------------------------- | --------------------------------------------------- |
| POST   | `/api/mls/register-device`                          | Register static key package                         |
| POST   | `/api/mls/register-device/prekeys`                  | Bulk-upload one-time prekeys                        |
| PATCH  | `/api/mls/devices/:userId/:deviceId/metadata`       | Update device metadata                              |
| GET    | `/api/mls/devices/:userId/:deviceId/key-package`    | Get consumable key package                          |
| GET    | `/api/mls/devices/:userId/:deviceId/signature-keys` | Every signature key the device published (`{keys}`) |
| GET    | `/api/mls/devices/:userId`                          | List all devices for a user                         |
| GET    | `/api/mls/devices/:userId/:deviceId/prekeys/count`  | Count remaining OTKPs                               |
| GET    | `/api/mls/devices/:userId/:deviceId/prekeys/list`   | List published prekey IDs                           |
| POST   | `/api/mls/devices/:userId/:deviceId/prekeys/prune`  | Delete orphaned prekeys                             |
| DELETE | `/api/mls/devices/:userId/:deviceId/prekeys`        | Purge all prekeys for device                        |
| DELETE | `/api/mls/devices/:userId/:deviceId`                | Delete device and all its data                      |

### Group management

| Method | Path                             | Description            |
| ------ | -------------------------------- | ---------------------- |
| POST   | `/api/mls/groups`                | Create group record    |
| GET    | `/api/mls/groups/:groupId`       | Get group metadata     |
| PATCH  | `/api/mls/groups/:groupId`       | Rename group           |
| PATCH  | `/api/mls/groups/:groupId/image` | Set/clear group avatar |
| DELETE | `/api/mls/groups/:groupId`       | Soft-delete group      |

### Membership

| Method | Path                                               | Description                                                                                                                                                                                                                                                                      |
| ------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/mls/users/:userId/groups`                    | List user's groups                                                                                                                                                                                                                                                               |
| GET    | `/api/mls/users/:userId/dismissed-groups`          | List dismissed group IDs                                                                                                                                                                                                                                                         |
| POST   | `/api/mls/users/:userId/dismissed-groups`          | Mark group dismissed                                                                                                                                                                                                                                                             |
| DELETE | `/api/mls/users/:userId/dismissed-groups/:groupId` | Un-dismiss group                                                                                                                                                                                                                                                                 |
| POST   | `/api/mls/groups/:groupId/members`                 | Write an ADMITTED person's device rows (`409 MEMBER_NOT_ADMITTED` otherwise); enrols only the group's recorded creator (`createdBy`), into an empty roster                                                                                                                       |
| GET    | `/api/mls/groups/:groupId/user-members`            | Get user-level members, each with `deviceState` (`active` / `joining` = only `pending` unkicked device rows / `none`; the panel mutes `none` only) (`?withSeatGeneration=1`: `{ seatGeneration, members }`, the generation read first)                                           |
| GET    | `/api/mls/groups/:groupId/exclusions`              | Exclusion windows of every current member (current members only)                                                                                                                                                                                                                 |
| POST   | `/api/mls/group-rosters`                           | User-level rosters of up to 200 groups in one read                                                                                                                                                                                                                               |
| POST   | `/api/mls/group-rows`                              | The `GET /api/mls/groups/:id` rows of up to 100 groups in one read (`{ groups: { id: row or { found: false } } }`)                                                                                                                                                               |
| GET    | `/api/mls/groups/:groupId/revoked-leaves`          | `{ revoked, held }`: the group's own device keys and the revoked devices among them (and among those recorded as held when revoked); the client intersects it with its tree, no tree sent                                                                                        |
| POST   | `/api/mls/groups/:groupId/revoked-leaves`          | Which sent leaf identities belong to a revoked device (key groups included) - asked for the leaves the `GET` does not cover, for a group the `GET` refuses (`413`), and by clients of `1.8.3` or before with the whole tree ([legacy-compatibility](../legacy-compatibility.md)) |
| GET    | `/api/mls/groups/:groupId/members`                 | Get active device members                                                                                                                                                                                                                                                        |
| DELETE | `/api/mls/groups/:groupId/members/:userId`         | Remove user from group                                                                                                                                                                                                                                                           |

### Messaging

| Method | Path                                                | Description                                                                                                                                                                                                                                                                                     |
| ------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/mls/send`                                     | Send MLS message/commit; answers `receivedAt`, the instant every recipient's copy is dated by, which the sender stores as its own copy's `serverTimestamp`                                                                                                                                      |
| POST   | `/api/mls/commit`                                   | Validate commit epoch + store in commit-log + fan out                                                                                                                                                                                                                                           |
| GET    | `/api/mls/commits/:groupId?sinceEpoch=N`            | Rung-1 replay: ordered commits since epoch N                                                                                                                                                                                                                                                    |
| GET    | `/api/mls/commits/:groupId/accepted-at?baseEpoch=N` | Members only, and 403 for a commit older than the one that admitted the requester: the commit log `createdAt` of the commit built on epoch N (`acceptedAt`, `null` when the log holds none) - the instant a device notice is dated by ([chat](../frontend/modules/chat-envelope-and-events.md)) |
| GET    | `/api/mls/groups/:groupId/own-removal`              | The requester's OWN seat: when it was removed (`removedAt`: the closed stretch's `leftAt`, or this device's `kickedAt`; `null` when nothing removed it) - not membership-gated, the date of a removal notice                                                                                    |
| GET    | `/api/mls/group-info/:groupId`                      | Latest GroupInfo for external-join (membership-gated)                                                                                                                                                                                                                                           |
| POST   | `/api/mls/group-info/:groupId`                      | Refresh stored GroupInfo (membership-gated, monotonic)                                                                                                                                                                                                                                          |
| POST   | `/api/mls/welcome`                                  | Deliver Welcome to device                                                                                                                                                                                                                                                                       |
| POST   | `/api/mls/welcome-request`                          | Broadcast welcome_request signal                                                                                                                                                                                                                                                                |
| POST   | `/api/mls/sender-mismatch`                          | A client reporting that a frame's envelope named another sender than the one MLS verified - logs `[SENDER_MISMATCH]`, stores nothing ([channel-encryption §21](channel-encryption.md#21-graine-v2-an-author-that-is-proven-a-ciphertext-bound-to-its-place---decided-by-the-user-2026-09-28))   |
| DELETE | `/api/mls/welcome-request/group/:groupId`           | Clear pending welcome_request queue                                                                                                                                                                                                                                                             |
| POST   | `/api/mls/history/batch`                            | Get message history batch, at most 50 groups ([why the cap is a contract](../services/chat-delivery-api-messaging.md#messaging-routes))                                                                                                                                                         |
| GET    | `/api/mls/history/:groupId`                         | Incremental Redis Stream history                                                                                                                                                                                                                                                                |
| GET    | `/api/mls/messages/:userId/:deviceId`               | Fetch queued messages for the device, paged by a KEYSET cursor: `?cursor=start`, then the `X-Pull-Cursor` token of each page; `X-Pull-End: 1` ends the pull. A request with no cursor is a 400 `pull_cursor_required` ([the cursor](../frontend/modules/chat-pull-keyset-cursor.md))            |
| POST   | `/api/mls/messages/ack`                             | Acknowledge received messages                                                                                                                                                                                                                                                                   |
| POST   | `/api/mls/notify-reaction`                          | Fire-and-forget reaction push; a member of the conversation only ([chat-delivery](../services/chat-delivery-api-messaging.md#the-relay-routes-ask-the-group))                                                                                                                                   |

### Invitations / device sync

| Method | Path                                                     | Description                                                                                          |
| ------ | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| POST   | `/api/mls/groups/:groupId/invites`                       | Create shareable invite link                                                                         |
| GET    | `/api/mls/group-invites/:token`                          | Preview group invite                                                                                 |
| POST   | `/api/mls/group-invites/:token/accept`                   | Accept group invite                                                                                  |
| GET    | `/api/mls/invitations/pending/:userId/:deviceId`         | Get pending invitations                                                                              |
| GET    | `/api/mls/device-memberships/:userId/:deviceId`          | Get device memberships                                                                               |
| POST   | `/api/mls/invitations/status`                            | Report a device's seat `active` or `pending`: promotes or demotes an existing row, never creates one |
| POST   | `/api/mls/kick-stale-device`                             | Reset single device to pending                                                                       |
| DELETE | `/api/mls/device-memberships/:userId/:deviceId/:groupId` | Delete specific membership                                                                           |
| DELETE | `/api/mls/device-memberships/:userId/:deviceId`          | Delete all device memberships                                                                        |
| POST   | `/api/mls/groups/:groupId/force_leave`                   | Force device exit from group                                                                         |

### Push notifications

| Method | Path                                    | Auth                                                               | Description                                                                                                                                                                                                                                                                                                                                               |
| ------ | --------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/mls/push/register`                | JWT                                                                | Register FCM push token; answers `{status, pushSecret, mailCheck}` (`mailCheck`: what the row holds for the iPhone's mail check)                                                                                                                                                                                                                          |
| DELETE | `/api/mls/push/unregister/:deviceId`    | JWT                                                                | Unregister push token                                                                                                                                                                                                                                                                                                                                     |
| POST   | `/api/mls/push/mail-check`              | JWT, `UserThrottlerGuard`                                          | `{deviceId, subscribed}`: this iPhone's periodic mail-check push on or off - one boolean on its own iOS registration (`push_token."mailCheck"`). 400 `MAIL_CHECK_UNREADABLE`, 404 `MAIL_CHECK_NOT_REGISTERED` (register first), [lot 4c](../mail-client-transport.md#as-built---lot-4c-the-iphones-periodic-mail-check-ios-path-a)                        |
| POST   | `/api/mls/push/broadcast-test`          | JWT                                                                | Test push to all devices                                                                                                                                                                                                                                                                                                                                  |
| GET    | `/api/mls/push/fetch-proto`             | PushSecret                                                         | Fetch proto for background service                                                                                                                                                                                                                                                                                                                        |
| GET    | `/api/mls/push/wake`                    | PushSecret (`PushSecretGuard` on the query, then 600/min per user) | The data map a content-free wake-up push left on the server (`{status: frame, fields}` or `{status: gone}`), [design](../backlog.d/push-payloads-content-free-push.md#p1---push-payloads-carry-nothing-for-google-and-apple-owner-recorded-2026-11-01-decided-and-built-2026-11-02-switch-off-raised-from-p2-on-2026-11-10-by-principle-1-of-the-charter) |
| GET    | `/api/mls/push/avatar/:targetUserId`    | PushSecret                                                         | Get avatar for notification                                                                                                                                                                                                                                                                                                                               |
| POST   | `/api/mls/push/refresh-token`           | PushSecret                                                         | Refresh FCM token                                                                                                                                                                                                                                                                                                                                         |
| POST   | `/api/mls/push/membership-active`       | PushSecret                                                         | Mark membership active                                                                                                                                                                                                                                                                                                                                    |
| POST   | `/api/mls/push/acquire-add-lock`        | PushSecret                                                         | Acquire add-lock                                                                                                                                                                                                                                                                                                                                          |
| DELETE | `/api/mls/push/release-add-lock`        | PushSecret                                                         | Release add-lock                                                                                                                                                                                                                                                                                                                                          |
| GET    | `/api/mls/push/key-package`             | PushSecret                                                         | Get key package                                                                                                                                                                                                                                                                                                                                           |
| POST   | `/api/mls/push/send-welcome-and-commit` | PushSecret                                                         | Send Welcome + commit. `baseEpoch` + `commitPayload` REQUIRED (400 otherwise). The Welcome is stored in the epoch advance's transaction. `201 {status: 'accepted'}` or `409 {status: 'rejected', reason}`                                                                                                                                                 |
| POST   | `/api/mls/push/send`                    | PushSecret                                                         | Send message (background)                                                                                                                                                                                                                                                                                                                                 |

### Security / PIN

| Method | Path                                   | Description                          |
| ------ | -------------------------------------- | ------------------------------------ |
| POST   | `/api/mls/security/pin-check`          | Check/register PIN verifier (PBKDF2) |
| GET    | `/api/mls/security/pin-status/:userId` | Check if PIN registered              |
| POST   | `/api/mls/security/pin-change`         | Change PIN verifier                  |
| POST   | `/api/mls/security/pin-reset`          | Reset PIN (purge devices)            |
| GET    | `/api/mls/link-preview`                | Fetch safe external URL preview      |

### Distributed locks

| Method | Path                | Description                  |
| ------ | ------------------- | ---------------------------- |
| POST   | `/api/mls/add-lock` | Acquire distributed add-lock |
| DELETE | `/api/mls/add-lock` | Release add-lock             |

### Calls

| Method | Path                        | Description                                                                                     |
| ------ | --------------------------- | ----------------------------------------------------------------------------------------------- |
| POST   | `/api/calls/initiate`       | Verify membership, return a room token for the `call-service` SFU                               |
| GET    | `/api/calls/room-token`     | Get room token for recipient (403 another group's room, 410 unknown room or ring window closed) |
| GET    | `/api/calls/ice-servers`    | Get ICE server config                                                                           |
| POST   | `/api/calls/presence`       | Report device presence in call                                                                  |
| GET    | `/api/calls/sibling-status` | Check sibling device call status                                                                |

### Internal / health

| Method | Path                                                 | Auth           | Description                                                                                                                                                                                                                                                        |
| ------ | ---------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET    | `/api/internal/mls/devices/:userId/count`            | InternalSecret | How many devices a user has, inside the retention window - the service-facing counterpart of `GET /api/mls/devices/:userId`                                                                                                                                        |
| POST   | `/api/internal/push/notify`                          | InternalSecret | Send push via internal secret                                                                                                                                                                                                                                      |
| DELETE | `/api/internal/push/users/:userId/devices/:deviceId` | InternalSecret | End one device's push registration (row, destination and push secret) because core-service ended that device's session - idempotent, answers `{ removed }` ([sessions](../sessions.md#a-session-that-ends-takes-its-devices-push-registration-with-it-2026-10-22)) |
| DELETE | `/api/internal/users/:userId`                        | InternalSecret | Idempotent account erasure ([account-erasure](../account-erasure.md))                                                                                                                                                                                              |
| DELETE | `/api/internal/follows/between/:userA/:userB`        | InternalSecret | Drop both follows between two accounts - called by core-service when one blocks the other                                                                                                                                                                          |
| GET    | `/api/health`                                        | none           | Liveness probe                                                                                                                                                                                                                                                     |

---

## call-service (port 3004)

| Method | Path            | Auth             | Description                  |
| ------ | --------------- | ---------------- | ---------------------------- |
| GET    | `/api/calls/ws` | yes (JWT cookie) | WebRTC SFU WebSocket upgrade |
| GET    | `/api/health`   | no               | Liveness probe               |

Signal frames (JSON over WebSocket): `Join { room_id, room_token }`, `Joined`, `Offer`, `Answer`, `IceCandidate`. See [`services/call-service.md`](../services/call-service.md) for the protocol.

---

## media-service (port 3011)

| Method | Path                                   | Auth | Description                                     |
| ------ | -------------------------------------- | ---- | ----------------------------------------------- |
| POST   | `/api/media/upload`                    | JWT  | Upload encrypted blob, return `mediaId`         |
| POST   | `/api/media/upload/public`             | JWT  | Upload public image (auto-resized 512x512 WebP) |
| POST   | `/api/media/upload/chunk/init`         | JWT  | Initialize chunked upload session               |
| POST   | `/api/media/upload/chunk/:id`          | JWT  | Append chunk (max 50 MB)                        |
| POST   | `/api/media/upload/chunk/:id/complete` | JWT  | Complete chunked upload                         |
| GET    | `/api/media/public/:id`                | none | Download public asset (cached 1 year)           |
| GET    | `/api/media/:id`                       | JWT  | Download encrypted blob (no-cache)              |
| DELETE | `/api/media/:id`                       | JWT  | Delete media blob (owner only)                  |

---

## core-service (port 3012)

### Auth

| Method | Path                      | Auth   | Description                                    |
| ------ | ------------------------- | ------ | ---------------------------------------------- |
| POST   | `/api/auth/oidc/callback` | none   | Exchange OIDC code for JWT + refresh cookie    |
| POST   | `/api/auth/refresh`       | cookie | Rotate refresh cookie, return new access token |
| POST   | `/api/auth/logout`        | cookie | Clear refresh cookie                           |
| GET    | `/api/auth/verify`        | Bearer | JWT validation for Nginx auth_request          |
| HEAD   | `/api/auth/verify`        | Bearer | Same as GET                                    |

### Users

| Method | Path                                          | Auth         | Description                                                                                                      |
| ------ | --------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/users/search?q=...`                     | JWT          | Search users by id/displayName. Excludes accounts a block stands between, in either direction                    |
| GET    | `/api/users/directory`                        | JWT          | Paginated directory                                                                                              |
| GET    | `/api/users/:id/avatar`                       | JWT          | Get user avatar                                                                                                  |
| POST   | `/api/users`                                  | global admin | Create user manually                                                                                             |
| GET    | `/api/users/me/notepad-held`                  | JWT          | `{ held }`: whether a notepad is still held; always `200`, so a device with none learns it without a `410`       |
| GET    | `/api/users/me/notes`                         | JWT          | Get private notepad (retiring: `410 NOTEPAD_MOVED` once moved into "Mes notes")                                  |
| PUT    | `/api/users/me/notes`                         | JWT          | Update a private notepad still held (`410 NOTEPAD_MOVED` otherwise)                                              |
| POST   | `/api/users/me/notes/moved`                   | JWT          | Delete the notepad once moved into "Mes notes"                                                                   |
| GET    | `/api/users/:id`                              | JWT          | Get public profile                                                                                               |
| PATCH  | `/api/users/me`                               | JWT          | Update profile                                                                                                   |
| DELETE | `/api/users/me`                               | JWT          | Delete account and all data                                                                                      |
| GET    | `/api/users/me/blocks`                        | JWT          | People the caller has blocked                                                                                    |
| POST   | `/api/users/me/blocks`                        | JWT          | Block a person (idempotent)                                                                                      |
| DELETE | `/api/users/me/blocks/:blockedId`             | JWT          | Lift a block                                                                                                     |
| GET    | `/api/users/:otherUserId/block-status`        | JWT          | Whether a block stands between the caller and this account                                                       |
| GET    | `/api/users/admin/people`                     | global admin | One keyset page of users (`q`, `admins`, `source`, `cursor`, `limit`), ordered by name then id; `next` is opaque |
| GET    | `/api/users/admin/people-summary`             | global admin | `{ total, admins }` over every account                                                                           |
| POST   | `/api/users/admin/people/names`               | global admin | Names for at most 100 ids (journals)                                                                             |
| GET    | `/api/users/admin/people/:id/profile-changes` | global admin | Profile edit history, newest first: the fields changed, never the values                                         |
| PATCH  | `/api/users/:id/admin`                        | global admin | Set/clear admin flag                                                                                             |
| GET    | `/api/users/admin/platform`                   | global admin | Get platform config                                                                                              |
| PATCH  | `/api/users/admin/platform`                   | global admin | Update platform config                                                                                           |
| GET    | `/api/version`                                | none         | App version + platform gates                                                                                     |

### Payments

| Method | Path                                                  | Auth             | Description                                                                                                                                         |
| ------ | ----------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/payments/onboarding`                            | JWT              | Start Stripe Connect onboarding                                                                                                                     |
| GET    | `/api/payments/connect-status/:associationId`         | JWT              | Stripe Connect status                                                                                                                               |
| POST   | `/api/payments/connect-dashboard-link/:associationId` | JWT              | Stripe Dashboard link                                                                                                                               |
| POST   | `/api/payments/create-checkout-session`               | InternalSecret   | Create Checkout session (social-service only)                                                                                                       |
| POST   | `/api/payments/cancel-request`                        | InternalSecret   | Cancel a replaced payment request (social-service only)                                                                                             |
| POST   | `/api/payments/request-state`                         | InternalSecret   | Read a payment request's state (social-service only: a retry's settle, and `POST /api/forms/submissions/:id/confirm-payment` on the payer's return) |
| POST   | `/api/payments/setup-payment-method`                  | JWT              | Setup saved card                                                                                                                                    |
| GET    | `/api/payments/payment-methods`                       | JWT              | List saved cards                                                                                                                                    |
| DELETE | `/api/payments/payment-methods/:id`                   | JWT              | Detach saved card                                                                                                                                   |
| POST   | `/api/payments/charge-saved-method`                   | JWT              | Charge saved card (form)                                                                                                                            |
| POST   | `/api/payments/charge-product-saved-method`           | JWT              | Charge saved card (product)                                                                                                                         |
| POST   | `/api/payments/internal/customer-id`                  | InternalSecret   | Get/create Stripe customer                                                                                                                          |
| POST   | `/api/payments/webhook`                               | Stripe signature | Stripe webhook handler                                                                                                                              |

---

## social-service (port 3014)

### Posts

| Method | Path                                           | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/posts`                                   | Paginated feed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| POST   | `/api/posts`                                   | Create post                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| GET    | `/api/posts/:postId`                           | Get post                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| PATCH  | `/api/posts/:postId`                           | Update post                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| DELETE | `/api/posts/:postId`                           | Delete post                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| POST   | `/api/posts/:postId/reactions`                 | Add/toggle reaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| POST   | `/api/posts/:postId/comments`                  | Add comment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| PATCH  | `/api/posts/:postId/pin`                       | Pin the post in ONE space, body `{ spaceId }`, REQUIRED (a `400` without it, since floor `1.6.6`) (WP-PIN): the platform admin, or `MODERATE` in that space's BDE; typed 409 `space_pin_limit` / `post_not_in_space`, 403 `space_pin_forbidden` (checked FIRST: same answer whether the post exists or not), 404 `post_not_found`, and `space_not_found` to the admin only ([spaces-and-audiences-reform](../spaces-and-audiences-reform.md#11-wp-pin---a-pin-is-a-promotion-per-space-not-a-global-flag-decided-2026-11-03)) |
| PATCH  | `/api/posts/:postId/unpin`                     | Unpin the post from ONE space, body `{ spaceId }`; same tier and refusals                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| GET    | `/api/posts/space-pins/:spaceId`               | The governor's pins of a space: `{ postId, pinnedAt, state }`, `shown` (the 3 readers see first) then `pending` ("en attente")                                                                                                                                                                                                                                                                                                                                                                                                |
| POST   | `/api/posts/users/:userId/follow`              | Ask to follow a person: a `pending` request (`{ ok, status }`); 404 `FOLLOW_TARGET_NOT_FOUND` for an id that names no person, 403 `FOLLOW_BLOCKED` across a block, 409 `FOLLOW_PENDING_LIMIT` at 100 unanswered requests, 429 `FOLLOW_DAILY_LIMIT` at 50 new people a day; throttled per caller ([social-service](../services/social-service-posts.md#a-follow-of-a-person-is-a-request-first))                                                                                                                               |
| DELETE | `/api/posts/users/:userId/follow`              | Unfollow, or withdraw a request                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| GET    | `/api/posts/users/:userId/follow-status`       | `{ following, status }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET    | `/api/posts/me/follow-requests`                | Requests waiting for the caller's answer (`limit` <= 100, `offset`)                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| GET    | `/api/posts/me/follow-requests/count`          | `{ pending }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| POST   | `/api/posts/me/follow-requests/:userId/accept` | Accept (404 when none pending); tells the asker                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| POST   | `/api/posts/me/follow-requests/:userId/refuse` | Refuse: deleted, nobody told (404 when none pending)                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| GET    | `/api/posts/me/follow-requests/sent`           | The caller's unanswered requests (withdraw with `DELETE users/:userId/follow`)                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET    | `/api/posts/me/followers`                      | The caller's accepted followers, most recently accepted first; `createdAt` is the acceptance (`limit` <= 100, `offset`)                                                                                                                                                                                                                                                                                                                                                                                                       |
| DELETE | `/api/posts/me/followers/:userId`              | Remove a follower: deleted, nobody told (404 when not one)                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| GET    | `/api/posts/me/bells/:kind/:targetId`          | The caller's bell on one account, `kind` `user` or `association`: `{ level }`, `all` (posts and lives, the default) when none is stored ([engagement](../engagement.md#the-bell---data-model-and-how-it-combines-with-categories-and-mutes))                                                                                                                                                                                                                                                                                  |
| PUT    | `/api/posts/me/bells/:kind/:targetId`          | Set it, body `{ level }` (`all`, `lives`, `none`); idempotent; 400 `BELL_INVALID`, 404 `BELL_TARGET_NOT_FOUND` for an association that does not exist or a person the caller does not follow (accepted)                                                                                                                                                                                                                                                                                                                       |

### Channels

| Method | Path                                                                                                                                  | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/channels/workspaces`                                                                                                            | Create workspace                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| GET    | `/api/channels/workspaces/user/me`                                                                                                    | List caller's workspaces (each carries `viewerCanManage`: true iff the caller holds MANAGE_WORKSPACE, used to gate admin controls)                                                                                                                                                                                                                                                                                                                                            |
| GET    | `/api/channels/workspaces/by-slug/:slug`                                                                                              | One workspace with its readable channels, members and roles. **Members only**, and channels are projected rather than returned as entities. That projection was what kept `channels.masterSecret` off the wire; migration 041 dropped the column outright, so there is no longer a secret to leak, and the projection stays as the narrow contract                                                                                                                            |
| DELETE | `/api/channels/workspaces/:workspaceId`                                                                                               | Delete a community for every member, irreversibly. MANAGE_WORKSPACE only, and the body must carry `{confirmationName}` equal to the community's name - `WORKSPACE_CONFIRMATION_MISMATCH` otherwise, which is also what an older client gets, since it sends no such field                                                                                                                                                                                                     |
| GET    | `/api/channels/workspace/:workspaceId/user/me`                                                                                        | List channels for caller                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| POST   | `/api/channels/workspaces/:workspaceId/leave`                                                                                         | Leave a community. Refuses the sole admin (`WORKSPACE_WOULD_HAVE_NO_ADMIN`); the last member leaving deletes the community                                                                                                                                                                                                                                                                                                                                                    |
| POST   | `/api/channels/workspaces/:workspaceId/members/:userId/removal-released`, `/api/channels/:channelId/members/:userId/removal-released` | The actor of a removal RELEASES the key-group Remove it claimed and knows it did not commit; `?actorDevice=` (the releasing device) required, same permission as the removal, `409` while the person is still in the scope, `503` when it cannot be announced, throttled per user (60/min). Publishes `channel.member.removal-released` with `releasedBy` and `releasedByDevice` ([channel-encryption](channel-encryption.md#the-actor-of-a-removal-commits-it---2026-10-27)) |
| DELETE | `/api/channels/workspaces/:workspaceId/members/:userId`                                                                               | Kick. Consults the TARGET's roles, same refusal. Optional `?actorDevice=` names the device that commits the key-group Remove, echoed in the broadcast                                                                                                                                                                                                                                                                                                                         |
| POST   | `/api/channels/workspaces/:workspaceId/invites`                                                                                       | Returns THE live invite (`{token, expiresAt, maxUses, uses}`), minting one if none. `rotate: true` revokes the live token and mints its replacement - the only way to get a new one                                                                                                                                                                                                                                                                                           |
| GET    | `/api/channels/workspaces/:workspaceId/distribution-group`                                                                            | The community's Graine key-distribution group + its latest GroupInfo, for external join. **Members only** - the GroupInfo IS the capability. `groupInfo: null` means nobody has initialised the MLS group yet; `WORKSPACE_HAS_NO_DISTRIBUTION_GROUP` means there is no group at all                                                                                                                                                                                           |
| POST   | `/api/channels/workspaces/:workspaceId/distribution-group/group-info`                                                                 | Publish a committed GroupInfo (`{groupInfo, baseEpoch}`). Members only, monotonic - `{stored: false}` is a refused regression, not a failure. Answers `{stored, publisherActive}`: the same call puts the publishing device into the group's delivery roster, and that half can be refused on its own (revoked device, no key package) without the store having failed                                                                                                        |
| POST   | `/api/channels/graine/live-sessions`                                                                                                  | Of the Graine sessions the device holds (`{sessionIds}`, at most 500 - a longer list is REFUSED, never truncated), which are still named by a stored message OR are the session of a current sealed state record the caller may read: `{live, retentionDays}`. Scoped to the caller's communities. What keeps the seed retention window identical to the messages' one without a second clock; `retentionDays` travels back so the client holds no copy of it                 |
| GET    | `/api/channels/workspace/:workspaceId/state-records`                                                                                  | The SEALED community state records the caller may read (sealed-names, slice E1a, read-only): the community's and the roles' to a member, a salon's under `channelIsListedFor` (a reader, or a community manager who has not joined). Only `current` rows; ciphertext and clear columns, never a seed or a plaintext. Nothing writes a record until E1b ([design](sealed-names-slice-e1-design.md))                                                                            |
| GET    | `/api/channels/invites/:token`                                                                                                        | Preview a community invite                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| POST   | `/api/channels/invites/:token/accept`                                                                                                 | Join through an invite. Refuses a community with no members left (`WORKSPACE_HAS_NO_MEMBERS`)                                                                                                                                                                                                                                                                                                                                                                                 |
| POST   | `/api/channels`                                                                                                                       | Create channel                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| POST   | `/api/channels/:channelId/messages`                                                                                                   | Send encrypted message                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| POST   | `/api/channels/:channelId/members/invite`                                                                                             | Invite user                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| POST   | `/api/channels/:channelId/members/leave`                                                                                              | Leave a **private** channel (400 on a public one)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| POST   | `/api/channels/:channelId/messages/:messageId/pin`                                                                                    | Pin message                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| POST   | `/api/channels/:channelId/messages/:messageId/reactions`                                                                              | Toggle the caller's emoji reaction                                                                                                                                                                                                                                                                                                                                                                                                                                            |

### Forms

| Method | Path                          | Description                                                                                                                                                                                  |
| ------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/forms`                  | Create form                                                                                                                                                                                  |
| GET    | `/api/forms`                  | List caller's forms                                                                                                                                                                          |
| GET    | `/api/forms/:id`              | Get form definition                                                                                                                                                                          |
| POST   | `/api/forms/:id/submit`       | Submit form                                                                                                                                                                                  |
| GET    | `/api/forms/:id/submissions`  | List submissions (owner only)                                                                                                                                                                |
| GET    | `/api/forms/:id/held-answers` | An anonymous form's answers waiting for their batch, and the batch size (managers only; [forms](../frontend/modules/forms.md#an-anonymous-forms-answers-are-released-in-batches-2026-11-21)) |
| POST   | `/api/forms/:id/image`        | Upload form banner image                                                                                                                                                                     |

### Bookings

`/api/bookings/*`: see [bookings-chantier](../bookings-chantier.md#wp-b3-as-built-2026-10-17), the only copy of the routes and their refusal codes.

### Lives

`/api/lives/*` and `GET /api/media/public/live/:liveId/:name` (no token, cached by nginx): see [lives](../services/lives.md), the only
copy of the routes and their refusal codes. Every one is a 404 unless `LIVE_ENABLED=true`.

### Associations

| Method | Path                                                 | Description                 |
| ------ | ---------------------------------------------------- | --------------------------- |
| GET    | `/api/associations`                                  | List all associations       |
| GET    | `/api/associations/:id`                              | Get association             |
| POST   | `/api/associations`                                  | Create association (admin)  |
| PATCH  | `/api/associations/:id`                              | Update association          |
| POST   | `/api/associations/:id/members`                      | Add member                  |
| POST   | `/api/associations/:id/events`                       | Create calendar event       |
| POST   | `/api/associations/:id/products`                     | Create product              |
| POST   | `/api/associations/:id/products/:productId/checkout` | Stripe checkout for product |
