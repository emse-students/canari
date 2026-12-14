# Architecture overview

## Service topology

Canari is a microservices monorepo. The only public entry point is **Nginx** (bundled in the `frontend` Docker image), which acts as a reverse proxy and authentication gateway via `auth_request`.

In production, Cloudflare Tunnel exposes `http://localhost:8080`, which forwards to Nginx on port 80 of the frontend container.

| Service | Stack | Port | Database | Role |
|---|---|---|---|---|
| **frontend** (Nginx) | Nginx + SvelteKit static | 80 | - | Single HTTP entry point, reverse proxy |
| **chat-gateway** | Rust / Axum / Tokio | 3000 | Redis | Real-time WebSocket, MLS routing, presence |
| **call-service** | Rust / Axum / webrtc-rs | 3004 | - | WebRTC SFU, Cloudflare TURN relay, keyframe recovery |
| **chat-delivery-service** | NestJS | 3010 | PostgreSQL + Redis | MLS API, offline queue, Redis Stream history |
| **media-service** | NestJS | 3011 | Garage | E2EE encrypted blob storage |
| **core-service** | NestJS | 3012 | PostgreSQL | OIDC auth (Authentik), users, Lydia payments |
| **social-service** | NestJS | 3014 | PostgreSQL | Posts, forms, channels/communities, associations |
| Redis | - | 6379 | - | Presence, pub/sub, history streams |
| PostgreSQL | - | 5432 | `auth_db` | Relational data |
| Garage | - | 3900 / 3903 | - | Media blobs (S3-compatible; formerly MinIO on 9000/9001) |
| Coturn | - | 3478 / 5349 | - | STUN/TURN WebRTC (local dev only; production uses Cloudflare TURN) |

## Nginx routing

Nginx is the sole HTTP entry point. It authenticates every protected request via `auth_request /internal/auth/verify`, which calls `core-service:3012/api/auth/verify` internally. On success, Nginx injects headers `X-User-Id`, `X-Logged-In`, `X-Global-Admin` into the upstream request.

**Source of truth**: `infrastructure/local/Dockerfile.frontend`

| Public route | Upstream | Auth | Notes |
|---|---|---|---|
| `/api/ws` | `chat-gateway:3000` | yes | WebSocket upgrade, token cookie |
| `/api/presence` | `chat-gateway:3000` | yes | Online presence (Redis) |
| `/api/admin/presence` (and `/history`) | `chat-gateway:3000` | yes | Admin monitoring: anonymous counts by platform and version |
| `/api/mls/*` | `chat-delivery-service:3010` | yes | MLS API (messages, groups, sync, push); Redis history at `/api/mls/history/*` |
| `/api/chat-delivery-health` | `chat-delivery-service:3010` | no | Liveness probe only |
| `/api/media/*` | `media-service:3011` | yes | Encrypted blobs (Garage) |
| `/api/posts/*` | `social-service:3014` | yes | News feed |
| `/api/forms/*` | `social-service:3014` | yes | Forms with payments |
| `/api/bookings/*` | `social-service:3014` | yes | Bookings of rooms and slots ([bookings-chantier](bookings-chantier.md)) |
| `/api/lives/*` | `social-service:3014` | yes | Live broadcasts, 404 unless `LIVE_ENABLED` ([lives](services/lives.md)) |
| `/api/associations/*` | `social-service:3014` | yes | Clubs (Lydia payment profile) |
| `/api/channels/*` | `social-service:3014` | yes | Workspaces and channels |
| `/api/auth/*` | `core-service:3012` | no | OIDC login, refresh, logout |
| `/api/users/*` | `core-service:3012` | yes | User profiles, search |
| `/api/payments/*` | `core-service:3012` | yes | Lydia (checkout, callback) |
| `/api/calls/ws` | `call-service:3004` | yes | WebRTC SFU WebSocket (call media relay) |

## Auth flow

### OIDC login (Authentik)

```
1. Frontend -> startOidcLogin()
     -> redirect to Authentik /authorize (PKCE, anti-CSRF state)

2. Authentik -> redirect to /auth/callback?code=...&state=...

3. Frontend -> POST /api/auth/oidc/callback { code, redirect_uri }
     -> core-service exchanges code for Authentik tokens (server-side)
     -> upsert user in PostgreSQL
     -> returns { access_token (JWT HS256, 15 min), refresh (HttpOnly cookie 30d) }

4. Frontend stores access_token in memory + sets cookie canari_ws_token
     (for WebSocket auth via cookie HTTP)

5. Automatic refresh: POST /api/auth/refresh via HttpOnly cookie
```

