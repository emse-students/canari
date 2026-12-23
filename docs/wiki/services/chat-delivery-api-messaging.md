# chat-delivery-service - the HTTP API: messaging, relay routes, invitations

## Purpose

The routes that carry MLS frames (send, commit, Welcome, GroupInfo, history, queue fetch and ack),
the relay routes that make another member's device act, and the invitation and device-membership
routes. It is not the delivery pipeline itself (queue, routing set, push), which has its own pages
from the [chat-delivery](chat-delivery.md) index.

## Where it lives

| Thing                 | Path (under `apps/chat-delivery-service/src/`)                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| Routes                | `controllers/messaging.controller.ts`, `controllers/invitations.controller.ts`                  |
| Logic                 | `services/messaging.service.ts`                                                                 |
| Seat and group checks | `utils/group-membership.ts`                                                                     |
| Salon reader question | `internal/distribution-entitlement.ts` (`isSalonReader`)                                        |
| Client                | `frontend/src/lib/mls-client/mlsDeliveryApi.ts`, `mlsDeliveryHttp.ts` (`deliveryKeepalivePost`) |

All routes are under `/api` and behind `HeaderAuthGuard` ([chat-delivery-api](chat-delivery-api.md)).

## How it works today

### Messaging routes

| Method    | Path                                                                             | Purpose                                                                                                                                                                                                                                                   |
| --------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST      | `/api/mls/send`                                                                  | send an MLS frame: publish to Redis, queue for offline devices; answers `receivedAt`, the `Date` written into every queued copy's `createdAt`                                                                                                             |
| POST      | `/api/mls/commit`                                                                | validate the commit epoch, store it in the commit log, fan out - one atomic call; throttled per user (`MLS_COMMIT_LIMIT_PER_MINUTE`, 600)                                                                                                                 |
| GET       | `/api/mls/commits/:groupId?sinceEpoch=N`                                         | ordered commits to catch a lagging device up                                                                                                                                                                                                              |
| GET       | `/api/mls/commits/:groupId/accepted-at?baseEpoch=N`                              | `{ acceptedAt }`, the log row's `createdAt` of the commit built on epoch N, or `null`; members only, `X-Canari-Device` required                                                                                                                           |
| GET       | `/api/mls/groups/:groupId/own-removal`                                           | the requester's own removal instant (`{ removedAt }`), `null` when none; not membership-gated, because a removed device is who asks                                                                                                                       |
| GET, POST | `/api/mls/group-info/:groupId`                                                   | read the latest GroupInfo for external join; refresh it (membership-gated, monotonic)                                                                                                                                                                     |
| POST      | `/api/mls/welcome`                                                               | deliver a Welcome to one device                                                                                                                                                                                                                           |
| POST      | `/api/mls/welcome-request`, `history-request`, `base-refresh-request`            | relay routes, below                                                                                                                                                                                                                                       |
| POST      | `/api/mls/notify-reaction`                                                       | fire-and-forget reaction push to the message's author; conversation members only                                                                                                                                                                          |
| POST      | `/api/mls/history/batch`                                                         | history for at most `HISTORY_BATCH_MAX_GROUPS` (50) groups; the answer carries `heads`                                                                                                                                                                    |
| GET       | `/api/mls/history/:groupId?after=&until=&limit=`                                 | incremental Redis Stream history; head in `X-History-Head`                                                                                                                                                                                                |
| GET       | `/api/mls/messages/:userId/:deviceId`                                            | queued messages for a device, paged by a keyset cursor (`?cursor=start`, then `X-Pull-Cursor`; `X-Pull-End: 1` ends the pull; a request with no cursor is a 400 `pull_cursor_required`), see [the cursor](../frontend/modules/chat-pull-keyset-cursor.md) |
| POST      | `/api/mls/messages/ack`                                                          | acknowledge received messages                                                                                                                                                                                                                             |
| POST      | `/api/mls/sender-mismatch`, `row-health`, `integrity-finding`, `uninvited-entry` | client reports, below                                                                                                                                                                                                                                     |

**Commit.** An optional `groupInfo` carries the external-join base of the epoch the commit CREATES and
is written in the same transaction as the epoch advance. A resubmission of the exact bytes the log
already holds at that base epoch from the same device is answered `{ accepted: true, duplicate: true }`
and advances nothing. A device under an active revocation is refused `403 DEVICE_REVOKED` before the
lock and before the duplicate answer. An accept names every declared admit it dropped in
`refusedAdmits` (`{ userId, deviceId, reason }`), so the committer sends no Welcome already refused
([mls-protocol](../protocols/mls-protocol.md)).

**Welcome.** A target device no key package names is `404 WELCOME_TARGET_UNKNOWN`; a target off the
roster is `403 WELCOME_TARGET_NOT_MEMBER`.

**History.** Both history routes drop every row inside the READER's withheld windows (the gaps, and in a
group conversation the span before their arrival) ([history-reconciliation](../protocols/history-reconciliation.md)).
`until` is an INCLUSIVE upper bound used as the `XRANGE` end; the head is read (one `XREVRANGE ... COUNT 1`)
only when the caller supplies none. A malformed `after` or `until` is dropped, not rejected.

**Client reports** store nothing or one counted row, and the reporter is always the authenticated user
and device, never a body field. `sender-mismatch` logs `[SENDER_MISMATCH]` when a frame's envelope named
another sender than MLS verified. `integrity-finding` (`fork`, `forged-history`) is for members only and
logs at ERROR (warn when the typed `proven` field is `false`). `row-health` logs episodes of withheld acks
and dropped poison rows. `uninvited-entry` writes one row per kind to `uninvited_entries`, so a repeat is
counted across replicas and deploys; a row that could not be written is logged `NOT COUNTED` at ERROR and
answered `{ recorded: false }` with a 2xx.

