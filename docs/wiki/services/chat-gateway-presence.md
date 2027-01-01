# chat-gateway: presence, session capabilities and the census

## Purpose

How the gateway keeps "is this device online" in Redis, who may read it, which capabilities a
socket declares, and the anonymous counts an admin reads. It does not cover the socket transport
itself ([chat-gateway](chat-gateway.md)) or the distinct-people dashboard ([usage-dashboard](../usage-dashboard.md)).

## Where it lives

| What | Where |
| --- | --- |
| Presence handlers, admin routes, legacy GET tally | `apps/chat-gateway/src/presence.rs` |
| Presence push: hello, watch set, edges | `apps/chat-gateway/src/presence_push.rs` |
| Who may see whom (calls the two services) | `apps/chat-gateway/src/audience.rs` |
| Session capabilities, presence write and leave scripts | `apps/chat-gateway/src/addressing.rs` |
| Census, sampler, series scripts | `apps/chat-gateway/src/census.rs` |
| Usage counting (distinct people) | `apps/chat-gateway/src/usage.rs` |
| Client store | `frontend/src/lib/stores/presenceStore.ts` |
| Admin page | `frontend/src/routes/admin/status/+page.svelte` |
| Shared id cap contract | `libs/contracts/presence-audience.cases.json` |

## How it works today

### Presence

Presence is the Redis key `user:online:{userId}:{deviceId}`, TTL `PRESENCE_TTL_SECS` = 90 s (a
compile-time assert keeps it above the 75 s dead-socket window), refreshed on each pong. The key is
per DEVICE and the event is per CONNECTION: two tabs of one browser share a device id, so every path
that deletes the key asks `AppState` whether another session survives. `ConnectionGuard::drop`
calls `remove_session`, and `handle_disconnect` retires the session; both log
`[presence] Skipping DEL ... another session is still active` when one remains.

### Session capabilities

`caps=` on the socket URL is comma-separated and parsed by `SessionCaps`. Two exist, each recorded in
its OWN hash under the same session field, written with its expiry (`HSETEX`) by one Lua script
(`WRITE_SESSION`) that validates before its first write:

| Capability | Hash | Meaning |
| --- | --- | --- |
| `addressed-history-1` | `addressing:sessions:{userId}:{deviceId}` | the code refuses an addressed conversation frame that is not a solicited, bounded history answer |
| `join-ask-1` | `addressing:join-ask:{userId}:{deviceId}` | the build routes the invitation-link ask frames |

A field is `{process}:{connection}` valued with the capability or `-`. The presence value is
`sessions-1`, unless an older gateway's `true` is there, which is neither overwritten nor deleted. A
session that ends is recorded in `addressing:left:{userId}:{deviceId}` for one TTL before its field
goes, so a refresh in flight cannot resurrect it; `LEAVE_SESSION` deletes the presence only when the
hash holds no field on any process, which is why disconnect decisions never use this process's own
map. chat-delivery addresses a history answer only to a device whose presence is `sessions-1` and
whose every field is the capability ([history-answer-addressing](../protocols/history-answer-addressing.md)).
The pub/sub loop forwards the row's `addressed` flag and hands an addressed frame only to local
sessions that declared; each withheld frame is logged at ERROR. A control frame naming
`requiresCapability` goes only to sessions holding it; an unknown name drops the frame at ERROR.

### Who may see whose presence

`POST /api/presence` takes `{ "users": [...] }`; `GET /api/presence?users=` is the legacy form behind
the same `answer_presence`. Visibility is: the caller, plus anyone who shares a live conversation or
a community with the caller. The gateway asks both services concurrently (5 s deadline,
`X-Internal-Secret`) and takes the union:

| Asked of | Route | Table |
| --- | --- | --- |
| chat-delivery | `POST /api/internal/presence/shared-conversations` | `dm_group_members`, tombstoned conversations excluded |
| social-service | `POST /api/internal/presence/shared-communities` | `channel_members` on a common `workspaceId` |

Both take `{ viewerId, userIds }` and answer `{ userIds }` (the visible subset, lowercased). Answers:

- `200` with a map `{ id: boolean }` holding only the visible ids; an id the caller may not see is
  ABSENT, never `false`. `presenceStore.ts` reads absence as "not visible" and drops the id.
- `400` above `MAX_PRESENCE_USERS` (999) distinct ids or for a body that is not `{ users: string[] }`
  (after the 401 for an anonymous caller). The client splits longer watchlists (`presenceChunks`).
- `503` when either service cannot answer, `INTERNAL_SECRET` or a service URL is unset, or Redis cannot
  be read. A service refusing the gateway reaches the client as this 503.
- The `SCAN` of `user:online:{id}:*` runs only for visible ids.

