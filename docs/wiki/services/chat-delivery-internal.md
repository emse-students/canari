# chat-delivery-service - locks, calls, internal routes and settings

## Purpose

The add-lock routes, the call setup routes, the service-to-service routes other services call, the
health probe and the environment variables of `chat-delivery-service`. It is not the call media
plane (that is [call-service](call-service.md)) nor the public message routes
([chat-delivery-api-messaging](chat-delivery-api-messaging.md)).

## Where it lives

| Thing | Path (under `apps/chat-delivery-service/src/`) |
| --- | --- |
| Add-lock | `controllers/locks.controller.ts`, `utils/add-lock.ts` |
| Calls | `controllers/calls.controller.ts`, `controllers/cloudflare-sfu.controller.ts`, `services/calls.service.ts`, `services/cloudflare-sfu.service.ts`, `services/turn-usage-meter.service.ts`, `utils/calls-mode.ts` |
| VoIP push | `services/apns-voip.service.ts` |
| Internal routes | `controllers/internal.controller.ts` (`@Controller('internal')`), `internal/*.ts` (clients of core, media and social) |
| Account erasure coverage | `utils/account-erasure-coverage.ts` |
| Health | `controllers/health.controller.ts` |

## How it works today

### Distributed add-lock

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/mls/add-lock` | acquire the group's add-lock for the calling device (an admitted member's); `{ acquired: true, token }` or `{ acquired: false, retryAfterMs }` |
| DELETE | `/api/mls/add-lock` | release it by `token`; a body with no token takes the legacy owner-only release |

The lock is one Redis key `SET ... EX 30 NX` (`ADD_LOCK_TTL_SEC`); a refusal answers the key's remaining
life (`PTTL`), the server's own fact. The PushSecret route `mls/push/acquire-add-lock` is the second
door onto the same lock (`utils/add-lock.ts`). Both doors check the group with `assertCallerActsOnGroup`.

### Calls (`calls.controller.ts`)

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/calls/initiate` | verify membership, bind the room id to the group and its caller (Redis `call:room:<id>`, TTL = 60 s ring window + 4 h), return a room token (HS256, 5 minutes, signed with `CALL_ROOM_SECRET`), the room id and `ringTimeoutMs`; `403 USER_BLOCKED` when a block stands between caller and the other member |
| GET | `/api/calls/room-token` | a recipient's room token: 403 for a room bound to another group, `403 USER_BLOCKED` for a block set while it rang, `410` for an unknown or expired room or after the ring window |
| GET | `/api/calls/ice-servers` | ICE servers; STUN only, with a typed `turn: { status: 'unavailable', code }`, when the month's metered egress reached `CLOUDFLARE_TURN_MONTHLY_BUDGET_GB` (`TURN_BUDGET_REACHED`) or the meter is unconfigured or unreadable (`TURN_METER_UNAVAILABLE`) |
| POST | `/api/calls/ring` | open the room's 60 s answer window (`call:room:<id>:answer_by`, one `SET NX`; once, from its caller only), then fan out an incoming-call ring to the group's members |
| POST | `/api/calls/ring-end` | stop the ring everywhere (reason answered, cancelled or ended) |
| POST | `/api/mls/push/call-answered` | an answer given on a native ring, posted at the tap with the device's PushSecret (`PushSecretGuard`), never a session; it holds the call for that user while the app opens |
| GET | `/api/calls/answered-on-ring` | the caller's question when its ring window closes empty: `{ waitMs }` or `{ waitMs: null }` (missed) |
| POST | `/api/calls/presence` | a device reports in a call (`call:user_active:<user>`): one claim at call start, one clear at call end; the claim carries a backstop lease of 4 h (`USER_CALL_PRESENCE_BACKSTOP_SEC`) |
| GET | `/api/calls/ongoing` | the group call of `groupId` this member may join now, or `{ ongoing: null }` |
| POST | `/api/internal/calls/:roomId/room-empty` | call-service only (bearer signed with `CALL_ROOM_SECRET`): a group room emptied, end every member's ring |
| GET | `/api/calls/sibling-status` | whether another device of the account is in a call; its only consumer is the sibling toast, asked at a session start and when told: setting or clearing a device's presence publishes one `calls.sibling.changed` frame (`tellSiblingsCallChanged`, never failing the write), the socket reopening asks too, and a bare web focus asks nothing (`siblingCallSignal.ts`) |
| POST, PUT, GET | `/api/calls/sfu/session`, `/tracks`, `/renegotiate`, `/roster`, `/leave` | the Cloudflare Realtime proxy of a group call whose room says `mode: cloudflare`: a seat per user claimed with the room token, every pull checked against the room's seats; `503/502 GROUP_CALL_RELAY_UNAVAILABLE`, `409 GROUP_CALL_ROOM_FULL` |

