# chat-delivery-service - the HTTP API: devices, groups, membership, refusals

## Purpose

The public routes of `chat-delivery-service` that register devices and key packages, create and
read groups, and read or write rosters, plus the three rules every route shares: stable refusal
codes, no platform-admin bypass, declared path parameters. Message, relay and invitation routes are
on [chat-delivery-api-messaging](chat-delivery-api-messaging.md); locks, calls, internal routes and
settings on [chat-delivery-internal](chat-delivery-internal.md). Push, link preview and PIN routes
have their own pages from the [chat-delivery](chat-delivery.md) index.

## Where it lives

| Thing | Path (under `apps/chat-delivery-service/src/`) |
| --- | --- |
| Controllers | `controllers/{devices,groups,members,messaging,invitations,locks,calls}.controller.ts` |
| Session guard | `guards/header-auth.guard.ts` (`HeaderAuthGuard`), `guards/user-throttler.guard.ts` |
| Group authorization | `utils/group-membership.ts` (`assertCallerActsOnGroup`, `assertCallerHoldsSeat`, `callerSeatStanding`) |
| Refusal registry | `utils/refusal-codes.ts` (`RefusalCode`, `refusalBody`) |
| Path parameter declarations | `common/route-params.ts`, `route-params.coverage.spec.ts` |
| Sealed names | `utils/sealed-group-name.ts` |
| Frontend mirror | `frontend/src/lib/utils/refusalCodes.ts`, `frontend/src/lib/mls-client/mlsDeliveryApi.ts` |

Every route is under the global prefix `/api` (`main.ts`). The session routes sit behind nginx, which
sets `X-User-Logged-In`, `X-User-Id` and a per-minute HMAC token.

## How it works today

### Authentication of a session route

`HeaderAuthGuard` first requires `INTERNAL_SHARED_SECRET` (unset: every guarded request is a 500, never
a 401), then `X-User-Logged-In: true`, a non-empty `X-User-Id` (lowercased), and the HMAC nginx
mints for that user (`guards/internal-token.ts`). Routes that must be counted per user add
`UserThrottlerGuard` with a `@Throttle` limit.

### Device routes (`devices.controller.ts`)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/mls/register-device` | register a device's static key package; refuses an account over `MAX_DEVICES_PER_USER` (15 live devices) |
| POST | `/api/mls/register-device/prekeys` | bulk-upload one-time key packages |
| PATCH | `/api/mls/devices/:userId/:deviceId/metadata` | device name, OS, version |
| GET | `/api/mls/devices/:userId/:deviceId/key-package` | claim a consumable key package; `?peek=1` only reads whether the device is published and claims none ([key-package-pool](../protocols/key-package-pool.md)) |
| GET | `/api/mls/devices/:userId/:deviceId/signature-keys` | `{ keys }`, every MLS signature key the device ever published, oldest first, plus the key of its current static package; an empty list, never a 404 |
| GET | `/api/mls/devices/:userId` | list a user's devices |
| GET | `/api/mls/devices/:userId/:deviceId/revoked` | whether the device id is on the denylist (gates the local wipe) |
| GET | `/api/mls/devices/:userId/:deviceId/prekeys/count`, `.../prekeys/list` | remaining and published one-time key package ids |
| POST | `/api/mls/devices/:userId/:deviceId/prekeys/prune` | delete targeted orphaned one-time key packages |
| DELETE | `/api/mls/devices/:userId/:deviceId/prekeys` | purge all one-time key packages of a device |
| DELETE | `/api/mls/devices/:userId/:deviceId` | delete the device and its data |

An upload (both routes) reads every package's clear leaf (`utils/key-package-leaf.ts` on
`utils/mls-tls.ts`). The whole batch is refused `400 KEY_PACKAGE_IDENTITY_INVALID`, with a `[DEVICE_KEY] REFUSED`
line at ERROR, when a package does not parse or its BasicCredential identity is not `userId:deviceId`.
Each key read is appended to `device_signature_key` (unique on `(userId, deviceId, signatureKey)`,
never updated) before the packages are stored, so a failed upload is retried whole.

