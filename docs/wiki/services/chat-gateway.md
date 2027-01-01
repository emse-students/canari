# chat-gateway

## Purpose

The real-time transport of Canari: a Rust (Axum, Tokio) service on port 3000 that holds the
WebSocket of every client, hands it the frames the other services publish on Redis, and answers
presence questions. It does not encrypt, store a message or decide business rules: that is
[chat-delivery](chat-delivery.md) (messages) and social-service (channel events).

Presence, the addressing capabilities and the admin census are on
[chat-gateway-presence](chat-gateway-presence.md); the blind mail relay is on
[mail-client-transport](../mail-client-transport.md#the-relay).

## Where it lives

| What | Where |
| --- | --- |
| Router, CORS layer, env reading, boot checks | `apps/chat-gateway/src/main.rs` |
| Upgrade handler, token reading, heartbeat, receive loop, error classification | `apps/chat-gateway/src/handlers.rs` |
| `AppState`, admission, `prune_closed_senders` | `apps/chat-gateway/src/state.rs` |
| Token decoding (member and guest) | `apps/chat-gateway/src/models.rs` |
| Origin rule of an upgrade | `apps/chat-gateway/src/origin.rs` |
| Redis pub/sub loop (`chat:messages`, `chat:channel_events`, `chat:account_suspended`) | `apps/chat-gateway/src/subscribers.rs` |
| Inbound frames (`typing`, `disconnect`, retired frames) | `apps/chat-gateway/src/ws_dispatch.rs` |
| Presence push (`presence.watch`, hello, edges) | `apps/chat-gateway/src/presence_push.rs`, [presence](chat-gateway-presence.md) |
| Per-connection frame census and limits | `apps/chat-gateway/src/frame_census.rs` |
| Repeat counter for logs | `apps/chat-gateway/src/log_repeat.rs` |
| Mail relay | `apps/chat-gateway/src/mail_relay.rs` |

## How it works today

### Routes

| Method | Path | Auth | Answer |
| --- | --- | --- | --- |
| GET | `/api/ws` | access token (cookie) or single-use `?ticket=` | WebSocket upgrade |
| GET | `/api/mail/relay` | same token, or a `?ticket=` (`sock: mail`) | the mail relay; 404 unless `MAIL_RELAY_ENABLED` |
| POST | `/api/presence` | access token | presence of the asked users the caller may see |
| GET | `/api/presence?users=` | access token | legacy form of the same answer |
| GET | `/api/admin/presence` | global admin | anonymous counts of connected devices |
| GET | `/api/admin/presence/history` | global admin | the same counts over `24h`, `7d` or `30d` |
| GET | `/api/health` | none | liveness |

nginx runs `auth_request` before the HTTP routes; the gateway also verifies the token itself.

### WebSocket authentication

The token is read from the `canari_ws_token` cookie by `choose_credential`. A native socket (it cannot
forward the WebView's cookies) sends a single-use `?ticket=` instead, redeemed once in
Redis ([socket-ticket](socket-ticket.md)). A `?token=` is refused since 2026-12-31. A missing or invalid credential is a `401`.
`decode_socket_claims` accepts two kinds:

- an ACCESS token (ES256 under core-service's public key, or HS256 with `JWT_SECRET` only inside the rolling window, [access tokens](../access-token-keys.md); `type` claim absent or `access`): the member socket.
  A refresh token is refused with a WARN naming its kind.
- a CanaQuiz guest game token (`type: quiz_guest`, subject `qg:<playerId>`, signed with a key
  derived from `CANAQUIZ_GUEST_TOKEN_SECRET`): a receive-only socket with no presence, census, usage or MLS dispatch,
  frames of at most 1024 bytes, and only heartbeat traffic tolerated from the client.

The query also carries `device_id` (else a UUID; only `[A-Za-z0-9_-]`, at most 256 characters),
`caps=`, `platform=` and `app_version=` ([presence](chat-gateway-presence.md)).

### Upgrade origin

`admit_origin` runs before the token is read. A present `Origin` must be an entry of `ALLOW_ORIGIN`,
compared exactly as the CORS layer does, or the answer is `403`; an absent `Origin` is accepted (a
native socket client sends none). `ALLOW_ORIGIN=*` is not a list: every upgrade that names an origin
is refused and the boot logs an ERROR. A wrong origin parses and simply matches nothing (a `HeaderValue` takes almost any ASCII); only an empty list stops the boot, so read the header back off the deployed gateway after a change. The capability name `admin-queues-1` is no longer declared by any build (the edge-only filter is gone, the admin badges' frame reaches every session of the user), and a socket still naming it is read as declaring nothing: an unknown name is never recorded. A refusal is logged with the origin, once per distinct value
and then at each power of ten (`[ws] upgrade REFUSED: origin ...`), which is the reading to take
after a deploy.

### Connection lifecycle

1. Origin, token and admission (below); the place is taken before the upgrade.
2. The connection is registered in `connected_users["userId:deviceId"][conn_id]` (an `mpsc` channel
   of 256 frames; `conn_id` is unique so a connection is removed by identity).
3. The presence session is written (see [presence](chat-gateway-presence.md)).
4. Frames queued in the Redis list `pending_welcome_notify:{userId}` are sent, and the list deleted
   only when every send succeeded.
5. A send task relays routed frames and pings every `PING_INTERVAL_SECS` (15 s); a receive loop
   reads client frames. The client is declared dead after `MAX_MISSED_PONGS` (4) unanswered pings,
   `DEAD_SOCKET_DETECTION_SECS` = 75 s.
6. A client Close is answered, not dropped: the loop does not break on `Close`, so the next read sends
   the queued Close reply and the stream ends, completing the handshake before the TCP close.
7. `ConnectionGuard::drop` runs on every exit (cancellation and panic included): it unregisters the
   connection and deletes the Redis presence only when no other session remains.

A `{"type":"disconnect"}` frame ends the SESSION at once (`remove_session`, then `handle_disconnect`)
and the SOCKET on the client's Close. After it a pong refreshes nothing, and any other frame ends the
socket with a WARN (the client did not leave, for instance a cancelled `beforeunload`). A client that
sends no Close is ended by the heartbeat within 75 s.

### Admission

`AppState::admit` counts and registers a socket in one step under the map lock:

| Limit | Constant | Value |
| --- | --- | --- |
| member sockets per account, all devices | `MAX_CONNECTIONS_PER_ACCOUNT` | 32 |
| member sockets per process | `MAX_CONNECTIONS` | 1000 |
| guest sockets per process | `MAX_GUEST_CONNECTIONS` | 2000 |
| sockets per guest subject | `MAX_CONNECTIONS_PER_GUEST` | 2 |

A refusal is a `503` before any upgrade and is logged at WARN through `RepeatCounter` (the 1st, 10th,
100th... per subject; the subject is the account, `process` or `guest-pool`). A subject admitted with
room to spare is forgotten, so its next refusal says #1 again. The pub/sub loop prunes only CLOSED
senders (`prune_closed_senders`), never a merely full one.

### Frame size and rate

Each connection carries a `FrameCensus` whose `Drop` writes one line when it ends:
`[WS FRAMES] <user>:<device> closed after Ns: frames= heartbeats= bytes= largest= peakPerMinute=`
(`peakPerMinute` is the busiest fixed minute from the open).

| Limit | Default | Variable | Past it |
| --- | --- | --- | --- |
| one inbound frame | 4096 bytes | `WS_MAX_FRAME_BYTES` | refused before buffering, WARN `[WS LIMIT]`, socket ends |
| inbound frames of any kind per fixed minute | 240 | `WS_MAX_FRAMES_PER_MINUTE` | WARN `[WS LIMIT]`, socket ends |

A value that is not an integer of at least 256 bytes or 60 frames is refused by name at ERROR and
the default kept. The limits are said once at boot in one `[WS LIMIT]` INFO line.

### Message routing

`subscribers.rs` consumes two Redis channels.

**`chat:messages`**, published by chat-delivery, one payload per recipient device
(`recipientId`, `deviceId`, `senderId`, `senderDeviceId`, `groupId`, `proto`, `isWelcome`,
`isCommit`, `isWelcomeRequest`, `ratchetTree`, `queuedMessageId`, `addressed`, `createdAt`,
optional `requiresCapability`). A payload without `recipientId`, `deviceId` or `proto` is dropped
with a WARN. A control frame (`isWelcomeRequest`) has its base64 `proto` decoded and relayed as
plain JSON. An MLS frame is rebuilt by `live_mls_frame`; `createdAt` is forwarded only when it is a
string or number, otherwise dropped with a WARN. Delivery goes to every local session of the device
that declared the required capability; a session that did not is logged at ERROR. When a send fails
the message stays in chat-delivery's queue and is fetched on reconnect; when every sender of the
device is gone the gateway removes the presence session so chat-delivery stops routing here.

**`chat:account_suspended`**, published by chat-delivery-service for core-service: `{ userId }`, answered by closing every socket of the account on the process with code 4403 `ACCOUNT_SUSPENDED` ([account-suspension](account-suspension.md#what-the-person-sees)).

**`chat:channel_events`**, published by social-service: `{ userIds, type, data }`, fanned out as
`{ type, data }` to every connected device of each listed user. A full channel drops the frame with
a WARN (backpressure).

**Inbound frames** (`ws_dispatch.rs`): `ping` is answered with `pong`; `disconnect` as above;
`typing` reaches every other online device in Redis `group:members:{groupId}`, and only when a
device of the SENDER is in that set; a frame from a non-member is dropped and logged
`[TYPING] ... holds no seat ... REFUSED` at the 1st, 10th, 100th occurrence. `welcome_request` is in
`RETIRED_FRAMES`: ignored and logged `[WS] retired frame ... IGNORED`; clients ask over HTTP
(`POST mls/welcome-request`, [chat-delivery](chat-delivery.md)).

### How a socket ended, and why the level of the line depends on it

`classify_socket_error` (`handlers.rs`) reads the `tungstenite::Error` under axum's error:

- `Goodbye`: only `ProtocolError::ResetWithoutClosingHandshake`; logged INFO `Client went away
  without a closing handshake`, the same level as `Client closed connection`.
- `Fault`: every other error, including `ConnectionClosed` and `AlreadyClosed`; logged ERROR.
- `Unreadable`: the error is not a `tungstenite::Error`; logged ERROR naming the cause
  (`COULD NOT BE CLASSIFIED`).

The heartbeat close (`No pong ... closing dead connection`) is INFO, like the goodbye. A typing frame
(`EPHEMERAL_FRAMES`) is logged at DEBUG, every other frame at INFO.

### CORS

`chat_gateway_cors_layer` (`main.rs`) wraps every route: methods GET, POST, OPTIONS, request headers
mirrored, preflight cache 7200 s, `Vary: origin`, no `Allow-Credentials`. `ALLOW_ORIGIN` is a
comma-separated allowlist (`*` allows any, development only); an empty list panics at boot. nginx
does not answer CORS for these routes, so this layer is the only one.

### Every entry, and why it is there

The list is enumerated in `infrastructure/.env.example` and written by the deploy:

| Origin | Client |
| --- | --- |
| `https://canari.emse.fr` | the deployed site |
| `https://canari-emse.fr` | the legacy name, still serving `/api/` |
| `https://dev.canari-emse.fr` | a CNAME onto the same tunnel |
| `http://tauri.localhost`, `https://tauri.localhost` | the Tauri WebView on Android and Windows |
| `tauri://localhost` | the Tauri WebView on iOS, macOS and Linux |

The loopback dev origins (`http://localhost:1420`, `http://127.0.0.1:1420`) appear only in the dev and
local lists (`compute_allow_origin` in `infrastructure/deploy/render-env.sh`, the local compose file),
never in production. Keep the list in step with `TAURI_WEBVIEW_ORIGINS` in `apps/*/src/cors-origins.ts`.

### Verifying it, and why the deploy's colour is not the proof

A wrong origin parses and silently matches nothing, so only a preflight read back from the deployed
gateway proves the policy: `OPTIONS /api/presence` with each listed `Origin` echoes it, and with an
unlisted one carries no `Access-Control-Allow-Origin` (a preflight has no cookies, so the edge
answers 200 either way: the proof is the absent header, never a status).

### Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `JWT_SECRET` | only while the HS256 window is open | verifies legacy HS256 access tokens inside the window; nothing is derived from it any more |
| `CANAQUIZ_GUEST_TOKEN_SECRET` | yes | root of the CanaQuiz guest-token key (the same value as social-service, which mints it); the gateway stops without it |
| `USAGE_KEY_SECRET` | yes | root of the usage dashboard's HMAC key; the gateway stops without it |
| `ACCESS_TOKEN_PUBLIC_KEY` | yes once the window is closed | core-service's ES256 public key (SPKI DER, base64); with no key and no open window the gateway stops ([access tokens](../access-token-keys.md)) |
| `ACCESS_TOKEN_LEGACY_HS256_UNTIL` | no | `open`, or unix seconds until which an HS256 access token is still verified |
| `REDIS_URL` | no, `redis://127.0.0.1/` | Redis connection |
| `ALLOW_ORIGIN` | yes under compose | CORS list and upgrade origins; the binary's `*` default logs a WARN |
| `DELIVERY_SERVICE_URL`, `SOCIAL_SERVICE_URL`, `INTERNAL_SECRET` | yes | the presence audience questions; unset means every presence read is a 503, logged at boot |
| `WS_MAX_FRAME_BYTES`, `WS_MAX_FRAMES_PER_MINUTE` | no | frame limits above |
| `MAIL_RELAY_ENABLED`, `MAIL_RELAY_UPSTREAM`, `CORE_SERVICE_URL` | relay only | see [mail-client-transport](../mail-client-transport.md#the-relay); an unreadable value stops the boot |
| `RUST_LOG` | no | log filter |

## Rules in force

- A socket is refused with `503` BEFORE the upgrade, because a client resets its reconnection delay
  when its socket opens, so a refusal sent as a close frame would be retried at the shortest delay forever.
- The account limit is the only bound on an account, because a socket's `device_id` is chosen by the
  client; 32 covers the 15 enrollable devices with one socket and its replacement each (a test reads
  both numbers, `MAX_DEVICES_PER_ACCOUNT` against chat-delivery's `MAX_DEVICES_PER_USER`).
- Guest sockets have their own pool and a per-subject cap of 2, because a guest must never take a
  member's place and one address could otherwise fill the pool with client-chosen device ids.
- Only an access token opens a member socket, because core-service signs refresh tokens with the same
  secret and only the `type` claim tells them apart.
- `*` is never an origin list, because a fallback that accepts everything hides a lost declaration.
- The compose file reads `${ALLOW_ORIGIN:?...}` and stops the deploy when it is absent, because both
  defaults are wrong (a wildcard re-opens CORS, one origin cuts the Tauri clients off).
- Never demote a goodbye by widening `Fault`: `Goodbye` is the one observed variant, so an unseen
  error stays an ERROR line and is never hidden.
- One `tokio-tungstenite` must be in `Cargo.lock` (it moves with axum, by hand; Dependabot ignores
  it), because a second copy makes the downcast miss and every goodbye an `Unreadable` fault
  (`one_tokio_tungstenite_in_the_lock`).
- A disconnect leaves routing at once and the socket ends on the client's Close, because dropping
  the TCP connection with the Close unread made the edge proxy log a connection reset
  (`a_disconnect_leaves_routing_at_once_and_the_socket_ends_on_the_clients_close`).
- A frame after `disconnect` ends the socket, because a socket out of routing kept open would be deaf
  (`a_frame_after_a_disconnect_ends_the_deaf_socket`).
- A line is moved to DEBUG only when its own code says it is the ordinary path (`EPHEMERAL_FRAMES`),
  because every frame at INFO is the trace of a delivery.
- Real-time events go through Redis pub/sub to NAMED recipients; there is no broker and no broadcast
  to all sockets, because a broadcast would leak a private community's event to every socket.

## How to verify

- `cargo test` in `apps/chat-gateway` (a real handshake against the served router for the origin
  rule, admission, disconnect and error classification; Redis-backed tests need `GATEWAY_IT_REDIS_URL`
  and fail in CI when it is unset).
- Logs: the `[WS FRAMES]` line per ended connection, `[WS LIMIT]` at boot and on a refusal, and zero
  `COULD NOT BE CLASSIFIED` lines.
- CORS: the preflight reads above, from inside the network and through the public edge.

## See also

- [chat-gateway-presence](chat-gateway-presence.md), [chat-delivery](chat-delivery.md),
  [websocket-protocol](../protocols/websocket-protocol.md), [nginx](../infrastructure/nginx.md)
- [mail-client-transport](../mail-client-transport.md), [usage-dashboard](../usage-dashboard.md)
- [call-service](call-service.md) applies the same access-token check on its socket.