The 999-id cap exists in three places (`MAX_PRESENCE_USERS` here, `src/utils/presence-audience.ts` in
both services); `libs/contracts/presence-audience.cases.json` is the one copy all assert against
([libs](../libs.md#presence-audiencecasesjson)), and the client splits at the same number. It is 999, not 1000, because the question each service gets is `{ viewerId, userIds }`: 1 + N leaves against the host WAF's 1000 ([request-body-ceiling](../infrastructure/request-body-ceiling.md)). A mixed-version deploy: an old client still splitting at 1000 gets the gateway's typed `400 {"error":"Too many users"}` for a watchlist of exactly 1000 or more distinct ids, never a silent truncation; the next poll runs after it updates. Each viewer lookup has its own index
(`IDX_dm_group_members_user`, `IDX_channel_members_user`).

### The ids travel in a body, never in the URL

The POST exists so watched ids stay out of request lines and proxy logs. nginx serves it through the
same `location /api/presence` and `auth_request`, with `client_max_body_size 128k`
(`infrastructure/local/Dockerfile.frontend`). A refused body is logged by its KIND only
(`rejection_kind`). The client posts only when `GET /api/version` says `presencePost: true`
(`serverPresencePost()`, cached answer when no live one), else keeps the legacy GET; before
`/api/version` has answered it asks nothing. The legacy GET is counted by `LegacyGetTally`: one line per
window of at least an hour, `[presence] legacy GET /api/presence served N calls from M callers ...`;
nginx's access log drops that route's query (`access-log-redaction.test.mjs`). Removal waits on
that line staying silent ([legacy-compatibility](../legacy-compatibility.md#no-date-yet---the-presence-ids-in-a-url)).

### The anonymous census

`GET /api/admin/presence` (global admin, else 403) answers `{ devices, users, groups: [{ platform,
version, devices, users }] }`; `GET /api/admin/presence/history?window=24h|7d|30d` (any other value is
a 400; absent is `24h`) answers `{ now, intervalSecs, windowSecs, samples: [{ t, devices, users, groups }] }`.
No id of any kind is on either wire; `users` is DISTINCT, so not the sum of the groups.

**What a socket declares.** `platform=` (`web`, `android`, `ios`, `macos`, `windows`, `linux`; else
`other`) and `app_version=` (`[0-9A-Za-z.-]{1,32}`, build metadata after `+` dropped; else `other`);
nothing declared is `unknown`. `ClientKind::from_query` bounds both, a sample names at most 32
versions (the rarest merge into `other`), and a stored point keeps at most 64 cells
(`MAX_GROUPS_PER_POINT`, the rest summed into `(other, other)`). Every (platform, version) cell is kept,
down to one device.

**Where it is kept.** The declaration is a string `monitor:client:{userId}:{deviceId}`
(`platform|version`) written beside each presence refresh with the same TTL, deleted by the script
that deletes the presence key. The census is derived from the shared `user:online:*` keys joined with
these, never from a process's own socket map, so two gateways never double count.

| Series | Key | Step | Retention |
| --- | --- | --- | --- |
| fine | `monitor:presence:samples` (sorted set, one JSON member per minute) | 60 s | 24 h |
| coarse | `monitor:presence:samples:5m` | 300 s, MAX per bucket | 30 d |

The `30d` window is the coarse series rolled up to 1800 s (`rollup_max`), so no window answers more than
2016 points. The coarse value is the MAX per bucket (`merge_max`, idempotent and order free; it answers
"how many at most"), written by the replica that wrote the minute through a compare-and-swap script
(`RECORD_COARSE`, 5 attempts). Redis, not Postgres, holds it: every input is Redis state, the gateway has
no database, and losing the series loses a chart only.

**Replicas.** Every replica samples at each minute boundary; `RECORD_SAMPLE` writes the minute only if no
member has that score, and a taken minute costs one `ZCOUNT`. Time is Redis's `TIME`, never a replica's:
the script trims against it and refuses a minute more than one interval from it (the replica logs its skew
at WARN), and reads are bounded to Redis's now. A minute nobody sampled is a gap (`null`); nothing is
interpolated, and an unreadable Redis answers 503, never an empty census.

### Presence push (decision 2026-12-29, lead, reversible)

The phone used to poll every 10 s over a live WebSocket. A TTL expiry has no event, so the push is
built beside the poll, never in place of it. Charter: principle 3 (attention), 7 (simplicity).

| Piece | Name | Where |
| --- | --- | --- |
| Capability the client declares | `presence-push-1` in `caps=` (not in `KNOWN_CAPABILITIES`: no service addresses by it) | `addressing.rs` `SessionCaps.presence_push`, `frameDelivery.ts` |
| The bit, from the gateway | `{"type":"gateway.hello","capabilities":["presence-push-1"]}`, queued at admission, only to a socket that declared | `handlers.rs` |
| Client watch | `{"type":"presence.watch","users":[...],"add"?:true}`: no `add` replaces the set, `add` unites; at most 80 ids per frame (the inbound frame limit is 4 KiB), at most 999 per answer | `presence_push.rs` `handle_watch` |
| Gateway answer | `{"type":"presence.snapshot","ok":bool,"asked":[...],"users":{id:bool}}`; an asked id absent from `users` is hidden, never offline; `ok:false` = audience or Redis unavailable | same |
| Edge | `{"type":"presence.edge","userId":"...","online":bool,"at":int}` to each local watcher of that user | `deliver_edge` |
| Cross-process bus | Redis channel `presence:edges`, payload `{userId,online,at}`; every gateway process subscribes | `subscribers.rs` |

**An edge is a USER's, not a device's.** The online edge is published at connect when no
`user:online:{user}:*` key existed before this device wrote its own (read before the write); the offline
edge is published from `leave_session` (every path that retires a session) when no such key is left after
the leave script. A device leaving while another stays is no edge. Both reads are one `SCAN`
(`user_is_online`, shared with the poll). **Not an edge:** a key that expires (a crashed process) and a
refresh after an expiry; the watch re-send below heals both. **Edge order is decided at the cause:** each
edge carries `at`, Redis `TIME` in microseconds, taken AFTER the presence write for an online edge and BEFORE
the `SCAN` for an offline one (`edge_clock`). An offline edge decided on an empty `SCAN` and published late,
after the user came back, so carries a stamp below the online edge that overtook it, and the client ignores an
edge older than the last it applied to that user (`presenceStore.applyPresenceEdge`; an unstamped edge from an
older gateway is applied as it arrives). Edges are trusted only once push is proven on the socket, and a socket
that closed or paused detaches push at once (`BaseMlsService`), so presence polls again immediately.

**Where frames land (2026-12-29, worker side 2026-12-31).** The service runs in a worker (`mlsHost.sharedworker.ts`), whose import graph must never reach a rune store, so the
socket code talks to `presenceSink.ts` (no page imports) and `presenceStore.ts` registers itself there when the PAGE loads it. In a worker the registered sink is
`PresenceBridge` (`workerPresenceBridge.ts`): it hands each frame to every tab over the port (`presence` message, `PresenceHostEvent`), a tab applies it to its own store
through `bindHostPresence` (`mlsHostPresence.ts`), and the store's `presence.watch` goes back as `presence-send`. The gateway keeps ONE watch set per connection and a replace cuts the
other off, so the bridge keeps each tab's list and sends the UNION (cut at 80 ids per frame); a tab that left drops out at the next watch, and a tab that attaches after the hello is
told push is available when it binds. A socket that refuses a send detaches every tab. The page-side bind is called by the boot wiring of slice 4b
([mls-shared-worker](../frontend/mls-shared-worker.md)); until the compiled switch turns on, no tab runs the worker.

**The same audience as the poll.** A watch asks `PresenceAudience::visible_to` (the poll's own call) and
stores only the visible ids; the watch is set BEFORE the snapshot is read, so an edge between the two is
delivered and may repeat the snapshot, and it is PUT BACK to its previous value if that read fails (an
`ok:false` frame stores nothing). **The server enforces the audience itself:** every 60 s
(`WATCH_RECHECK_SECS`, the client's resync cadence) `recheck_watches` re-asks `visible_to` once per viewer for
every stored watch and drops the ids no longer visible, with no client frame involved, so a removed or banned
viewer stops receiving edges within a minute. The question is cut in chunks of 999 (the audience services
refuse more), the stored set is capped at 999 (a watch frame that would pass it is refused, `ok:false`, nothing
stored), and only the ids snapshotted at the start of a round are judged. **It fails closed per viewer**
(charter principle 1): a viewer whose audience cannot be established has their watched ids dropped, so their
next resync answers `ok:false` and the client falls back to HTTP, which answers 503 during an outage. The loop
is supervised (a panic is logged and it restarts) and the map lock is never unwrapped.

**The client keeps polling until the gateway proves it pushes.** The hello attaches the socket; the FIRST
`ok` snapshot proves it; until then the 10 s HTTP poll runs. Proven, the interval sends the watch again every
6th tick (`PUSH_RESYNC_TICKS`, a count of ticks, not a second timer) and polls nothing. A socket that refuses a
send, an `ok:false` snapshot, a watchlist over 999 ids or a gateway whose hello lacks the capability all mean
HTTP. No hello (an older gateway) means HTTP for ever: [legacy-compatibility](../legacy-compatibility.md).
Frames are handled before the MLS inbound gate (a dot waits for no restore).

There is no time-based cache in front of the audience lookups: a poll behind a 5-10 s cache would be a clock
deciding what a member sees after leaving.

**The admin page** polls live (10 s) and history (60 s) only while the tab is visible. Version line colours
take the slot of their place counted from the OLDEST shown version (`buildSeries`), so a new release repaints
no older line.

### Our own other devices (decision 2027-01-01, taken by the lead during the owner's absence)

A user-level watch cannot tell when another device of OUR account comes up (our user is always online
through this one). A socket that declared `presence-push-1` may send `presence.own.watch` (no body): the
gateway marks the connection (`Watch.own_device`, the device id of the socket: an edge is never echoed to the device it is about; it survives a failed frame's `restore_watch`), answers `presence.own.snapshot` `{ok, devices}` (the
account's OTHER devices with a presence key, read with `SCAN` after the mark is set so no edge falls in the
gap) and from then on sends `presence.own.edge` `{deviceId, online, at}` for each device of the same account.
There is no single-flight flag on purpose: the socket's frames go through ONE serial dispatch loop that awaits
`handle_own_watch`, so a repeated `presence.own.watch` is not read until the running snapshot is answered. On the
client a waiter re-armed after a wake that changed nothing is `edgeOnly`: a snapshot never wakes it again, only
a new up edge, so wake, re-ask, re-park is bounded by the devices' own comings and goings.
The edge travels on its own Redis channel `presence:device-edges`: published after a device's presence write
(every connect) and, after a session left, only when the device holds no presence key any more (a sibling
tab keeps it). It reaches sockets of THAT account only (`deliver_own_device_edge`), never another viewer, and
needs no audience check. Charter principle 1. Clients: `whenOwnDeviceComesOnline` in `presenceStore.ts`
(carried through the worker bridge as `own-snapshot` / `own-edge`); no push socket means nothing is sent and
the wait ends at the next start, said in the log. Tests: `presence_push.rs`, `presencePush.test.ts`,
`mlsHostWorkerSocket.test.ts`.

## Rules in force

- "Not visible" and "offline" are different answers, told apart by absence, because answering `false`
  for both would state "offline" about someone who may be online.
- Presence never answers 401 or 403 for a missing audience, because a client may read those as "sign out".
- A block does not hide presence, because the audience reads membership tables and a block ends no
  membership ([moderation-and-blocking](../moderation-and-blocking.md#what-a-block-does-not-do)).
- No time-based cache in front of the viewer lookups, because a clock would then decide what a member
  sees after leaving; the indexes make the question cheap.
- Each capability has its own hash, never a new spelling of the first, because shipped chat-delivery
  compares the history field whole and a list in it would break old readers.
- A presence write is one Lua script that validates before its first write, and never overwrites an older
  gateway's `true`, because it is the only trace of a session whose declaration nobody can read.
- The census is derived from shared Redis keys, never from a process's own map, because a device with a
  session on each replica would count twice.
- The census takes time from Redis and refuses a skewed minute, because a replica with a wrong clock
  would otherwise trim real history and hold minute slots.
- The admin routes return counts only, never an id (`the_admin_routes_return_counts_and_never_an_id`
  fails on any id), because the tool is monitoring, not a list of people.
- The `window` parameter is a closed set, because no request may ask for an unbounded read.
- Usage counting adds `HMAC-SHA256(key, account id)`, never the id, to Redis, because a plain hash of a
  guessable id would answer "was X online" for whoever holds a key copy ([usage-dashboard](../usage-dashboard.md)).

## How to verify

- `cargo test` in `apps/chat-gateway`: `presence.rs` (the real handler against fake services on loopback),
  `audience.rs`, `addressing.rs`, `census.rs` (`two_replicas_sampling_the_same_minute_write_it_once`,
  `a_write_skewed_ahead_neither_trims_nor_appears`, `a_device_counts_once_whatever_gateway_holds_it`);
  Redis-backed ones need `GATEWAY_IT_REDIS_URL`.
- The audience services: `internal-presence.integration.spec.ts` (social-service) and the chat-delivery spec.
- Frontend: `presenceStore.contract.test.ts` pins the chunk size to the contract.
- Logs: `[presence] audience unavailable ... answering 503` outliving a deploy is a broken audience.

## See also

- [chat-gateway](chat-gateway.md), [usage-dashboard](../usage-dashboard.md),
  [register of processing](../compliance/register-of-processing.md) (the census row), [libs](../libs.md)
- [history-answer-addressing](../protocols/history-answer-addressing.md), [api-surface](../protocols/api-surface.md)