### Group routes (`groups.controller.ts`)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/mls/groups` | create the group record; a group `name` in the body is refused `400 GROUP_NAME_REFUSED` |
| GET | `/api/mls/groups/:groupId` | metadata; `name` is always `''` for a group |
| PATCH | `/api/mls/groups/:groupId/image` | set or clear the avatar |
| DELETE | `/api/mls/groups/:groupId` | soft-delete (tombstone) |

There is no rename route: the server knows no group's name (`servedConversationName`), members carry
it in their frames ([sealed-names](../protocols/sealed-names.md)).

### Membership routes (`members.controller.ts`)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/mls/users/:userId/groups` | the user's groups |
| GET | `/api/mls/users/:userId/ended-groups` | the conversations that ended since this device's cursor ([endings feed](notification-banners-read-elsewhere.md#a-conversation-that-ended-while-the-app-was-closed-the-endings-feed)) |
| POST | `/api/mls/users/:userId/ended-groups/ack` | moves this device's endings cursor |
| GET, POST | `/api/mls/users/:userId/dismissed-groups` | list, mark dismissed |
| DELETE | `/api/mls/users/:userId/dismissed-groups/:dismissedGroupId` | un-dismiss |
| POST | `/api/mls/groups/:groupId/members` | write an admitted person's device rows (`409 MEMBER_NOT_ADMITTED` otherwise); enrols only the group's recorded creator, into an empty roster |
| GET | `/api/mls/groups/:groupId/user-members` | user-level roster; `?withSeatGeneration=1` answers `{ seatGeneration, members }` |
| GET | `/api/mls/groups/:groupId/members` | active device members |
| GET | `/api/mls/groups/:groupId/exclusions` | exclusion windows of the current members, for history answers ([history-reconciliation](../protocols/history-reconciliation.md)) |
| POST | `/api/mls/group-rosters` | rosters of up to `GROUP_ROSTERS_MAX_GROUPS` (200) groups in one read |
| GET | `/api/mls/groups/:groupId/revoked-leaves` | `{ revoked, held }`, see below |
| POST | `/api/mls/groups/:groupId/revoked-leaves` | which of up to `REVOKED_LEAVES_MAX_IDENTITIES` (1000) leaf identities belong to a revoked device |
| DELETE | `/api/mls/groups/:groupId/members/:userId` | remove a user from a group |
| POST | `/api/mls/groups/:groupId/join-requests/:userId/decline` | decline a join request of an awaiting seat |

**`group-rosters`.** Body `{ groupIds }`, answer `{ rosters: { [groupId]: userId[] }, refused, revoked }` from
one `dm_group_members ... WHERE groupId IN (...)` query. A group the caller holds no roster row in (or
that does not exist) is listed in `refused`, so a refusal and an absent group read alike. `revoked`
names, per answered group, the `userId:deviceId` of every active revocation among its roster users,
read in one `revoked_device` query. The client chunks at the same constant (`mlsDeliveryApi.ts`) and
treats the batch as "which groups need no work" only: a group with a stray leaf is decided again on
its single `GET user-members` right before the commit.

**`revoked-leaves`.** `GET` answers `held` (canonical `userId:deviceId` of every ACTIVE device row of
the group, user half lowercased) and `revoked` (revocations among `held` and among the devices
`dm_revoked_device_groups` recorded); a pending device id is never disclosed. More than
`REVOKED_LEAVES_LIST_MAX` (5000) rows is `413` and the client posts the whole tree. `POST` takes
leaf identities, each validated as `userId` + `deviceId` (one outside `libs/contracts/leaf-identity.cases.json`
is skipped and counted, never a refusal of the batch). Both are admitted members only, throttled per
user (`REVOKED_LEAVES_LIMIT_PER_MINUTE`, 600). See [mls-protocol](../protocols/mls-protocol.md).