### The relay routes ask the group

`history-request`, `base-refresh-request`, `welcome-request` and `notify-reaction` make another member's
device act, or ring its owner, on the caller's word, so each asks the group, not only the login.

- **History and base refresh** go through `assertCallerActsOnGroup` before anything is read from the
  routing set: an admitted member passes, no seat is `403 NOT_A_MEMBER`, a seat awaiting admission is
  `409 awaiting_admission`.
- **The welcome request** is the one route a WAITING seat legitimately calls (a link joiner asks a member to
  let it in), so it uses `assertCallerHoldsSeat`: any roster seat, admitted or awaiting, passes; a caller
  with no seat, or a key-distribution group, gets the same 403. The stored asks are re-checked at the drain
  with `callerSeatStanding` before they are replayed: an entry whose requester holds no seat any more is
  dropped and counted in one `[WELCOME_REQ] ... DROPPED` warn.
- **A reaction** in a salon (`groupId = channel_<id>`, no group of this service) asks social-service through
  `isSalonReader` (`POST /api/internal/channels/:channelId/reader`); `false` is the same 403. An unanswered
  question is the retryable 503 `salon_reader_unavailable`, never a refusal: a salon reaction's push is lost
  while social-service is down, and the loss is logged on both sides (`[SALON_READER]`).
- **The client reads refusals as answers**: `deliveryKeepalivePost` logs every non-2xx with status and code and
  returns a `DeliveryRefusal` (`not_a_member` or `awaiting_admission`) read from the status and the body's
  `code`, never from the message. No caller reads a refusal as an election.

### Invitations and device sync (`invitations.controller.ts`)

| Method | Path                                                     | Purpose                                                                                                                                    |
| ------ | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| POST   | `/api/mls/groups/:groupId/invites`                       | create a shareable invite link (a group chat only)                                                                                         |
| GET    | `/api/mls/group-invites/:token`                          | preview an invite                                                                                                                          |
| POST   | `/api/mls/group-invites/:token/accept`                   | accept: writes a seat awaiting a member's admission                                                                                        |
| GET    | `/api/mls/invitations/pending/:userId/:deviceId`         | pending invitations of a device (conversations only, never a key-distribution group)                                                       |
| GET    | `/api/mls/device-memberships/:userId/:deviceId`          | a device's memberships                                                                                                                     |
| POST   | `/api/mls/invitations/status`                            | report a device's seat `active` or `pending`: promotes or demotes an existing row, never creates one                                       |
| POST   | `/api/mls/invitations/skipped`                           | an inviter reports WHY key packages were skipped (closed allowlist of typed reasons, at most 200 devices); only `pending` rows are written |
| POST   | `/api/mls/kick-stale-device`                             | reset one device's seats to pending                                                                                                        |
| DELETE | `/api/mls/device-memberships/:userId/:deviceId/:groupId` | end one membership (own device; a member may end another user's row only while it is not `active`)                                         |
| DELETE | `/api/mls/device-memberships/:userId/:deviceId`          | end all memberships of an own device                                                                                                       |
| POST   | `/api/mls/groups/:groupId/force_leave`                   | force a device out of a group                                                                                                              |

## Rules in force

- A route keyed by a group id uses `assertCallerActsOnGroup` (or `assertCallerHoldsSeat` for the welcome
  request), because a login says who asks, not whether that person sits in the group.
- A refusal is read from the status and the body's `code`, never from the message, because a message is
  dev-facing prose.
- A history walk is bounded by the head it was given, because the stream holds frames still queued for live
  delivery and an unbounded walk would present the same ciphertext through both paths.
- The history batch cap is a contract not on the wire: `HISTORY_BATCH_MAX_GROUPS` here and in
  `mlsDeliveryApi.ts` are pinned by `messaging.history-bound.spec.ts` and `mlsDeliveryApi.history.test.ts`,
  because neither side asks the other and a refused chunk costs the sequential re-fetch the route removes.
- The commit's resubmission is answered `duplicate: true`, not re-applied, because a committer whose first
  answer was lost must learn the outcome without forking the log.
- A reporter in a client report is read from the authenticated headers, because a body must not name
  anyone else.
- Unanswered is not refused: a missing answer from another service is a retryable 503, because a refusal
  would be read as a decision about the caller.

## How to verify

- `messaging.controller.relay-membership.spec.ts`: the gate per relay route (including the salon reaction).
- `messaging.controller.commit-fields.spec.ts`, `commit-throttle`, `commit-time`, `messaging.commit-log.spec.ts`.
- `messaging.history-bound.spec.ts`, `messaging.history-request.spec.ts`, `messaging.history-requester.spec.ts`
  (an admin non-member is refused, single and batch).
- `messaging.controller.uninvited-entry.spec.ts`, `integrity-finding`, `row-health`, `sender-mismatch` specs.
- `invitations.controller.vouch.spec.ts`, `invitations.controller.skipped-reason.spec.ts`,
  `invitations.controller.kick-marker.spec.ts`, `invitations.controller.departures.spec.ts`.
- Logs: `[WELCOME_REQ]`, `[UNINVITED_ENTRY]`, `[SENDER_MISMATCH]`, `[SALON_READER]`.

## See also

- [chat-delivery](chat-delivery.md) (index), [chat-delivery-api](chat-delivery-api.md),
  [chat-delivery-internal](chat-delivery-internal.md)
- [history-reconciliation](../protocols/history-reconciliation.md), [mls-protocol](../protocols/mls-protocol.md),
  [chat-gateway](chat-gateway.md) (the WebSocket side of these asks)