**Kill switch.** `initiate`, `room-token`, `ring` and `ice-servers` read `platform_config.calls_mode`
(core-service's row, plain SQL, on every request, never cached): `off` answers `403 CALLS_DISABLED`,
`audio` answers a video ring `403 CALLS_VIDEO_DISABLED`. A group call has no switch of its own since
2026-12-27 (`403 GROUP_CALLS_DISABLED` is no longer raised). `ring-end`, `presence` and `sibling-status` are never gated.

**Sibling status.** A presence claim is believed only while its claimant device's gateway presence key
`user:online:<user>:<device>` exists and the call it names still has its room binding. A claim whose
device is offline is kept (bounded by the 4 h backstop); one whose room binding is gone is deleted.

**TURN meter.** `TurnUsageMeter` reads the account-wide egress from Cloudflare analytics
(`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_TURN_ANALYTICS_TOKEN`); no TURN credential is issued without a
readable budget. The room id returned by `initiate` IS the `callId` of every other call route, the SFU
and call-service's records, so logs join on it ([call-service](call-service.md)).

### Internal routes (`controllers/internal.controller.ts`)

All sit under `/api/internal`, are not exposed through nginx, and take the header `X-Internal-Secret`
compared in constant time with `INTERNAL_SECRET` (an empty secret refuses everything with `403`).
They carry no session credential, because a Docker-network call has none.

| Method | Path | Caller | Purpose |
| --- | --- | --- | --- |
| POST | `/api/internal/push/notify` | other services | send a push to a user through `MessagingService.sendPushToUser` (the same send as every push, with its `apns` block); `inline` fields ride together or not at all |
| GET | `/api/internal/mls/devices/:userId/count` | social | `{ count }` of devices inside the retention window, so a key DM is not promised to someone no group will add |
| GET | `/api/internal/users/:userId/holdings` | core | `{ conversations }`, the membership count shown before merging a duplicate account |
| GET | `/api/internal/push/users/:userId/devices/:deviceId` | core | `{ registered, sessionId }`, the first half of core's compare-and-delete on a device's push registration |
| DELETE | `/api/internal/push/users/:userId/sessions/:sessionId` | core | remove the push row that session registered, and optionally the device's stale row only if still bound to what core read (`device`, `ifBoundTo`); idempotent (`removed: 0` is a success) |
| DELETE | `/api/internal/mls/devices/users/:userId/:deviceId/visitor-end` | core | end the device of an ended visitor session: purge, ban as `retired`, signal; idempotent, 2xx only once the ban is written |
| POST | `/api/internal/users/:userId/suspended` | core | publish `{ userId }` on `chat:account_suspended` so every chat gateway closes that account's open sockets (4403 `ACCOUNT_SUSPENDED`); answers `{ receivers }`, a failed publish throws so core reports it and a retry resends ([account-suspension](account-suspension.md#what-the-person-sees)) |
| POST | `/api/internal/presence/shared-conversations` | gateway | which of `userIds` share a live conversation with `viewerId` (admitted seats only, tombstoned excluded); half of the presence audience |
| POST | `/api/internal/mls/distribution-groups` | social | create or return the key-distribution group of a community or private salon (a public salon gets none) |
| GET | `/api/internal/mls/distribution-groups/:scope/:scopeId` | social | the group and its latest GroupInfo; `memberDevices` when `userId` is given |
| POST | `.../distribution-groups/:scope/:scopeId/group-info` | social | publish a GroupInfo after the committer's roster was established (same `storeRefreshedGroupInfo` as the public route) |
| DELETE | `.../distribution-groups/:scope/:scopeId/members/:userId` | social | evict a leaver from memberships, routing set and queue; recorded in `dm_seat_evictions` under the seat lock; two calls per departure (`phase=after_roster_write&departure=<name>` settles it) |
| POST | `.../members/:userId/departures/:departure/cancel` | social | settle a departure abandoned before its roster write |
| DELETE | `.../distribution-groups/:scope/:scopeId` | social | tombstone a going-away scope's group (the ordinary soft delete) |
| DELETE | `/api/internal/users/:userId` | core | account erasure of the chat-delivery half |
| POST | `/api/internal/media-references` | social | which of up to 500 media ids a group avatar cites (`groups.imageMediaId`), live or tombstoned |
| GET | `/api/health` | none | liveness probe |

**Account erasure** is idempotent, because core's queue retries until 2xx and runs it again once every token
expired: it reads no row a previous run deleted to find what else to delete, and cleans the Redis routing
sets by prefix from every group the account is still recorded in. A 1-to-1 DM is fully deleted; in a
multi-member group the user is removed and the group kept; queued APPLICATION messages the account sent
are deleted, queued handshake frames are not (they are the other members' protocol state). Coverage is
table by table in `ACCOUNT_ERASURE_COVERAGE` ([account-erasure](../account-erasure.md)).

### Environment variables

| Variable | Needed | Use |
| --- | --- | --- |
| `POSTGRES_URL` | yes | PostgreSQL connection; startup throws without it |
| `REDIS_HOST`, `REDIS_PORT` | no | Redis (defaults `localhost`, `6379`) |
| `INTERNAL_SHARED_SECRET` | yes | verifies nginx's per-minute user HMAC in `HeaderAuthGuard`; unset, every guarded request is a 500; also signs link-preview tickets |
| `INTERNAL_SECRET` | yes | `X-Internal-Secret` of `/api/internal/*` and of calls this service makes to other services |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | no | Firebase Admin credentials for FCM |
| `FRONTEND_URL`, `ALLOW_ORIGIN` | no | allowed CORS origins (`cors-origins.ts`) |
| `PORT` | no | listen port (default 3010) |
| `CALL_ROOM_SECRET` | for calls | HS256 secret of the 5-minute room token; unset, calls answer 503 |
| `CLOUDFLARE_CALLS_API_TOKEN`, `CLOUDFLARE_TURN_KEY_ID`, `CLOUDFLARE_TURN_TTL_SECONDS` (default 7200), `CLOUDFLARE_TURN_MONTHLY_BUDGET_GB`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_TURN_ANALYTICS_TOKEN` | for TURN and the relay | TURN credentials, monthly egress budget and its meter |
| `APNS_VOIP_KEY_P8`, `APNS_VOIP_KEY_ID`, `APNS_VOIP_TEAM_ID` | no | all three set enable direct VoIP pushes (CallKit) |
| `APNS_VOIP_TOPIC` | no | VoIP topic (default `fr.emse.canari.voip`) |
| `APNS_VOIP_SANDBOX` | no | `true` targets the APNs sandbox (Xcode debug builds only) |
| `MEDIA_SERVICE_URL`, `CORE_SERVICE_INTERNAL_URL`, `SOCIAL_SERVICE_URL` | no | sibling service base URLs (defaults `http://media-service:3011`, `http://core-service:3012`, `http://social-service:3014`) |
| `KLIPY_API_KEY` | no | `GET mls/gifs`; unset, that route answers 503 |
| `GOOGLE_SAFE_BROWSING_API_KEY`, `MIGALLERY_API_URL`, `MIGALLERY_PREVIEW_API_KEY`, `MIGALLERY_API_KEY` | no | link safety and preview |
| `SERVICE_ACCOUNT_USER_ID` | no | the review cohort boundary (`review-cohort.ts`) |
| `QUEUED_PAYLOAD_SHARED_WRITES` | no | shared queued-payload writes (`utils/queued-payload.ts`) |

Secrets are declared in `infrastructure/MIGRATION.md` and the env manifest, never here.

## Rules in force

- Which credential a route takes is part of its contract: internal routes take only `X-Internal-Secret` and session routes
  the user HMAC nginx mints, because a container-to-container call has only the secret and must not forge nginx's headers.
- The secret comparison is constant-time and an empty secret refuses, because an unset secret must not open the routes.
- Every internal write is idempotent and answers 2xx only once done, because the callers' queues retry until truth.
- Eviction from a distribution group is recorded under the group's seat lock, because a seat claimed
  before the eviction must never be written after it.
- A public salon gets no distribution group, because its audience IS the community's group.
- The kill switch is read from the database on every call request, never cached, because a kill must hold from the next request.
- No TURN credential is issued without a readable monthly budget, because relay egress is metered and paid.
- A callee answering on a native ring proves itself with the PushSecret, never a session, because the app may be killed or locked.
- A presence claim is believed only while its device is online and its room bound, because a killed app must be disbelieved with no clock of ours.

## How to verify

- `internal.controller.*.spec.ts` (`account-erasure`, `presence-audience`, `session-end`, `suspension`, `visitor-end`,
  `device-count`, `holdings`, `media-references`, `push`) and `internal.distribution-group.spec.ts`.
- `account-erasure-coverage.spec.ts`: every column has a disposition.
- `calls.service.spec.ts`, `calls.controller.call-answered.spec.ts`, `cloudflare-sfu.service.spec.ts`,
  `turn-usage-meter.service.spec.ts`, `call-ring-payload.spec.ts`.
- `addLock.onePolicy.spec.ts`: both doors, one policy.
- Logs: `[call]`, `[ring]`, `[TURN-METER]` (hourly while calls are open), `[ADD_LOCK]`, `[DISTRIBUTION_GROUP]`, `[AUTH_GUARD]`.

## See also

- [chat-delivery](chat-delivery.md) (index), [chat-delivery-api](chat-delivery-api.md),
  [chat-delivery-api-messaging](chat-delivery-api-messaging.md)
- [call-service](call-service.md), [calls](../frontend/modules/calls.md), [account-erasure](../account-erasure.md)