### A route keyed by a group id asks the group

`HeaderAuthGuard` says who is asking; `assertCallerActsOnGroup` (`utils/group-membership.ts`) says
whether that person may act on THIS group. It gates the group's metadata and lifecycle routes, the
add-lock, the device-membership deletions and the history and base-refresh routes.

- An admitted member passes. No seat (never a member, removed, group absent or tombstoned, or id not
  a uuid) is `403 NOT_A_MEMBER`, the same for an unknown and a known id. A seat awaiting admission is
  `409 awaiting_admission`. A key-distribution group answers from its active device rows.
- Photo and delete-for-everyone refuse a key-distribution group to every caller (`403
  KEY_DISTRIBUTION_GROUP`, after the membership check): its lifecycle is the internal
  `mls/distribution-groups` routes'.
- A member ending ANOTHER user's device row (`DELETE device-memberships/...`) may end only a row that
  is not `active`, and never in a key-distribution group; the condition rides the delete itself
  (`status <> 'active'`) so the statements keep the delete order of `utils/seat-eviction.ts`. A row left
  behind is `403 MEMBERSHIP_NOT_ALLOWED` and the transaction rolls back.
- The group's recorded creator (`createdBy`) may end a live conversation that has NO seat at all and
  no device of another account (the leftover of a creation that failed between `POST mls/groups` and
  `registerMember`). The condition is read twice, the second time under the group's seat lock inside
  the tombstoning transaction (`tombstoneGroupsIf`, `utils/group-purge.ts`).
- A tombstoned group is read as absent from its `deletedAt`, so a replayed delete is the `403` the client's
  owed-exit drain reads as done.

## Refusal codes

A refusal's `message` is dev-facing English; a client keys on the body's `code`, built by
`refusalBody(code, message, extra)` from the one registry `utils/refusal-codes.ts`, and words it
through Paraglide in `frontend/src/lib/utils/refusalCodes.ts` (`describeRefusalCode`). Codes are
additive: the old `message` text stays beside the code.

| Group | Codes (status) |
| --- | --- |
| Devices | `DEVICE_REVOKED` (403), `DEVICE_REVOKED_BY_OWNER` (403, no cure on this device), `DEVICE_LIMIT_REACHED` (400, terminal), `KEY_PACKAGE_IDENTITY_INVALID` (400) |
| Membership | `NOT_A_MEMBER`, `MEMBERSHIP_NOT_ALLOWED`, `USER_BLOCKED` (neutral: never who blocked whom), `KEY_DISTRIBUTION_GROUP`, `REVIEW_COHORT_BOUNDARY` (403); `MEMBER_NOT_ADMITTED`, `SEAT_CLAIM_OVERTAKEN`, `SEAT_CHANGED`, `DEVICE_PURGE_CONTENDED` (409) |
| Invitations | `INVITE_INVALID` (404), `INVITE_NOT_A_GROUP`, `NO_ACTIVE_DEVICE` (400) |
| Welcome | `WELCOME_TARGET_UNKNOWN` (404), `WELCOME_TARGET_NOT_MEMBER` (403) |
| Conversations | `GROUP_NAME_REFUSED`, `SELF_CONVERSATION*`, `DIRECT_CONVERSATION_EXISTS` |
| PIN | `PIN_INCORRECT` (403), `PIN_NOT_SET` (400) |
| Calls | `CALLS_DISABLED`, `CALLS_VIDEO_DISABLED`, `GROUP_CALLS_DISABLED`, `GROUP_CALL_CLIENT_TOO_OLD`, `GROUP_CALL_RELAY_UNAVAILABLE` (503/502), `GROUP_CALL_ROOM_FULL` (409) |
| Throttle | `RATE_LIMITED` (429, `retryAfterMs`) |

