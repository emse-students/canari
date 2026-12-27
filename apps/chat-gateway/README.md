# Chat Gateway

Rust Axum WebSocket server for real-time message transport. Runs on port **3000**.

## Responsibilities

The chat-gateway is the real-time transport layer. It:

- Accepts WebSocket connections from clients and routes MLS frames to the correct recipient.
- Manages online presence in Redis (`user:online:{userId}:{deviceId}`, 90-second TTL).
- Relays welcome requests to online group members; queues them in Redis for offline targets.

It does **not** perform encryption, store messages, or make business logic decisions - those belong to `chat-delivery-service`.

## Routes

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/ws` | yes (JWT cookie) | WebSocket upgrade |
| POST | `/api/presence` | yes | Online presence of the asked users (`{ users: [...] }`, at most 1000) the caller may see: themself, and whoever shares a live conversation or a community with them ([audience](../../docs/wiki/services/chat-gateway-presence.md#who-may-see-whose-presence), [why a body](../../docs/wiki/services/chat-gateway-presence.md#the-ids-travel-in-a-body-never-in-the-url)) |
| GET | `/api/presence?users=` | yes | LEGACY, the same answer for clients installed before the POST, counted once an hour ([legacy-compatibility](../../docs/wiki/legacy-compatibility.md#no-date-yet---the-presence-ids-in-a-url)) |
| GET | `/api/admin/presence` | yes (global admin) | Counts of connected people and devices by platform and app version - no id ([census](../../docs/wiki/services/chat-gateway-presence.md#the-anonymous-census)) |
| GET | `/api/admin/presence/history` | yes (global admin) | The same counts, one sample a minute for the last 24 h |
| GET | `/api/health` | no | Liveness probe |

Auth is enforced by Nginx `auth_request` before the request reaches the gateway.

## WebSocket Message Routing

### `chat:messages` - MLS and notification frames

Published by `chat-delivery-service` when a message is queued for a specific device. Frames are either:

- **MLS messages**: relayed as-is to the client's WebSocket channel.
- **Control frames** (`isWelcomeRequest: true`): JSON notification decoded and relayed as plain text.

If the target device is not connected, the message stays in the database queue and is fetched on reconnect.

### `chat:channel_events` - Channel membership and role changes

Published by `social-service` for workspace and channel updates. The gateway fans out each frame to all connected devices of affected users.

### No Kafka consumer, and no broker - removed 2026-08-31

This service consumed `post.created` and rebroadcast every record to all connected sockets. Nothing
ever produced the topic, the shared constant spelled it `post_created` while the subscription used
`post.created`, and the client had no branch for the frame. The consumer, `rdkafka` and the
`kafka` + `zookeeper` containers went together. Full reasoning in
[the wiki](../../docs/wiki/services/chat-gateway.md#rules-in-force).

## Connection Lifecycle

1. HTTP upgrade to WebSocket.
2. JWT validation (cookie or query param `token=`) -> extract `userId:deviceId`.
3. Register in in-memory `connected_users` map (mpsc sender).
4. Set Redis presence key (TTL 90s).
5. Drain `pending_welcomes:{userId}` (queued frames from offline period).
6. Spawn read/write loops.

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `REDIS_URL` | no | `redis://127.0.0.1/` | Redis connection string |
| `JWT_SECRET` | only while the HS256 window is open | - | verifies legacy HS256 tokens inside the window |
| `CANAQUIZ_GUEST_TOKEN_SECRET` | yes | - | root of the guest-token key, shared with social-service |
| `USAGE_KEY_SECRET` | yes | - | root of the usage dashboard's HMAC key |
| `ACCESS_TOKEN_PUBLIC_KEY` | yes once the window is closed | - | core-service's ES256 public key (SPKI DER base64); the gateway stops with no key and no open window |
| `ACCESS_TOKEN_LEGACY_HS256_UNTIL` | no | - | `open`, or unix seconds until which an HS256 access token is still verified |
| `DELIVERY_SERVICE_URL` | yes | - | chat-delivery base, no `/api` (`http://chat-delivery-service:3010`); asked for the conversation half of the presence audience. Unset: every presence read is a 503, logged at boot |
| `SOCIAL_SERVICE_URL` | yes | - | social-service base, no `/api` (`http://social-service:3014`); asked for the community half. Unset: same |
| `INTERNAL_SECRET` | yes | - | Sent as `X-Internal-Secret` on both audience questions. Unset: same |
| `ALLOW_ORIGIN` | **yes under compose** | `*` (binary only) | CORS allowlist. `docker-compose.prod.yml` uses `${ALLOW_ORIGIN:?}` and the deploy stops without it; the binary's own `*` default is for running it by hand and logs a WARN accusing the missing declaration |
| `RUST_LOG` | no | `chat_gateway=debug,tower_http=debug` | Log filter |

## Startup

```bash
cd apps/chat-gateway
cargo run --release
```

Requires a running Redis instance.

## See also

- [Wiki: chat-gateway](../../docs/wiki/services/chat-gateway.md) - Full connection lifecycle and message routing
- [Wiki: Architecture](../../docs/wiki/architecture.md) - Service topology and Nginx routing