There is no dev-login route: every estate, local included, signs in through the same OIDC flow.

### Per-request auth (Nginx)

1. Browser sends request to Nginx.
2. Nginx calls `auth_request /internal/auth/verify` (internal only, never public).
3. `core-service` validates the JWT (HS256, 15-min TTL) from the `Authorization: Bearer` header or the `canari_ws_token` cookie (WebSocket).
4. On success: Nginx injects `X-User-Id`, `X-Logged-In`, `X-Global-Admin` and forwards to the upstream service.
5. On failure (401): Nginx returns 401 directly; the frontend redirects to login.

Access token lives in memory only (never localStorage). Refresh token is an HttpOnly cookie (30-day TTL).

## Inter-service communication

### Synchronous HTTP (internal Docker network, bypasses Nginx)

| Caller | Called | Purpose |
|---|---|---|
| chat-delivery-service | core-service | User verification |
| social-service | core-service | Payment auth, membership checks |
| media-service | - | Direct Garage (S3-compatible) access via SDK |

### Redis pub/sub (real-time)

| Channel | Producer | Consumer | Payload |
|---|---|---|---|
| `chat:messages` | chat-delivery-service | chat-gateway | `{ recipientId, deviceId, proto (base64), groupId, senderId, … }` |
| `chat:channel_events` | social-service | chat-gateway | `{ type, data, userIds[], timestamp }` |

`chat:channel_events` types: `channel.member.joined`, `channel.member.kicked`, `channel.message.created`.

### There is no message bus, and there has never been anything on one

**Redis pub/sub above is the whole of asynchronous fan-out in this system.** A Confluent Kafka
broker and its Zookeeper ran here until 2026-08-31 and carried nothing: `kafka-topics --list`
answered `__consumer_offsets` and no application topic, 42 hours into an uptime with every service
up. This page used to claim a `chat.messages` topic driving push notifications and a `post_created`
topic from social-service; neither ever existed, and push has always been sent directly by
chat-delivery over the FCM gateway.

Two clients kept the broker alive and neither moved a byte. chat-delivery-service connected a Kafka
transport declaring no `@MessagePattern` or `@EventPattern` at all. chat-gateway consumed
`post.created`, which nothing has ever produced - and a record that HAD arrived would have been
broadcast to every connected socket as `post_created`, a frame `handleChannelEvent` has no branch
for and would have logged as unhandled. Both went, and the two containers with them: 1.09 GiB of
resident memory, against the 6.4 MiB chat-gateway itself uses to do the real work.

**Real-time fan-out belongs on Redis here**, which already carries eleven event families and
delivers them to named recipients - see the table above. Kafka offered replay, multi-group fan-out
and volume, and this system asked for none of the three.

## MLS message flow (online)

```
1. Sender (WASM): WasmMlsClient.send_message(groupId, plaintext)
   -> MLS ciphertext (AES-128-GCM, current epoch)

2. Frontend -> POST /api/mls/send
   { proto: base64(ciphertext), groupId, recipientId, deviceId }

3. chat-delivery-service:
   - Stores in Redis Stream history:{groupId}
   - Publishes N messages on Redis "chat:messages" (one per recipient device)

4. chat-gateway (subscribed to Redis "chat:messages"):
   - Lookup: connected_users["userId:deviceId"]
   - Online -> sends WS frame to recipient
   - Offline -> message stored, fetched on reconnect via GET /api/mls/messages/:userId/:deviceId

5. Recipient (WASM): processIncomingMessage(groupId, bytes) -> plaintext AppMessage -> UI
```

## MLS group creation flow

```
1. GET /api/mls/devices/:userId         -> device list / KeyPackages
2. POST /api/mls/groups { groupId, createdBy, members[], isGroup }
3. mls.createGroup(groupId)             -> epoch 0 (initiator side)
4. mls.addMembersBulk(devices)          -> { commit, welcome, ratchetTree }
5. POST /api/mls/welcome                -> offline storage per device
6. POST /api/mls/send (commit)          -> broadcast via Redis to online members
7. If multi-device (own devices): repeat steps 4-6
```

## WebSocket protocol frames

### Client -> gateway

| Frame | Fields | Action |
|---|---|---|
| `typing` | `groupId`, `state` (`start`/`stop`) | Relayed to the group's other online devices, only when the sender holds a seat in `group:members:{groupId}` |
| `disconnect` | - | Retires this connection's session |