Core-service keeps its own registry (`src/common/refusal-codes.ts`), social-service its own
([social-service](social-service.md)). Not coded on purpose: header and shape validation (a client
bug), shared-secret guards, push-token and link-preview failures.
Worded but waiting for a caller that types the refusal: `NOT_A_MEMBER` on notification settings, `USER_BLOCKED` on add-member, `ADMIN_SELF_DEMOTE` (no admin screen calls it).

## No platform-admin bypass on conversation data

A platform global admin (`X-Global-Admin: true`) is a user like any other on a person's
conversations: it cannot list another person's groups, read a roster it is not on, change rosters,
mint or settle invitations on a group it is not in, read history, fetch or acknowledge another
person's queue, register a device or publish key packages under another account, administer another
person's devices, or touch another person's PIN. A non-member admin gets the refusal any non-member gets.

The one handler that reads the header is `GET mls/admin/storage` (`admin-storage.controller.ts`), which
answers aggregates only (disk, table sizes, row counts, Redis, the media bucket), never a person.

## Path parameters are declared

Each controller declares its path parameters with `@RouteParams`; a global guard (`RouteParamsGuard`,
registered through `APP_GUARD` in `common/route-params.ts`) answers `400` naming the parameter when
a `uuid` is not one, before any other guard. The mechanism and its reasons are social-service's
([social-service](social-service.md)).

| Name | Kind | Why |
| --- | --- | --- |
| `groupId`, `scopeId` | `uuid` | `dm_groups.id` is minted here; a salon's `channel_<id>` travels in bodies and push data, never in a path |
| `sessionId` | `uuid` | the internal sign-out route |
| `dismissedGroupId` | `opaque` | `user_dismissed_groups.groupId` is text; the un-dismiss route accepts any id |
| `userId`, `targetUserId`, `deviceId`, `token`, `scope`, `departure`, `mediaId` | `opaque` | identity-provider subject, client-built device id (`libs/contracts/device-id.json`), invitation token, enum, integer, media id: each judged by its handler |

## Rules in force

- "The row is not there" is a `404`, never a 400, because `DEVICE_LIMIT_REACHED` is a terminal 400 and
  a client must tell terminal from retryable without reading prose.
- A key package must name the device uploading it, because a package that names another identity would be
  added to a group as someone else.
- A signature key is kept for ever (`device_signature_key`, never updated), because a member verifies a
  relayed seed's endorsement after its minter's device has left the tree.
- An absent caller is refused `401`, never a pass: `assertCallerOwnsUserId`, `assertCallerIsGroupMember`
  and `assertCallerMayMutateMembership` take no admin parameter and no missing-header branch; a route
  reading many rosters carries no wildcard for an unidentified caller.
- A name means one thing in the whole service (`groupId` is a uuid everywhere; the un-dismiss route's
  parameter is `dismissedGroupId`), because the coverage spec holds one kind per name.
- A malformed uuid path is `400` before `HeaderAuthGuard`, the secret checks and the throttle, because
  a malformed path is refused whoever asks.
- A code is a contract: a rename is a new code plus the old one kept until `minClientVersion` drops
  every client that reads it, because older clients read the status and prose they always read.
- A server without `group-rosters` (404) leaves the client removing nobody in those groups; there is no
  per-roster fallback, because that would be silent the day the batch broke. Deploy the server before the client.
- Every `mls/*` route that makes another member's device act checks the group (see the messaging page),
  because a login alone does not prove a seat.

## How to verify

- `no-admin-bypass.spec.ts`: walks the route metadata of every controller `AppModule` registers and the
  source for the header name; only `admin-storage.controller.ts` may read it; a missing caller is 401.
- `groups.controller.authz.spec.ts`, `addLock.onePolicy.spec.ts`, `groupEnds.onePolicy.spec.ts`: the
  group gate and the creator exception.
- `members.controller.group-rosters.spec.ts`, `members.controller.revoked-leaves.spec.ts`: rosters,
  refusals per group, revoked leaves.
- `devices.controller.not-found.spec.ts`, `devices.controller.live-cap.spec.ts`, `key-package-leaf.spec.ts`.
- `route-params.coverage.spec.ts`, `groups.route-params.http.spec.ts`: every parameter named, `400` over HTTP.
- `refusal-codes.spec.ts` here; `frontend/src/lib/utils/refusalCodes.test.ts` fails when a code is neither
  worded nor declared `TYPED_ELSEWHERE_CODES`.

## See also

- [chat-delivery](chat-delivery.md) (index), [chat-delivery-api-messaging](chat-delivery-api-messaging.md),
  [chat-delivery-internal](chat-delivery-internal.md)
- [mls-protocol](../protocols/mls-protocol.md), [key-package-pool](../protocols/key-package-pool.md)
- [nestjs-framework](nestjs-framework.md)

## Per-group reads revalidate, and what that saves (measured 2027-01-02)

`users/:id/groups`, `groups/:id/user-members`, `.../revoked-leaves` and `.../exclusions` answer
`Cache-Control: private, no-cache` with Express's ETag (`utils/revalidate.ts`, asserted by
`members.controller.revalidate.spec.ts`). `no-cache` is "store, then ask before every reuse", never
`max-age`: the guard, the membership check and the DB read still run, so a refusal still wins. A 304
saves wire bytes, not server reads. `groups/:id` carries no header on purpose: its `Date` is the
server's clock now. The `revoked-leaves` POST goes to `?by=body`, because an unsafe method drops the
stored GET of the same URL (RFC 9111 section 4.4).

The three `users/:id/groups` reads of one boot are not merged: the sweeps purge on absence, so none
may read a snapshot older than its own pass.

**Telling a phone apart in a later reading.** Its reads no longer say `tauri-plugin-http`; its writes
still do. A read carries the WebView's user agent and, if sent, a `tauri.localhost` referer: look for
`; wv)` on Android and a WebKit agent without `Safari/` on iOS, or match the address of that phone's
`POST`s. Confirm which of these the log shows on the first phone reading.

**Production 1.12.5**, the frontend's access log (the delivery log holds no status), 2027-01-01 00:16Z
to 2027-01-02 09:47Z (33.5 h). "Native" is the user agent `tauri-plugin-http` (every phone and desktop
build). "Client" is address plus user agent, so two devices behind one address count once.

| `GET` | requests / distinct URLs (client+URL) | 304 | native: 304 | web: 304 |
| --- | --- | --- | --- | --- |
| `users/:id/groups` | 2305 / 98 (171) | 1176 | 0 of 1108 | 1176 of 1197 |
| `groups/:id/user-members` | 88 / 5 (9) | 32 | 0 of 54 | 32 of 34 |
| `groups/:id/revoked-leaves` | 248 / 22 (169) | 4 | 0 of 243 | 4 of 5 |
| `groups/:id` | 40 / 6 (7) | 0 | 0 of 40 | none sent |
| `groups/:id/exclusions` | 0 | - | - | - |
| `devices/:u/:d/key-package`, claiming | 0 (34 peeks) | - | - | - |

- **The native apps never revalidated**: `plugin-http` has no HTTP cache. 958 of the 1108
  `users/:id/groups` reads repeated a URL and got a 200 of the same size. Fixed by sending the delivery
  client's reads through the WebView ([mobile](../frontend/mobile.md#the-delivery-clients-reads-are-the-webviews-too-2027-01-02)).
- `groups/:id` repeated 33 times, 23 of them within 10 minutes: the recovery seam asking again for a
  group not ready, by design. The 2026-12-16 baseline (another window, so not comparable one to one)
  was 2056 requests for 730 URLs.
- No `key-package` claim at all in the window, and every one of the later roster reads was a peek: the
  spent-package loop had nothing to spend.

**Dev**, same day, 08:32Z to 09:50Z: web `revoked-leaves` 43 of 45 answered 304 beside 163 `?by=body`
POSTs (native 0 of 70); web `users/:id/groups` 18 of 21; web `user-members` 12 of 12; `exclusions` 2
requests for 2 URLs; no `key-package` claim.