Every other frame is ignored. `welcome_request` was RETIRED on 2026-11-01 (ignored and logged; the
ask is `POST mls/welcome-request`) - see [chat-gateway](services/chat-gateway.md#inbound-frames-typing-is-seat-checked-welcome_request-is-retired-2026-11-01).

### Gateway -> client

```json
{
  "proto": "<base64 MLS ciphertext>",
  "senderId": "userId",
  "senderDeviceId": "deviceId",
  "groupId": "uuid",
  "isWelcome": false,
  "isCommit": false
}
```

## PostgreSQL schema overview

All tables share the `auth_db` database host. Full schemas are in the service wikis.

### core-service

| Table | Key columns |
|---|---|
| `users` | `id` (OIDC sub), `displayName`, `promo`, `formation`, `bio`, `stripeCustomerId`, `admin` |

### chat-delivery-service

| Table | Key columns |
|---|---|
| `key_packages` | `userId`, `deviceId` (UNIQUE), `packageBase64` |
| `one_time_key_packages` | pool of pre-keys per `(userId, deviceId)` |
| `queued_message` | `recipientId`, `deviceId`, `proto`, `isWelcome`, `isCommit`, `groupId`, `type`, `ratchetTree` |
| `dm_groups` | `id`, `isGroup`, `activeEpoch` |
| `dm_group_members` | `groupId`, `userId`, `role`, `joinedAt` (arrival, never refreshed; removal hard-deletes the row), `notifLevel` (`all` / `mentions` / `none`, migration 029 - [chat-delivery](services/chat-delivery.md#a-conversations-notification-level---the-server-applies-none-and-counts-at-mentions-the-device-decides-the-banner)) |
| `dm_group_membership_intervals` | `groupId`, `userId`, `joinedAt`, `leftAt` - one row per stretch of membership; the gaps are what history answers withhold ([history-reconciliation](protocols/history-reconciliation.md#a-remove-holds-against-a-later-re-add---the-answering-peer-withholds-the-window-decided-by-the-user-2026-10-14)) |
| `dm_device_group_memberships` | `groupId`, `userId`, `deviceId`, `status` (pending/active), `kickedAt`, `pendingSince` |
| `push_tokens` | `userId`, `deviceId`, `token`, `platform` (fcm/apns) |

### social-service

| Table | Key columns |
|---|---|
| `channel_workspaces` | `id`, `slug` (unique), `name`, `createdBy`, `imageMediaId`, `distributionGroupId`, `historyVisibility` |
| `channels` | `workspaceId`, `name`, `isPrivate`, `allowedUsers[]`, `writePolicy`, `distributionGroupId` |
| `channel_roles` | `workspaceId`, `name`, `priority`, `permissions[]` |
| `channel_members` | `workspaceId`, `userId`, `roleIds[]`, `notifLevels` (JSONB), `sortOrder` |
| `channel_messages` | `channelId`, `senderId`, `content` (ciphertext), `nonce`, `senderSessionId`, `messageIndex`, `silent`, `replyTo`, `attachments` |

## Production deployment

```
Internet
  -> Cloudflare (TLS termination)
       -> Cloudflare Tunnel -> http://localhost:8080
            -> Nginx:80 (frontend container)
                 |- /api/ws         -> chat-gateway:3000
                 |- /api/calls/ws   -> call-service:3004
                 |- /api/mls/*      -> chat-delivery-service:3010
                 |- /api/media/*    -> media-service:3011
                 |- /api/auth/*     -> core-service:3012
                 |- /api/channels/* -> social-service:3014
                 `- /*              -> SvelteKit static (build/)
```

Backend services use `expose:` (not `ports:`) in production - only accessible within the Docker internal network.

## Sequence diagrams

**There are none here any more, and the replacement is a different kind of page.** `docs/diagrams/`
held seven hand-exported PlantUML images, deleted 2026-09-12: nothing in `.github`, `tools/` or the
Makefile ever rendered them, so a corrected source never reached its image and no gate could say so.
The diagrams that ARE maintained are inline mermaid, checked against the code line by line - see
[`protocols/mls-graine-state-machine.md`](protocols/mls-graine-state-machine.md), whose every
transition names the file and line performing it.

## Key design decisions

- **Single Nginx entry point**: all services are private; only Nginx is exposed. This centralises auth and simplifies firewall rules.
- **MLS encryption in WASM**: all encryption/decryption happens client-side. The server stores only ciphertexts.
- **Media encryption**: client generates a CEK (AES-256-GCM) before upload; key travels in the MLS ciphertext. The media-service sees only opaque blobs.
