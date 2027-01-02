# Offline and weak network: what the app does today, measured, and the plan

> **Request (user, 2026-10-09):** *Canari is extremely bad and laborious on a weak connection. It must
> be usable with NO connection, a WEAK one and a GOOD one, on web, Android and iOS. Messages seem to
> appear only once sent.* Direction decided: optimistic send plus a durable queue, **measured first**.
> This page is the measurement phase. No production code changed; the plan at the end is for the
> sessions that follow.

**Read first: [local-first-ui](local-first-ui.md)** (the rule that no interaction servable locally may
await the network, and the phone measurement of 2026-09-22 this page extends) and the Outbox section of
[chat](modules/chat-outbox-leader.md).

## 0. The verdict, in five lines

1. **The premise is false for direct messages and groups (MLS), true for community salons.** A DM or
   group message is shown at once (28-50 ms, every network condition, including offline) and sits in a
   durable IndexedDB outbox that survives a reload. A SALON message is not shown at all until the
   server has it, and **sent while offline it is LOST**: the composer is emptied, a toast says
   "Echec de l'envoi", nothing is queued, nothing is on screen.
2. **The cold start is the weak-network killer, not the send.** Cold on "Slow 3G" the list is usable
   after **103-108 s** (first paint 23 s). Warm it is 2.1 s (Slow 3G) / 6.0 s (2G-like).
3. **Nothing in the app has a deadline.** `apiFetch` has no timeout; the connectivity store only knows
   "reachable" or "transport failure", never "slow". A slow link is a spinner of unknown length.
4. **The local estate serves JS/CSS/WASM uncompressed over HTTP/1.1, and so did PRODUCTION until
   WP-W1 (2026-10-09)**: `canari.emse.fr` answers from the host with no CDN in front (the 723 kB brotli
   WASM of 2026-09-16 was a Cloudflare-era number), and a `curl`/Chrome read that day showed no
   `Content-Encoding` on any JS, CSS or WASM. Production does speak h2, which the local rig does not,
   so the local bytes are exact and the local latency rounds are pessimistic ([section 10](#10-package-status-2026-10-09)).
5. **The warm start fires ~90 API calls** (duplicates included) for a 2-conversation, 8-community
   account; on Slow 3G the chain keeps running for **18.6 s after the list is usable**.

## 1. Method, and what it cannot see

- **Client:** the harness W2 Chrome (visible, `localhost:9223`, the sandbox `peer` account), attached
  over CDP; `Network.emulateNetworkConditions` per scenario, restored after each; `Network.clearBrowserCache`
  for "cold". **Why not a headless Chrome on a private profile, as planned:** the local estate signs
  in through the production identity provider, and the brief forbids touching it; a fresh profile has
  neither a session nor an MLS device. W2 was checked idle (last harness activity 2026-10-07), brought
  to front, reloaded and navigated by this session; W1 (`owner`) is logged out and was NOT touched, so
  **delivery at the peer was not measured** (an open row, section 8). Debris: messages `NET-*` in the
  `Canari Test Alpha` DM and in `#general` of `Canari Test Venue` (both sandbox).
- **Profiles:** Slow 3G = 400 ms RTT, 400 kbit/s both ways; 2G-like = 800 ms, 50 kbit/s; fast = none.
  Warm = HTTP cache populated by an earlier unthrottled load; cold = cache cleared (IndexedDB, MLS state
  and the session are NOT cleared, so "cold" is a cold HTTP cache on a signed-in device).
- **Usable** = `main` holds the conversation list (`innerText` over 80 characters), PIN prompt absent.
- **Blind spots, stated so nobody over-reads a number:** (a) CDP throttling does NOT shape the gateway
  WebSocket, so a salon bubble delivered by `channel.message.created` arrives faster here than on a real
  link; (b) local nginx is HTTP/1.1 (6 connections), production is h2/h3 behind Cloudflare, so the
  201 JS requests cost more latency rounds here; (c) the sandbox holds no media and short histories, so
  **payload sizes per screen are floors**; (d) Android's `plugin-http` is invisible to CDP
  (local-first-ui section 1), so even a clean phone run needs the TCP shaper; (e) one run per cell
  except where noted - these are a map of causes, not a benchmark.

## 2. Inventory: every path that needs the network

"Offline" = link down. "Weak" = Slow 3G / 2G-like. Evidence is file:line on `main` at 2026-10-09.

| Path | Offline | Weak | WS drop / retry | Evidence |
| --- | --- | --- | --- | --- |
| **Send DM / group text** | Bubble at once, `pending` ("En attente"), durable; sent after reconnect | Bubble at once; `sending` until the POST answers (1.0 s Slow 3G, 2.5 s 2G) | POST cut -> back to `pending`, retried after the link returns; at-least-once + receiver dedup on `messageId` | `utils/chat/messaging.ts:96-170` (echo + entry are ONE write), `utils/chat/outbox.ts` (flush, `BACKOFF_MS` 2/5/15/30/60 s) |
| **Send DM / group media** | Placeholder bubble, bytes kept in IDB, upload then send on flush | Same; the upload has no progress or deadline | Upload ref persisted before send (no re-upload) | `composables/useMessaging.svelte.ts:1138+`, `outbox.ts` `prepareMedia` |
| **Send salon text/reply** | **LOST**: composer emptied, toast "Echec de l'envoi. Reessayez dans un instant.", no row | No local row; appears when the server has it (and its WS push arrives) | Throw -> toast; nothing retried | `messaging.ts:94-146` ("server-authoritative, no outbox"), `channelCrypto.ts:309` |
| **Send salon media** | Upload throws; files re-staged in the picker (`pendingMediaFiles`), no bubble | Upload blocks the composer (`isUploadingMedia`), no progress, no deadline | Same | `useMessaging.svelte.ts:1139-1160` |
| **Edit / delete / react / pin (DM, group)** | Control entry in the outbox, converges later; a delete of an unsent message withdraws it | Same as send | Same; kind `control` is silent and durable | `messaging.ts:187-420` |
| **React (salon)** | Pill flips at once, then ROLLED BACK on a transport failure; never queued | Same | Rolled back only when nothing was sent | `useChannelWorkspaces.svelte.ts:1349-1400` |
| **Edit (salon)** | Nothing changes, error logged; no queue | Waits for the POST before applying | Same | `useChannelWorkspaces.svelte.ts:1294-1330` |
| **Pin / poll vote (salon)** | HTTP, no echo until answer | Same | Fire-and-forget `.catch` | `MainChatPage.svelte:973` |
| **Read-mark** | DM/group: control entry (durable). Salon: `POST /api/channels/:id/read-mark`, **owed durably in localStorage (`salonReadMarkQueue.ts`) from the instant it is decided, delivered at the debounce, on leaving the salon, at community load and at live-stream return, always BEFORE `unread-counts` is asked; a failure keeps it owed, except the server's `404 CHANNEL_NOT_FOUND` (the salon was deleted while the mark was owed), an ANSWER on which the mark is dropped and said once (`ReadMarkTargetGoneError`, 2026-10-29), as is a mark of a salon `channel.deleted` names. A salon load sets the reader's OWN mark to the server's (or a higher one still owed), never to the row restored from disk: a belief held above the server's meant reading moved nothing and nothing was ever posted (`#infos`, 2026-10-09; `salonMarksAfterLoad`)** | Same | Same | `ChannelService.ts:808`, `ChatBackgroundService.svelte:644` |
| **Open a conversation** | Served from the local store; history top-up is the network part | MLS history is incremental (`?after=`, 1 request, 1-2 kB in the sandbox) -> 1.75 s Slow 3G / 3.1 s 2G until quiet | Re-fetched on reconnect via `fetchPendingMessages` | `mls-client/mlsDeliveryApi.ts:1075`, `initializeConnection.ts:158` |
| **Open a salon** | Needs HTTP: `GET .../messages?limit=100` | 100 ciphertext rows per open (size unmeasured, sandbox salon is near empty) | Live channel messages are not persisted one by one; the last page a load drew is kept, drawn first at the next open (offline included) and replaced by every load ([F4](community-open-budget.md#f4-built-2026-10-15)) | `ChannelService.ts:869-884`, `social-service channel.service.ts:3383` |
| **Cold start (web)** | **Browser error page** (`ERR_INTERNET_DISCONNECTED`): no service worker, no cached shell. Recovers on `navigate` once online | See section 3.2 | - | measured; `grep serviceWorker src` is empty; Tauri embeds the frontend (`frontendDist`), so native cold start has no download |
| **Cold start (session)** | `apiFetch` proceeds without a token on a transport failure; offline unlock exists | `auth/refresh` is the first API call, serial behind the JS bundle | - | `utils/apiFetch.ts:50-68`, [auth](modules/auth.md#what-happens-on-reconnect) |
| **Feed / notifications / agenda** | Fetch on tab switch; served from `feedCache` when warm, and from the stored first page when cold or offline since 2026-10-15 (feed only, [posts](modules/posts.md#the-feed-is-drawn-from-the-device-first-then-the-server-page-merges-over-it-2026-10-15)) | 1-3 requests per tab, one RTT deep each (sandbox data tiny) | - | [local-first-ui](local-first-ui.md) section 3; measured section 3.3 |
| **Media view** | Blob cache only; no cache = skeleton/error | Full encrypted blob (chat images up to 2560 px / q 0.92, no thumbnail variant), `no-store` at the server | Aborts handled (`AbortController` in `mediaBlobCache`) | `media.ts:130-134`, `media.controller.ts:546,606` |
| **Calls** | Held off (`CALLS_ENABLED=false`) | - | - | [calls](modules/calls.md) |

Reading the table: **every DM/group path is already offline-capable. Every SALON write path is not**,
and every read path that is not "an open DM" depends on the network.

## 3. Measured

### 3.1 The send path (W2, DM `Canari Test Alpha`, and `#general`; times from the press of the send button)

| Scenario | DM / group: bubble visible | DM: `sending` | DM: `sent` | Salon: bubble visible | Notes |
| --- | --- | --- | --- | --- | --- |
| Good link | 28 ms | 53 ms | **146 ms** | 96 ms | salon POST answered 201 in 63 ms |
| Slow 3G | 43 ms | 502 ms | **973 ms** | 133 ms (*) | (*) WS push is not shaped by CDP, so the real figure is higher |
| 2G-like | 40 ms | 1108 ms | **2512 ms** | 605 ms (*) | POST answered at 1296 ms |
| **Offline, send, wait 13 s, link back** | 50 ms, `pending` | - | **3.76 s after the link returned** | **never** | salon: composer emptied at +1.5 s, toast shown, nothing queued |
| **Link cut 750 ms into a slow POST** (`wsdrop`) | 37 ms | 769 ms | state back to `pending` at 780 ms; POST failed `ERR_INTERNET_DISCONNECTED`; **5.3 s after the link returned** the retry went out and `sent` followed | not run | no duplicate bubble (marker count unchanged, 2 = bubble + list preview) |
| **Kill with an unsent message** (offline send, reload with link restored) | 30 ms `pending` | - | after the reload the message is on screen, `sent`, **one** copy, within 5.4 s | - | the row survives the document teardown: IndexedDB, not RAM |

What this says: **the optimistic row + outbox exists and works for MLS**; the cost on a weak link is
the 1.0-2.5 s of `sending` and the 3.8-5.3 s between "link back" and "flush". What it does not cover is
the whole salon surface. The gap between `online` and the first POST after a reconnect is the
connectivity cascade (`online` event -> `serverReachable` only restored by the next successful call ->
`onReconnect` -> incoming-queue barrier -> flush); [chat](modules/chat-outbox-leader.md)
documents the previous 3 min 11 s version of this.

### 3.2 Load weight and the critical path to a usable list (W2, `/chat` reloaded)

Bytes are `encodedDataLength` on the LOCAL estate (uncompressed JS/CSS/WASM, see section 1).

| Run | First paint (FCP) | First text (nav shell) | List usable | Requests | Transferred | JS | WASM | CSS+font | API |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Good link, cold | - | - | 0.41 s | 302 | 4.4 MB | 201 req / 1.9 MB | 2.0 MB | 0.3 MB | 90 req / 122 kB |
| Good link, warm | - | - | 0.21 s | 302 | 72 kB | 0 | 0 (cached) | 0 | 90 req / 72 kB |
| Slow 3G, warm | - | - | **2.1 s** | 302 | 72 kB | cached | cached | cached | 90 req, **last one ends at 18.6 s** |
| 2G-like, warm | - | - | **6.0 s** | 231 at 26 s | 13 kB | cached | cached | cached | 20 of 90 done at 26 s |
| **Slow 3G, cold** | **23.0 s** | **52.2 s** | **103-108 s** | 249-376 | 4.4-5.2 MB | **57 s to finish** (201-270 files) | 2.0 MB: **58.8 s -> 103.1 s** | - | first call (`auth/refresh`) at **57.5 s** |
| 2G-like, cold | not run to the end | | **~12 min computed** (4.4 MB / 6.25 kB/s); the run was killed | | | | | | |

The Slow 3G cold timeline, from the request log of that run:

```
 0.0 s  GET /chat (SSR document, 19 kB, answered at 0.8 s)
 0.7 s  201..270 JS files requested; 6 connections (HTTP/1.1)            ... FCP at 23 s
57.5 s  all JS in -> POST/GET /api/auth/refresh, /users/batch, /version ... (5 calls, ~0.5 s each)
58.8 s  mls_wasm_bg.wasm (2.09 MB) starts, 44 s at 50 kB/s
103.1 s WASM done -> NOW the workspace, groups, unread, avatar calls start  ... list usable
```

Three structural facts fall out, each independent of the local estate's compression:

1. **The WASM starts only after the whole JS graph and one auth round trip.** `hooks.client.ts:67`
   (`prefetchMlsWasmAtBoot`) runs inside the bundle, so it cannot start before the bundle is parsed.
   A `<link rel="preload">` in `app.html` would overlap the two transfers.
2. **The list waits for the WASM.** None of the group/workspace calls is issued before it finished
   (103.1 s above), although the conversation names and previews live in the local store. Whether that
   is a real data dependency or an ordering is the first thing to establish (WP-W3).
3. **The warm start is a serial chain, not a payload.** 72 kB in 90 requests; on Slow 3G the chain
   ends 16.5 s after the list is usable, on 2G-like it had not ended at 26 s. The sandbox account
   has 2 conversations and 8 communities and the chain is: refresh -> users/batch -> {version,
   announcement, devices} -> {notification-preferences, workspaces/user/me, sessions/device, mls/messages,
   unread-counts} -> `mls/users/<id>/groups` -> **three calls per community** (`distribution-group`,
   `members`, `user/me`) -> **two `mls/groups/<id>` per group**. Duplicates in one start: `mls/devices/...`
   x3, `mls/users/.../groups` x3, `unread-counts` x2, `users/batch` x2, every `mls/groups/<id>` x2.
   Two `404 /api/users/<id>/avatar` per start (a user without an avatar asks every boot).

*Correction, 2026-10-09:* this paragraph assumed production's edge compressed (the 723 kB brotli WASM
of 2026-09-16). It no longer does: production's origin served the raw 2 126 190-byte WASM, the raw
240 kB stylesheet and raw JS, exactly like the local nginx, which compressed only `application/json`.
The gzip fix and its measurement are [section 10](#10-package-status-2026-10-09).

### 3.3 Per screen, client-side navigation from `/chat` (sandbox data, so FLOORS)

| Screen | Requests | Good link: quiet after | Slow 3G | 2G-like |
| --- | --- | --- | --- | --- |
| Discussions | 1 | 0.84 s | 1.2 s | 1.7 s |
| Open a DM (history `?after=`, members x2) | 3-4 | 0.92 s | 1.75 s | 3.1 s |
| Feed (`/api/posts?limit=20&feed=...`, notifications, presence) | 6-7 | 0.87 s | 1.3 s | 2.2 s |
| Notifications | 1-3 | 0.81 s | 1.2 s | 1.7 s |
| Agenda | 2-4 | 0.82 s | 1.2 s | 2.2 s |

Warm navigation is cheap and one-RTT deep: the local-first work of 2026-09-23 holds. What this phase
could NOT measure is the weight of a real feed (20 posts with media), a real salon page (100 rows) and
a long DM history; the code says: chat images are compressed to **2560 px / q 0.92** and uploaded as ONE
encrypted blob each (`media.ts:130`), posts to 1600 px / q 0.85 (2048 px / q 0.92 until 2026-11-06), comments to 1280 px; the server cannot make
thumbnails of ciphertext, so **a 300 px bubble downloads the full image**; the media route is
`no-store` (`media.controller.ts:546`) so only the client's blob cache keeps it.

### 3.4 Timeouts and retries, per call family

| Call | Deadline | A slow answer shows... | Retries |
| --- | --- | --- | --- |
| `apiFetch` (every REST call: channels, social, users, MLS delivery) | **none** (`utils/apiFetch.ts:37`; local-first-ui ledger row 6) | spinner/skeleton for as long as the browser tolerates | one retry on 401 only |
| MLS send POST | **none** (`mlsDeliveryApi.ts:1021`); one flush loop awaits entries one by one, so **one stalled POST holds every queued message behind it** (`outbox.ts:861-866`) | `sending` forever | ladder 2/5/15/30/60 s on a failure that is NOT a stall |
| MLS ACK | 10 s per attempt, 4 attempts (`ackRetry.ts:20`) | silent | bounded |
| WASM fetch | 15 s, **on the response head only** (`mlsWasmLoader.ts:30`); the body is unbounded, which is correct | error only if the head is late | none |
| Version check | 8 s (`appVersion.ts:178`) | silent | none |
| Calls token | 12 s | held off | - |
| Progress deadline helper | exists (`mls-client/progressDeadline.ts`, silence-based, honest at any speed) | but is used only where it was written | - |
| Reconnect / recovery cadence | `RECOVERY_TIMEOUT_MS = 60 s` per group (`recovery.ts:24`) | silent | one HTTP call per group per minute, not multiplied |
| Connectivity store | none: `isOffline = !online || !serverReachable`, `serverReachable` flips only on a TRANSPORT FAILURE | **no "slow" state exists** | - |

Retries do not multiply load in the measured paths (the outbox backs off to 60 s and refuses to run
offline), but **an unbounded request is worse than a retry**: it keeps a connection of the 6 and the
uplink occupied, and on a slow link everything else queues behind it.

## 4. Root causes

| # | Cause | Where | Effect measured |
| --- | --- | --- | --- |
| R1 | Salon sends are inline `await`s with no local row, no queue | `messaging.ts:94`, `channelCrypto.ts:309`, `useMessaging.svelte.ts:1704` ("no local echo: the broadcast renders the bubble") | offline: text lost; weak: invisible until the server has it |
| R2 | The send is a throw-and-toast and the composer is found empty 1.5 s after a failed salon send (whether it is cleared before the answer or not restored after it is to be read in the handler, WP-OFF-1) | `useMessaging.svelte.ts` `handleSendChat` | the draft is destroyed on failure |
| R3 | Salon edit / pin / vote apply only after the await; salon read-mark swallows failure | `useChannelWorkspaces.svelte.ts:1314`, `ChannelService.ts:808` | no echo, no retry |
| R4 | The server ignores the client's `messageId` and mints its own row id | `channel.dto.ts:218`, `channel.service.ts:3100` | a replay of a salon send has no idempotence key (only the `(session, index)` unique constraint answers 409 `CHANNEL_MESSAGE_KEY_REUSED`, `:3208`) |
| R5 | No deadline on any REST call; no "slow" notion | `apiFetch.ts:37`, `connectivity.svelte.ts` | spinners of unknown length; one stalled POST blocks the outbox |
| R6 | Cold start downloads JS -> auth -> WASM strictly in series | `hooks.client.ts:67`, `mlsWasmLoader.ts` | 57 s + 45 s on Slow 3G. **Fixed by WP-W2** (section 10) |
| R7 | First list render waits for the WASM, the gateway socket and the session flip | `sessionAuth.ts:758` -> `:871` -> `:1184` -> `:1208` (graph in section 10.3) | 103 s vs 58 s. **Diagnosed, NOT fixed** |
| R8 | The boot sync is a ~90-call chain with duplicates, per-community and per-group calls | `loadExistingConversations`, `useChannelWorkspaces` | 18.6 s settle on Slow 3G warm; 2G did not settle in 26 s |
| R9 | The origin compresses only JSON, PRODUCTION INCLUDED (no CDN in front) | `Dockerfile.frontend` gzip block | 4.4 MB cold instead of 1.65 MB. **Fixed by WP-W1** (section 10) |
| R10 | No service worker: web cold start offline is the browser's error page | measured | 0 % usable offline on web (native is unaffected) |
| R11 | E2E media has no thumbnail variant | `media.ts:130`, media-service | full image per bubble |
| R12 | Reconnect to flush takes 3.8-5.3 s: `online` -> reachability only on a successful call -> incoming-queue barrier | `connectivity.svelte.ts`, `outbox.ts:835-846` | slow resume |
| R13 | Encrypt and POST are one unit; a failed POST has already consumed a send generation | `BaseMlsService.ts:4178` (`emitFrame`) | each failed attempt burns one generation; bounded by the 60 s ladder but UNMEASURED against the receiver's forward-distance limit |

## 5. Work packages, ordered by gain per effort

Seconds are measured above unless marked *(est)*. "Test" is the one that must exist before the
package merges. Each is a pull request of its own.

| WP | What | Effort | Gain | Test |
| --- | --- | --- | --- | --- |
| **WP-OFF-1 (BUILT 2026-10-09, [chat](modules/chat-outbox-sending.md))** | **Never destroy a salon draft**: clear the composer only on success; on failure keep the text and show the error on the composer. No new mechanism | S | stops the only measured DATA LOSS | unit on the send handler (failure keeps the draft) + harness row: offline salon send, text still in the composer |
| **WP-W1** | Verify production's origin compression (`curl -I` with `Accept-Encoding: br`); enable gzip/brotli for `js/css/wasm/svg/woff2` in the frontend nginx where missing | S | local/dev/non-edge cold Slow 3G 103 s -> ~38 s *(est from bytes)*; production gain depends on the check | asserted by a test reading the generated nginx config, plus a curl row in the deploy smoke |
| **WP-W2** | Start the WASM in parallel with the JS: `<link rel="preload" as="fetch" crossorigin>` for the hashed `.wasm` in `app.html` (hash known at build) | S | removes the serial 44 s (-> bandwidth-bound: ~-20 s on Slow 3G *(est, same bytes in parallel)*, more on a real h2 link) | build test: the hashed name in the preload equals the `?url` import; measured with the CDP profile |
| **WP-W3** | Find out whether the list truly needs the WASM; if not, render the list (names, previews, unread) from the local store before it | M | up to **-45 s** cold Slow 3G (list at ~58 s instead of 103 s) | trace of what in `ensureMls` the first list render awaits; then a boot-order unit test that the list renders with the WASM promise pending |
| **WP-OFF-5** | **SHIPPED 2026-10-09 (section 11).** **A deadline and a `slow` state**: route `apiFetch` through the progress-deadline helper (silence, never total), type the failure `StalledRequestError`, add `connectivity.slow` (a request > N s in flight) and show "Connexion lente" instead of an endless spinner; the outbox treats a stall as retry-with-backoff and stops head-of-line blocking | M | bounds every "spinner of unknown length"; unblocks the queue behind one dead POST | `apiFetch` stall unit test; outbox test "a stalled first entry does not delay the second" |
| **WP-W4** | Cut the boot chain: dedupe the repeated calls (`devices` x3, `groups` x3, `groups/<id>` x2, `unread-counts` x2), one batched call for the per-community triplet, conditional requests (ETag/304) for stable payloads, stop asking for avatars that 404 every boot | M | ~90 -> ~35 calls *(est)*; Slow 3G settle 18.6 s -> ~6 s *(est)*; 2G becomes settleable | a counting test over a recorded boot (the CDP log of this page is the fixture): no URL twice, request budget |
| **WP-OFF-2 (BUILT 2026-10-09, [chat](modules/chat-outbox-sending.md); the harness rows are owed)** | **Salon optimistic row** with `pending/sending/error` and a retry/delete affordance; id = the client UUID already placed inside the ciphertext (`AppMessage.message_id`), reconciled with the `channel.message.created` row by that inner id | M | salon bubble in ~40 ms like DMs (today 96 ms-600 ms+ and offline never) | reducer test: local row replaced, never duplicated, by the server row; harness row on both clients |
| **WP-OFF-3 (BUILT 2026-10-17, [section 16](#16-wp-off-3-and-wp-off-4-built-a-salon-write-waits-for-the-link-and-a-repeat-is-one-row-2026-10-17))** | **Salon durable outbox** (IndexedDB, same store as MLS, `channel` kind) + server idempotence: store the client `messageId` as a nullable unique `(author, channel, client_message_id)` and answer the stored row on repeat | M-L | offline salon send works; replay without duplicate | server spec (repeat POST returns the same row), outbox spec (replay after a cut), harness: offline send, kill, restore |
| **WP-OFF-6** | **SHIPPED 2026-10-09 (section 12).** Make resume prompt: probe reachability itself on `online` rather than waiting for the next failed/successful call; start the flush as soon as the incoming barrier is idle | S-M | 3.8-5.3 s -> ~1 s *(est)* | `outbox.test.ts` trigger table (the five triggers) plus a CDP row |
| **WP-OFF-4 (BUILT 2026-10-17, [section 16](#16-wp-off-3-and-wp-off-4-built-a-salon-write-waits-for-the-link-and-a-repeat-is-one-row-2026-10-17))** | Salon edit / pin / vote / read-mark through the same queue, optimistic with rollback only on a refusal | M | consistency with DMs | per-action reducer tests |
| **WP-W5** | Trim the boot bundle: find why 201-270 JS files are fetched before the list (route-level `modulepreload`, eager imports of other tabs), split the 480 kB and 350 kB chunks | M-L | cold JS 57 s -> *(est, needs a bundle report)* | a bundle budget test (entry JS bytes, file count) |
| **WP-OFF-7** | Persist the encrypted MLS frame once per epoch and re-POST the SAME bytes while the epoch has not moved; re-encrypt only after an epoch change (inner `messageId` dedup stays the safety net) | M | removes the burned generations of R13; needs the delivery service to accept a byte-identical repeat | measure burn per failed attempt first; then a `BaseMlsService` spec with a failing POST |
| **WP-W6** | Web service worker precaching the app shell (immutable hashed assets, `index` fallback), so the web client boots offline into the local-first UI; native unaffected | L | web offline cold start: error page -> ~1 s | CDP row `offboot` (this page's script): reload offline shows the shell |
| **WP-W7** | Encrypted thumbnail variant for chat/post images (e.g. 320 px, uploaded beside the original, original fetched on open) | L | MBs -> tens of kB per bubble on a weak link | size assertion in the upload path; media-service test |

Order to build: **OFF-1 -> W1 -> W2 -> W3 -> OFF-5 -> W4 -> OFF-2 -> OFF-3 -> OFF-6 -> OFF-4 -> W5 -> OFF-7 -> W6 -> W7**.
OFF-1 and W1/W2 are one-day changes that remove the worst measured outcomes (data loss, ~45 s serial
transfer). W3 and W4 are the biggest honest wins and both start with a measurement already described.

## 6. Proposed design (what the packages build toward)

### 6.1 Message states, one vocabulary for every conversation kind

`pending` (queued, not attempted: offline or not yet flushed) -> `sending` (a POST is in flight under a
deadline) -> `sent` (the server answered 2xx) -> `error` (permanent: evicted, deleted group, too large;
the only state that asks the user to act). New: `stalled` is NOT a stored state, it is the UI reading
`sending` for longer than the deadline (WP-OFF-5), so no migration. The existing types
(`types/index.ts:54`, `MessageMetadata.svelte`) already carry the first four; only the salon rows lack
them. UI copy through Paraglide, one clock icon for `pending`, a spinner for `sending`, a tap on
`error` offers retry and delete (delete of an unsent row withdraws it, `deleteMessage` already does).

### 6.2 The durable outbox, keyed by a client id

The MLS outbox (`outbox.ts`, IndexedDB, entry `id` = the client-generated `messageId`) is the model.
Extend it with a `channel` kind carrying `{channelId, plaintextProto, sealed?}` and the same
`pending/backoff/leader-tab` rules. **The key is the client UUID that is already inside every
ciphertext** (`AppMessage.message_id`), so idempotence is end-to-end: readers dedupe on it, the server
(WP-OFF-3) dedupes on the cleartext copy sent beside it (a random UUID reveals nothing).

### 6.3 MLS-safe replay rules (DM, group)

1. **Encrypt at flush, never at compose** (today's rule, keep it): the epoch at send time is the only
   one peers can decrypt. The barrier `waitForMessageQueueIdle` before every flush stays.
2. A POST of unknown fate (timeout, cut after the body left) is retried as a NEW frame with the SAME
   inner `messageId`: peers dedupe, so at-least-once becomes exactly-once in effect. Unchanged.
3. **New (WP-OFF-7):** if the epoch has not moved and no commit was applied since the first encryption,
   re-POST the stored bytes instead of consuming another generation. If the epoch moved, discard the
   stored frame and re-encrypt: a frame for a superseded epoch is undecryptable for up-to-date peers
   and must never be replayed.
4. Never send into a group that is not healthy, never while offline, never past an unapplied incoming
   commit - all three already enforced; they stay the gate and the new work must not add a second path.
5. An evicted / deleted group retires the entry with an `error` row and a system line (exists).

### 6.4 Salon (Graine v2) replay rules

A salon ciphertext is sealed under THIS device's session and consumes a `messageIndex`; the signature
binds the row to its place ([channel-encryption section 21](../protocols/channel-encryption.md)).
So the rules differ from MLS:

1. **Seal once, persist the sealed envelope, replay byte-identical bytes.** The server's unique
   `(session, index)` then makes a replay harmless: 201 the first time, `409 CHANNEL_MESSAGE_KEY_REUSED`
   for any repeat. With WP-OFF-3's `client_message_id` the repeat returns the stored row (200), which
   removes the ambiguity of reading a 409 as "ours".
2. The `seedFrame` rides the same POST as the first message of a session; it is part of the stored
   envelope, so an entry sealed offline is self-sufficient.
3. **If the roster moved between seal and send** (a member left or joined: the session is invalid), the
   stored envelope is discarded and the plaintext re-sealed under the new session. That is the one case
   where a duplicate is possible (the first POST may have arrived), and the reader's dedupe on the inner
   `messageId` is what absorbs it - **to verify first: does the salon reader dedupe on the inner id
   today? (open question, see section 8).**
4. Order: a salon is ordered by the server's `createdAt`; a message delivered late sorts at ITS server
   time, not its compose time. The local `pending` row is therefore pinned at the bottom (author's own
   view) until the server row replaces it. Never re-sort by `sentAt`.
5. Expiry: a salon entry older than the community's retention (or one whose channel the user can no
   longer write to) fails permanently with a visible `error`, never silently; an MLS entry never
   expires on a clock (it ends on eviction, deletion or the user's delete) - the 60 s backoff ceiling
   is the cadence, not a deadline.

### 6.5 UI and per-platform differences

- **All platforms:** one connection strip with three states - `hors ligne`, `connexion lente`,
  `en ligne` - driven by `connectivity` (WP-OFF-5), never by `navigator.onLine` alone (a captive portal
  reports true: [CLAUDE.md](../../../CLAUDE.md) rule). The list and open conversations stay interactive.
- **Web:** no service worker today (WP-W6); leader-tab election means ONLY the leader flushes
  (`outbox.ts`, [chat](modules/chat-outbox-leader.md)); a salon outbox must obey the same
  gate or two tabs seal under one session and collide on `(session, index)`.
- **Android (Tauri):** two network clients (WebView `fetch` and `plugin-http`); a deadline must live
  where each is called; background sends use the native mirror (`outboxMirror.ts`), which today
  knows MLS kinds only; the salon kind needs a mirror decision (probably "foreground only").
- **iOS:** the WebView is suspended in the background, timers stop, and the NSE does not wake on silent
  frames: a queue that relies on a timer after the app is hidden does not run, so flush on
  `visibilitychange`/foreground (exists) and never promise background delivery; the refresh token travels
  in `X-Canari-Refresh` on `tauri://localhost` ([sessions](../sessions.md)) - a replay must read it at
  send time like the token.

## 7. How to reproduce what was measured

The probes were throw-away scripts (a CDP client, no Playwright), described so they can be rebuilt:

- **Load:** attach to W2 (`http://localhost:9223/json/list`), `Network.enable`, `Network.clearBrowserCache`
  for cold, `Network.emulateNetworkConditions {latency, downloadThroughput, uploadThroughput}` in bytes/s
  (400 kbit/s = 50000), `Page.reload`; collect `requestWillBeSent` / `responseReceived` /
  `loadingFinished.encodedDataLength`; poll `main.innerText.length > 80` for "usable" and a `timeOrigin`
  guard so the OLD document is never read as the new one.
- **Send:** open the row with a real `Input.dispatchMouseEvent` after parking the pointer away
  (the nav drawer overlays the first click otherwise), `Input.insertText`, click
  `[aria-label*="Envoyer le message"]`; an in-page 15 ms probe records the first time the marker is in a
  leaf outside `.chat-composer-footer` and the status label (`En attente` / `Envoi` / sent check).
  Offline = `emulateNetworkConditions {offline:true}`; "kill" = restore the link then `Page.reload`.
- **Salon row selector:** `[data-channel-row="general"]`; the community must already be selected.

## 8. Not measured, and owed

**Delivery at the peer** (W1 is logged out; needs the service-account sign-in the brief forbade for this
session). **Open questions:** (1) ~~does the salon reader dedupe on the inner `messageId`?~~ - moot since
2026-10-17: the SERVER keeps one row per (author, salon, client id), so no repeat reaches a reader ([section 16](#16-wp-off-3-and-wp-off-4-built-a-salon-write-waits-for-the-link-and-a-repeat-is-one-row-2026-10-17));
(2) does the delivery service accept a byte-identical repeat of an MLS frame (WP-OFF-7)? (3) how many
generations does a failed POST burn, and what is the receiver's forward-distance limit? (4) ~~is the
production ORIGIN compressing JS/WASM~~ - answered 2026-10-09: it was not ([section 10](#10-package-status-2026-10-09));
(5) ~~what exactly does the first list render await~~ - answered, section 10.3.

**Android (Mi 9T, another agent owns it now), to run later:** (a) airplane/no-link: `adb shell cmd
connectivity airplane-mode enable|disable`, or `adb shell svc wifi disable; svc data disable`; (b) weak
link: `bun shaper.mjs <listen> localhost:8081 <rttMs> <kbps> [lossPct]` + `adb reverse tcp:8081
tcp:<listen>` (shapes BOTH `fetch` and `plugin-http` and the WebSocket; CDP does not), profiles 400/400 kbit
and 800/50 kbit; (c) per scenario: tap-to-bubble, bubble-to-`sent`, kill (`adb shell am force-stop`)
with an unsent message, then relaunch and read the outbox; cold start to list on the native build (no
JS/WASM download, so only the API chain and the PIN/unlock path matter); (d) the background send mirror
under airplane mode. Read results with the harness `a1` client on `localhost:9333`.

**iOS (iPhone 12 on the bench):** Network Link Conditioner (Settings > Developer, profiles "3G",
"Very Bad Network", "100% Loss") or a Mac with `Additional Tools`; the same send / kill / relaunch rows
through `CANARI_PHONE=ios` ([cross-client-ios](../cross-client-ios.md)); plus what only iOS has: a send
while the app is suspended, then foreground; the first launch after a force-quit offline (does the
offline unlock reach a usable list); WKWebView dropping the refresh cookie, so the `X-Canari-Refresh`
path under a flapping link.

**Web:** repeat sections 3.1-3.2 with an HTTP/2 front (the production nginx image behind a local TLS
proxy) and compression on, to replace the pessimistic bytes; and on a real salon / feed with media.

## 9. Related

[local-first-ui](local-first-ui.md), [cold-start](cold-start.md), [chat](modules/chat.md),
[channel-encryption](../protocols/channel-encryption.md), [websocket-protocol](../protocols/websocket-protocol.md),
[mobile](mobile.md), [backlog](../backlog.md).

## 10. Package status (2026-10-09)

| WP | State | Reaches users through |
| --- | --- | --- |
| **WP-W1** origin compression | **built** (one nginx block + `static-compression.test.mjs`) | the next pre-release / stable: it is an nginx image change |
| **WP-W2** WASM beside the JS | **built** (`wasmPreload.ts` + `hooks.server.ts`); **since 2026-11-09 on `/chat` and `/communities` only** ([section 23](#23-the-engine-is-preloaded-only-where-the-first-screen-waits-for-it-2026-11-09)) | the next pre-release / stable (web build only; Tauri is inert by construction) |
| **WP-OFF-5** deadline, `slow`, lanes | **built** (section 11) | the next pre-release / stable (frontend only) |
| **WP-OFF-6** prompt resume | **built** (section 12) | the next pre-release / stable (frontend only) |
| **WP-W3** list before the WASM | **built 2027-01-01** (list read-only at `localReady`, after `mlsService.init`); readings owed, [design](local-ready-boot-design.md) | - |

### 10.1 What production served, read before changing anything

`curl -H 'Accept-Encoding: br,gzip'` and one headless Chrome load of `https://canari.emse.fr/login`
(read-only, public, no sign-in), 2026-10-09. The name is served directly by the school host,
**no CDN in front**, so the Cloudflare-era figures of this page (723 kB brotli WASM) no longer describe
production.

| Asset | Served | `Content-Encoding` | Cache-Control |
| --- | --- | --- | --- |
| HTML (`/`, `/login`) | 19 kB | gzip (nginx's default `text/html`) | `public, max-age=0, s-maxage=60` |
| JS (123 files on `/login`) | 1305 kB | **none** | `public, max-age=31536000, immutable` |
| CSS `0.DPWcxRH8.css` | 239 701 B | **none** | immutable |
| WASM `mls_wasm_bg.GxLDQQfn.wasm` | **2 126 190 B** | **none** | immutable |

HTTP/2 on every request (Chrome `protocol`), no `alt-svc`, so no HTTP/3. **The cache half was already
right** (long immutable on every hashed asset, asserted by `static-headers.test.mjs`); only the
compression was missing, because `gzip_types` named `application/json` alone.

### 10.2 The fix, and the numbers

**WP-W1.** `infrastructure/local/Dockerfile.frontend`: `gzip_types` now lists JS, CSS, WASM, SVG, JSON,
manifests; `gzip_proxied any` (the host proxy adds `Via`, and nginx then skips compression without a log
line); `gzip_vary on`; level 6. **No brotli**: the stock `nginx:stable-alpine` has no brotli module and
a module built against another nginx is a worse failure than the bytes it would save (brotli would be
~15-25 % smaller still: owed if the image ever carries the module). The WASM goes 2 093 565 -> 764 038
bytes, JS 1970 -> 730 kB, CSS 237 -> 37 kB.

**WP-W2.** An inline head script, substituted for a marker in `app.html` by `hooks.server.ts`, appends
`<link rel=preload as=fetch crossorigin=anonymous fetchpriority=low href=<hashed wasm>>` when
`localStorage` holds a `mls_device_id_*` key (the predicate and the prefix constant of
`prefetchMlsWasmAtBoot`, now shared) and the shell is not Tauri. `as=fetch` + anonymous CORS is
exactly the request `mlsWasmLoader` later makes, so the browser answers it from the download in
flight (one `.wasm` request in every run). `low` so the 1.5 MB of JS that paints the screen is not
slowed (measured: JS done 52.5 s -> 52.7 s with the WASM running beside it).

**Rig** (`headless=new`, absolute private profile, private port, CDP `Network.emulateNetworkConditions`,
cache cleared for cold; Slow 3G = 400 ms / 400 kbit, 2G = 800 ms / 50 kbit): the nginx and SSR images
built from the same artifact in Docker, a stub for the API upstreams so they fail in tens of ms rather
than a DNS timeout. **Unauthenticated `/chat`** with `mls_device_id_*` pre-set in `localStorage` (so the
WASM prefetch runs): no sign-in against the production identity provider was needed, and it measures
exactly what W1/W2 change - the transfer of JS, CSS and WASM. It does NOT measure what comes after
(sections 3.2 / 10.3). HTTP/1.1 locally (6 connections), h2 in production: bytes are exact, the latency
rounds of 201 files are pessimistic. "Before" is the already-running local estate on `main`; the
single-package rows are the new build behind the old config (W2 only) and `main`'s own assets behind
the new config (W1 only).

Cold, seconds (`FCP` / last JS byte / WASM start -> end / bytes):

| Run | FCP | JS done | WASM | Transferred | Everything in |
| --- | --- | --- | --- | --- | --- |
| **Slow 3G, `main` (before)** | 22.5 | 52.5 | 46.1 -> 94.2 | 4401 kB | 94.2 |
| Slow 3G, W2 only | 22.5 | 52.7 | 0.8 -> 91.3 | 4402 kB | 91.3 |
| Slow 3G, W1 only | 3.5 | 23.2 | 22.5 -> 39.4 | 1653 kB | 39.4 |
| **Slow 3G, W1 + W2 (after)** | **3.5** | **23.3** | **0.8 -> 39.3** | **1654 kB** | **39.3** |
| **2G, `main` (before)** | 208.7 | 427 | 318.8 -> 723.8 | 4401 kB | 723.8 (12 min) |
| **2G, W1 + W2 (after)** | **32.2** | **163.1** | **3.5 -> 283.4** | **1654 kB** | **283.4 (4.7 min)** |
| Good link, `main` / W1 + W2 | 0.2 / 0.2 | 0.2 / 0.2 | start 0.2-0.3 / 0.0 | 4401 / 1654 kB | no regression |
| Slow 3G warm, `main` / W1 + W2 | 0.5 / 0.5 | cached | cached | 3 / 5 kB | no regression |

**Reading it honestly.** W1 is the whole gain, because a weak link is bytes divided by bandwidth: the
screen paints 19 s sooner on Slow 3G and 3 min sooner on 2G, everything is in 55 s sooner (Slow 3G) and
7 min sooner (2G). **W2 adds almost nothing once W1 is in** (end 39.4 -> 39.3 s): the link is saturated
by the same bytes either way. What it does is move the WASM start from after-the-bundle (46 s, or 22.5 s
once the bytes shrink) to the first second, which is time that is only worth something where the link
has slack - a fast link with a long round trip, where 201 files cost 34 round trips and the binary used
to wait behind them. It costs one inline script and no extra byte. **Not measured here:** production
itself (an nginx change reaches users only in a pre-release or stable; the first row to read after
`serve-dev` is `curl -sI -H 'Accept-Encoding: gzip' -H 'Via: 1.1 x'` on a hashed `.wasm` of the dev
estate showing `content-encoding: gzip`, which proves the proxied case), h2 multiplexing, and a
signed-in warm start (the rig is unauthenticated).

### 10.3 WP-W3: the first list render depends on the WASM only by ORDER, and the order is the session

The brief for this package was to render the conversation list before the WASM when the first render has
no real dependency on it. The dependency graph, read on `main` 2026-10-09:

```
login()                         composables/session/sessionAuth.ts
  :758  mlsService.init(...)    <- needs the WASM (decrypts the MLS state, builds WasmMlsClient)   [A]
        timeBootSpan('storage-open', getStorage())  :771  <- IndexedDB only, runs in PARALLEL with A
  :871  ctx.setIsLoggedIn(true)                       <- AWAITS A
  :881  cb.onMlsReady()
  :1172 await mlsService.markInboundReady()
  :1184 await openGatewayConnection(...)              <- a WebSocket handshake over the weak link  [B]
  :1208 await cb.loadAndRestoreConversations()        <- AWAITS A, then B
          utils/chat/conversations.ts:799 loadExistingConversations
            phase 1 (stubs: names, lastMessageAt)     <- storage only
            phase 1b storage.getMessagesPage(deviceKey) <- IndexedDB + WebCrypto, no WASM
            phase 2 getUserGroups / fetchHistoryBatch / replayConversationHistory <- network + WASM
MainChatPage.svelte:143,1089   `!session.isLoggedIn` -> "connecting" overlay; `{#if session.isLoggedIn}` draws the list
```

**What the list itself needs:** conversation rows and their last messages come from IndexedDB, opened
by `getStorage`, and are decrypted with the device key through WebCrypto - no WASM. **What it is made
to wait for anyway:** (1) `mlsService.init` (the WASM download and the state decrypt), (2)
`ctx.setIsLoggedIn(true)`, which gates the whole page and about a dozen effects in `MainChatPage`, (3) a
**gateway WebSocket handshake** (`:1184`) - so on a weak link the list also waits for a socket it never
reads from - and (4) `loadExistingConversations`'s single entry point, which runs the local phases and
the network/WASM phase in one call that clears and rebuilds the map.

**Verdict: no data dependency, a real structural one.** Painting the list early is a change to the
session's boot state machine, not a reordering of two statements: it needs a new state between "storage
open and device key known" and `isLoggedIn` (a `localReady`), a split of `loadExistingConversations`
into its local phase and its network phase so the second no longer `clear()`s what the first drew, every
consumer of `isLoggedIn` classified as "needs MLS" or "does not", and the "securing" state on the
composer. That is `login()` and the MLS session, which this package was not to touch, and it cannot be
verified without a signed-in device (the rig here is unauthenticated). **It is the biggest remaining
win after W1** (the list could appear when the JS ends, ~23 s on Slow 3G now, instead of when the WASM,
the socket and the replay have all finished) and it should be its own package with its own
`localReady` design review - written 2026-12-29, built 2027-01-01 (steps a to c; the readings are owed): [local-ready-boot-design](local-ready-boot-design.md).

## 11. WP-OFF-5 shipped: a deadline, a slow state, and lanes

**What was built** (`utils/requestDeadline.ts`, `utils/trackedFetch.ts`, `stores/connectivity.svelte.ts`,
`utils/apiFetch.ts`, `mls-client/mlsDeliveryApi.ts`, `utils/chat/outbox.ts`, `components/navigation/Navbar.svelte` and `MobileHeader.svelte`, the connection ring):

- **A response-head deadline per call class**, chosen from the method and the body, with its reason in
  the source: `read` 20 s (a GET is ~16 ms good, ~960 ms on the 2G-like profile; 20 s is twenty times
  that), `write` 30 s plus the time the body needs to leave at an assumed 4 kB/s uplink (below the
  2G-like 6.25 kB/s, so an upload is never cut for being big), `probe` 6 s. It bounds the wait for the
  HEAD, and for a READ the SILENCE of its body afterwards (`guardBodySilence`, `BODY_STALL_MS` = 30 s,
  2026-12-21): a transfer is honest at any speed, so every chunk buys a new window and the timer runs
  only while the consumer waits for a chunk; a body silent for the whole window errors with
  `BodyStalledError`, a `RequestDeadlineError` subtype (a transport failure, never an answer). Writes
  are not guarded. 30 s is longer than the 20 s head deadline plus a margin and never reached by a bounded server page (assembled before its head is sent); a choice, not a measurement. If it is wrong a read is CUT: a transport failure, no retry (the `apiFetch` single retry covers the head only), and body stalls do not count toward `STALLS_BEFORE_UNREACHABLE`; intended, the caller retries by its own rules. A caller `signal` aborted after the head still cancels the body (the caller's reason, not a stall), a consumer cancel releases the source silently, and the media reader (`MEDIA_BODY_STALL_MS` is the same constant) reports the guard's error as its own typed stall: one number, one error type. The wrapper is a constructed `Response` carrying the original `url`, `redirected`
  and `type`. `deadlineMs` overrides per call (`0` disables, body guard included).
- **Expiry is a TYPED transport failure**, `RequestDeadlineError`, raised where the timer is armed
  (a caller's own abort is not one). `isTransportFailure` recognises it by type. It is never a status,
  so it can never reach a 401/403 branch and **never logs anyone out**. Two expiries in a row with
  nothing answered between flip the store to unreachable (`STALLS_BEFORE_UNREACHABLE`); one answer
  resets the count. The verdict line STATES ITS EVIDENCE (`notifyServerUnreachable(evidence)`): `server unreachable (2 request deadlines in a row)` for a black-holed link, `(transport failure: <class of the raw rejection>)` for a refused socket, so a phone log tells them apart.
- **Retry cannot multiply load**: a stalled GET is retried once, after 250-1000 ms of jitter, and not
  at all once the store is offline; a write of unknown fate is never replayed by `apiFetch` (the
  outbox owns that, with the same inner `messageId` so receivers dedupe).
- **The MLS send POST goes through the same `trackedFetch`** (class `write`); expiry surfaces as
  `DeliveryUnreachableError` carrying the typed cause. It now also feeds the connectivity store, which
  it did not before.
- **`connectivity.slow`**: derived from observed answer latency, never a guess. **Revised 2026-10-11
  (see the last bullet of section 11's follow-ups below): the reading is the FLOOR (minimum) of the last
  5 time-to-head samples, not their mean**, at least 3 samples, entering at 700 ms and leaving at 350 ms
  (hysteresis). One request unanswered for 5 s enters too, but only while NOTHING ELSE was answered since
  it started. Measured (CDP, 14 sequential GETs): good 2 ms, Slow 3G 440 ms (**no hint**: slow but
  workable), 2G-like 960 ms (**hint after 2.9 s**, three requests). Never set while offline. UI: a small
  fixed icon (`SignalLow`, 20 px badge in the top corner, `aria-label` + `title` from Paraglide
  `slow_indicator_label`), NOT a strip; nothing disabled; the offline banner wins when both could show.
  It is placed BELOW the banner column (`top` adds `--app-banner-height`): being `fixed` it reserves
  nothing, and at a bare `top` it covered the dev "Environnement de test" strip and its close button
  (2026-10-13).
- **Lanes in the outbox** ([chat](modules/chat-outbox-sending.md)).

**Measured, before and after** (headless Chrome `headless=new` on a private profile, real `apiFetch`,
real `MlsDeliveryApi` POST and real `createOutbox`, a mock server; CDP network profiles; the `main`
outbox is the "before"):

| Scenario | Before | After |
| --- | --- | --- |
| A POST that never answers | no end (aborted by the harness at 70 s) | `RequestDeadlineError` at **30.06 s** |
| A GET that never answers | no end | one retry, then `RequestDeadlineError` at **42.05 s** (20 + ~1 jitter + 20) |
| Conv A's POST stalled, conv B queued behind it | B **never** sent (35 s window), both stay queued | B on the server after **5 ms**, only A stays queued |
| Slow hint | none | 2G-like: shown after 2.9 s; Slow 3G and good link: not shown |

**Blind spots, stated.** The harness runs the real modules in a real browser network stack but not
the application: no MLS encryption, no WebSocket, an in-memory outbox store. CDP shaping delays the
client side only, so "a POST cut mid-flight" is modelled with `Fetch.failRequest` at the response
stage (the frame REACHES the server, the answer is lost) plus `offline`. `refresh()` has deliberately
NO deadline: it ROTATES the refresh token, and abandoning a request whose answer may already have
rotated it invites the replay detection (a revoked session) that this work must never cause; its
bound belongs to a design of its own (open).

## 12. WP-OFF-6 shipped: a prompt, bounded resume, exactly once in effect

**What was built** (`stores/connectivity.svelte.ts`, `utils/reachabilityProbe.ts`, `utils/chat/outbox.ts`):

- **The store asks, it does not wait to be told.** On the browser's `online` event while
  `serverReachable` is false it probes at once; on a transport failure with the browser still online
  it probes after ~1 s (no `online` event will ever announce that return). The probe is `GET
  /api/version` (unauthenticated, so an expired token cannot keep the device "offline"; any answer
  of OUR API is "reachable", a JSON 502 included, and an edge page is not - [section 22](#22-only-our-apis-answer-proves-the-server-is-there-2026-11-01))
  through the same `trackedFetch`, so its answer fires the
  ordinary reconnect listeners - the outbox flush rides that, no second path. **Bounded and
  single-flight**: four probes at most per event (0/1/2/4 s after `online`, 1/2/4/8 s after a failure,
  each jittered +-25 %), a flapping link joins the running probe, and after the last one the store
  stops and waits for the next `online` event or any successful request - it never polls.
  Installed from `registerOutbox`, not as an import side effect.
- **One reconnect per episode, emitted by an answer, never by the `online` hint (2026-12-07).** The
  `online` event used to run every `onReconnect` listener at once AND again when the probe answered.
  Measured on the Mi 9T, 1.9.0-alpha.7, airplane mode off with the app open on a conversation (twice,
  identical shape): at +0 ms the first reconnect ran the whole fan-out (refresh spell end, community
  listing, owed writes "skipped: the device is offline", media retry "link back: drawing 2 waiting
  media again", outbox "Flush skipped - offline") against a link still dead, the media failed again
  ("waiting for the link"), and ~1.3-1.4 s later the probe's answer emitted the second reconnect, the first one that could succeed. Root cause: `ensureGlobalListeners`' `online` handler called `emitReconnect()`
  although `serverReachable` was still false, so every listener (most gated on `isOffline`) spent its
  one wake on a refused gate. Now the hint only marks `reconnectOwed` and starts the probe;
  `notifyServerReachable` emits exactly once (an answer after a spell, or the first answer after an `online`
  hint while the browser had said offline), and a probe keeps running while a reconnect is owed.
  Before a session exists no probe is registered (`registerOutbox` installs it), so the owed reconnect
  waits for the first answered request. If the link returns after the probe's 0/1/2/4 s schedule is
  spent, the reconnect stays owed until any request answers (socket, poll): a behaviour change against
  the old ungated case, which emitted at once.
  Tests: `connectivity.test.ts` (a hint emits nothing; the first answer emits once, a second answer
  emits nothing; a browser-offline spell with no failed request emits once).
- **A transport failure skips its backoff when the link returns, a refusal does not.** The outbox
  remembers (in memory) which entries last failed for want of an ANSWER (`DeliveryUnreachableError`,
  a deadline, a transport `TypeError`, classified by type); a reconnect arms exactly those to skip
  their ladder once. `sender-not-active`, a held group and the rest keep their clock: they are facts
  about the group and no reconnect changes them.
- **Idempotence comes from durable state, never from a clock.** An entry leaves the durable queue only
  after a 2xx; one lane per conversation means an entry is never on the wire twice at once; a frame
  whose answer was lost is re-sent as a NEW frame with the SAME inner `messageId` and receivers
  deduplicate, which is the existing at-least-once rule, unchanged. Nothing waits for a timer to
  expire to decide whether a send happened.

**Measured, before and after** (same harness as section 11; the link is cut the instant the POST's
answer would arrive, modelled with `Fetch.failRequest` at the response stage plus `offline`, so the
frame REACHES the server and the answer is lost; 3 s later the link returns; background traffic is a
presence-like poll every 3 s; "before" is the WP-OFF-5 branch):

| Scenario (link back onto...) | Before | After |
| --- | --- | --- |
| Cut mid-POST, a good link | 479 / 2851 / 2896 ms to the resent frame | **9 / 6 / 13 ms** |
| Cut mid-POST, Slow 3G | not run | 462 / 464 ms (one probe round trip) |
| Cut mid-POST, 2G-like | not run | 1216 / 1216 ms |
| Offline send, a good link | 2482 / 2412 / 2467 ms (bounded by the 3 s poll) | **6 / 5 / 5 ms** |
| Offline send, 2G-like | not run | 1207 / 1220 ms |

The server received the cut frame **twice** with the same inner id (`mA`: 2 receipts) and the entry
left the queue after the second: at-least-once on the wire, once in effect at the receiver. A reload
between the two is covered by `outbox.test.ts` (a new controller over the same durable queue sends it
once more and never again). **Not measured**: the whole app (MLS encryption, the incoming-queue
barrier `waitForMessageQueueIdle`, which adds the time of any pending decrypt after a resume, and the
WebSocket), and Android/iOS where `plugin-http` is invisible to CDP.

## 13. Audit of 2026-10-10: a 13 MB attachment on a poor link, and what navigation waits for

> **Request (user, 2026-10-10, production 1.2.1, iPhone, bad connection):** a 13.4 MB PDF sent in a DM
> was a grey bubble with an endless spinner and no figure, the peer typed *"C'est long la"*; the whole
> app feels slow; *navigation must never depend on loading*. The screenshot shows the file row (name,
> "13,4 Mo", one turning ring) and nothing else.

### 13.0 THE ROOT CAUSE WAS NOT THE CONNECTION: the host's WAF drops any body over 10 MiB

The user's console export (production web, 2026-10-10) shows `encryptAndUpload: application/pdf,
14049945 bytes, single block`, an XHR `POST /api/media/upload` answered **403 in ~1 s with an HTML
body** (`<title>... Ban</title>`, 5.75 KB), and the outbox logging `transient failure (attempt N):
MediaUploadError: media upload failed (403 ) - <!DOCTYPE html>` in a loop: the bubble spun for ever
because **a status code was treated as a transport failure**. The school-managed web application firewall in
front of the host refuses large request bodies, for every user, whatever the
connection: [host-waf-body-limit](../infrastructure/host-waf-body-limit.md). Fixed by WP-OFF-8 (below):
no body over 8 MiB is ever built, and a refusal ends the entry. The weak-link findings that follow
are real and independent.

### 13.1 What the upload did on a poor link, measured (W2, local estate, Slow 3G = 400 ms RTT, 50 kB/s each way)

A 13 400 000-byte PDF staged in the composer of the `Canari Test Alpha` DM and sent; CDP throttle set
after the conversation opened; samples every second.

| Fact | Measured |
| --- | --- |
| Press of send -> bubble on screen | **<= 2.8 s** (file name, "12,8 Mo", ONE `animate-spin`) |
| Press -> the upload request is issued | **4.8 s** (the file is read whole into memory, encrypted, wrapped in a `FormData`; nothing is on the wire before that) |
| What the bubble offered during the transfer | **0 progress elements, 0 percentage, 0 buttons** - no cancel, no retry; only the generic hover toolbar |
| Body | ONE `POST /api/media/upload` of ~12.8 MB (chunking starts at 50 MB, `media.ts`), `fetch`, no deadline, no abort signal |
| Time the transfer needs at this speed | 12.8 MB / 50 kB/s = **~256 s** of a spinner |
| Link cut 25-30 s in | the request failed `net::ERR_INTERNET_DISCONNECTED` 2.3 s later; the entry stayed queued (IndexedDB, bytes included); after the link came back the message was sent - **the whole body again from byte 0** (the media route has no offset) |

**Not captured, said plainly:** W2 is a shared browser and another session navigated it away from the
conversation mid-run, so the second half of the retry timeline (request count after the link returned)
was not sampled; "sent after the link came back" is read from the bubble the next probe found
(`Message envoye`). The throttle is CDP's, so the iPhone's WKWebView, `NSURLSession` background
behaviour and a cellular radio's real stalls are NOT measured: the numbers say what the bubble can and
cannot show, not how long an iPhone takes.

Reading the code beside the measurement (`outbox.ts` `prepareMedia`, `media.ts` `encryptAndUpload`,
`MessageMediaRenderer.svelte`):

- The bubble of a queued attachment has ONE state, the spinner, from enqueue to the answer. It cannot
  tell "encrypting", "sending 40 %", "the link died" and "waiting for the next attempt".
- `fetchUpload` is a bare `fetch`: WP-OFF-5's deadline covers `apiFetch` and the MLS POST, **not the
  upload**, which is the one request whose body is megabytes. A dead socket on a phone is a spinner
  until the OS gives up.
- The upload runs INSIDE `flushOne`, which holds the conversation's lane and one of the three send
  slots: **a text sent behind a 13 MB attachment waits for the whole transfer** (~4 min on Slow 3G;
  from the code, not measured live).
- Every failure restarts at byte 0, and the bytes (13 MB) sit in the outbox row and, during an attempt,
  three times in memory (`file.arrayBuffer()`, the ciphertext, the `FormData` blob).

### 13.2 What navigation waits for

From the routes' `load` functions (all `ssr = false`, so a `load` that awaits holds the navigation):

| Where | Awaits | Verdict |
| --- | --- | --- |
| `routes/+layout.ts` (every route) | when the MLS session is NOT yet logged in (boot, a resume, the whole unlock window): `refresh()` if no user id, **then `fetchUserProfile(userId)`, a network call** (20 s deadline on a slow link) | **BLOCKS EVERY NAVIGATION during that window.** It only decides "redirect to login on a confirmed 404" and a transport failure is deliberately survived, so nothing it learns is needed to render. Fixed by WP-NAV-1 |
| `routes/posts/[postId]/+page.ts` | the post itself (`await fetching`) | blocks the click on a post from the feed until the GET answers; the page then shows "not found" or the post. Fixed by WP-NAV-1 (the shell and header render at once, the post is a promise) |
| `routes/posts/+page.ts` | the audience verdict only when none is remembered (first ever visit); the 20 posts are a promise handed to `{#await}` already | fine |
| `associations/[slug]`, `lists/[slug]`, `app-shell` | nothing (synchronous `load`) | fine |
| `/chat` and its DMs | no `load`; the list waits on the WASM by ORDER, not by data (R7, section 10.3) | covered by WP-W3 (diagnosed, not built) |

So the user's belief is half right: item loading is already independent of the skeleton almost
everywhere (the feed, associations, lists), but the ROOT layout puts a profile round trip in front of
every navigation while the session is not yet unlocked - exactly the cold-start window a weak link
makes long - and one detail page awaits its own data.

### 13.3 The prioritised list

| # | Item | State | Where |
| --- | --- | --- | --- |
| 0 | **P1** Any upload body over 10 MiB is dropped by the host WAF (403 HTML) and was retried for ever | **BUILT: WP-OFF-8** (8 MiB budget, chunk route above it, a refusal ends the entry with an explicit bubble) | [host-waf-body-limit](../infrastructure/host-waf-body-limit.md) |
| 1 | **P1** An attachment bubble is blind: no progress, cancel or retry, no deadline on the upload | **BUILT: WP-OFF-8** ([13.4](#134-wp-off-8-built-a-bubble-that-says-how-much-has-gone-and-can-be-ended)) | this page |
| 2 | **P1** Navigation waits on a profile call (root layout) and on one post (detail page) | **BUILT: WP-NAV-1** (a separate pull request; [posts](modules/posts.md)) | `routes/+layout.ts`, `routes/posts/[postId]` |
| 3 | **P2** Every failed upload restarts at byte 0; a 50 MB body is ONE request | **every queued chat file over 8 MiB resumes since 2026-11-16** ([13.9](#139-a-queued-file-over-one-request-body-resumes-and-its-figure-never-goes-back-2026-11-16)); before that, only one attachment did: a CHAT REEL resumes since RC-5 (draft) through media-service's upload sessions, sending only the parts the server lacks ([reels-in-chat](modules/reels-in-chat.md#14-what-the-resumable-outbox-rc-5-built-and-what-it-owes-on-devices-2026-10-19)); the general writer is S2 of [media-streaming-upload](../services/media-streaming-upload.md); a FEED POST resumes since 2026-11-06 (its photos and videos one by one, the composer closed at once: [posts](modules/posts.md#the-background-publish-queue)) | [reels-in-chat](modules/reels-in-chat.md), [media-service](../services/media-service.md) |
| 4 | **P2** The upload holds the conversation's lane and a send slot, so text sent behind a big file waits for it | **BUILT: WP-OFF-9** ([13.8](#138-wp-off-9-built-the-upload-runs-outside-the-lane-2026-10-18)) | this page |
| 5 | **P2** A salon (channel) attachment blocks the composer with no progress and no cancel (`isUploadingMedia`) | **BUILT 2026-11-02**: drawn at the tap, its row carries the upload (`salonAttachmentSend.ts`) | [chat](modules/chat-outbox-sending.md) |
| 6 | **P2** The 13 MB file lives in the outbox row and three times in memory per attempt | the file is outside the row since 13.7; RC-5 (draft) adds the raw take in the same store and a second blob slot, so replacing the bytes never overwrites what the committed row names | [reels-in-chat](modules/reels-in-chat.md) |
| 7 | **P2** First list render waits for the WASM (R7) | diagnosed, not built: WP-W3 | section 10.3 |
| 8 | **P3** Chat images have no thumbnail, a 300 px bubble downloads the whole blob | open: WP-W7 | section 5 |
| 9 | Covered already: REST and MLS-POST deadlines, the `slow` state, one lane per conversation (OFF-5, #1652); prompt resume (OFF-6); compression and WASM preload (W1, W2); salon optimistic row (OFF-2, #1649, draft) | | sections 10-12 |

### 13.4 WP-OFF-8 built: a bubble that says how much has gone, and can be ended

**One transport for a big body** (`utils/uploadXhr.ts`). `fetch` exposes no upload progress, so the
body of an attachment goes through `XMLHttpRequest` when the caller passes a `transport` to
`MediaService.encryptAndUpload`: the same engine, cookies and CORS rules on every shell (browsers,
WKWebView, Android WebView), a real `Response` back, so the 401 renew-and-retry of `fetchUpload` is
the one path for both. It reports `{loaded, total}`, honours an `AbortSignal` (a typed
`UploadAbortedError`), and **gives up on silence, never on a total**: 45 s without one byte moving
(`DEFAULT_UPLOAD_IDLE_MS`) raises `UploadStalledError` (carrying `movedBytes`, logged as `after N of M`; bound kept after the throttled-reload reading, 2026-12-24), a `RequestDeadlineError`, so `isTransportFailure`
reads it by type and it can never log anyone out. **The guard stops when the body has left**
(`upload.onload`): a chunked `complete` streams up to 100 MB to storage with nothing on the wire, and
abandoning it at 45 s made the client restart while the server finished. The wait for the answer has its
own bound, `DEFAULT_UPLOAD_ANSWER_MS` (5 min), whose expiry is the typed `UploadAnswerTimeoutError`, also a
transport failure. A 50 MB file on a 50 kbit/s link takes seven minutes
and must not be abandoned for being big. Chunked uploads report the WHOLE blob's progress.

**The outbox owns the transfer** (`utils/chat/outbox.ts`, `uploadProgress.svelte.ts`). `prepareMedia`
creates an `AbortController` per entry and mirrors `{phase, loaded, total, attempt}` into an in-memory
store the bubble reads (never IndexedDB: the numbers change several times a second and mean nothing
after a crash). Phases: `preparing` (reading and encrypting), `uploading` (real bytes), `stalled` (no
byte for 10 s, display only; the transport's guard abandons it later), `queued` (in the queue, not started: no network claim), `waiting` (the last attempt
ended with NO ANSWER, or the link is known down; a file over 8 MiB resumes at the parts the server holds since 13.9, a smaller one starts from zero), `repairing` (held until the group is
sendable: roster repair, re-add) and `retrying` (any other failure, on the backoff ladder). **The label is
the typed reason of the hold** (`holdForRetry` opts `transport` / `repair`), never inferred: a bubble with
no view yet reads `connectivity.isOffline` (waiting) or else `queued`, and a reconnect turns a stale
`waiting` into `queued` at once (2026-10-11, the Mi 9T said "waiting for a connection" while online). **Cancel is the ordinary delete of an unsent
message**: `cancelPending` withdraws the row and now also aborts the body already on the wire, so a
13 MB transfer does not keep leaving a weak uplink for a message nobody wants. **Retry** skips the
backoff for that entry (the `resuming` set WP-OFF-6 already had) and, when a transfer is stalled on the
wire, aborts it and lets the lane re-run at once, not counted as a failure.

**The bubble** (`UploadAction.svelte`, `uploadLabel.ts`, the file row and the image/video frame of
`MessageMediaRenderer`). A ring that fills with the bytes sent, the cancel cross inside it, a retry
beside it only while nothing is moving, and one line: *Envoi 40 % - 5,4 Mo sur 12,8 Mo*, *Plus rien ne
passe - ...*, *En attente de connexion - nouvel essai automatique*. The percentage is clamped to 99 until
the server answers (100 is the answer, not the last byte leaving), and a state with no honest figure
turns instead of filling. After a reload the queued row shows `queued` until the flush runs again.
Strings are Paraglide (`upload_*`).

**Pinned by** `utils/uploadXhr.test.ts` (progress, a refusal as a status, network error as `TypeError`,
silence versus steady progress, abort), `media.uploadTransport.test.ts` (progress, 401 through the same
transport, abort reaching the request), `outbox.test.ts` (progress mirrored and cleared, `waiting` after a
failure, a withdrawal aborts and never sends, a retry restarts without a backoff, a retry on a backing-off
entry runs it) and `MessageMediaRenderer.upload.svelte.test.ts` (figure, buttons, no spinner).

**A refusal is an answer, never transient.** `MediaUploadError` carries its status and its ORIGIN, read
from the response's Content-Type at the throw (`gateway` = an HTML page, which the application never
produces; `app` = our JSON). `uploadRefusalCause` classifies by that type: 413 -> `too-large`; a 4xx from
the gateway **403 HTML** only -> `blocked` (an HTML 400/404/502 from nginx or Cloudflare during a deploy is
retried); the application own 400/403/404/422 -> `refused`, except a 404 that means the staged chunk session
is gone (`sessionLost`: a new session mends it); 401, 408, 425, 429, 5xx, a deadline and a network error stay
retried. `requestBodyBytes` fails closed: a body of unknown size (a stream) counts as over budget.

**A failed chunked attempt gives its session back.** Every restart uses a new uploadId, so the staged bytes
would wait for the 24 h sweep. `MediaService` calls `DELETE /api/media/upload/chunk/:id` (best effort, logged,
never delaying the failure) on a cancel, a refusal, a stall or a lost chunk, and the server route is owner-checked
and idempotent. `complete` is idempotent too: a repeated call for a finished session returns the same mediaId, from a
`<uploadId>.done` sidecar file next to the staging (so it survives a restart or a redeploy; it ages out with
the 24 h orphan sweep). **The client uses it**: on a lost answer, a transport failure or a 5xx of `complete`
it re-asks the SAME uploadId, at most 3 times (a counter, no clock); starting over under a new uploadId would
store the object twice. After those 3 the attempt fails, the session is released and the outbox restarts under a
new uploadId: if the server had finished every time, one object is orphaned (ephemeral class: the idle sweep
takes it). The **single-request route (< 8 MiB) has no memo**, a repeat stores a second object, so it keeps the
45 s bound for the answer instead of the 5 min of a chunked `complete`. A cancel during `complete` is logged
(the assembled object is then unreferenced). **What releases a session when the app is killed: nothing but the
24 h sweep** - the DELETE is a best-effort of a live page (it refreshes an expired token through `fetchUpload`).
**A blocked upload is parked, not ended**: a firewall ban is time-limited, so the entry stays in the queue with
the bubble phase `blocked` (retry + delete), is never retried by the ladder, and a reload makes one new
attempt.
Pinned by `media.chunkLifecycle.test.ts` (failure at chunk N, refusal, cancel, slow complete) and
`media.service.chunk-lifecycle.spec.ts`. The outbox ends the entry at once (`failPermanently`: bubble `error`, entry
deleted, a notice in the thread, metric cause), and the bubble shows *Envoi refuse par le serveur* with the
delete action instead of the spinner a missing `mediaId` used to draw for ever. There is no retry button
on a refused entry: it is deleted from the queue, and the same bytes would be refused again. The page of a
gateway is never copied into a log line (it was 5.75 KB per retry).

**The body budget.** `utils/mediaRequestLimits.ts`: `GATEWAY_MAX_BODY_BYTES` (10 MiB, the host's limit) and
`MEDIA_REQUEST_BODY_BUDGET_BYTES` (8 MiB), the single-request ceiling AND the chunk size, so the
14 049 945-byte PDF now goes `chunk/init` + 2 chunks + `complete` (it was 50 MB before chunking began).
`fetchUpload` throws before sending if a body would exceed the gateway limit, and
`media.bodyBudget.test.ts` sends files around the budget through the real `MediaService` and fails if any
request carries more. Every upload surface (chat, salon, posts, comments, reels, camera) goes through
`encryptAndUpload`, so one place covers them; the other large-body POSTs are listed in the
[host-waf-body-limit](../infrastructure/host-waf-body-limit.md#what-else-posts-a-big-body) page.

**Not done, on purpose:** resume (a chat reel resumes since RC-5; every queued file over 8 MiB since 2026-11-16, [13.9](#139-a-queued-file-over-one-request-body-resumes-and-its-figure-never-goes-back-2026-11-16)), the lane decoupling (WP-OFF-9,
built since: 13.8), the salon composer, and any hardware reading: **owed ONE look on the iPhone** with a real 13 MB file on
a bad link, because every gate here is blind to what a WKWebView `XMLHttpRequest` upload reports on a
cellular radio.

### 13.5 An upload that gets NO answer ends, and a parked one holds nothing back (2026-10-10)

Read on the bench Mi 9T against `dev` (readings R1/R2 of `v1.2.3-alpha.1`,, PR #1725): a 2.2 MB attachment, whose legacy relay answers 413 above 1 MiB, stopped at 1.4 of 2.1 MB and then **never became a terminal state**. The relay refuses early and closes the socket while the body is still leaving, so the client sees NO status: the XHR stalls (`UploadStalledError`) or errors (`TypeError`), both TRANSPORT failures, and `holdForRetry` climbed the ladder for ever. A status would have been handled (`uploadRefusalCause` reads 413 as `too-large` even from the edge); the missing status is the defect.

- **The bound is a count of consecutive no-answer attempts that got no FURTHER than the best so far** (`UPLOAD_NO_ANSWER_ATTEMPTS = 3`, 256 KiB margin; in `outbox.ts`: classified by TYPE, `UploadStalledError` or `UploadNetworkError` only - never a bare `TypeError`, a cancel, or `UploadAnswerTimeoutError`, whose body WAS delivered; a slow link that advances each time is never given up on). The third throws `UploadGaveUpError`; the flush parks the entry (kept, `phase: 'failed'`, caption `upload_failed`, retry and delete offered by `UploadAction`). A success, a cancel, a manual retry and a reconnect's resume start the count again; it is in memory, so a reload earns one more bounded round.
- **A parked entry no longer holds its successors** (R2's likeliest cause, PROVEN by test, not by a reading): `drainLane` broke on `'skip'`, which `blocked` and `parked` returned, so a text written after a blocked attachment waited behind it. They now return `'parked'` and the lane continues; only an entry that RETRIES (waiting on the network) keeps order.
- **UNPROVEN**: whether the 300 KB attachment of R2 was behind such an entry (the 6 outbox rows of the logcat were not identified), and what reads `outbox` once a second there (a backoff timer clamps at 1 s: `scheduleBackoff`). Re-read on the phone after the next pre-release. `MediaService.uploadLimits()` also caches a `fetch` with no deadline for ever (compose-time only, not the flush).
- **Who may pass a parked attachment**: only what does not depend on it. A reply quoting it, or a control whose proto carries its id, waits (`dependsOnAny` in `outbox.ts`); an independent text goes. `failed` also leaves `transportHeld`, so a reconnect does not restart it behind a bubble that still says failed. Not done: re-asking the SAME uploadId on retry (the single-request route has no uploadId; the chunked one restarts under a new one, as before).

### 13.6 A queued attachment is decoded when it is SENT, never when the queue is READ, and no retry loop is endless (2026-10-10)

A Pixel 6a was made unusable by ONE queued 13 MB attachment. #1728 removed the re-encryption on each backoff; what remained was the READ: `readQueue` ran four times per flush (`runFlush`, each lane pass, the backoff scheduling, the mirror refresh) and each decrypted and base64-decoded every payload, so a media entry that was not even due cost its whole file every time.

- **`IStorage.getOutboxQueue`** is the flusher's read: a `media` row comes back with its scheduling columns only (`media` undefined). The SQLite store does not even SELECT its `iv`/`cipher_text` (a `CASE WHEN kind = 'media'`), so the file never crosses the SQL bridge; IndexedDB skips the decrypt. **`getOutboxEntry(id)`** returns one entry in full and throws the typed `OutboxPayloadUnreadableError` when the row exists and cannot be decrypted. `flushOne` calls it AFTER every skip (cancelled, parked, backing off, channel entry), so a due attachment is decoded exactly once and an entry that is not due costs a row of numbers. `getOutboxEntries` was deleted (no production caller). IndexedDB's `updateOutboxEntry` takes the same in-place path as SQLite for scheduling patches, in ONE readwrite transaction that writes only a row that still exists (a get and a put in two transactions could resurrect a row `cancelPending` had just deleted).
- **Terminal states.** A payload that cannot be decrypted, and an attachment that fails `MAX_UNEXPECTED_ATTEMPTS` (8, about five minutes of the ladder) times in a row for a LOCAL reason, are PARKED as `phase: 'error'`; caption `upload_error` (fr+en), retry and delete offered. "Local" is read from the TYPE only (`isLocalAttachmentFailure`: the outbox's `LocalAttachmentError` - a row that cannot be loaded, an attachment holding no bytes while owing an upload - a `NotReadableError`/`NotFoundError` `DOMException`, a `RangeError`). A transport failure, a 5xx, `sender-not-active` and an edge refusal NEVER count (a relay outage must not tell the member their file is unreadable) and any such hold resets the run, so the count is truly consecutive. Kept, never deleted; in memory, so a reload earns one more bounded round. The no-answer upload keeps its own bound (13.5).
- **The retry button reached nothing for a 403-parked entry**: `retryUpload` never cleared `forbiddenParked`. It does now.
- **NOT bounded, on purpose**: a NON-media entry held by the generic arm (`sender-not-active` waiting for the repair, an edge refusal, a 4xx) - the ladder tops at 60 s and a retry is now one cheap row read, so it is a cadence, not a load. **A text on a run of 5xx is bounded since 2026-10-18 (section 17).** The retry button on a bubble BEHIND a backing-off earlier entry of the same conversation still waits its turn (lane order).
- **The "slow connection" banner**: media uploads go through `xhrUpload`/`fetchWithAnswerDeadline`, which never call `trackRequest`, so an upload in flight did not arm it. What did was the renderer itself: a busy thread fires the 5 s in-flight timer late and delays every response handler. `trackRequest` now forgives a timer that fired more than `LOOP_LAG_TOLERANCE_MS` (1 s) behind its schedule (the device was busy, not the link) and re-arms it, so a request still unanswered a full threshold later does raise the hint, and a body of 16 KiB or more (`transfer`, the same ceiling that already keeps it out of the latency average) never arms the in-flight hint.
- **The slow hint accused the link for server time (user, 2026-10-11).** The Mi 9T bench phone (account
  `fourth`, dev) logged `slow link (smoothed answer 784 ms, 0 request(s) in flight)` on a good link: the
  mean of every tracked call includes heavy routes (feed, lists, MLS), whose time-to-head is link RTT PLUS
  server processing, and the gateway sends no `Server-Timing`. It was the average that was wrong: server
  time only ADDS, so the minimum of the last 5 samples is the closest reading of the link and one cheap
  call (presence poll, version probe) answering fast keeps it low, whatever heavy calls surround it
  (`connectivity.test.ts`, "heavy routes interleaved with cheap ones"). The 5 s in-flight rule likewise
  ignores a request while any other call was answered since it started (the link works; that route is slow
  server-side), re-checked every 5 s so a link that then goes quiet is still caught; no call in the app is a
  long poll or a stream, so no exemption flag exists. On the phone the in-flight list was empty and the
  banner gone when read (the 784 ms state had cleared); the live per-request capture is owed to the next
  occurrence. The strip became a small fixed icon because the phone has no top bar to host it.

### 13.7 The file leaves the outbox row: bytes in IndexedDB, a key in the row (2026-10-11)

**Why.** Even chunked (13.6, `#1732`) a queued 13 MB attachment was a 23 MiB row crossing the Android SQL bridge as a JSON string three times per send (write, read, post-upload patch), ~1.2 GB of renderer memory on a Mi 9T ([backlog](../backlog.md)). A `Uint8Array` cannot cross that bridge better (it becomes a JSON number array), so the bytes no longer cross it at all.

**Mechanism** (`db/outboxBlob.ts`, used by BOTH `SqliteStorage` and `IndexedDbStorage`, so there is one behaviour):
- Database `CanariDBOutbox_<userId>` (its OWN database, not a store of `CanariDB_<userId>`, which does not exist on a phone and which a stray open there is a recorded defect). The `CanariDB` prefix is what the device wipe enumerates; `closeOutboxBlobStores` is a wipe step because a delete blocks on an open connection. Record `{ id, iv, cipher, createdAt }`, the cipher a structured-clone `ArrayBuffer` (no base64, no JSON).
- Each blob is AES-256-GCM under a RANDOM per-entry key held ONLY in the row's encrypted payload (`media.blob.keyB64`). **The blob id IS the entry id**: deleting needs no read of a row that may be unreadable, and the sweep asks "does a row have this id?" from the clear `id` column. A row stays under ~1 KB (tested with a 5 MiB file: under 2 KiB of parameters in total reach the SQL layer).
- **`encodeOutboxSensitive` never writes file bytes.** `saveOutboxEntry` / `saveMessageWithOutboxEntry` call `writeOutboxWithBlob`: put the blob, THEN write the row. `getOutboxEntry` re-attaches the bytes (`attachOutboxBlob`); `getOutboxQueue` is unchanged (a media row is still clear columns only); `hasEntry`, the in-flight enqueue tracking (`#1733`) and the typed errors (`OutboxPayloadUnreadableError`, `LocalAttachmentError`, `OutboxEnqueueError`) are untouched.
- **After the upload** the flusher's patch (`uploadedRef`, `fileBytes` dropped) is a non-clear patch: it re-reads the SMALL row, writes it back without the blob reference, then deletes the blob. It never re-puts the file. `deleteOutboxEntry` (sent, cancelled, parked-and-deleted) removes the row, then the blob; it only touches the blob database for a `media` row.

**Crash windows, each tested** (`db/outboxBlob.test.ts`):

| Killed | Left | Outcome |
| --- | --- | --- |
| after the blob put, before the row write | a blob, no row | nothing to send, no ghost; swept at the next session start (`registerOutbox` -> `sweepOutboxBlobs`) |
| a blob put that fails (quota, disk) | nothing | `OutboxBlobWriteError`, wrapped in `OutboxEnqueueError`; the send path withdraws the placeholder and re-stages the file. A QUOTA failure says so (`chat_media_send_error_storage_full`, fr+en) instead of the generic line |
| row exists, blob gone (platform eviction) | a row | `OutboxBlobMissingError` -> `OutboxPayloadUnreadableError` -> the flusher PARKS it as `phase: 'error'` (`upload_error` caption, retry or delete), entry kept; a blob the key does not open is `OutboxBlobCorruptError`, the same way. An IndexedDB failure that is neither (would not open) is NOT a verdict and is retried through the counted hold |
| after the row rewrite, before the blob delete (post-upload) | a blob, a row that no longer names it | removed when the entry is deleted after the send |
| a cancel landing between the row read and the blob read of `getOutboxEntry` | nothing | the missing blob is NOT a verdict while the row is gone: `attachOutboxBlob` re-asks whether the row exists and returns `null` ("no longer queued"), so a message the member just deleted is dropped, never parked as an error |
| `deleteOutboxEntry`'s `SELECT kind` failing (SQLite) | nothing | the cancel still deletes the row, and the blob too (absent is success); a blob delete that fails is logged and left to the sweep, never a failed cancel |

**Account reset (`clear()`), both backends: rows FIRST, the blob store LAST** (`clearOutboxBlobsLast`). The blob store is a separate database whose open throws when IndexedDB is unavailable or blocked. Awaited between `DELETE FROM outbox` and the graine/owed-exit/distribution deletes it skipped them (sensitive seeds survived a reset); awaited before the IndexedDB transaction it left rows naming blobs already gone. Now a blob-store failure can only leave keyless ciphertext, and it is logged and rethrown as `OutboxBlobClearError` after every row store is empty. The IndexedDB reset also ABORTS its transaction on a synchronous refusal, which otherwise committed the clears queued before it.

**`idbCommitted`, every outbox IndexedDB transaction.** Per the spec `transaction.error` is set only at abort, so `tx.onerror = () => reject(tx.error)` rejected with `null` during a request's error event: `isQuotaError(null)` was false and the "storage full" line never showed on an engine reporting quota as a request error. It rejects with the request's error, then `tx.error` at abort, and never with `null`.

**The sweep** deletes blobs no row owns. **The 10-minute grace (`BLOB_SWEEP_GRACE_MS`) is what protects a concurrent enqueue**, not the order of the reads: the row ids are a snapshot, so an enqueue whose row commits after that snapshot and whose "being written" mark ends before the filter looks like garbage; the in-document set also cannot see another web TAB. Both are seconds-old blobs and only the age test excludes them. A wrong clock there costs one more session of garbage, or a typed `upload_error` on a file written in the same seconds, never a send. The sweep is started inside a promise chain, so a synchronous throw cannot escape `registerOutbox`.

**Migration.** A row queued by an older build keeps its bytes inline (`fileBytesB64`): `decodeOutboxEntry` still reads it, `getOutboxEntry` returns the bytes, it is sent as before, and nothing writes the inline form again. Any re-save of an entry holding bytes converts it to the blob form.

**Not changed, by design.** The native mirror never carries media (`toMirrorEntry` is null for it). **A PIN change re-seals every outbox row and never touches a blob** (since #1898, `resealDeviceKeyStores` in `pinChange.ts`): it reads and compare-and-swaps the raw `iv` / `cipherText` of each row on both backends (`getSealedPayloads` / `swapSealedPayloads`), so an attachment row moves with its blob key inside it and the IndexedDB blob stays exactly as written. The live flusher keeps the old key until the change ends, and the storage gate covers that window: its calls wait while the rows move, then the retired key is forwarded to the new one ([auth](modules/auth.md#the-other-tabs-of-the-account), `db/deviceKeyGate.ts`). Pinned by `pinChange.test.ts` (a queued text, reaction and attachment survive the change; a flush issued mid-pass is held, then reads under the new key).

**Owed.** (a) the Mi 9T re-reading of the 13 MB send (peak and the wait before the first byte); (b) ONE iPhone check: kill the app with a queued 13 MB file and relaunch. WKWebView may evict IndexedDB under storage pressure; the row then survives in SQLite and the attachment shows the `upload_error` card (a lost attachment, visibly, never a silent one). Not measured.

#### The 2026-10-11 analysis that led to it (moved from the backlog, 2026-10-24)

Mi 9T, `1.2.3-alpha.4`: a 13 MB send took ~100 s, renderer RSS 234 MB -> 1.26 GB.


**Reading (user, dev):** 13 MB send ~100 s end to end: ~60 s with the bubble on `waiting` while online, then the ring, then sent; renderer RSS 234 MB -> 1.26 GB ~20 s after the tap (956 MB for 14 MB); alpha.3 ~27 s, 1.1 GB. **Where it goes was read from the code and micro-benchmarked in Chrome (V8), not measured on the phone.** `waiting` is also the DEFAULT view of a bubble with no upload state (`MessageBubble.svelte:587`), so it does not prove a backoff hold.

#### The copies of the file, per phase (13 MiB = 13 631 488 B)

| Phase | Where | Copy | Size / measured (desktop Chrome) |
| --- | --- | --- | --- |
| pick | `useMessaging.svelte.ts:1201` | `file.arrayBuffer()` | 13.6 MB |
| write | `outboxCodec.ts` `uint8ToBase64` | `binary += fromCharCode` per byte: one cons node per byte | **+260 MB heap, 411 ms**, then flat base64 17.3 MiB |
| write | `encryption.ts:49-52` | `JSON.stringify` string, `TextEncoder`, AES-GCM output | 3 x 17.3 MiB, 52 ms |
| write | `sqlite.ts:60` `uint8ToBase64` | the same per-byte loop on the CIPHERTEXT | **+370 MB heap, 816 ms**, row string **23.1 MiB** |
| write IPC | `sqlite.ts:752` -> plugin-sql | **Android never uses the fetch IPC** (`ipc-protocol.js:20`), so the 23 MiB string goes `JSON.stringify` -> `window.ipc.postMessage` (Java UTF-16) -> JNI -> serde `Value::String` -> `to_owned()` for the bind (`tauri-plugin-sql wrapper.rs:159`) | 4-5 copies native-side, NOT measured |
| read | `outbox.ts:912` `getOutboxEntry` -> `SELECT *` | an answer over 10 KiB becomes `JSON.parse('<escaped>')` evaluated by `webview.eval` (`format_callback.rs:64`, `protocol.rs:335`) | 23 MiB x several, NOT measured, **prime suspect for the 60 s** |
| read | `sqlite.ts:72`, `outboxCodec.ts:52` | `Uint8Array.from(atob(s), cb)` twice (outer ciphertext, inner file) | **+266 MB / 1114 ms** and +182 MB / 672 ms |
| read | `encryption.ts:70` | plaintext, `TextDecoder` string, `JSON.parse` string | 3 x 17 MiB |
| upload | `sessionAuth.ts:245`, `media.ts:739,746` | `new File([bytes.buffer])`, `arrayBuffer()`, ciphertext, 8 MiB chunk slices + Blob + FormData | 3 x 13.6 MB + 8 MiB per chunk |
| after upload | `outbox.ts:629` | `updateOutboxEntry` with a media patch is NOT a clear patch: a SECOND full `SELECT *`, decode, merge, re-encrypt (small), INSERT | the whole read cost again |

Peak is linear: **~95 MB of renderer per MB of file**. The server ceiling is 50 MB, so a 50 MB file asks for ~4.7 GB: a certain renderer kill today.

#### Where the 60 s is, ranked (the phone log decides)

1. **The 23 MiB `SELECT` of `getOutboxEntry`** and **the 23 MiB `INSERT`** through the Android postMessage + `eval` bridge: native copies, a script of tens of MB to parse. Unmeasured; the JS side alone is ~2.3 s per direction on a desktop (table above), perhaps 10-20 s on a Mi 9T, which is NOT 60 s.
2. **GC thrash near the WebView heap ceiling** (1.2 GB of cons strings and iterables alive at once): would explain the alpha.3 27 s -> alpha.4 100 s spread, since no code on this path changed between the two tags (only #1730's light `hasEntry` read and a throw on enqueue).
3. **The backoff ladder**, which would be `2+5+15+30 = 52 s` if four holds preceded the first upload (`outbox.ts:57`, `holdForRetry`). Ruled IN or OUT by one log line: `held: group ... not sendable` or `transient failure (attempt N)` versus none. A first-attempt hold after a failed payload read re-pays the 23 MiB read on every retry.
4. Not the cause, by reading: a lane waiting behind an earlier entry (one entry), the idle barrier (`waitForMessageQueueIdle`, instant when nothing drains), the mirror (media is never mirrored: `outboxMirror.ts` `toMirrorEntry` is null for media), and the clear-patch path (alpha.4 has it).

**Instrumentation shipped with the PR:** `[OUTBOX] <id> durable write took N ms` (enqueue) and `[OUTBOX] <id> payload read in N ms` (flush). The next phone reading answers 1 vs 2 vs 3 from the session log.

#### Design, cheapest first

**Tier 0 - shipped by `fix/outbox-media-peak`: chunked base64** (`utils/hex.ts` `toBase64`/`fromBase64`, used by `outboxCodec.ts` and `sqlite.ts`; byte-identical to `btoa`, tested across the 32 KiB slice). Desktop numbers, 13 MiB: encode 411 + 816 ms -> ~85 ms each; decode 1114 + 672 ms -> ~60 ms and ~15 ms; ~1.0 GB of transient heap gone. It does NOT touch the three 23 MiB IPC crossings.

**Tier 1 - DONE (2026-10-11, `feat/outbox-media-blob`): see [13.7](#137-the-file-leaves-the-outbox-row-bytes-in-indexeddb-a-key-in-the-row-2026-10-11).** The text below is the design it followed; what remains OPEN is listed after the risks.

**Tier 1 - the file leaves the row (removes the IPC and most of the peak).** Binary over IPC is hopeless on Android (`process-ipc-message-fn.js`: a `Uint8Array` inside the message becomes a JSON number array, ~4x worse than base64), so the bytes must not cross it: keep them in **IndexedDB** (the webview's own store, structured clone of an `ArrayBuffer`, no base64, no JSON), in a store `outbox_media` `{ id, iv, cipher }`.
- Encrypt the RAW bytes under a **random per-entry AES key** kept in the small encrypted SQLite payload (`blobId`, `blobKeyB64`): AES-GCM of 13 MB is ~9 ms and the row stays under 1 KB, so `getOutboxEntry`, every retry and the post-upload patch cost milliseconds and no longer move 23 MiB.
- Order: **blob first, row second** (the opposite reasoning of the message/entry pair: a row with no blob is a VISIBLE typed failure - `LocalAttachmentError`, the #1730 orphan verdict, parked with a delete - while a blob with no row is invisible garbage a boot sweep deletes).
- `prepareMedia` reads the blob from IDB only when it uploads. After upload: delete the blob, patch the small row (a clear-class patch).
- Web build: `indexeddb.ts` already holds the outbox, so the blob store joins the same transaction (atomic there).
- Expected peak: ~3 x 13.6 MB for the pick/encrypt/upload instead of 1.2 GB; the write and read waits become the IDB put/get (to be measured on the phone).

**Tier 2 - a client cap is NOT recommended once Tier 1 lands.** Until it does, a native cap near 20 MB would stop the 50 MB OOM; it needs a Paraglide message and is offered as a decision, not a default.

#### Risks (Tier 1 built; the verdicts)

- **iOS WKWebView IndexedDB eviction** under storage pressure: unmeasured. The row survives in SQLite and a lost blob becomes the typed orphan, but that is a lost attachment. Needs one iPhone check (kill the app with a queued 13 MB file, relaunch).
- **Crash survival:** the IDB put commits before the row; a kill between the two leaves swept garbage, never a ghost send. Test: kill after the put.
- **Native mirror:** unaffected, media entries are never mirrored.
- **Side finding:** between `addMessageToChat` (placeholder) and the end of the 23 MiB INSERT the bubble has no upload view and `hasEntry` can answer `false`, so #1730's orphan red state can flash on a slow phone and is not re-asked when the row lands. Tier 1 shrinks the window to milliseconds, Tier 0 by the encode time.

### 13.8 WP-OFF-9 built: the upload runs outside the lane (2026-10-18)

**Before.** `flushOne` awaited the whole transfer inside the conversation's lane AND a send slot, so a text written behind a 13 MB file on a weak link waited minutes for it, and three big files held all three send slots.

**Mechanism** (`utils/chat/outbox.ts`):
- The lane, meeting an attachment that owes its upload, **starts the transfer and moves on** (`startUpload`, outcome `uploading`). That is at enqueue in the ordinary case (the enqueue raises the flush); behind an EARLIER entry of the same conversation that is held for a retry, it starts when that one clears, as before. The transfer holds no send slot; it holds one of `MAX_CONCURRENT_UPLOADS` (2) upload slots, so a weak uplink is not split across many bodies.
- **Only the small MLS send of the media message takes the lane**, once the upload has ended: the task wakes the lane, which sends it in turn. One task per entry id, checked and set with no await between them, so a file is never on the wire twice; the leader-only gate is unchanged (only `runFlush`'s lanes start tasks).
- A lane with an upload still running **stays claimed and waits for an EVENT** - the upload ending, or a flush raised meanwhile (an enqueue wakes it) - never a clock. So `flush()` still resolves once everything it could send is sent.
- **A failed upload is classified IN THE LANE** (`settleFailure`, the one path the MLS send's failures also take): refusal, give-up, gateway block, transport hold and the retry-on-request end exactly as in 13.4-13.6. A failure held for a retry, or an attachment backing off on its UPLOAD, holds back only what depends on it (`dependsOnAny`: a reply quoting it, a control naming it); an attachment whose upload ENDED and whose MLS send fails holds its successors, like any message.
- **The ended upload makes its message due ONCE** (`sendDue`): the first send attempt skips the backoff the upload attempts left; a send that then fails (5xx, edge 403) takes the ladder like any message, and no later flush re-posts it early. Uploaded, the entry keeps lane order again.
- **A lane arms the backoff before it waits** for an upload: `runFlush` arms it only after its lanes return, so a text held on a 5xx behind a running upload would otherwise wait for the whole file. The ladder's timer raises a flush, which wakes the claimed lane.
- **Cancel** aborts a transfer on the wire AND one still waiting for an upload slot (the waiter leaves the queue at once); a withdrawal landing during the ref write, with nothing left to abort, is noticed when the task settles. The task forgets itself and clears the bubble. **Retry** aborts and restarts a transfer on the wire; on one still waiting for a slot it does nothing, so it keeps its place in line. **Crash survival** is unchanged: the ref reaches the row before the send is tried and the bytes leave it, and the task keeps the ref (without the bytes) for the send, so a failed row write costs a second upload only after a kill and the payload is decoded once per upload.

**ORDER, STATED (changed 2026-10-31).** Display order is the time the SERVER accepted each message (`messageTime` / `compareMessageOrder`, on every device; [chat](modules/chat-conversation-list.md)). **A text sent after a file may reach the peers BEFORE it** (wire order), and every device - the sender's included - then draws the text ABOVE the file: the file's own copy sits below every dated row while it uploads and takes its `receivedAt` when its send answers. Two attachments of one conversation may likewise be SENT, and so drawn, in the order their uploads end. Until 2026-10-31 the order was the compose time (`sentAt`) and the file stayed above. A reply or a control that names the attachment never overtakes it.

**Known limit.** After a reload, an attachment backing off on its upload is not known as such until it is due (the light queue read carries no payload), so it holds its successors for the rest of that backoff (60 s at most), once.

Pinned by `outbox.test.ts` ("outbox uploads run OUTSIDE the lane", WP-OFF-9): a text enqueued behind a 13 MB attachment whose upload is pending is sent before the upload ends (fails on the previous code), a reply quoting it waits, a cancel during the decoupled upload, a kill between the upload end and the send uploads nothing twice; and, after the review of #2061, a send failing after the upload keeps its ladder, a text held on a 5xx behind a running upload retries on its own ladder (fake timers), the 2-slot cap with a third attachment cancelled or retried while it waits, a dispose during an upload, a refusal brought back by the task, a withdrawal during the ref write. **Owed:** the same reading on a phone with a real file on a bad link (with the iPhone look of 13.4).

### 13.9 A queued file over one request body resumes, and its figure never goes back (2026-11-16)

**Seen** on the iPhone 12 (`1.7.0-alpha.1`, dev, [the reading](../device-verification.md)): a 13 631 488-byte file sent after a kill read 2 %, 50 %, then 6 %, and took about 5 minutes (40 to 65 KB/s).

**Cause of the drop, read from the code.** A chat attachment that was not a reel took `encryptAndUpload`'s legacy chunk route: `chunk/init` under a FRESH uploadId per attempt, chunks of 8 MiB, `complete`. 13 MiB is two chunks, and 50 % lies inside the first, so the server held nothing yet. Whatever ended that attempt, the next one sent the file again from byte 0, and the outbox wrote `loaded: 0` into the bubble at every hold and every attempt start: "6 %" is the second attempt's own figure. A real restart, not a counter counting differently. **What ended the first attempt is NOT known**: the store build has no console and the in-app log was not exported. The candidates the code allows are the 45 s idle guard (`UploadStalledError`), a broken connection (`UploadNetworkError`), and an abort (a `dispose` of the outbox, a retry pressed). The outbox logs each (`transient failure (attempt N)`, the `[UPLOAD-RESUME]` lines below), so the in-app log export names it next time.

**Cause of the rate: the link, not our pacing.** Measured 2026-11-16 from the workstation's Chrome against dev, 13 631 488 random bytes, XHR, the same routes: unthrottled, the legacy route 4.0 s (3.4 MB/s), a session of 1 MiB parts one at a time 4.2 s (3.2 MB/s), two at a time 2.5 s (5.5 MB/s). Under CDP "Fast 3G" (3 MiB): 39.1 s, 40.9 s and 39.7 s, all at the link's 77 to 80 KB/s. The legacy route makes four requests for this file, so no pacing of ours can cost 50 times. If the first attempt stopped at half, the phone moved about 20 MB in 5 minutes, near 65 KB/s: the bench Wi-Fi's uplink as the iPhone saw it, or WKWebView's upload path. Neither can be separated without the phone's own figure, which the session log now carries.

**The fix** (`media.ts` `uploadQueuedAttachment`, `resumableUpload.ts`, `outbox.ts` `advanceUpload`):
- **A queued attachment whose blob is over one request body (8 MiB) goes through a resumable session** (`/api/media/upload/session`, [media-streaming-upload](../services/media-streaming-upload.md)), as a chat reel and a feed post's files already did. It is in the format the one-shot route wrote: one AES-GCM block, or `segmented-v1` for what `writesSegmented` names. No reader changes. The session is recorded in the encrypted outbox row before its first part leaves (the existing `persist`). A cut, a stall or a kill then sends only the parts the server does not hold (`GET` is the server's fact), and a withdrawal releases the session (`releaseSessionOf`, already generic). Below 8 MiB nothing changes: one POST. (A photo's push thumbnail depends on the single-block FORMAT, which both routes write, never on the route.) The metadata are the one-shot route's: the name `file` when none was kept, the `File`-normalised type (lower-cased).
- **Two parts in flight** (`RESUMABLE_PARTS_IN_FLIGHT`), measured above, **but the second opens only once the round has committed a part** (review of #3661): two parts started together share the link from their first byte, so an uplink cut every N s with N x rate under two parts (40 KB/s cut every 30 s) would commit nothing in any window, and the outbox would give up after three attempts - a regression for reels and feed posts, which completed with one lane. One lane first means every window that moves a part's worth commits it. A failure of one lane does not abort the other's part, so a cut costs at most the parts in flight. The single block is sealed once, memoised as a promise, because two lanes ask for it in the same turn.
- **The figure never goes back on the resumable route.** It reports the server's committed bytes (`UploadProgress.committed`) plus what the parts in flight have moved, and starts each attempt from what the server holds. For a report carrying `committed`, the outbox keeps the furthest point any attempt of this page life reached for the same body (`advanceUpload`), and no hold or attempt start writes `loaded: 0` any more: a restart is a pause of the bar, which may show above the server's bytes only the part(s) in flight when the attempt ended, until the next attempt passes them. After a reload there is no view, and the first figure is the server's. **A one-shot request (under 8 MiB) keeps nothing on a failure, so its figure is the current attempt's and a restart reads from zero**: the bar never claims bytes no server kept.
- **A session the client stops using is released** (`supersede` in `uploadResumable`): a saved state opened under another encoding or for other bytes, and a session the server still has but whose parts do not match. Each held one of the owner's four open sessions and its staging budget until the 24 h sweep, and the row that named it was about to name another.
- **An interrupted part is a `408`, not a `400`** (`upload-session.service.ts`, [media-service](../services/media-service.md)): the client reads our `400` as a refusal for good and drops the file, while a broken connection is the most temporary failure there is.
- **A salon (community) attachment resumes too since 2026-12-07** ([below](#a-salon-attachment-over-one-request-body-resumes-2026-12-07)); this bullet described it as unchanged, which was true on 2026-11-16.
- **The rate is in the session log**: `[UPLOAD-RESUME] session <id> round N: B bytes committed in T ms (R KB/s), k/n part(s) held`, committed bytes only.

**Pinned by** `media.queuedAttachment.test.ts` (the 13 MB file takes a single-block session and hands its recorded state on, with the one-shot route's name and lower-cased type; under 8 MiB stays one POST; the boundary includes the 16-byte tag), `resumableUpload.test.ts` (a link cut after 1.2 parts per window still commits a part in each and completes; two parts on the wire and no more; one seal of the block; a resume's first figure is the server's held bytes; the rate line; a superseded session released on each of its three branches; the cut tests count the part beside the cut), `outbox.test.ts` (a restarted resumable attempt never goes back: 400 k, 1 M, fail, 900 k reads 1 M, 1.5 M; a one-shot restart reads from zero) and `upload-session.service.spec.ts` (an interrupted part is a 408). **Not every one fails on the previous code**: the one-seal test, the resume's first-figure test and the one-shot restart test pass on it too (the old writer had one lane, already reported held bytes first, and reset every attempt) - they pin what must stay true. The others fail on it.

**Owed - the iPhone reading that closes the entry.** On the iPhone 12, on the first pre-release carrying this: queue a 13 MB file with the Wi-Fi off, kill the app, relaunch, then turn the Wi-Fi back on. Read three things. (1) The bubble's percentage never decreases. (2) The send ends. (3) The in-app log export carries `[UPLOAD-RESUME] session ... opened`, and its `round N: ... KB/s` lines give the phone's own rate. Then cut the Wi-Fi once mid-upload: the next round's `resumed: the server holds k/n part(s)` must show k > 0. A rate of 40 to 65 KB/s with the workstation reaching 3 MB/s on the same Wi-Fi names the phone's path, not our code.

### A salon attachment over one request body resumes (2026-12-07)

**Gap taken:** the last one-shot upload on a weak link. A file sent in a community (`salonAttachmentSend.ts`) went through `encryptAndUpload`: over 8 MiB that is the legacy chunk route under a fresh uploadId per attempt, so every cut, stall or kill sent the file again from byte 0, although the file itself has been durable since 2026-11-30. Chosen over the other open gaps because it is user-visible on every weak link (a community video or file), needs no server change, and reuses plumbing that exists (resumable sessions, the release marks, the ledger); the others are MLS boot code (WP-W3, C4, C5) or a server transcoder (lower-bitrate rendition).

**Mechanism.** `deps.upload` receives `{state, persist}`. A file whose blob is over one body (`resumableEncodingFor`, size and type only, so a small file is not read into memory and keeps its single POST) goes through `MediaService.uploadQueuedAttachment`, the DM outbox's route decision. `persist` runs before the first part leaves and writes the session (id and CEK) to the attachment's own ledger entry (`recordSalonAttachmentUpload`, in `attachment.media.upload`) and to the item's memory, so a Retry, a reconnect and the next page life ask the server which parts it holds. No state means a fresh session; a state for other bytes is superseded and released by `uploadResumable` as before. The bar reports the furthest byte any attempt reached once a session holds bytes (a restart is a pause, never a step back); a one-shot upload keeps its attempt's figure. A cancel releases the session durably (`releaseUploadDurably`, the marks the DM path uses), and a session whose `init` answered after the cancel is released at once. A file found gone when a past page life's entry is resumed releases the session its entry carried, at once and durably. A sign-out abandons the row but keeps the entry and its session for the account's next session, as the file (so it is not released there: the ledger still names it). **The ledger is plaintext localStorage and the state holds the CEK, next to `blobKeyB64`, which already opens the local copy of the file: the same device-local trust, nothing the server sees.** A device that could not keep the file keeps the state in memory only: Retry still resumes, a kill does not.

**Pinned by** `salonAttachmentSend.resume.test.ts` (state recorded before the first part, the real ledger round trip in `salonUnsent.test.ts`, handed back to the next attempt and to the first of a past life, bar monotonic, release on cancel, release of a session opened after the cancel); each fails with its line removed.

**Owed:** the same reading as 13.9 for a community: a 13 MB file in a community with the Wi-Fi cut once mid-upload, then a kill and relaunch; the log must show `[UPLOAD-RESUME] ... the server holds k/n part(s)` with k > 0.

### 13.10 A connection the system closed is reopened (2026-11-30)

**What a 1.8.3 iPhone log showed.** After about 8 h in the background, iOS had closed the WebView's
IndexedDB connections. Every store cached its `IDBDatabase` for the page's lifetime and never asked
again, so every transaction threw `InvalidStateError: ... The database connection is closing` until
a cold start. On the send path that is total: `noteFrameEmitted` (the send ratchet's count, which
must be on disk before a frame leaves) failed, `SendCountNotDurableError` withheld the frame, and
every text stayed "En attente"; a media's `OutboxBlobStore.put` failed, `OutboxEnqueueError` handed
the file back to the composer. The app log, form drafts and the publish queue failed the same way.

**The mechanism.** One owner, `IdbConnection` (`frontend/src/lib/db/idbConnection.ts`), opens,
upgrades and caches the connection to ONE database, for every store: the MLS database (`hex.ts`),
the outbox blobs, the publish queue, form draft copies, the app log, the tab-commit requests and the
web message store (`IndexedDbStorage`). A connection is dropped from the cache the moment it is known
closed:

| Signal | When it arrives | What happens |
| --- | --- | --- |
| `close` event | the system's forced close (suspension, site data cleared) | dropped; the next call opens a new one |
| `versionchange` | another document upgrades or deletes the database | the store's hook answers `close` (default) or `keep` |
| `db.transaction()` throws `InvalidStateError` | the close-pending flag is set, the event not yet delivered | classified AT THE THROW as `IdbConnectionClosedError`, dropped, reopened ONCE |
| a request or commit fails with WebKit's `UnknownError` "Connection to Indexed Database server lost" | the server was lost after the transaction began | `idbConnection.serverLost`, dropped; NOT retried. `idbRequest` / `idbCommitted` reject typed, a store's own wrapper rejects raw |

**Why it terminates.** `IdbConnection.transaction()` reopens exactly once: a fresh connection closed
again before its first transaction is a store the system refuses, and the typed
`IdbConnectionClosedError` reaches the caller. No timer, no loop. The reopen is logged at warn
(`[idbConnection.reopen]`, with the database name), the system close too
(`[idbConnection.closedBySystem]`): both are signals that the primary path met a dead handle.

**A database about to be deleted is DISCARDED: its running transactions are aborted (2027-01-02).**
`IDBDatabase.close()` only marks a connection close-pending until its running transactions end, and
a `deleteDatabase` asked meanwhile fires `blocked`, even in the same document. The in-app log could
have a write running when the device wipe closed it, which yields
`[CanariDBLog] is still open elsewhere - delete deferred` (2026-12-04 web readings).
`discardAppLog()` calls `close({ discard: true })`: it aborts the transactions `IdbConnection` began
and has not seen end, and refuses every later open (`discarded`). Measured in Chrome 159, five
deletes each: close alone is `blocked` every time, abort then close (either order) never is.
**`close()` never waits for a transaction**: IndexedDB gives no bound on one ending (a `close` event
fires on the system's forced close only) and the sign-out and revocation paths run through it.
`fake-indexeddb` fires no `blocked` for a close-pending connection, so the tests assert the abort.

**Two closes that are not the system's, and never reopen.** A close by the OWNER (`close()`: a
wipe, a sign-out, `discardAppLog`, `closeMlsDb`) is told apart from the system's by a generation
counter read when the transaction began: a transaction that raced it is refused
(`IdbConnectionClosedError`, reason `closed-by-owner`) instead of re-creating the database the owner
is about to delete. A DELETE by another document (`versionchange`, `newVersion === null`) ENDS the
connection by default - every later open is refused (`deleted`) until the owner calls `readmit()`,
because `indexedDB.open` creates a database it does not find:

| Store | On another document's delete | What lets it open again |
| --- | --- | --- |
| MLS (`CanariDBMls_<user>`) | ends | `closeMlsDb()` (this document's own wipe: `accountLocalWipe`, `deviceReset`), or a reload |
| outbox blobs | ends | the next storage layer of the account builds a new store |
| publish queue | ends | the next `startPublishQueue` builds a new store |
| form draft copies | ends, and the module forgets the store | the next lookup builds a fresh store, gated by the signed-in guard |
| tab-commit requests | ends, and the account counts as wiped here | a SIGN-IN in this document (`saveUserLocally`, its account changing) - never the account merely still being named, which is what a stale tab does |
| app log | ends, and this document stops writing (as `discardAppLog`) | a reload |
| web message store | keeps its connection until it closes (unchanged; reopening would re-create it) | - |

**A blocked open rejects.** Only the message store handled `onblocked` before; the small stores'
opens never settled while another tab held an older version. They are all at their first schema
version, so a block needs a future upgrade with a stale tab open, and a typed rejection is what
their callers already handle. **The log lines name a database with its account id cut to eight
characters** (`idbLogName`): the in-app log does not redact ids.

**The web message store reopens for the operation that met the dead handle (2026-12-06).** `IndexedDbStorage` begins EVERY transaction through `IdbConnection.transaction()` (its private `tx()` for a bare transaction, `transact()` for the promise-wrapped reads and writes; `ensureDb()` is gone). A connection the system closed is found at the throw, dropped and reopened ONCE, and the operation runs on the new one, with or without the `close` event, which an iOS home-screen web app may never deliver. It is ONE transaction per call: a method spanning several (`resealPendingMutations`, `updateOutboxEntry`, the order-key derivation, a move) asks again for each, so a retry never re-runs work that already committed, and the handle is asked for AFTER any sealing await instead of being held across it (the old shape could begin on a handle that closed during the encryption). A fresh connection closed again before its first transaction still surfaces `closed-again`, typed. Tests: `indexeddbReopen.test.ts` (a read, a write, an add-if-absent applied once, a delete and another object store, one refused begin then exactly one that carried the work, a multi-transaction move, `closed-again`).

**The reading owed** is [its backlog entry](../decisions/2026-12-12/readings-the-owner-counts-as-done.md):
the iPhone app left in the background overnight, a text and an image sent in the morning.

**A media send the store refuses says why (2026-12-13).** When the blob write fails because the connection closed again right after its reopen (`IdbConnectionClosedError` under `OutboxBlobWriteError`), the composer hands the file back with `chat_media_send_error_storage_closed` (the browser's storage is not answering, restart), read from the TYPE by `isEnqueueStorageClosedFailure`; a server lost during the write (reason `server-lost`) says to try again (`chat_media_send_error_storage_lost`, `isEnqueueStorageLostFailure`), since the next write reopens; quota keeps its own line and anything else the generic one. Nothing is kept in memory: a kill would lose it, so it would be a fallback and not a queue.

## 14. A transport failure is one type on every platform (2026-10-14)

**Measured on the Mi 9T, `v1.2.7-alpha.1`** (device-verification, "The Mi 9T readings of v1.2.7-alpha.1"): after an OFFLINE START, the `online` event's community listing failed and `[WORKSPACE-LOAD]` gave up `non-retryable`. For 2.5 min, online with the socket connected, the community rail was empty and every salon send or Retry was refused `listing-failed`, until the next foreground.

**Cause.** Tauri `plugin-http`'s `fetch` does not follow the `fetch` contract. It rejects with what its Rust side returned: a bare STRING (`error sending request for url (...)`) for a network failure, and `Error('Request cancelled')` for an abort. A string is not a `TypeError`, so `isRetryableLoadError` treated it as a final answer. The same string never reached `connectivity.notifyServerUnreachable`, so no reconnect was announced for it either.

**Fix, classified at the throw** (`utils/transportFailure.ts`):
- `conformPluginFetch` wraps the plugin at BOTH places it is handed to the app: `createRoutedFetch` (the `window.fetch` override) and `TauriMlsService`'s delivery client, itself built with `createRoutedFetch` since 2027-01-02. An aborted request rejects with the signal's `reason` (`AbortError`). Every other rejection becomes `TransportFailureError`, a `TypeError` that keeps the raw rejection in `cause`. The plugin rejects only when no HTTP answer came back; an answered request resolves, whatever its status. Two limits, both open: the plugin's deterministic refusals (a URL outside the scope, an invalid header value) are typed as transport failures too, since a string cannot tell them apart; and a BODY read (`res.json()` after the head) that loses the link or is aborted still rejects with the plugin's bare string, because only the `fetch` call is conformed.
- `isTransportFailure` is THE predicate, and it is NARROW (2026-10-18): a `TransportFailureError` (which covers `DeliveryUnreachableError` and `UploadNetworkError`, both subclasses) or a `RequestDeadlineError`. A bare `TypeError` is NOT transport: a programming error (`cannot read properties of undefined`) inside a `try` around a request used to be retried or held as "no answer". The browser's rejection is typed where it is raised: `trackedFetch`, `conformPluginFetch` (any plugin rejection, a `TypeError` included), and `conformNativeFetch`, installed as `window.fetch` on the web (`hooks.client.ts`) and as the native branch of `createRoutedFetch` on Tauri, so every bare `fetch(...)` call is covered by one wrapper. An abort keeps the signal's reason. Limits: the engine's deterministic `TypeError` refusals (invalid URL, forbidden header) are typed as transport too (the sentence is in `cause`), and a body read cut by the link (`res.json()`) rejects with the engine's bare `TypeError`, which is not transport. It no longer matches words in the message. Its consumers: `connectivity` (`trackRequest.failed`), `auth.refresh`, the outbox's transport hold, `pendingGroupExits`, `media` complete, `publishFailure`, `isRetryableLoadError`, the salon reaction rollback, `salonOwed`, `messaging`, `postNotifStore`, `ReelsEntryButton`, `mlsDeliveryApi` and `BaseMlsService`.
- **The listing is restarted by the reconnect, not by the browser's `online` alone.** `ChatBackgroundService` calls `retryFailedListing` on `connectivity.onReconnect`, which fires on `online` AND when the server answers again after a transport failure, and on the foreground. **Bounded** (review of #1843): a reconnect is any answer after a transport failure, so an endpoint that fails while other calls answer would cycle for ever (give up -> unreachable -> a probe answers -> reconnect -> list again, ~every 11 s). A give-up earns ONE reconnect retry; the give-up of a reconnect's own listing earns none; and a reconnect that lands while the listing's own request is on the wire (it may be that request's answer) is owed nothing. The foreground is never budgeted: it always lists again and earns a new retry. A listing that gave up `unreachable` keeps held salon sends waiting ([chat](modules/chat-outbox-sending.md)).
- **The banner says what is true.** `offline_banner_desc` used to promise "les nouveaux messages partiront dès le retour du réseau". That holds for DMs (outbox) and for a salon whose community is not loaded yet (held). It did not hold for a salon that IS loaded: its POST failed at once and the row was `unconfirmed`. The banner said so until WP-OFF-3 (section 16); it now says every message leaves on the reconnect and that a salon's photos, videos and polls wait for the connection. Since 2026-11-09 that sentence is NOT drawn: the strip says "Hors connexion" / "Offline" and nothing else, one 32px line ([design-reference](design-reference.md#banners-are-one-line-and-one-height-owner-2026-11-09)); the sentence (`offline_banner_desc`) stays in the strip's `title` and in a screen-reader-only span, so the live region still reads it. `chat_send_error_salon_listing_failed` now names the server, since only an answered failure reaches it.

Tests: `transportFailure.test.ts`, `fetchRouting.test.ts` (the bare string from the override), `salonSendGate.test.ts` (`unreachable` keeps waiting), `useChannelWorkspaces.svelte.test.ts` (the plugin's failure is retried; a listing that reached nobody holds sends and the reconnect releases them; a reconnect during a listing is owed; an answered failure still refuses; a persistently failing listing stops after one reconnect retry; a reconnect during the listing's own request is owed nothing), `TauriMlsService.conformedFetch.test.ts` (the delivery client's fetch is conformed), `reconnectListingWiring.test.ts` (source guard on the `onReconnect` wiring). **Owed:** the Mi 9T re-reading of the offline-start sequence.

### A request the page cancelled by leaving is not a transport failure (2026-11-28)

**Measured** (owner's web log, `1.8.3`, Firefox, 2026-11-28 21:03:12): 70 ms after "Leader promoted -
reloading", the tab's own requests in flight came back as `TypeError: NetworkError when attempting to
fetch resource.` - the contract's transport shape - and the tab said `[CONNECTIVITY] server
unreachable`, plus W lines from `[DISPLAYNAME]`, `[followState]`, `[FORMS]` and an E from `[POSTS]`.
The server had answered every request around them. Firefox cancels a document's requests as soon as a
navigation starts, with the same rejection a dead link gives.

**Fix, at the throw, from a fact** (`utils/pageUnload.ts`): the page hears `beforeunload` before the
navigation cancels anything. From that event, `conformNativeFetch` - the one wrapper every web
`fetch` goes through - does not type a `TypeError` rejection as a `TransportFailureError`: the
rejection is HELD (`heldWhileLeaving`, one `[PAGE]` debug line per hold), because a leaving document
has no reader for it, and the connectivity store never sees it.

**A `beforeunload` is not a departure, and nothing it carries says which** (reviews of #4223).
`navigation/unsavedChanges.ts` cancels one through SvelteKit's `nav.cancel`, the map and space editors
prompt, a `mailto:` or `tel:` link fires it without leaving, and a navigation can be abandoned (the
stop button, a `204`, a download, an external protocol). Two proofs a first version read were wrong
and were dropped: a PREVENTED event (a prompt the member answers "Leave" still leaves with
`defaultPrevented` set, and an engine with no sticky user activation skips the prompt and leaves), and
an ANSWER to a request started after the event (the old document keeps running, and booting, until the
new one commits, so its requests are answered during a real navigation). So the model is three
states, each moved only by an event:

| Event | State | What a cut request does |
| --- | --- | --- |
| `beforeunload` | maybe leaving | held, one `[PAGE]` debug line |
| `pagehide`, not `persisted`, from maybe leaving only | left | stays held: settling it would run every caller's error branch in a dying document, the very noise this removes. A `pagehide` no `beforeunload` announced moves nothing (one `[PAGE]` debug line) |
| a pointer or a key (capture phase), `visibilitychange` to visible | stayed | each held rejection settles as the caller's `TransportFailureError` - it really got no answer |
| `pageshow` with `persisted` (the bfcache) | stayed | each settles as `PageUnloadAbortError`, which `isTransportFailure` does not read |
| `pageshow` without `persisted` | stayed | each settles as the caller's `TransportFailureError`: any `pageshow` proves the document alive, so no state is one nothing can leave |

Nothing about the rejection's text is read, and nothing here runs on a clock.

**The bound** (review of #4223, P3-3): a navigation abandoned without a `pagehide` holds its cut
requests until the member next acts on the page or shows it again. What can sit behind such a hold,
and why it is accepted: a single-flight token refresh (every `getToken` caller waits on it) and a
serialized MLS step (the per-group scheduler waits on its delivery fetch). An abandoned navigation is
almost always the member's own gesture on a visible page (a link to a download, the stop button), so
their next pointer or key - the first thing they do to the page - lifts it; in a hidden tab the
browser throttles everything anyway and showing the tab lifts it. A visible page left untouched after
the stop button can trip `[QUEUE] STUCK` on the on-screen clock: that alarm is then TRUE (the queue
waits), and it names the cause in the `[PAGE]` hold line beside it. A timer that settled the hold
would trade this for a clock whose wrong guess is a false `server unreachable`, which is what this
section exists to remove. Tests: `pageUnload.test.ts` (prevented then left: held; answered during a
real navigation: held; input, visibility and bfcache lift it). The leader election is told the same
departure (`onPageDeparture`: `left` at the `pagehide` after a `beforeunload`, `cameBack` at a
`pageshow` after it) and releases its lock only then:
[chat](modules/chat-outbox-leader.md).

## 15. An offline cold start sends nothing it knows will fail (2026-10-15)

**Measured on the Mi 9T, `v1.2.9-alpha.1`, airplane mode** ([device-verification](../device-verification.md), PR #1917; console in `<harness-dir>/a1-bench/r1015-a129/cons-feed.ndjson`): **70 warning/error lines in the first 6 s.** Grouped by emitter, each family and what was done:

| Family (lines) | Verdict | What changed |
| --- | --- | --- |
| `[A] refresh✗transport` (23) | upstream: one refresh per caller of `getToken`, each into a link the browser had already declared absent | ONE refresh per no-network spell (`connectivity.browserReportsNoNetwork()`, `navigator.onLine` false): the first is SENT and its outcome is the proof - an answer sets reachability and ends the spell (a STALE false, WebKitGTK behind a full-tunnel VPN or a WebView that missed `online` while suspended, therefore recovers on the first call); a transport failure is what every later caller of the spell is answered from, without a request, with ONE `[A]` log line. The reconnect (`online`, or any answered request) and the return to the foreground end the spell - events, no clock. Refusing on the flag alone (the first version of this PR) locked a signed-in user out on a stale false: no token, no request, nothing to answer (review of #1921). A refresh that leaves and gets no answer is re-typed `TransportFailureError` at the throw, and so is every `fetch` call's `TypeError` in `trackedFetch` |
| `[API] getToken failed ... proceeding without auth` (23) | upstream: the request was SENT, unauthenticated, into the same dead link | `apiFetch` never sends a request without a token: whatever `getToken` threw is rethrown as it came (`TransportFailureError`, `RefreshFailedError`, `SessionExpiredError`, `IdentitySplitError`). The old reason - "some routes answer without a token" - held for no route a signed-in client calls through it |
| `[PENDING] page did not arrive ... retrying with limit=N` (8) | upstream: a transport failure, and even the token failure (`auth()` sat inside the `try`), walked the halving ladder 250 -> 1 | the token is taken before the `try`, and a request nobody answered is rethrown at once. An answer that STARTED and whose body died (a cut read, a proxy timeout on a big page) is typed `BodyInterruptedError` at the throw (`progressDeadline.ts`, never a `TypeError`, on both platforms) and halves like a stall ([chat-delivery](../services/chat-delivery.md)). **A stall BEFORE any head (`StalledRequestError.headReceived === false`) is not yet a size fact** (iOS 1.12.1, a black-holed link: 500 -> 250 -> 125 -> ... -> 15 on a mailbox of 0-5 rows, ~50 s added, while a retry at the same size answered in 170 ms): it is asked again at the SAME size, at most twice in a row (`HEAD_SILENT_RETRIES`, a count, not a clock), and if the silence stays it FALLS THROUGH to halving, because a server that builds an oversized page before sending any head is head-silent too. A failure after the head, or a step down, restarts the count; the ladder still ends typed as `PendingPageNeverArrivedError` (`mlsDeliveryApi.pending.test.ts`) |
| `[DISPLAYNAME] profile fetch failed ... 120s with no retry` (6) | upstream: one accusation per user, a false "no retry" (the reconnect clears the backoff), counted into a rate meant for a REFUSING server | a failure of the transport TYPES (`TransportFailureError`, `RequestDeadlineError` - never `TypeError` at large, which a bug throws too) is said ONCE per spell, not counted as a failed lookup; the reconnect re-arms the line |
| `Fetch History Error`, `[History] batch ... could not be sent`, `[PENDING] Pending fetch failed`, `[MLS] revocation check unreachable`, `push_context write after init failed` (1 each) | expected and necessary: each names a consequence of no network | one line each, by class (`String(e)`), no stack; a non-transport failure keeps its stack and its `error` level |
| `[LAYOUT] Profile check` (2), `[postNotifStore]` (1) | expected, one line each | unchanged |
| `[Posts]`, `[FEED-STORE]` (1 each) | feed path | owned by `fix/feed-local-first-reading`, not touched here |

**Expected after: ~13 lines** - not yet re-read on the phone.

**The history ask at every launch (`[GRAINE] asked <self> (every device) ... no-seed-held`, 8 communities).** `requestCommunityHistory` fell back to asking OUR OWN devices whenever another device of ours sat on the key group, without reading their presence. The request is a transport frame, dropped for a device presence reports offline, so with the bench's only other device (W3) offline each launch sent eight sealed requests nobody could receive, plus their roster reads. Now that fallback needs one of our other devices ONLINE and in the key group's tree (`answeringDevicesOf`); otherwise one info line, filed against the distribution epoch for the session. A server older than 1.2.5 (no per-device presence) keeps the old reading. It is NOT parked until one of our devices comes online, unlike the other members: the presence waiter watches USERS and our own user is online by definition, so nothing re-asks in the same session ([backlog](../backlog.md)).

**Why it is NOT gated on durable state.** "Already asked" is the wrong fact to persist: an answerer holding nothing answers by SILENCE (`frameHandler`: an empty gathering returns before any bundle), so there is no answer to record, and a durable "asked at epoch E" would strand a community whose answerer missed the live frame (a backgrounded phone). What is left when our other device IS online is one request per community per launch, to that named device. Making it idempotent needs the answerer to SAY "I hold nothing" for a history ask - built as WP-HOLD-NOTHING: each device's answer is recorded for the key group's tree, the next member is asked, and once every device on the tree has answered the next start does not ask ([channel-encryption section 24](../protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18)).

**Built in 1.12.6 (items b and d).** (b) The push context written after the MLS init failed on an offline start (`TransportFailureError` from the token): it is now OWED to the next `connectivity.onReconnect`, once per armed listener (`TauriMlsService.retryPushContextAtReconnect`). The retry writes only if the account, the sign-out generation and the device key (when a key was in hand) are the ones of the failed write; any other failure is a defect and is not replayed. (d) A stale `navigator.onLine === false` held the no-network spell of `auth.ts` and a refused caller sent nothing that could answer, so no `online` event or foreground meant no recovery: a caller refused on the browser's word alone now asks `connectivity.requestProbeDespiteBrowser`, one single-flight bounded probe run whose answer sets `isOnline` and emits the reconnect that ends the spell. Item (c), the per-device presence waiter, is built (2027-01-01): a push of our own devices' edges, [presence](../services/chat-gateway-presence.md#our-own-other-devices-decision-2027-01-01-taken-by-the-lead-during-the-owners-absence). Tests: `TauriMlsService.pushContext.test.ts`, `apiFetch.test.ts`.

Tests: `apiFetch.test.ts` (nothing sent on a transport failure or a refusal; one refresh per no-network spell, sent again after `online`; a stale-false `onLine` with a reachable server recovers), `mlsDeliveryApi.pending.test.ts` (no halving on a transport failure; halving on a body cut after the head, `TypeError` and bare string alike; one token ask), `displayName.transport.test.ts` (a plain `TypeError` still accuses), `repair.test.ts` (our offline devices are not asked; an online one is named). **Owed:** the Mi 9T re-reading of the offline cold start.

## 16. WP-OFF-3 and WP-OFF-4 built: a salon write waits for the link, and a repeat is one row (2026-10-17)

**The server answers a repeated send with the row it holds** (social-service migration 090). `channel_messages."clientMessageId"` is the client UUID already sealed inside the ciphertext, sent beside it as `messageId`, under a partial unique index on `(authorId, channelId, clientMessageId)`. A repeat - a lost answer retried, a page life resuming - writes, publishes and pushes nothing. Two racing repeats meet the index and the loser is answered with the winner's row. The column is `select: false, update: false` because the deploy starts the services BEFORE it runs the migrations, so history and pins keep working in that window. **Every salon INSERT fails in it** - TypeORM lists each insertable column in every INSERT, `DEFAULT` for an absent value, so a send with no client id, an edit, a reaction and a system notice fail exactly like a send carrying one: whole, storing nothing, for the seconds between the services starting and 090 running. This page said until 2026-10-18 that only a write carrying a client id named the column; the integration spec now pins the opposite ([social-service](../services/social-service.md)).

**A deleted message leaves its client id behind** (`channel_message_client_tombstones`, the same migration). A delete drops the row, so without it a repeat arriving after the delete - its first answer lost, the app killed, a moderator removing it meanwhile - found nothing and posted it again: a moderation removal undone unasked. The tombstone and the delete commit together, and a repeat that meets it is refused `410 CHANNEL_MESSAGE_DELETED`, and the client forgets the send and removes its row (`SalonEchoChange` `gone`). Both sides take one advisory lock on the client id (`clientIdLockSql`): the send checks the tombstone and inserts under it, so a delete can never fall between the two (review of #2005). It goes with its salon (`ON DELETE CASCADE`), with its author's account erasure, and **30 days after the delete** (decision 2026-10-18, `channel-retention.scheduler.ts`): a device closed longer than that, holding a send its message's delete overtook, would post it again on its next start - the residual the user accepted. A delete locks the message row before the advisory lock, so one racing an erasure waits for it and leaves no tombstone of the erased author (follow-up of #2005, `channel-message-client-id.integration.spec.ts`). Only a message delete writes one: the retention GC drops rows far older than any repeat, and an account erasure deletes the author's tombstones with its messages. In the deploy window a delete fails whole too, like a send.

**Retired 2026-11-22** ([chat](modules/chat-outbox-sending.md)): the proof below broke the salon's order, and the server it guarded against - one without 090 - no longer exists (090 shipped in `v1.3.0`); every repeat now goes like a first send, and an answer without its client id is accused. What follows is the 2026-10-17 design. **A repeat nobody asked for waits for the server to prove it safe** (`salonRepeatProof.ts`, review of #2005). Production deploys only once both stores serve the client, so a store build meets a server WITHOUT 090 for days, and that server posts a repeat twice. Since 090 a send's answer echoes the `clientMessageId` it was posted under; the first answer that does proves it for the page life - no clock, no probe. Until then a send that may have landed is never repeated unasked: a POST lost as the link went down, and an entry a past page life left, are drawn `unconfirmed` with their Retry, and go on their own the moment an answer proves it. A send HELD offline before any POST is not gated: nothing of it can have landed. A Retry is the author's gesture and goes regardless.

**What differs from section 6.4's design, deliberately.** Nothing sealed is persisted: each attempt seals afresh under the CURRENT session, so a roster change between two attempts costs nothing, and the server's client id is what makes the second attempt the same message. The durable half is the existing unsent ledger (`salonUnsent.ts`, localStorage per user, one Web Lock per page life), which now carries `sentAt` and the quote, never an IndexedDB `channel` kind.

**The send** (`messaging.ts`, `queueSalonSend` / `deliverSalonSend`):
- Offline (`connectivity.isOffline`), the echo row is `pending` and no POST leaves. The reconnect (`connectivity.onReconnect`) delivers it under the same id - an event, never a clock.
- *(Retired 2026-11-22 design: since then it is owed at once, no proof.)* A POST that fails on the transport AND leaves the device offline is owed the same way - once a repeat is proven safe (above); before, it is `unconfirmed`. Any other answerless failure, or a 5xx, is `unconfirmed`, and Retry is now offered on it. A 4xx and a seal that cannot be made are `error`, as before.
- *(Retired 2026-11-22 design: since then a resumed entry is sent at once in the ledger's order, no proof.)* A page life killed with a send owed: the next session-up resumes every entry whose writer is PROVEN dead (its Web Lock is free) under the same id, `sentAt` and quote - sent at once when a repeat is proven safe, else drawn `unconfirmed` until it is. Resumes are serialised and a resuming id counts as live, so two resumes never send twice. A resume whose session ends while it waits on its salon's gate leaves the entry in that account's ledger: the next account's session never seals it. An entry written before this change has no `sentAt` and goes back to the composer, as WP-OFF-1 did.

**Edit, reaction, pin, vote** (`salonOwed.ts`) are optimistic. Offline, or when a failure took the link down, each is OWED to the reconnect, latest-wins per key (`edit:<id>`, `reaction:<id>:<emoji>`, `pin:<id>`, `vote:<id>`). It is rolled back only when nothing of it left the device (`nothingLeftTheDevice`: a seal unavailable or a 4xx). NEVER on a 5xx, which a proxy may return after the write was stored, and never on a transport failure with the link up (a deadline, a lost reply): that outcome is unknown exactly as it is for a send, and a reaction rolled back at a later instant would beat this device's own frame and disagree with every peer for good (review of #2005). An edit and a reaction now send their frame id as the server `messageId` too, so their repeat is one row. Owed pin and vote writes are kept in MEMORY only: a pin or vote replayed in a later life would override what the community did since (an edit and a reaction have been durable since 2026-11-30, see [the durable owed writes](#the-durable-owed-writes-owner-2026-11-30)). **The read mark** was already durable (`salonReadMarkQueue.ts`) and needed nothing.

**Residual: a Retry against a server without 090.** The author's Retry of an `unconfirmed` row is not gated, so in the stores-before-server window it can duplicate, as any retry did before; every repeat nobody asked for waits for the proof. An edit or reaction repeated there writes a second silent row that every reader merges to the same state.

**Not queued:** a salon photo or video. They still need the link, and the banner says so (a poll is queued since 2026-12-07, see [a community poll created offline](#a-community-poll-created-offline-is-queued-2026-12-07)).

Tests: `channel.service.spec.ts` and `channel-message-client-id.integration.spec.ts` (a repeat is the stored row, one broadcast and one push, its answer echoing the client id; a repeat of a deleted message is a 410 and writes nothing; two racing repeats leave one row; another author's same id is another row; history and pin work with the column dropped - the deploy window, proven failing without `select: false`), `useMessaging.salonQueue.svelte.test.ts` (including the repeat proof, the session ending during a resume, and the 410), `channelCrypto.test.ts` (the proof read from the answer), `useChannelWorkspaces.offlineWrites.svelte.test.ts`, `salonOwed.test.ts`, `MessageMetadata.retry.svelte.test.ts`. **Owed on the Mi 9T and the iPhone 12:** a salon send in airplane mode then the reconnect; a kill with a send owed, then the relaunch; an offline edit, reaction, pin and vote; and the harness row (an offline salon send delivered on reconnect), not run. **Read on the iPhone 12 on `1.8.4-alpha.9` (2026-12-01):** an offline reaction, edit, photo and post report, a kill and an offline relaunch, then the reconnect: all four were delivered once ([readings](../device-verification.md)). The Mi 9T half is still owed.

## 17. A text the server keeps failing becomes FAILED, with a Retry (user, 2026-10-18)

**Decision (user, 2026-10-18).** A text or reply whose send is answered with a 5xx `MAX_CONSECUTIVE_SERVER_ERRORS` (5, `outbox.ts`) times IN A ROW stops climbing the ladder and is shown failed ("Echec" + "Reessayer", the existing `msg_echec` / `common_retry_button` strings; no new key). A transport failure (nobody answered) keeps retrying as before and never counts.

**Narrowed 2026-11-09 (R05):** `502`, `503` and `504` are no longer counted. They say "not now" (a deploy rotating a container answers them), are typed `SendUnavailableError` at the throw, are held on the plain ladder and resumed by a reconnect, and neither count nor reset the run below; only a 5xx in which the service says IT failed (`500`, `501`...) counts. The hold and the reasoning: [chat](modules/chat-outbox-sending.md).

**Bounded by answers (lead decision, 2026-11-09, review of #3189; reversible).** "Not now" uncounted with no end would let a dead route - a service down for good behind a live proxy - hold a text in "En attente du serveur" for ever. So a "not now" is uncounted only while there is evidence the server is alive, and the evidence is the send's OWN `2xx` (which ends it, so nothing resets the count). A websocket reconnect proves the link, never the send route, and resets nothing. `MAX_UNAVAILABLE_ANSWERS = 12` (`retryLadder.ts`, the one constant both send paths read) "not now" in a row with no `2xx` between end the wait: a DM or group text becomes FAILED like the 5th real 5xx ("Echec" + "Reessayer"; the park writes `MAX_CONSECUTIVE_SERVER_ERRORS` into `serverErrors`, so the terminal predicate, the Retry and every tab are unchanged), a salon text becomes `unconfirmed` (Retry, Discard, Restore). **Why 12:** on the plain ladder (2, 5, 15, 30, 60, 60... s) twelve answers span about eight minutes - well beyond a rolling deploy, which ends with a success and never reaches 12 - against the old rule's five under a 60 s floor (about five minutes); a dead route reaches it and the member regains control. The end is a count of ANSWERS, never a clock. **Durable:** the DM count is `OutboxEntry.unavailableAnswers` (SQLite `unavailable_answers`, migration v19), the salon count the unsent ledger entry's `unavailableAnswers`, so a reload keeps the run. A DM Retry sets the count to the next multiple of 12 (`unavailableRunStart`), owing twelve FRESH answers before the next park and never 0: a count above 0 is also what tells a withdrawal the frame may have been stored, after a reload and in a follower tab. A salon Retry resets its count. **Not bounded:** an attachment or a control on the DM path (counted, never parked); a salon attachment's run is its page life's hold.

- **The hold after a counted 5xx is the ladder's top step at least** (`serverErrorHoldMs`: `max(backoffFor, SERVER_ERROR_HOLD_MS = 60 s, Retry-After capped at MAX_RETRY_AFTER_MS = 10 min)`), so five in a row span at least four minutes (0, 60, 120, 180, 240 s). On the plain ladder they landed at about 0, 2, 7, 22, 52 s, and a container restart longer than that (the edge answers 502 meanwhile) failed every text sent during a deploy (review of #2076). Still the entry's own clock, no deadline timer. `Retry-After` is read at the throw (`parseRetryAfterMs`, seconds or an HTTP date).

- **Classified at the throw.** `postApplicationMessage` raises `SendServerError` (an `ApiRefusalError` carrying `status` and `origin`, gateway or edge) for any 5xx, whoever wrote it - a status is an answer. Every other non-ok status is now an `ApiRefusalError` too, where it used to be an untyped `Error` with the status spelt into the message.
- **Durable count.** `OutboxEntry.serverErrors` is a clear column (`server_errors`, SQLite migration v14; a field on the IndexedDB row), written with the backoff. Any other ANSWER (`isSendAnswer`: a status-carrying refusal, `sender_not_active`, an edge refusal, a 410) resets it to 0; a success deletes the row; a transport failure or a local error leaves it as it is. A reload keeps the run; a reload of a failed text shows it failed again (`applyPendingStatuses`) and sends nothing (`flushOne` reads `isServerFailureTerminal` from the row).
- **Terminal = parked.** The entry is KEPT; outcome `parked`, so the LATER INDEPENDENT texts of the conversation go past it (wire order changes, and with it the display order: the server's acceptance time) and a reply quoting it - or a control naming it - waits for it (`dependsOnAny`), as for a parked attachment. Status `error`, and an upload view `failed` on the text - the one sign the bubble reads (`MessageBubble`'s `queuedTextFailed`) to offer the Retry through the existing `retryUpload` handler. The native background mirror leaves it out (`toMirrorEntry`), so the background sender does not send what the bubble calls failed.
- **Retry is decided on the STORED row** (`resetServerFailure`), never on the tab's memory: a FOLLOWER tab never saw the failure in memory, and its Retry used to fall through to a flush in which the leader re-read a count of 5 and parked the text again (review of #2076). It writes the count AND `nextAttemptAt` back to 0 BEFORE raising the flush, so whichever tab drains reads a due, unfailed text; the next 5xx starts a new run. Safe on an unknown outcome: a 502 may come after the frame was stored, and receivers deduplicate on the message id.
- **Deleting a text answered 5xx is not a silent withdrawal.** `withdraw` answers `withdrawn: false` for an entry with `serverErrors > 0` (the row still goes), so `deleteMessage` also sends the `delete_message` event: a gateway may have stored the frame, and a peer that has it drops it. A text never answered 5xx is withdrawn silently as before. No copy change was needed: the behaviour is what the member asked for either way.
- **Not covered, on purpose:** attachments (their send after the upload, and the upload itself, keep 13.5/13.6), and control entries (reactions, edits, deletes, pins, read marks) - they stay on the uncounted ladder.
- **Other tabs.** The leader publishes `outbox_entry_failed` once per parked text (`tabMessageSync.ts`), and a follower draws the same failed bubble from it; `outbox_entry_sent` clears that view. A follower opened later reads it from its own `applyPendingStatuses`.

Tests: `outbox.test.ts` ("a text the server keeps failing (5xx)" and "review of #2076": the hold values and Retry-After cap, the clock written, a follower's Retry then the leader's send with TWO controllers, the cross-tab failed event, the delete of a 5xx'd text travelling, the ordering; 5 x 5xx terminal; 4 x 5xx then a success; a 4xx resets the run; transport never counts nor resets; a reload keeps the count; a reload of a failed text sends nothing; the retry resets durably and the next 5xx is 1; 4xx and 403 keep their paths; a control and an attachment stay uncounted), `mlsDeliveryApi.forbidden.test.ts` (the typed 5xx, both origins), `outboxClearPatch.test.ts` and `outboxIdbPatch.test.ts` (the column in place, across a re-open), `sqliteMigrations.test.ts` (v14 on a real in-memory SQLite: queued rows read 0, a rerun and a fresh database are no-ops). **Owed:** one reading on a phone against a dev estate answering 503.

## 18. WP-W4, first part: the account-level reads of a boot are shared while in flight (2026-10-18)

`MlsDeliveryApi.joinInFlight` already shared `groups/:id`, `user-members` and `exclusions` (#1806 era). The account device list (`devices/<id>`) and `getUserGroups(userId)` (`users/<id>/groups`: conversation load, sweep, reconcile) now join it too, keyed per account. The entry lives exactly as long as the request: no clock, a caller arriving after the answer asks again, a failure rejects every joiner and is not remembered. Test: `mlsDeliveryApi.inFlight.test.ts` (one request for simultaneous askers, accounts kept apart, a failed read not remembered). **Since 2026-11-06 only the ROSTER read is joined** (`listUserDevices`, `?peek=1`): the claiming `fetchUserDevices` spends one package per device and is never shared, because two adders on one package build two Welcomes on it ([key-package-pool](../protocols/key-package-pool.md#a-read-is-not-a-claim---the-empty-pool-storm-of-2026-11-06)).

**`POST /api/mls/register-device` on every cold start stays, on purpose.** The handler is not only a registration: it rewrites `createdAt`, which is THIS DEVICE'S LIVENESS CLOCK (`getUserDevices` drops a row older than 30 days, and the clock must be written by the thing whose liveness it measures); it replaces the last-resort package and its `notAfter` (the recovery from an elapsed package); it refreshes `deviceAppVersion`; and it re-creates the `pending` membership in every group the account is in. A durable "last registered" record would starve all four, so conditioning it needs a separate, cheaper heartbeat first - not built.

**Not done, and why.** `unread-counts` x2 is closed in [section 19](#19-wp-w4-second-part-unread-counts-is-one-request-per-boot-ordered-after-the-read-mark-flush-2026-10-19). Avatars that 404: already answered by `avatar-presence` (one batched call, `avatarPresence.ts`). The second `history-request` of the Mi 9T is one per group by construction; whether two went to the SAME group needs a recorded boot. Still open: the per-community triplet in one call and ETag/304.

## 19. WP-W4, second part: `unread-counts` is one request per boot, ordered after the read-mark flush (2026-10-19)

The community load and the live stream coming back both call `reconcileSalonUnreadFromServer` (`utils/chat/salonUnread.ts`), and a cold start sent `GET /api/channels/unread-counts` twice. A bare join was refused in section 18 because each caller settles its owed read marks BEFORE it asks: a count already on the wire was computed before the caller's own marks reached the server and would re-raise a badge just cleared.

The ordering is the join condition. Each caller still runs its own `settleOwedMarks` first (it now returns how many marks the server took). A caller whose flush delivered NOTHING joins the request in flight (`countsInFlight`, one entry keyed by the session generation); a caller whose flush delivered marks, or failed, sends its own, because the request on the wire predates them. **A second condition closes the interleaving where ANOTHER caller delivered the mark**: `salonMarksDeliveredCount()` (`salonReadMarkQueue.ts`) ticks the instant each salon mark is taken, the request records it when it starts, and a joiner joins only if it is unchanged - otherwise a caller owing nothing (A's flush already emptied the queue) would apply counts that predate A's mark and re-raise the badge A cleared. The reconcile token only orders against salon OPENINGS and level changes, so it never protected this. Each joiner keeps its own try/catch, so a failed shared request is reported once per caller, under its own reason. The entry lives exactly as long as the request - no clock, a failure rejects every joiner and is not remembered, and `resetSalonUnread` (session end) drops it so an answer asked for one account is never handed to the next. Each joiner applies the shared answer to its own state with its own tick.

**The recorded-boot counting test**: `mls-client/bootRequestCount.test.ts` runs the boot's concurrent callers (three roster readers of `devices/<id>?peek=1`, the community load and the live-stream reconnect) through ONE recording `fetch` released by hand - no sleep, no clock - and asserts exactly one `unread-counts`, one roster `devices` read and no claim. Before the change it counted 2 `unread-counts`. The recording's three `devices/<id>` askers (the sweep, the `welcome_request` answer, the reconcile) read no list since 2026-11-06: the first two claim the one device they add, and only the adders `deviceListClaims.test.ts` allows claim the list. Unit cases in `salonUnread.test.ts`: join when nothing was owed, no join after a delivered mark, failure not remembered, no hand-over across a session end.

## 20. A catch-up that gets no answer stops, and the mailbox is owed to the reconnect (2026-10-30)

**Measured on production, `1.5.1`, the owner's Pixel** (no personal data): at a cold start, a network loss and a return from the background, the history catch-up fanned out into a link the client already knew was gone (`[A] refresh not sent: the browser reports no network`). `[History] batch of 50/50/25 got no answer - each replays its own page`, then `[CATCHUP] 0/125 primed`, then ONE per-group history read and ONE full mailbox pull per conversation, 125 + 125 in one second: **327 `[PENDING] Pending fetch got no answer`, 306 `[HISTORY] no answer for group`**. Two mechanisms multiplied each other:

- **The batch read a transport failure as a refusal.** A chunk that got no answer left its groups out of the map, exactly as a refused chunk does, so each group's replay read its own first page from the same unreachable server.
- **Every replay took the mailbox barrier, and the barrier pulled.** A failed pull leaves `mailboxEmptiedByAPull` false and nothing in flight, so `settleBarrier` read "nobody has pulled" on every one of them.

**Fix, classified at the throw:**
- `MlsDeliveryApi.fetchHistoryBatch` rethrows a transport failure as it came (`isTransportFailure`) and sends no further chunk; a refused chunk is still logged and left out, and its groups still read their own page (an ANSWER about those groups).
- `loadExistingConversations` (`utils/chat/conversations.ts`) stops on the first transport failure of the pass - the group list's, which also means the batch is never sent, then the batch's - **only while the link is KNOWN down** (`connectivity.isOffline`). It then **skips every archive replay** of the pass with ONE line, `[CATCHUP] the server got no answer - the archive replay of N conversation(s) is skipped this pass`. The local half (stored page, DM repair) still runs. A transport failure on a link NOT known down (one deadline on a slow but working link) keeps the per-group path, with one `warn`: skipping on it would be a regression.
- **The skipped archives are replayed on the NEXT RECONNECT, once** (`useConversations`, `oweArchiveReplays`). The restore runs only at boot and on a Welcome, so without this a skipped archive waited for the conversation's next open: days on a phone, against a mailbox that keeps 14. The ids go to one `connectivity.onReconnect` listener per session generation; an edge that comes while `isOffline` still holds (an `online` event before the server answered) leaves it armed. It replays each through `loadHistoryForConversation`, serialised, with ONE line (`[CATCHUP] link back - replaying N archive(s) skipped while it was down`). Idempotent by the durable stream cursor (an archive replayed meanwhile costs a `limit=1` probe). A sign-out drops it. The queued frames themselves come with the reconnect's pull (`initializeConnection` pulls after every connect).
- **The barrier holds its pull while the link is KNOWN down** (`BaseMlsService.settleBarrier`): socket closed AND `connectivity.isOffline`. Said once per spell (`[PENDING] mailbox barrier: no pull while the link is down`).
- **Both delivery routes now keep the connectivity store true, in BOTH directions.** The pull and the history batch read the raw fetch, which reaches no `trackedFetch`: each calls `notifyServerUnreachable` on a `TransportFailureError` and `notifyServerReachable` on the GATEWAY'S answer, whatever its status. WHO ANSWERED comes first: the batch reads `responseOrigin(res) === 'gateway'`, and the pull reads the `origin` that `ProgressDeadlineResult` now carries on a non-2xx (its 2xx reader throws `NotFromApiError` on a page that is not the API's). So an edge page - a captive portal's `511` or 2xx HTML, a WAF's HTML `403` - does not clear `isOffline`. A NON-2xx edge page does not SET it either: it is the edge's answer, typed as one everywhere else (`SendEdgeRefusedError`, the origin a `SendServerError` carries), and marking the server down on it would only be undone by the next answer: `trackedFetch` used to count any HTTP answer as reachable, and since [section 22](#22-only-our-apis-answer-proves-the-server-is-there-2026-11-01) it counts an edge page as neither, so the pull and the batch read it the same way it does. Only a 2xx edge page is a transport failure (`NotFromApiError`), because only that one could be misread as data. A pull page refused by either party now ends the pull with a typed `PendingPullIncompleteError` (status, origin), which `BaseMlsService` logs once as a warn (`[PENDING] Pending fetch stopped by a N from the gateway|edge after M message(s)`) and never reads as a drained mailbox; a ladder run out at one row ends it the same way, typed `PendingPageNeverArrivedError` and logged as an error. That failed pull - like every other ending that did not empty the mailbox, a deadline, a transport failure on an open socket or an unclassified throw, a revoked device's alone excepted - settles every drain wait at once with `MailboxListingIncompleteError` (`[QUEUE] the mailbox was not listed whole - N drain waiter(s) ... settled as incomplete`), and each caller decides - decode now, or defer to the next complete pull ([sessions](../sessions.md#a-401-renews-the-token-and-sends-the-same-request-once---one-rule-every-caller)); the next live frame pulls again, as one more trigger. It used to stop silently, then to return as if the queue were empty, then to leave every drain waiter pending until some pull came. A one-way flag would have stayed set after a long outage - the barrier holding, the outbox refusing, a real gateway fault demoted. A `RequestDeadlineError` (a token refresh's, say) does NOT mark the server unreachable: `trackedFetch` already counts those towards `STALLS_BEFORE_UNREACHABLE`, and one expiry is a slow moment. An ANSWERED failure (a 5xx) leaves the link up and the next barrier pulls as before.

**Expected after, on the same sequence:** one `[CATCHUP] the server got no answer` line and one `[PENDING] ... got no answer` per pull actually made, instead of ~630 lines. **Owed:** that reading on the phone.

**A link that drops again during the owed replay re-owes what is left**: each id is checked against `connectivity.isOffline` before its read, and the remainder goes back to `oweArchiveReplays` for the next answered reconnect, with ONE line (`[CATCHUP] the link dropped again - N archive replay(s) owed to the next reconnect`). A load that throws (its fast path - the stream cursor read from `localStorage`, the stored page - runs outside the replay's own catch) is logged and the loop goes on.

**Residual, accepted:** the archive whose read was IN FLIGHT when the link dropped is not owed again - `fetchHistory` returns an empty page on no answer, so the replay cannot tell that case apart without a type of its own; it waits for the conversation's next open, or the next restore (boot, Welcome). And the restore pass does not stop MID-LOOP: once the batch answered, a per-group read that later gets no answer still costs its own request (and its barrier, which then holds).

**Transport failures logged as errors, in the same capture, each now one line by class:** `[SYNC] Failed to fetch user groups` was printed twice (`log` and `console.error`) - a transport failure is one `[SYNC] the user group list got no answer` line (`groupSweep.ts`); `[WS] Gateway connection failed` on a DNS failure was printed twice, once at ERROR - while the link is known down (a transport failure, or `connectivity.isOffline`) it is one `[WS] Gateway connection failed - the link is down` line at log level, because the socket's own rejection cannot say why (a browser hides it, the native plugin hands over a sentence); `[GRAINE] handler refused a frame` on `DeliveryUnreachableError` is a `warn` saying the next pull redelivers it; `[media-seg] stream ... stopped` is gone (the consumer logs `done`'s rejection) and `media not shown (unreachable)` is a `warn` naming the Retry (`logMediaFailure`). And `[A] token→refresh`, 653 lines for 51 refreshes sent, is gone: the reason rides the `refresh→` line of the request that leaves.

Tests: `mlsDeliveryApi.history.test.ts` (a transport failure is rethrown, no further chunk; a portal's 2xx HTML leaves `isOffline` set, the gateway's 503 clears it), `restoreUnreachable.test.ts` (no replay after a batch or group-list transport failure on a link known down, one line, the ids handed on; a refused chunk, or a batch deadline on a link not known down, keeps the per-group replay), `useConversations.restoreOnce.svelte.test.ts` (the skipped archives replayed at the first answered reconnect, once; the rest re-owed when the link drops mid-replay and replayed at the next; a throwing load logged and the next id still replayed; dropped by a sign-out), `mlsDeliveryApi.pending.test.ts` (a gateway page, even a 503, clears `isOffline`; a portal's HTML 511 and a WAF's HTML 403 leave the store as it was, either way), `progressDeadline.test.ts` (a non-2xx carries its origin), `BaseMlsService.mailboxBarrier.test.ts` (one pull into a dead link, the barrier held and said once, a pull again after an answered request, a deadline does not mark the server unreachable, an answered failure still re-pulls), `startGatewayHandshake.test.ts`, `groupSweep.test.ts`, `initializeConnection.test.ts`, `BaseMlsService.distributionGroup.test.ts`, `mediaErrors.test.ts`, `auth.test.ts` (five callers, one `refresh→` line). Items of the same capture NOT fixed here are in [backlog](../backlog.d/browser-storage-and-frontend-hygiene.md#the-151-pixel-log---what-the-catch-up-fix-left-2026-10-30).

## 21. No probe while the app is off screen, and a stall count that stops at its limit (2026-10-31)

Read in the owner's Android `1.5.3` log of nine calls: reachability probes (`[CONNECTIVITY] reachability probe got no answer`) kept leaving after the app paused, and the deadline line read `(stall 3/2)`, `(stall 4/2)`.

- **A paused app's requests are the OS's to starve**, so a probe sent then measures the pause, not the link. **On the native mobile runtimes only** (`setProbePausesOffScreen(isMobileTauriRuntime())`, set by `installReachabilityProbe`): a web or desktop tab in the background is not paused by its OS, keeps its network, and keeps probing exactly as before. There, `probeUntilReachable` checks `isAppOnScreen()` (`utils/appForeground.ts`, the one question that tells the truth on Android) before each attempt and after each pause; off screen it stops, says so once (`[CONNECTIVITY] app off screen - probing after <reason> stops until it is back on screen`) and records `probeOwedOnScreen`. The return to the screen (`onAppScreenChange`) starts a fresh resume (`PROBE_DELAYS_AFTER_ONLINE_MS`, reason `app back on screen`) only if the server is still not known reachable. Durable state settled by an event, never a timer. **Accepted cost:** a send from a system surface while the app is off screen (a notification reply) meets the same `isOffline` it met before, until any request answers or the app comes back.
- **The count leads to ONE verdict.** Once `notifyServerUnreachable` holds, a further deadline is not a step towards it: it is said as `(server already unreachable)` and not counted. The count restarts at 0 whenever the server is back, by whichever answer (`notifyServerReachable` resets it, not only `trackRequest().answered`), so a server restored by a socket is not marked down again by ONE stall.

Tests: `connectivity.test.ts` (five stalls read `1/2`, `2/2`, then three `server already unreachable`, never `3/2`; a fresh count of two after a reachable answer outside `trackRequest`; on a phone no probe while off screen, a fresh one at the return; a hidden web tab probes on; a resume already probing stops when the app leaves the screen, and owes nothing once the server answered meanwhile).

## 22. Only our API's answer proves the server is there (2026-11-01)

`trackedFetch` called `answered()` on ANY response, so a captive portal's `511`, the WAF's HTML `403`
or an edge's 5xx page cleared `isOffline`, fired the reconnect listeners (outbox flush, owed archive
replays) and ended the reachability probe, all on the say-so of something that is not the server.

- **WHO ANSWERED is read by the one helper** the refusal paths and `assertAnsweredByApi` already use,
  `responseOrigin` (`utils/apiJson.ts`): a JSON content type is the gateway's, anything else the
  edge's. No second proof was written.
- **`trackedFetch` settles a non-JSON answer with `tracked.unproven(...)`** (`connectivity.svelte.ts`).
  A non-JSON answer is NOT always an edge page: our own gateway sends some too - a binary live
  segment (`fetchLiveSegment`), a `204`, a void Nest handler, nginx's HTML `401` from `auth_request`.
  The header cannot tell those from a portal's page, so the answer is UNPROVEN, not foreign:
  reachability does not move either way (never reachable, never unreachable), no latency sample is
  taken, one `console.debug` line. The reader that knows what it asked for throws `NotFromApiError`
  itself. But SOMETHING answered, so the link is not stalled: the stall count restarts and
  `lastAnswerAt` moves, and slow / segment / slow is never read as two stalls in a row (which would
  mark a working network unreachable), nor a slow route beside a segment as a quiet link. This is also why the pull and the history batch neither clear nor
  set the store on an edge page (section 20): every route now reads an edge page the same way.
- **The probe asserts the API answered** (`assertAnsweredByApi(res, 'GET /api/version')`, a JSON
  route): an edge page throws `NotFromApiError`, the probe returns `false`, and the bounded ladder
  goes on instead of ending.
- **The writes that trusted a bare 2xx carry the same guard** (`assertAnsweredByApi` after `res.ok`):
  `renameGroup`, `setGroupImage` (`mlsDeliveryApi.ts`, so a portal's `200` is never followed by the
  MLS broadcast of a name the server never stored), the three notification-preference writes
  (`saveGroupCallsAllowed`, `saveGroupNotificationLevel`, `saveDisabledCategories` in
  `notifications/preferencesApi.ts`, whose callers already roll the toggle back on a throw), and
  `registerMember`, which still swallows every outcome but its typed refusals
  ([legacy-compatibility](../legacy-compatibility.md#no-date-yet---registermember-after-an-accepted-add-for-a-server-older-than-2026-10-25))
  but now logs a portal's `200` as no answer instead of reading it as an enrolment. Every route named
  answers JSON (`{ status: 'renamed' }`, `{ status: 'updated', imageMediaId }`, `{ groupId, allowed }`,
  `{ groupId, level }`, `{ disabled }`, `{ status: 'added' }`).

**Built 2026-12-17 - a portal MARKS the server down on the routes that always speak JSON.** `trackedFetch` knows them (`utils/jsonRoutes.ts`: `/api/version`, `/api/mls/send`, `/api/mls/commit`, each answering JSON on every status): a non-JSON 2xx there (a `204` excepted; a redirect the engine followed lands as one) is settled with `tracked.failed(NotFromApiError)`, a transport failure, so the store goes unreachable and the held send waits for the reconnect edge instead of its 60 s ladder step. The edge is the first answer the API proves - the probe's, or any JSON reply - and fires the resume ONCE. A poll answered by the same portal stays `unproven` (it is on no list), so it neither flips the store back nor fires a resume. **Only a 2xx counts**: nginx writes some answers of its own in front of the MLS routes (an HTML `401`/`403` from `auth_request`, a `413`), and a status code is an answer, so those move nothing; `/api/version` has no `auth_request` and answers from core-service. The list is short on purpose: every other route may answer non-JSON legitimately, and the header cannot tell it from a portal.
**Owed:** one dev reading behind a portal, because this changes reachability for every REST call.

Tests: `trackedFetch.test.ts` (the portal on the send marks it down, the probe's JSON answer fires the resume once, a portal-answered poll changes nothing; a portal `511`, an HTML `403`, an edge `502` page neither clear offline
nor fire a reconnect nor mark a reachable server down; a `204` and an empty `200` end a stall streak
without moving reachability; the API's JSON `200`, `403` and `502` do clear it), `connectivity.test.ts`
(stall, unproven, stall stays reachable; an unproven answer keeps the in-flight hint quiet), `reachabilityProbe.test.ts` (the same three pages return `false`), `preferencesApi.test.ts` and
`mlsDeliveryApi.notFromApi.test.ts` (a portal `200` on each write is `NotFromApiError`, the service's
JSON is done).

## First paint never waits on the network: the boot session question (2026-11-05)

**What the owner saw.** Two users abroad (Australia, India) opened the Android app and got a screen with
no button at all, from launch; it worked for one of them on mobile data and not on the home box. The
site answers from far away, only slowly (`GET /api/version` about 3.1 s from an Indian datacenter,
0.16 s from France), and `canari.emse.fr` has no CDN in front of it.

**Why it was stuck, from the code.** The UI is embedded in the app (`frontendDist`), so the first paint
needs no network - but `routes/+layout.ts` runs with `ssr = false` and its `load` did
`await refresh(event.fetch)` whenever no user id was stored (every first launch, every never-signed-in
install). An SPA draws nothing until the root `load` resolves, and the layout's `onMount` - which is
what removes the inline splash of `app.html` (a bird on `#000000`) - cannot run before that. The refresh
runs under `REFRESH_DEADLINE_MS` (20 s) and is re-sent once (`REFRESH_DEADLINE_RESENDS`), so a path that
hangs held the splash for up to about 40 s, and then sent the user to login on a failure that was a
transport failure, not an answer. Every other call between launch and paint is already off the critical
path: the layout's `onMount` calls (`refreshAppVersionCheck`, avatar purge, outbox drain, deleted-account
guards) are `void`, `hooks.client.ts` does no I/O in `init`, the WASM prefetch is a fire-and-forget on
the web and absent on Tauri, and no store awaits at import time. **The root `load` was NOT the only
awaited network call** - SvelteKit renders nothing until EVERY load of a navigation resolves, page
loads included. Every `+page.ts` and `+layout.ts` under `src/routes` was enumerated (14 files):
`posts/+page.ts` and `posts/[postId]/+page.ts` awaited `redirectIfNotFeedAudience()`, which on a first
visit (no remembered verdict) awaited `GET /api/posts/audience`, a token-bound call that joins the same
hanging refresh - and `/` redirects to `/posts`, so the default route still sat on the splash for about
45 s with only the root load fixed (measured in Chromium against an API that never answers). The other
twelve are synchronous (`redirect`, SEO objects, param parsing). The gate now never awaits an unknown
verdict: the page opens and the redirect to `/chat` is made behind it from the answer
(`lib/posts/feedAudience.ts`), pinned with the root load and both post loads together under a refresh
that never resolves.

**The fix.** `+layout.ts` no longer awaits anything. With no stored user it calls `startBootSession`
(`lib/stores/bootSession.svelte.ts`) and returns; the layout mounts at once, does not mount the page
underneath (it would fetch with no token) and `components/layout/BootGate.svelte` draws the boot state
("Connexion a Canari..."). The refresh's own outcome ends it:

| outcome of the refresh | phase | screen |
| --- | --- | --- |
| a token, or a sign-in completed meanwhile | `settled` | the page asked for; the background profile check runs as before |
| a VERDICT that is not a token: the app's own 401/403 (`SessionExpiredError`), an app-origin 4xx in Nest's envelope such as a 404 or 410 (`RefreshFailedError` itself), an identity split, a sign-out | `settled` | login, carrying the page asked for |
| NOBODY ANSWERED: a transport failure, a deadline, a captive portal's `200 text/html` (`NotFromApiError`, read through `readApiJson`), a `200` whose body was lost after the head (`AnswerBodyLostError`, same helper; the lives client reads every body through it too, so an app suspended mid-request retries, `liveJson`) | `unreachable`, cause `network` | "Impossible de joindre Canari depuis ce reseau", a retry button and a hint |
| NO VERDICT, `TransientAnswerError` (extends `RefreshFailedError`): a 5xx, a 408 or a 429 | `unreachable`, cause `server` | "Canari rencontre un probleme": the server OR an intermediary on the path (a proxy, a VPN) answered an error - the client cannot tell a corporate proxy's 502 from the edge's own, so the hint names both and suggests another network |
| the same, core-service's 503 `MAINTENANCE` (its `code` read from the JSON body as a field, believed on a 503 only) | `unreachable`, cause `maintenance` | the platform gate's maintenance title, and the operator's text (`maintenanceMessage`, a field of the 503 body since 2026-11-06) or the localized default |
| the same, any other status the EDGE wrote (a WAF's HTML 403, a JSON block page none of our envelopes) | `unreachable`, cause `network` | the network wording: the path refused, not the server |

The population is decided at the THROW in `refresh` (`stores/auth.ts`) from the status and `refusalOrigin`, and read by TYPE (`isSessionQuestionOpen`, `bootUnreachableCause`), never from a message. An edge 5xx or HTML 403 on the boot refresh used to send the user to login, and so did a captive portal's `200` (a `SyntaxError` from a bare `res.json()`); #3052 parked the first, both fixed 2026-11-06. The two readers split on the type: `useChannelWorkspaces` asks again only on `TransientAnswerError` (the plain base `RefreshFailedError` is the app's own 4xx, a verdict asked again for nothing), while `mlsDeliveryApi` wraps the BASE after a delivery 401 as a definitive `DeliveryRenewalFailedError` - the guard's 401 proved the request did nothing, and an unwrapped app 4xx left a commit's stage unknown, blocking the group. The maintenance 503 of the refresh used to CLEAR the refresh cookie, so the session was lost once the maintenance ended - it no longer touches the cookie or the session (2026-11-06).

`unreachable` is derived from the failure event, never from a second timer, and never logs anyone out
(a status code is an answer, a transport failure is not). It ends on the retry button or on the
browser's `online` event. The `/f/` and `isSignedOutPath` routes, the `globalSession` short-circuits, the
PIN/biometric flow (`isLoginInProgress`), `checkSessionUserInBackground` and the OIDC return are
unchanged: a known user id, or `globalSession.isLoggedIn`, settles the phase without asking. The web
build and iOS share the same `+layout.ts`, so both get the same behaviour.

**The deadlines are NOT changed.** A shorter first deadline or a parallel send was considered and
rejected: the re-send exists so a rotation the server made is answered from its 60 s grace (see
`REFRESH_DEADLINE_MS`), and a slow-but-alive path (3 s) is nowhere near 20 s. What was wrong was not the
number but that the wait stood in front of the paint; now it stands behind it, and the screen says what
it is waiting for. Pinned by `routes/firstPaintNeverWaits.test.ts`.

**Review follow-ups (same day).**
- A link opened while the question is open (a Tauri deep link on a cold start) re-runs the root load; the
  boot reads the LATEST caller's deps, so login returns to that page, not to `/`.
- The question can never leave `resolving` behind (a `finally` settles it), and `unreachable` ends when a
  session is known by another road (another caller's refresh answered, the unlock completed), on the
  `online` event, on the retry button or on a navigation.
- The shell is `inert` and the iOS native tab bar hidden while the screen is up; only the one-line state
  is a live region and focus moves to Retry.
- `readNativeRefreshToken` (a local plugin-store read before the request, outside the deadline) is NOT
  bounded: it is not a network call, a bound would be a bare timer with no event behind it, and a hang
  there is already visible (the boot screen keeps saying it is connecting). If it is ever seen to
  hang, the fix is in the store call, not a timeout around it.
- An edge 5xx, an HTML 403 or a portal's `200 text/html` on the refresh was routed to login; fixed 2026-11-06 (see the table above).
- A refresh `200` whose body is lost (`AnswerBodyLostError`) reads as no answer, which heals where the cookie carries the credential. Where the client carries its own (`X-Canari-Refresh`: iOS, macOS, Linux) it still holds the token the server may have just ROTATED: a retry inside the 60 s rotation grace heals, one after it is revoked as a replay and the user signs in again. Rare and bounded (a retry needs a tap or the `online` event); not worth a mechanism unless it is ever observed - a revoked-replay log line on core-service right after a body loss is what would show it.

**The reading (2026-11-05, Chromium, production web build, every `/api` request hangs forever, fresh isolated
context, no stored user, first load for `/`, chunks cached for the others).** Time of the first boot screen,
what the screen said at 5 s, 25 s and 45 s, and when the unreachable screen replaced it:

| route | boot screen from | 5 s | 25 s | 45 s | unreachable from |
| --- | ---: | --- | --- | --- | --- |
| `/` (-> `/posts`) | 3.8 s (cold module load, 0.5 s warm) | connecting | connecting | unreachable | 42.5 s |
| `/chat` | 0.5 s | connecting | connecting | unreachable | 40.3 s |
| `/posts/<id>` | 0.5 s | connecting | connecting | unreachable | 40.5 s |

Before the change, `/` showed the splash until about 43 s and then login; with only the root load fixed it
showed the splash until about 47 s. The unreachable screen arrives at the refresh's own two 20 s deadlines.

## 23. The engine is preloaded only where the first screen waits for it (2026-11-09)

**Re-measured a month after WP-W1/W2, on `main` at `1151bcab1`.** Rig: a local production web build
(`BUILD_WEB=1 vite build`, the adapter-node SSR for the document), behind a front that serves
`build/client` gzipped at level 6 for nginx's `gzip_types` with the same immutable cache headers, and
answers every `/api` at once with JSON (401 on the refresh, so the boot reads a verdict and ends on
login). A private headless Chrome over CDP, cache cleared, Slow 3G (400 ms, 50 kB/s each way), with
`canari_saved_user` and an `mls_device_id_*` key in `localStorage` (a signed-in, enrolled browser).
HTTP/1.1 like section 10, so the byte column is exact and the round trips pessimistic. **"App boot"
is the first `/api` request**: the bundle has arrived and run, which is the earliest any screen past
the splash can draw (FCP is the inline splash, 3-4 s, and says nothing). Two runs per after-row,
within 0.2 s of each other.

**What a cold `/chat` downloads now:**

| class | requests | bytes (gzip) | window |
| --- | ---: | ---: | --- |
| JS | 305 | 1176 kB | 0.6 -> 51.3 s |
| WASM (`mls_wasm_bg`, 2.43 MB raw) | 1 | 879 kB | 0.6 -> 53.4 s |
| fonts (Nunito, Fredoka) | 2 | 68 kB | 4.4 -> 50.9 s |
| images | 7 | 85 kB | |
| CSS | 5 | 40 kB | 0.7 -> 4.4 s |
| total | 325 | **2258 kB** | app boot **46.4 s** |

**It grew.** Section 10.2's W1 + W2 row was 1654 kB with the JS done at 23.3 s; the JS is now
1176 kB instead of ~730 kB (+60 % in a month) and the binary 879 kB instead of 764 kB. Nothing
watched either at that date (the budget and the on-open overlays below were built 2027-01-01). Read off the build's manifest and source
maps: the root layout alone is **707 kB gzip in 187 files, on every route including `/login`**,
of which the chat engine chunk (`globalChatSingleton` and everything it imports, 1.08 MB raw:
`BaseMlsService` 95 kB, `CallService` 61 kB, `outbox` 56 kB, `sessionAuth` 39 kB...) is the largest
piece - the finding of [cold-start](cold-start.md#the-reading-this-entry-asked-for-done-2026-09-16-the-root-layout-puts-the-chat-engine-on-the-login-page),
three times bigger. `/chat` adds 393 kB beyond the layout, of which code highlighting
(`highlight.js`, 31 kB) and the reel camera and editor (38 kB) serve no first screen.

**The largest avoidable cost was the binary's head start.** `fetchpriority="low"` did not keep it off
the JavaScript's bandwidth: with the preload, the bundle finished 12-13 s later than without it.

| Slow 3G, cold | app boot | JS done | WASM done |
| --- | ---: | ---: | ---: |
| `/chat`, preload (before = after) | 46.4 s | 51.3 s | 53.4 s |
| `/chat`, no preload (control) | 34.4 s | 39.2 s | 58.3 s |
| **`/posts`, before** (preload) | **46.1 s** | 55.6 s | 54.8 s |
| **`/posts`, after** (no preload) | **33.0-33.2 s** | 42.5-42.7 s | 57.9-58.0 s |
| `/posts`, good link, before / after | 0.5 / 0.3 s | 0.7 / 0.5 s | 0.2 / 0.3 s |

On `/chat` the trade is worth it: the list waits for `mlsService.init` (section 10.3), and the
overlap ends the binary 5 s sooner than starting it after the bundle. On every other route nothing on
the first screen needs the engine, and `/` lands on `/posts`: there the overlap only delayed the feed
by 13 s. **The change:** `hooks.server.ts` fills the preload marker only for
`MLS_FIRST_SCREEN_ROUTES` (`lib/server/wasmPreload.ts`: `/chat`, `/communities`); elsewhere the marker
stays as the native shell leaves it, and the head script returns at once. The in-bundle prefetch
(`hooks.client.ts`, `prefetchMlsWasmAtBoot`) is unchanged, so the binary still starts the moment the
bundle has run, on every route. Event-ordered, no timer. **The list is derived, not declared**:
`wasmPreloadRoutes.test.ts` reads `src/routes` and fails when the set of routes mounting
`MainChatPage` and the list differ (checked against a list missing `/communities`: it fails).

**Re-checked against `main` on 2026-11-14** (nothing changed the answer): the routes that emit the
preload are `/chat` and `/communities`, the only two importing `MainChatPage`. Every other page was
read for an MLS dependency on its first screen: `/settings/[section]` (the security section's device
badge polls `ensureMls()` and swallows "not ready", the page draws without it), `/g/join/[token]`
(plain HTTP), `/c/join/[token]` (HTTP preview; the engine is needed on the client navigation to
`/communities` afterwards, after the in-bundle prefetch has started it), `/lives/[liveId]`, `/camera`
and the rest import no engine. `wasmPreloadRoutes.test.ts` pins that audited set as NOT in the list.
The PIN gate of an enrolled browser on a non-chat route is the one case where the binary now starts
at bundle end rather than with it; the gate itself draws without it. Not measured.

**What this does not measure:** an h2 path that honours the low priority would make the `/chat`
cost smaller than 12 s, and production is h2 behind the host proxy - whether that proxy schedules by
priority is not known (the `/posts` change holds either way: a transfer the screen does not need is
off its path). The signed-in chain after boot (the rig has no session), a real phone's CPU, and the
binary now arriving 3 s later for the chat badge's background login on the feed. **Owed: a real-phone
reading** of a cold `/` on a throttled link, web build, before and after - not on the bench phones
while other readings hold them.

**Next, in order** (each its own pull request):

1. **WP-W3, the list before the engine** (section 10.3) - still the largest cost on `/chat`: the
   list could draw at app boot (~34 s here) instead of after the binary and the socket, and the
   `/chat` preload would then have no reason left either.
2. **A bundle budget (WP-W5)**: BUILT 2027-01-01, [below](#the-bundle-budget-and-the-overlays-loaded-on-open-wp-w5-2027-01-01).
3. **On-demand features off the first screen of `/chat` and `/posts`**: BUILT the same day for the
   CanaReel viewer, the camera, the PDF reader and `highlight.js`. Left out: `MediaLightbox` (about
   9 kB gzip, and it is how a member looks at a picture already on the device, which must work with no
   link) and `svelte-dnd-action` (an action on the salon list, whose press gesture must be attached at
   mount).
4. **The chat engine off `/login`** (the 2026-09-16 finding, now 705 kB on a two-field form).
5. **WP-W6, a service worker** for the repeat cold start after a release, when every changed chunk is
   fetched again.

### The bundle budget and the overlays loaded on open (WP-W5, 2027-01-01)

`frontend/scripts/check-bundle-budget.mjs` ends `bun run build`. For `/login`, `/posts` and `/chat` it
counts the static import closure (client runtime, app entry, root and nested layouts, the route's
node) from Vite's client manifest, in files and gzip kB, and fails the build over budget. Dynamic
imports are not counted. A native build is not budgeted: its shell loads from its own disk.

| Route | before (2027-01-01) | after | budget |
| --- | ---: | ---: | ---: |
| `/login` | 1225 kB | 1232 kB | 1355 kB, 355 files |
| `/posts` | 1750 kB | 1655 kB | 1820 kB, 520 files |
| `/chat` | 1788 kB | 1643 kB | 1805 kB, 485 files |

("before" was read at gzip level 9 and "after" at the script's default level, so the saving is
slightly understated.) The budgets leave about 10 % on bytes and on files: room for ordinary features
between two readings, not for another unseen +60 %. Over budget, first look for a static import that
should load on open; raising a number is written here with its reason.

THE BUDGET ONLY RUNS WHERE A BUILD RUNS, and a change to `frontend/src` alone does not trigger one in
CI (`ci-scopes.sh`). What guards the overlays on every test run is `dynamicImportsSplit.test.ts`,
which fails on a static import of the reel viewer, the camera, the PDF reader or the highlighter.

The overlays go through `LazyOverlay.svelte` and `lazyOverlays.ts`. The caller writes the loaded
component's props in a `children` snippet: one spread object made every prop depend on every field,
and a busy flag rebuilt the reel list. While the chunk arrives the spinner is an overlay like the one
it stands for (history entry, Escape, tap, focus, keyboard taken down at the tap). A load that fails
says so and closes, unless the reader already closed it. Nothing is retried, because an engine may
keep a failed import for the life of the document, so the sentence asks for a reload. The feed's
CanaReels button is the exception: it fetches the viewer beside the first page and mounts it
directly, because the expansion from the button needs the viewer itself in its first frame. A
native shell reads these chunks from its own disk. On the web an overlay never opened before the link
dropped cannot be opened until it returns: that is the price, and WP-W6 (a service worker) is what
would remove it.

## The connection ring (owner, 2026-11-11)

**Principle: discreet and informative, never verbose or useless** (owner, 2026-11-11: there is no rule
that everything is invisible; a banner with a sentence was verbose). The connection is ONE ring around
the header avatar, on the phone header and the desktop header alike (the avatar button of `Navbar.svelte` and `MobileHeader.svelte`,
state and colour from `connection` / `connectionRingClass` in `stores/slowLink.svelte.ts`, one derivation shared with the announcer):

| Ring | State | Source |
| --- | --- | --- |
| green | connected | nothing below applies |
| amber | slow link | `connectivity.slow` (observed latency floor, never a guess) |
| grey | offline, or reconnecting | `connectivity.isOffline`; an offline unlock not yet promoted; or a FOLLOWER tab whose leader publishes no open socket |

It is a TRUE CIRCLE (`rounded-full`); the first version rode on a rounded square and read as "a
strange square". It REPLACED three things: the "Hors connexion" `OfflineBanner` (which also shifted
the whole page ~126 px, so a tap aimed at a tab landed elsewhere once it vanished - a ring reserves no
layout space at all), the "Connecte" `StatusPill` of the wide layout, and the amber-only ring. The
sentences stay for screen readers: `ConnectionAnnouncer.svelte` (rule in `connectionAnnouncement.ts`) is an always-mounted live region
carrying the offline description, the "syncing" line, the slow line, and "connection restored" once
when a degraded state ends.

**A slow request is not an unreachable server.** `connectivity.trackRequest().failed()` counted every
`RequestDeadlineError` as a stall, two in a row meaning unreachable. On a 250 kbps link reads queue
behind transfers and expire while other answers keep arriving, so two expiries with answers in
between declared "Hors connexion" (production 1.6.10 through a throttling proxy, 2026-11-11). A
deadline that expired while ANY answer arrived after the request started is now logged as slow and
counts for nothing; a real transport failure still marks the server unreachable.

**Names are local first, and sealed.** A conversation row's peer name was resolved by a profile round
trip at every cold start (a module Map, empty each launch): "Utilisateur inconnu" for 12 s on that link.
`utils/users/peerNameDirectory.ts` (memory, reactive) is read by `peekUserDisplayName` /
`getUserDisplayNameSync` before any network; `utils/users/peerNameStore.ts` keeps it in the account's own
ENCRYPTED database, never localStorage in clear: one more slot (`peer-names`) of the store that holds the
feed's first pages (`feedPages` on IndexedDB, `feed_pages` on SQLite, `IStorage.saveFeedPage`, sealed under
the device key, [posts](modules/posts.md)). The profile fetch still runs and refreshes it.

- **The key is not there at the first frame.** It exists once the session is up or while the account's
  unlock prompts nobody (`feedStoreAccess`, the feed's own gate; the layout binds the directory with it).
  Until then rows show initials and the placeholder, exactly as before; the local read that follows touches
  no network and fills the reactive directory, so the rows already drawn update. A locked device never has
  a name drawn from it.
- **Its own epoch, not the feed's.** The sealed copy carries an epoch (`ACCOUNT_KEY.peerNamesEpoch`) ended
  ONLY by a sign-out or a change of account. Riding the feed's epoch ended it for feed reasons (an audience
  verdict, a 403: an account outside the feed audience lost its names every launch) and made the directory a
  second writer of that epoch.
- **A first draw claims nothing (2027-01-02, iPhone).** A post or comment avatar takes its initials from the
  row's own name columns (`nameFromColumns`); a name neither the row nor the directory holds reads
  `user_name_pending` ("..."), with no initials, until the lookup answers - "Unknown user" is kept for an
  answer. An association post's writer has no name columns (the server serves names for personal posts only),
  so that line depends on the directory: the feed's stored first page is drawn with `peerNamesSettled()`,
  never before the names: the layout binds the directory in a `$effect.pre` (`followPeerNames`), since a
  child's `$effect` runs before its parent's and the wait found nothing started. A pending row re-reads
  when a lookup answers ("Deleted account" included) and asks again at a reconnect
  (`feedNames.firstDraw.svelte.test.ts`, `page.slowLinkFirstPaint.svelte.test.ts`).
- **Reactive end to end.** Whether the directory is open is a reactive cell like the names: a row drawn before
  the layout bound it re-reads when the stored copy lands (a plain `let` tracked nothing).
- **The exits, enumerated.** Sign-out and change of account: `clearUserLocally` / `saveUserLocally` call
  `endPeerNames` (the directory's epoch ends synchronously, the memory copy closes; a copy with an ended epoch
  is deleted unread). A deleted account (the 404 branch of `resolveUserDisplayName`) is forgotten with
  `forgetPeerName`. PIN change: `dropStoredFeedPages` empties the whole table inside the storage hold, the
  directory included; the in-memory names are SEALED AGAIN under the new key when the layout rebinds with it
  (a write reads the key at the last moment and is abandoned if it changed). A failed STORE read leaves the
  copy; only a row that cannot be opened (`FeedPageUnreadableError`) is deleted. `IStorage.clear()` and a revoked-device wipe empty the table or delete the
  database. A copy naming another account, or that cannot be opened, is deleted. Pinned by
  `peerNameStore.test.ts` and `user.peerNameExits.test.ts`.

**The ring and the socket (lead decision, 2026-11-11).** The removed "connecte" pill was the only visible
witness of the WebSocket. The decision: a transient socket drop that the reconnect watchdog is handling keeps
the ring as it is - the ladder has no last rung (`scheduleReconnectImpl`), so the code holds NO durable
"gave up" fact for a leader tab, and none was invented (no timer). The one durable socket fact that exists is
a FOLLOWER tab whose leader EXPLICITLY reported no open socket (`leaderReportsNoSocket`; no answer yet is
UNKNOWN and draws nothing, so a follower tab's open is neither grey nor announced): that is grey. **The limit, written down:** on a leader tab (and on every native app) the ring is green
independently of the socket; a socket that stays down while HTTP answers shows green.

**Announcements.** "Connexion retablie" is said once after an offline or reconnecting spell only; a slow link
that clears is silent, so a flapping slow link does not talk (`announcementStep`).

**Focus.** Both header avatar buttons draw a `focus-visible` accent outline (`outline-accent-icon`): the
button's `outline: none` and a ring that is now the connection colour left it no focus indicator.

## 21. "Server already unreachable" is said once per spell (2026-11-16)

The verdict "unreachable" is ONE transition, but every request deadline that expired after it printed
`(server already unreachable)` again: a burst of stalled requests was a burst of identical lines
(1.6.11 logs). The first deadline after the verdict keeps its line, which carries the evidence (the
request, its class and its deadline); the next ones add nothing to it. `connectivity.svelte.ts` keeps
the entry's SPELL NUMBER (`unreachableSpell`, bumped by `notifyServerUnreachable`) and a `changeLatch`
keyed on it, so the line is said once per spell - durable state, never a timer. The deadlines the latch
swallowed are counted (`deadlinesWhileUnreachable`) and reported on the line that closes the spell:
`server reachable again (N more request deadline(s) expired while it was unreachable)`. Nothing is
demoted and nothing is lost: the count is the same number the lines would have totalled. Tests:
`connectivity.test.ts` ("once per spell", and the limit test now expects one line for five stalls).

## A community joined while the socket was down is listed when it returns (2026-11-18)

A `channel.member.joined` published while this device's socket was down is lost, and nothing replays it: the pending pull covers MLS messages only, the unread answer counts only salons with unread messages, and `retryFailedListing` lists only after a listing that gave up. Captured on `1.7.0-alpha.11` (log: `[WS] Connected`, `[UNREAD] live stream back`, `[PENDING] No pending MLS messages`, then no `[WORKSPACE-LOAD]`). The return from the gap is therefore the event that reconciles the membership: `ChatBackgroundService` calls `resyncAfterLiveStreamGap` on the RETURN from a gap (`utils/chat/liveStreamGapEdge.ts`: an up that follows a down after the session already had an up, so a cold start's or an account switch's first connect is not one), which lists once (owed if a listing is in flight, through `joinedCommunityReloadOwed`, the same owed flag a join uses). Bounded by the transition, not a clock: a flapping socket costs at most one listing per return, and a return during a listing owes at most one more (a flag, not a queue). What a return costs since the key-group versions is the next section: the listing still runs, the key-group passes of unchanged communities do not. Tests: `useChannelWorkspaces.svelte.test.ts` (hydrateJoinedCommunity block), `reconnectListingWiring.test.ts`. Reading: [entry, closed by the S5 readings](../device-verification.md).

**A listing asked while the app is off screen is held for the return (2026-12-18).** A backgrounded Android WebView keeps running JS while the OS parks its network after a few seconds, so a listing started by a gap return or a join event in that window cannot answer: its `distribution-group` and `members` reads sit for the whole 20 s read deadline (the deadline is the bound on a dead link, never a fix; it was not the defect). Seen on the Mi 9T as six `[API] ... one retry` warnings with nobody looking. `listOnceOwedIfBusy` therefore checks `isAppOnScreen()` first: off screen, it records the session and the reason (`listingOwedOnReturn`, one slot, not a queue) and logs; `ChatBackgroundService` calls `listOnReturn` on the return edge, the ONE owner of that edge: the held slot and the foreground retry of a give-up answer with one listing (dropped if its session signed out). A gap return heard after that listing started is not folded: its server read predates the stream coming up, so it owes one more listing (`useChannelWorkspaces.svelte.test.ts`). Test: `useChannelWorkspaces.svelte.test.ts` (hydrateJoinedCommunity block). **Read PASS on dev web (2026-12-19), unreachable on Tauri Android.** Procedure: open a second tab (this hides the dev tab), hook `WebSocket.prototype.send`, close the socket with `ws.close(4000)`, return to the tab. The log shows `live stream gap while the app is off screen - the listing waits for the return`, then `back on screen - listing owed by live stream gap`, and exactly one `communities/channels loaded (attempt 1)`, with no `[API] ... one retry`. The path is also reachable on an iOS background launch. On Tauri Android it cannot be reached: `ChatBackgroundService.svelte` (~2612-2616) pauses the socket when the app leaves the screen and `sessionConnection.ts` (~99-104) refuses reconnects while paused, so no gap return happens off screen.

## A return re-reads the key group only of a community that changed (2026-11-22)

**Measured** on the owner's Android log (1.7.1, 2026-11-19 22:01 to 2026-11-22 00:55): 131 foreground resumes, 5 050 requests. Every return of the live stream ran the listing above, and the listing ran every community's roster pass: `GET .../workspaces/:id/distribution-group` (1 161) and `GET .../workspaces/:id/members` (1 164) for 9 communities, each concluding `[GRAINE] ... agrees with its roster ... nobody to remove`. 46% of all requests, for a decision that changed nothing; the worst minute held 19 resumes and 127 requests.

**What the pass exists to catch** (`utils/graine/distributionGroup.ts`, `rosterReconcile.ts`): a member who left or was removed while their leaf stays in the key group, a revoked device of a member who stays, a published base behind the group's epoch, this device forgotten by the server or evicted from the tree, this device's tree behind the group. During a gap the `channel.member.*` events that would announce the first of these are lost, which is why the return re-lists.

**The mechanism - a version of the two answers, and a record of the pass that converged on it.**

- **Server** (`ChannelService.listKeyGroupVersions`, `GET /api/channels/workspaces/key-group-versions?ids=`): per community, SHA-256 of the canonical JSON of exactly the two answers the pass reads - the key-group reference as the route serves it to this user (no device: no seat; `readMemberDistributionGroup`, the route's own reader without its lines) and the roster as `listWorkspaceMembers` serves it (no presence) - plus `groupId`, `activeEpoch`, `baseEpoch`. A DIGEST, not a counter bumped at write sites: a counter is right only while every write site in two services remembers it, the digest is right by construction. Same batching and per-item refusals as `boot-reads` (50 ids, 10 at a time). A community with no key group is carried as a refusal and NOT logged there: the full pass the client then runs reads the route, which logs it once, at error.
- **What it saves is CLIENT ROUND TRIPS, not server work.** The server still reads both answers for every community, once per load, to hash them. On the phone two requests per community become one per load, and the pass's local work (tree read, admission write) is skipped with them.
- **Client** (`utils/graine/keyGroupConvergence.ts`): one request per load, sent when the load starts, beside the salon listings (`startCommunityBootReads`), so no pass waits a round trip for it - a version read that early is still read before any pass of the load reads. A released handle answers no version and starts no request. A pass is recorded against the version read BEFORE it, and only when it CONVERGED: held, live (`isGroupActive`), local epoch equal to `activeEpoch`, base not behind it, roster read, tree agreeing with it, revocation question answered, admission ledger written (`RosterPassReport.converged`), and not a pass shared with a caller that started before this one's read. The record is keyed by account, DEVICE and scope (a community, or a private salon - next paragraph). On the next load a pass is skipped when the version is the recorded one AND this device still holds the group, as a member, at exactly `activeEpoch`, with the base not behind - the local inputs are re-checked because a reload of `mls.bin` or a forget moves them without the server knowing. The skip still registers the group and asks for history (which decides locally, with no request, that nothing is owed).
- **A pass that does not converge withdraws the record, by construction.** Every caller goes through one of two places, and both withdraw for the pass's scope, community or salon: the roster lane (`reconcileDistributionGroupRosterReported`, which the actor of a removal and the departure committer call directly) and the coalesced join (`ensureDistributionGroupFor`, which a load, a creation and the re-join of a group behind its server reach). A withdrawal is COUNTED: a load takes a ticket (`convergenceTicket`) before its pass and the record is refused if any withdrawal landed since, so a failed pass of another caller that ended while this load's pass ran is never overwritten by this load's record.

**The correctness argument.** Same inputs on both sides, same decision. (1) The digest is a function of exactly the two bodies, so an unchanged digest is an unchanged pair of answers - unless the state went A-B-A, which cannot happen to a field the pass decides on: the epochs only grow, a device row of this user returns only through a commit (which moves the epoch), a membership row is a fresh id per admission (a member removed and re-admitted is a new row), a voucher belongs to its row. A role can come back, and decides nothing. (2) The recorded version was read BEFORE the pass it vouches for, so a change landing between the two makes the next version differ: the error can only cost a pass, never skip an owed one. (3) The local half (held, member, epoch, base) is read at the skip itself. (4) A non-converged pass of any caller withdraws the record, and the ticket keeps a concurrent record from undoing it. The ticket is the session AND the withdrawal count, and the counts are never cleared: a load that straddles a sign-out and a sign-in on the same account and device (same record key) is refused by the ended session instead of recording into the new one. (5) The record is SESSION MEMORY, forgotten at sign-out: a device revoked while its member stays and the tree stands still is invisible to both answers, and the revocation question was already reused for an unchanged tree within a session (`askRevokedLeaves`) - the first pass of every process runs in full and asks it, exactly as before.

**Old servers, old clients.** A server without the route answers 404: the client logs `[KEY_GROUP_VERSIONS] warn: ... each runs its full roster pass` once per load (every community listing - a cold start, every resume) and every pass runs as before. An older client never asks the route. [legacy-compatibility](../legacy-compatibility.md#no-date-yet---the-full-roster-pass-for-a-server-without-key-group-versions-2026-11-22).

**Private salons, since the `1.8.0-alpha.1` reading (2026-11-23).** The reading on the Mi 9T (27 communities) showed every community pass skipped and each resume still reading `GET /api/channels/:channelId/distribution-group` and `/members` for the 3 private salons the account reads, each ending `agrees with its roster ... (the revocation answer of an unchanged tree reused)` - the versions answer named communities only, and `enterPrivateSalonGroup` called the unversioned join. A salon's pass is the same pass on its own key group and roster, so it is the same mechanism, keyed by scope: each community item of the versions answer carries `salons` - per private salon this user READS, the same digest of the salon's two answers (its key-group reference with no device, and the channel roster `listChannelMembers` serves with no presence) and its `groupId`, `activeEpoch`, `baseEpoch`. **Who reads:** the route's predicate `isChannelReader` is the membership row, the review-cohort side and `channelIsReadableBy`; the first two are the community's and were just asserted by the community's own read, so per salon only the pure `channelIsReadableBy` remains - no query and no cohort line per salon and resume (an admin who has not joined is served no GroupInfo and owed no version). **What it costs, on the first pass's critical path** (the client awaits the versions before any pass): the community's members and roles are read ONCE per community that has a readable private salon, and each salon's roster is derived from them by `channelRosterRows` - the same function `listChannelMembers` answers through, so the digest is byte-identical to what the salon pass reads (asserted in the spec against the route's own answer); the salons' chat-delivery reads run `SALON_KEY_GROUP_READS_CONCURRENCY` (4) at a time inside the 10 communities read together. The walk hands each salon it enters its version (`CommunityBootReads.salonKeyGroupVersion`), and `enterPrivateSalonGroup` goes through the same versioned pass as a community (`ensureVersionedDistributionGroup`). A salon's roster rows are the community's membership rows, so a reader taken off `allowedUsers` and put back is the same row: that A-B-A reaches no decision, because the active epoch is inside the digest and checked against the local tree - an unchanged version is the same tree AND the same roster, the pass's whole input. A salon the answer does not name (an older server, a salon with no key group, a read that failed - warned on the server) runs its full pass. Tests: `key-group-versions.spec.ts` (only read salons, checked against the real `isChannelReader`; the digest equals the one of the salon routes' own answers; members and roles read once, the delivery reads parallel under the bound, no per-salon cohort query; a failed salon read left out and warned), `ChannelService.bootReads.test.ts`, `distributionGroup.test.ts` (an unchanged salon makes no request, a moved one runs its pass, the salon and community records stay apart, a salon join that did not converge or threw withdraws the salon's record), `rosterReconcile.test.ts` (a salon pass withdraws its own record), `useChannelWorkspaces.svelte.test.ts` (the walk hands each entered salon its version).

**What it does not cover.** The per-community listing (`workspaces/user/me`, `boot-reads`) still runs. The resume's other costs - the key-package round's `register-device` on every socket open and the `mls.bin` reload - are [resume-cost-after-key-group-versions](../backlog.d/mls-state-ownership-native-checkpoint-and-resume.md#p2---a-resume-still-re-registers-the-device-and-reloads-mlsbin-whatever-changed-2026-11-22).

Tests: `key-group-versions.spec.ts` (social-service: equal answers in any order give one version, every decided field moves it, per-item refusals, one line for a community with no key group, the bound), `ChannelService.bootReads.test.ts` (one request for nine communities sent when the load starts, a released handle asks nothing, a 404 leaves every version unknown and says so once per load), `distributionGroup.test.ts` (skipped on an unchanged version, run on a moved version, a tree behind, a group not held or evicted, a pass that did not converge, a pass only shared, a concurrent withdrawal, a join that did not converge, an older server, a sign-out, a load straddling a sign-out and a sign-in), `rosterReconcile.test.ts` (`converged` only on an agreeing pass with the revocation question answered and the admission recorded; the lane withdraws for a community and not for a salon), `useChannelWorkspaces.svelte.test.ts` (the server version reaches the pass, the pass waits for it, a live removal or a sign-out during the wait passes nothing). Read on the Mi 9T on 1.8.0-alpha.2, 27 communities and 3 private salons: about 10 requests per resume, none for a salon ([device-verification](../device-verification.md)).

## Two stacks, one verdict (1.8.3)

On a Tauri phone two HTTP stacks reach the same server: the WebView's own (Chromium or WebKit with their resolver, first-party READS, `shouldUseNativeFetch`) and the HTTP plugin's reqwest with the system resolver (writes with a JSON body). They can disagree. Read in the owner's Android log (1.8.0): the plugin's resolver failed for a few seconds while the WebView's kept answering, and the store went unreachable and reachable four times in four seconds - each send failed, the probe (a read, so the WebView's stack) answered, `server reachable again` flushed the outbox into the same failure.

**The mechanism now.** The stack is recorded where the routing is known, never inferred afterwards: `conformNativeFetch` / `conformPluginFetch` (`transportFailure.ts`) tag every answer (`stackOfAnswer`, a `WeakMap` keyed by the `Response`) and every `TransportFailureError` they raise (`networkStack`, never `stack`, which is the trace). `trackRequestOutcome` hands the answer's stack to `answered(measured, stack)`; `notifyServerUnreachable(evidence, stack)` remembers the stack that EARNED the verdict (`unreachableStack`), and `notifyServerReachable(stack)` lifts it only for an answer from that stack or from one that names none (the web build, one stack: the old behaviour). An answer from the other stack is counted, not logged one by one, and the line that closes the spell says how many did not lift it: `server reachable again (2 answer(s) from the webview stack did not lift it)`. The probe is asked THROUGH the stack that earned the verdict (`probeReachability(stack)`, `pluginFetch()` from `fetchRouting.ts`), so the plugin's own answer is what ends a plugin verdict - and the reconnect listeners (the outbox flush) fire then, once. **An answer from the other stack also RE-ARMS the probe run** (review of #4171): the run is bounded (four GETs) and the requests that would otherwise lift a plugin verdict - the outbox's writes - wait on that very verdict, so a plugin outage longer than one run left the app offline while every read answered, until an `online` event. Single-flight, so it adds nothing while a run is in flight; a spent run is said at warn once per spell, at debug after. Two lifts still name no stack - `mlsDeliveryApi`'s pending pull and history batch call `notifyServerReachable()` from a raw `fetch` - and lift any verdict as before.

**What it deliberately does not do.** `isOffline` is still ONE flag: a feed read the WebView could serve stays refused while a plugin verdict stands, exactly as it was refused before. Splitting the flag per consumer (the outbox depends on the plugin's stack, a feed read on the WebView's) is the larger model the 2026-11-25 entry weighed; this change takes the part that ends the flap (a verdict is lifted only by the stack that earned it) without touching every `isOffline` reader. A failure that carries no stack (an XHR upload, `trackedFetch` over a non-routed `fetch`) behaves as before.

Tests: `connectivity.test.ts` ("two HTTP stacks, one verdict": a WebView answer never lifts a plugin verdict and no flush follows, ONE `server unreachable` line, the plugin's answer lifts it once, the probe runs through the plugin, a stack-less answer lifts as always), `transportFailure.test.ts` (the tags). Closed 2026-12-11 by these tests (mutation-proved): reading entry.

## The pause follows the screen, not the visibility API (1.8.4-alpha.1, 2026-11-29)

**What the reading wrote** (Mi 9T, a warm notification tap after a spell off screen):
`[WS] 4 pings without server response - closing zombie connection` twice, 10 s and 17 s after the
return, and `[CONNECTIVITY] server unreachable (transport failure: string, plugin stack)` once, 6 s
into a spell off screen.

**Which of the two causes it was, from the log ring.** Three spells of 17-36 s each began with
`[FOREGROUND] app in the background` (the activity's `onPause`, the `canari:foreground` edge) and
carried NO page-hidden edge: no `[CHAT_VIEW] page hidden`, no `[LIFECYCLE] App in background -
connection paused`. The fourth spell's `hidden` came 36 s after its `onPause`. So the socket pause,
keyed on `visibilitychange` in `ChatBackgroundService`, never ran: the socket stayed open and kept
pinging while the OS starved the app's link, and it was really dead - the pings sent AFTER the return
(one in the first spell, two in the second, at the 8 s heartbeat) went unanswered too, so the watchdog's count was honest. The presence poll
(`createPausableInterval`, also keyed on `visibilitychange`) kept polling off screen, and its starved
request was the `server unreachable`. Not a counter defect, not a resume probing too early: the
upstream cause is that two pause paths read the one signal that does not move on that Android path.

**Reproduced and not reproduced.** On the bench Mi 9T (1.8.4-alpha.1) HOME, the power button, Back at
a root tab and a cold start from a deep link all hid the page at once, and the pause ran
(`[WS] Paused`, then a clean `[LIFECYCLE] App in foreground ... resume prepared in ~400 ms`, no zombie,
no unreachable line). The notification shade, the app switcher and a uiautomator dump did not pause the
activity at all. The reading's own gesture was not identified. Dispatching the activity's own edge
(`canari:foreground`, `foreground:false`) on the installed build with the page `visible` reproduces the
state exactly: `[FOREGROUND] app in the background`, no pause, presence polled every 10 s.

**The fix** - the plan `campaign-measured-defects.md` wrote in 2026-09 ("what must move together"), moved
together: `ChatBackgroundService`'s pause/resume handler and `createPausableInterval` both subscribe to
`onAppScreenChange` (`utils/appForeground.ts`: either signal's edge, reported once per change; on web
and desktop exactly `visibilitychange`), and the FCM cache's on-screen take (on the native `canari:fcm-cache` event since 1.9.0) checks `isAppOnScreen()`. So an
`onPause` with a `visible` page now pauses the socket, flushes the checkpoint and releases the native
guard, stops the foreground heartbeat and the presence poll, and its return runs the resume sequence
(the `mls.bin` reload first). Guards: `backgroundPausableInterval.test.ts`, `screenLifecycle.test.ts`, `screenPauseWiring.test.ts`, and the Android return order in `appForeground.test.ts`. The channel-listing retry on return and the 6-hourly GC read the same screen fact.

**Accepted cost.** An Android permission dialog pauses the activity (as `CallService` already notes), so
it now pauses the socket and the return reconnects through the resume sequence - the same path as a
HOME press, about 0.4-0.7 s on the Mi 9T. **And Android 9's split screen:** there the activity that does
not hold the focus is PAUSED while still drawn (Android 10 made every visible activity resumed), so on
an Android 9 phone in split screen the half without the focus pauses its socket and is reached by push
only, until it is touched.

**A return interrupted by a leave stops, and nothing of it runs after the leave (review of #4249).** The
return's preparation takes ~0.5 s, and a dialog makes "back, then away again inside that" routine. Run as
a free-standing async block, the return would have finished after the leave: `resumeConnectionImpl`
lifts the pause unconditionally, so the socket reopened off screen, and the reload
(`recharger_mls_au_resume`) marked the native foreground active after the leave's
`pause_mls_foreground`. The sequence now lives in ONE place, `components/layout/screenLifecycle.ts`:
every edge takes a number; a return checks after each awaited step that its number is still the latest
and the app still on screen, so the step in flight finishes and nothing after it starts -
`resumeConnection` is never reached; and every edge's work joins one chain, so the leave runs after the
interrupted return has stopped. The socket's pause is not chained: it is synchronous at the leave edge,
and a second leave while still paused (L -> R superseded -> L) says
`App in background again - the connection is still paused` instead of pausing twice.

The release is NOT "the last word on the guard" in general, and nothing here claims it: any foreground
`write_account_mls_state` calls `mark_foreground_active` and re-arms the 30 s grace, off screen too. That
is why what the warm engine may still WRITE after the leave is closed at its source (the hand-off below)
rather than trusted to the release.

The chain has no clock, so a step that never settles blocks every later edge: an edge queued behind
unfinished work says which, `[LIFECYCLE] the leave (edge 5) queued behind the return (edge 4) at its
reload step.` A thrown step (or a throwing `resumeConnection`) cannot poison the chain - the tail
catches and says `[LIFECYCLE] edge work failed`. **A return stopped on a FAILED step** leaves the app on
screen with its socket paused; it is owed, and runs again at the next touch (`pointerdown`) or when the
network comes back (`online`) - said as `[RESUME] Running the return again (a touch)` - or at the next
return. `screenLifecycle.test.ts` drives each: off -> on -> off with a step held, L -> R while the leave
still runs (the return's first step starts after it), L -> R -> L with R superseded before its turn
(`Not started`), a throwing `resumeConnection`, and the retry.

**The MLS hand-off during a pause - what is actually safe, and the fix (review of #4249).** Releasing the
guard hands the MLS state to the background engines: on Android `MainActivity.onPause` also hands the
outbox to `OutboxRetryWorker`, which drains it natively from the checkpoint's export (call it S0). The
first draft of this section claimed three facts made that safe; two of them do not:

- the checkpoint-before-release order protects the export, but a warm write AFTER the background engine
  loaded is blind (`write_account_mls_state` writes whatever it holds), so it protects in one order only;
- `background_write_mls_bin_if_unchanged` guards the FILE - it refuses a background write over bytes it
  did not load - but by then both sides may already have SENT;
- the resume's `live-ahead` answer is the loss being found, not a protection: it means the warm engine
  advanced past the file.

**The failure it left open:** a permission dialog fires `onPause` with the page `visible`; the leave
checkpoints and releases, the worker starts draining from S0, and `MainChatPage`'s leave-edge DM read
mark - an encrypted send through the warm outbox - encrypts after the export. Both send generation n;
the peer refuses one as `SecretReuseError`. The first-login `POST_NOTIFICATIONS` dialog
(`PushNotificationService`) drives that same full leave, checkpoint, release and reload in the middle of
the first catch-up.

**The fix is page-side (option b of the review), and it gates the MLS service, not only the outbox.**
The leave runs, in order:

1. the leaving deliveries (`registerLeavingFlush` in `utils/backgroundFlush.ts`; the read mark is one,
   no longer its own screen listener), so they are IN the export;
2. on mobile, `getOutbox().handOff()`: the warm outbox starts no lane, a running lane stops before its
   next attempt (`[OUTBOX] Flush held ...`, once per hand-off), and once the attempts in flight have
   ended it takes **the MLS service's hold**, `BaseMlsService.holdForHandOff`. The outbox is only one
   path that advances the ratchet - a group action's send, the history answer of #4168, the graine
   seed and repair sends, a frame relayed from another tab, a commit, an external join, and the
   DECRYPTS of a catch-up still in flight at the edge all do too. The hold reuses the two serialisations
   the client already has and adds none: it takes the **MLS mutex** (a frame being decrypted, a commit
   or a join settles first; every later acquirer, the drain's frames included, is parked), then closes
   the **catch-up gate** the way a catch-up does (`beginCatchUpAfterSends`: every send past it finishes
   its encrypt, every later one waits at it, whoever raises it). An open catch-up session is waited for
   before the mutex is taken, never while holding it, and a sequential session waits for the take-back
   before it opens - the hold is published in the same turn as the gate closes, BEFORE the wait for the
   sends past it, since a sequential session decides on the hold and does not wait at the gate. A client
   destroyed while the hold was being acquired is left holding nothing. Nothing is refused - parked work runs after the reload, against the state it
   reloaded;
3. the checkpoint;
4. the release - and only then, inside the leave and only if it is still the NEWEST edge, does the
   **foreground heartbeat** stop. It used to stop at the leave edge, so while step 1 or 2 awaited a
   POST (30 s or more) the guard lapsed on its own 30 s clock and the native drain could send from a
   state the warm lane was still advancing. Keying the stop on the first leave's chain tail was wrong
   too: in a quick L1 -> R2 -> L3, L1's end stopped it while L3 still flushed and checkpointed. Now the
   ordered release of the newest leave is the only hand-over, and the heartbeat starts again at the
   return edge.

The four steps are `runLeave` (`screenLifecycle.ts`), and **the release is owed once the hand-off is
held, and only then**. After the hold, the release and the heartbeat stop sit in a `finally`: a failed
checkpoint is said and still releases, since nothing in the page advances the ratchet any more.
In process the hold cannot reject (2026-12-07): `holdForHandOff` awaits a gate only a session's end
resolves, an acquirer that only resolves and a pushed resolver, so a half-taken hold does not exist.
The leaving delivery and the outbox's lane wait are best effort and no longer gate the hold (shape,
not a fix: neither can reject today). **What is left is a hold that rejects across the MLS port**
(`mlsHostInPage`, the SharedWorker host): `runLeave` then releases nothing and keeps the heartbeat,
said at ERROR, and the guard lapses after 30 s with the host possibly still advancing - tracked in
a backlog entry, since closed by the port host failing closed (review of #4254). A
native guard command that fails is said too (`invokeNative`), never dropped. **A commit in flight is not a way in**: it lends the MLS mutex while its request
is on the network (`lendMlsLockWhile`), but only a frame of another group may borrow that loan; the
hold is an exclusive acquirer, so the commit merges, on the manager it staged on, before the hand-off
resolves - and the reload that replaces the manager runs only after it.

The return's reload ends the hold (`reloadStateFromDisk` -> `releaseHandOff`) once it has answered;
the outbox's `takeBack()` comes after the reconcile of what the background sent (the `outbox` step) and
drains at once whatever was held. So `live-ahead` on a return after a hand-off is impossible by
construction, and is logged as an ACCUSATION (`an UNGATED path advanced the ratchet after its
export`) rather than a skip. A destroyed client ends the hold too. Not on web or desktop: no background
engine exists there, and a hidden tab keeps sending. **On iOS the whole leave runs under one
`holdWhileLeaving`, begun at the edge** rather than when the chain reaches the leave.

**A reload that fails is classified at its throw, never swallowed.** It used to log and resolve, so the
return carried on - and `takeBack` followed - over a warm state the background may have overtaken.
Now `reloadStateFromDisk` rejects with `MlsReloadFailedError` when the failure may pass (a lock, a
read, the bridge): the `reload` step fails, the hold stays, the socket stays paused, and the return is
owed (touch, network back) - and while it is owed the connection ring is grey and announced as
reconnecting (`resumeOwed`, `deriveConnectionState`), so the member sees why nothing moves. **A session that ends owes no return**: a sign-out or a lost MLS
session (`handleSignedOut`, `handleMlsSessionLost`, and the component's teardown) clears it
(`screenLifecycle.sessionEnded`, `resumeOwed`), or the next login said "reconnecting" over a working
connection and a touch re-ran the old session's return. `sessionEnded` also bumps the sequence's
session, so a return still in the chain whose step fails afterwards logs and owes nothing, and a
return QUEUED before the session ended never starts (it carries the session it was queued in). A failure no retry changes - no native session, no device key once the
native cache has been asked (`recuperer_cle_session_mls`), or a saved state the key does not open
(`MLS_RELOAD_UNREADABLE`, a code `state.rs` puts on the key-decode and decrypt failures of the reload)
- is reported to `reportMlsSessionLost` and rejects with `MlsSessionVacantError`: the return stops and
the session reopens at the PIN gate. `reloadStateFromDisk` has one caller, the `reload` step, which runs
it on mobile only: desktop Tauri has no background engine, takes no hand-off, and a key-cache miss there
must not open the PIN gate. A re-seal under a new key (a PIN change, the hardware-held key) moves the
key the reload opens the file with (`TauriMlsService.resumeReload.test.ts`).

Guards: `BaseMlsService.handOff.test.ts` (an operation raised after the hand-off waits for the
take-back; one in flight settles before it; a commit under a loan merges before it), `screenLifecycle.test.ts`
(`runLeave`'s order and its release on a rejected step; an ended session owes no return), `TauriMlsService.resumeReload.test.ts` (the typed
failures, the accusation, the release), `storage.rs`
(`a_resume_reload_that_cannot_open_the_file_says_so_with_its_code`), `outbox.test.ts` (`outbox
hand-off to the background engines`), and `screenPauseWiring.test.ts` (the leave order, the heartbeat
stopped only after the release, the reload step's failure path).

**The hand-off gate has ONE door in the Tauri port (2026-12-16).** Every native command of
`TauriMlsService` goes through `native()`, typed by `nativeMlsCommands.ts`: a command with no class does
not compile, and `nativeMlsCommands.test.ts` fails on a raw `invoke`, on a `#[tauri::command]` of
`commands/mls.rs` that is neither classified nor declared unused, on a name Rust does not register, and on
an advancing command that forgot the native counter. The class is what the door does while the state is
handed off:

| Class | Commands | At the door, with the hand-off held |
| --- | --- | --- |
| `read` | epochs, membership, exports, the queues the manager hands out, `obtenir_epoch`... | nothing |
| `lifecycle` | `initialiser_mls`, `recharger_mls_au_resume` (THE reload), the keystore refresh, the push context | nothing: the reload cannot wait for the hand-off it ends |
| `serialized` | send, decrypt, commits, joins, Welcomes, `skip_send_generations`, the key-package mint and forget, `oublier_groupe`, `creer_groupe`, `definir_politique_admission` | ACCUSED by name (`UNGATED <op>`), counted, summed at the take-back |
| `export` | `sauvegarder_mls_et_persister` | accused once the leave closed the export (below) |

**Why not park everything at the door, as the entry proposed.** Parking is only safe for a caller that holds
nothing the leave's export or the reload waits for, and most advancing ops do: a decrypt calls the door with
a row owed (`RowsOwedLedger.owe`, nothing awaited between), and the export's `hold()` waits for that mark; a
mint runs inside a checkpoint turn and both row holds; a re-seal holds the EXCLUSIVE turn, so the export's
shared turn would queue behind it; a forget is TRACKED, and `persistState` awaits every tracked mutation.
A wait at the door there is "the export waits for the reload that waits for the export". So the gate sits
where nothing is held, and the door only accuses what slipped past it:

- the mint and the forget (`checkpointWithChange`) and the re-seal (`changeDeviceKey`) park at their TOP, before
  any turn or hold; `forgetGroup` updates its caches at once and defers (untracked) its native half;
- the others are ordered by the MLS mutex and the catch-up gate, which the hold takes: whatever was in flight
  settles before the hold resolves, whatever comes later parks at the mutex or the gate.

**The export is CLOSED by the leave, never inferred (review round 2).** An earlier cut took "the first
checkpoint that starts under the hold" for the export. That fails when the leave exports nothing (a clean
persister writes nothing: `startFlight` returns on `!dirtyEncrypted`) or when the export fails: a later page
checkpoint (a late HTTP answer reaching `dropGroupState`, a drain closing) was then taken for the export and
wrote the OLD live state over what an engine wrote (since 2026-12-29 `write_mls_state_blob` is a compare-and-swap, [the token](../protocols/mls-state-write-token.md), but the closed export stays: a refused write is still a checkpoint that did not land). So the
leave runs checkpoint, then `closeHandOffExport()` (always, whether the checkpoint wrote, had nothing to
write or failed), then the release. After the close, until the reload answered, `persistCheckpoint` writes
NOTHING and throws the typed `MlsCheckpointNotWrittenError('handed-off')`; a bare state write is accused.
Tested through a really clean persister (`TauriMlsService.handOffGate.test.ts`), not by calling
`persistCheckpoint` directly.

**A refused checkpoint is a typed "not written", and it is owed.** It is not a success: the persister
(`mlsStatePersister.ts`) sees the throw, stays dirty and says nothing (a deferral is not a failure); the
service marks a checkpoint owed and writes it once the reload answered (`settleOwedCheckpoint`; the
`live-ahead` branch takes the owed flag because its own persist covers it). Every awaiter of a checkpoint
treats the typed throw as "did not land": the persister's flight (stays dirty, retried), `sessionStatePersisterEnd`
and `sessionWatchdogs` (a final flush that fails is logged, as any failed flush), the structural checkpoints
(`persistMlsStructuralCheckpoint` callers in `dropGroupState`, `admissionState`, `groupActions`, a join: they
already treat a thrown checkpoint as not durable and keep their group marked structural), and the key-package
mint (it does not publish what it could not persist). **A device identity rotation parks BEFORE it changes
anything** (`parkWhileHandedOff`, its `initialiser_mls` included): letting it reach the refusal after storing
the new device id would leave `mls.bin` on the old identity while the old device was deleted server-side.

**The forgets of a group are LISTED, then applied by the reload.** `forgetGroup` updates its caches at once and,
handed off, records the group in a list (neither parked nor tracked). The reload applies the list right
after the swap, BEFORE the cache sync and the release, then owes a structural checkpoint. Applied after the
release, the reload would have put the group back in the caches, a waiting `externalJoin` would have answered
"already held", and the deferred native forget would then have deleted the group with nothing marking the
persister dirty. WHAT IS DURABLE, AND WHEN, for "leave the group, then home, then kill": the server holds the
leave and the caches are right at once; the manager and `mls.bin` follow at the return. A kill before the
return restores the group from the engine's state, with no `minEpoch`, and the next cold start reconciles
it as it did before the gate. A reload that fails keeps the list for the next one.

**Round 3 (review of the second cut).**

- **A forget made while the return finishes is not listed.** `forgetGroup` lists only while the state is handed off AND the
  reload has not answered (`isHandedOffAwaitingReload`); once it answered, the forget goes straight to the manager.
  Listed then, it waited for the NEXT absence: the caches dropped the group, the manager kept it, a checkpoint wrote it
  back, a fork's `externalJoin` met `GROUP_ALREADY_HELD`, and the stale forget later deleted the healed group. The
  list also records the epoch at listing, and the reload SKIPS a forget whose tree was replaced since (an epoch-0
  re-bootstrap Welcome) or is gone.
- **A structural change marks the persister dirty BY CONSTRUCTION.** The leave's flush writes nothing for a clean
  persister, and `createGroup` (a distribution group whose base is already public, a conversation before its first
  commit), an external join's build and a staged commit never marked it. `nativeMlsCommands.ts` lists the structural
  commands (`NATIVE_MLS_STRUCTURAL_COMMANDS`) and the gated ones that are not; `native` marks the persister dirty and
  structural when a structural one settles, and `nativeMlsCommands.test.ts` fails on a gated command in neither list.
  A deferral is not reported as a failure where it is met (the persister, the bulk ingest, `dropGroupState`, the
  leave, `externalJoin`, the distribution group): it is logged at INFO as owed.
- **Can `reloaded` install a file older than an unsaved structural change? No, from two facts.** (1) A change the
  epoch guard can see (a group created, an epoch moved) is refused by `reload_is_monotonic`: a live group absent from
  the candidate is a regression (`a_reload_never_installs_a_file_without_a_group_the_live_manager_created`), and the
  ratchet guard covers a send or a receive. (2) What neither sees (a policy, a staged commit) was in the file because
  the export wrote it: the door marked the persister, and after the close nothing structural runs (parked, or
  accused as UNGATED). A kill during the absence still loses a change made after the last write, which is the
  price of a state handed to the engines.
- **The close is strict.** `closeHandOffExport` waits for every checkpoint already past its hand-off check, resets
  `answered` (an earlier return whose cache sync threw must not let a new absence's checkpoints through), and says
  nothing on a platform with no hand-off. The owed checkpoint is cleared only once ITS write succeeded (a stamp: a debt
  incurred meanwhile stays). The identity rotation and a re-seal that must finish are COUNTED past the gate (the
  latter skips only the wait), so a hold waits for them.

**Round 4 (last review).** `createGroup` and `setAdmissionPolicy` are no longer a door class that parks
(that class is gone): they pass the counted gate at their top, so a creation already in flight when the user leaves
(`groupCreation.ts` holds no mutex) is waited for by the hold and ends up in the export. A park at the DOOR while
counted would deadlock (the hold waits for the counter, the door waits for the hold). `ensureDistributionGroup`
calls `createGroup` under the MLS mutex, and the hold takes the mutex BEFORE it installs the hand-off, so a
creation inside the mutex ends before a hold begins and a later one waits at the mutex: no deadlock. The init's
first write of `mls.bin` goes through `persistCheckpoint` too. A structural change calls the persister's
`noteStructuralChange` (dirty and urgent, no receive generation counted). The deferred forgets read which groups the
manager holds from `lister_groupes`, never from an error: a failed read is "unknown" and the forget stays listed.

**The writers past the gate are counted.** A mint or forget that passed the top gate a turn before the hold
must not run under the export: `withinHandOffGate` waits for `handOff` and increments the writers counter in
ONE turn (nothing awaited between the last read and the increment), and the hold waits for the counter to
drain before it resolves. No deadlock is added: a writer past the gate awaits only the shared and exclusive
turns, the row holds, `awaitRustMutations` and native calls, none of which waits on the hold, and none nests
another gated writer (the rotation parks without counting for that reason).

**A PIN change is parked before the key moves.** `pointUnattendedUnlockAt` (the keystore step of a PIN change) waits
at `parkWhileHandedOff`: a background engine opens the state with the KEYSTORE's key and `SendProspect::of_state_load`
answers `Never` on a state sealed under another key, which gives a queued send up. A leave strictly between the
keystore step and the re-seal is the residual window: the re-seal is then let through the hold on purpose (it
must finish to fix the mismatch), accused by name, and named in the log (`keystoreMovedAwaitingReseal`).

**The typed refusal across the MLS worker port.** An error CLASS does not cross a port, so `fetchCommitsSince`'s
`NotAGroupMemberError` (a 403 for this caller: an ANSWER) carries `portCode = 'not-a-group-member'`, which the
worker's runner turns into the outcome's `refusal` (`typedRefusalOf`); the page's `MlsHostCallError` keeps it,
and `isNotAGroupMember` (`notAGroupMember.ts`) matches the class OR that code - never the name or the message
(an error merely NAMED so stays `failed`). The epoch-gap arm of `setupMessageHandler.ts` uses it, so a client
behind the worker still asks the removal record instead of falling back silently to the gap ladder.

Option (a) - pause only the socket at `onPause`, and hand the outbox back and release the guard at
`onStop` - was not taken: the page would need a second native fact (paused vs stopped) next to the
screen edge, and the spells this reading found may themselves be paused-not-stopped ones in which the
OS starved the link, where (a) would leave a queued message with neither drainer. The cost of (b) is
that a message typed just before a dialog leaves through the worker rather than the page.

**The other leave-edge and screen-keyed sites moved too:** the admin status poll (which no longer
starts when mounted off screen), the publish queue's
screen hold and wake, and the leave-edge flushes of `seenPosts`, `nameMirror`, `nicknameMirror` and the
form `autosave` (whose `attach` no longer takes a window it could only half honour) subscribe to
`onAppScreenChange` instead of `visibilitychange`. The return-only
refreshes (`+layout.svelte`, `hooks.client.ts`, `retention.ts`, `userAvatarCache.ts`) still read
`visibilitychange`: on Android they run ~85 ms later than the screen edge, which costs nothing.

**A lost foreground edge.** `MainActivity.pushForeground` already says a failed `evaluateJavascript` at
warn (`pushForeground(...) failed`), and a page created later is handed the flag when the WebView
exists. A `foreground:true` that never reaches the page would leave it believing it is off screen - the
socket paused, the intervals stopped - until the next edge; no page-side guess replaces it, since on
Android the `true` edge measured ~85 ms BEFORE the page's `visible` one, so the page cannot tell a lost
edge from a late one.

**A request that STRADDLES the edge** (left before it, starved after it) is told apart since 1.8.4: [below](#a-request-the-suspension-cut-is-not-a-server-failure).
The reading owed is [its backlog entry](../decisions/2026-12-12/readings-the-owner-counts-as-done.md).

## A request the suspension cut is not a server failure

**The 1.6.8 logs.** About 5 s after `App in background - connection paused`, requests still in flight
fail in transport, and each was reported as the server's fault in one log: `[CONNECTIVITY] server
unreachable` (33), `[PENDING] ... UNDRAINED` (28), `[SYNC] user group list got no answer` (40),
`[ROSTER] batch ... Failed to fetch` (12), `[KP] Publication failed` (6). Nothing had failed: the OS had
stopped the app. Of the two shapes the entry weighed, the second is built (`utils/suspensionEpoch.ts`),
because it needs no per-site abort wiring.

**What a request notes, and when its failure is the suspension's.** At its start a request takes a
`SuspensionStamp`: the epoch (foreground -> background edges so far) and whether the app was then off
screen. It is EXPOSED when an edge passed since (it straddled one) or when it started off screen (a push
wake, a background task). The failure of an exposed request - a `TransportFailureError` or a
`RequestDeadlineError`, nothing else - is the suspension's **while no successful answer has arrived since
the last screen edge**: durable state, no clock. The first answer after the return proves the link and
ends the window; the next edge opens a new one. The listener is installed at the first read and takes the
screen state as it stands, so the first request of a page born off screen is classified too.

**The ERROR ITSELF is marked** (a `WeakSet`, `isSuspendedFailure`), not wrapped: `UploadNetworkError`,
`DeliveryUnreachableError` and every other subclass keep their class, and every retry, hold and queue
that asks `isTransportFailure` behaves as before. A wrapper that carries a cut error as its `cause` is
seen as suspended (the `[DELIVERY]` send warn becomes an info). A suspended failure settles its request
with NO verdict in the connectivity store (`tracked.suspended()`: no stall, no answer noted).

**Where it is classified.** At the two throw points: `trackRequestOutcome` (every `trackedFetch`, the
delivery POST, the upload transport) and `guardFetchAcrossSuspension`, wrapped ONCE around the delivery
API's own `fetch` in its constructor - the raw routes that never pass `trackedFetch` (user group list,
roster batch, history batch, pending pull, key packages) - which also notes an API answer as the proof
that ends the window.

**The sites read the mark** (`isSuspendedFailure`, never a message): the connectivity store; the history
batch and the pending pull (no `notifyServerUnreachable`; `[PENDING] ... cut by the app's suspension ...
stays queued until the return`, info); `[SYNC] the user group list was cut by the app's suspension`;
`[ROSTER] batch ... cut by the app's suspension` (info); `[KP] Publication cut by the app's suspension` (the key package round's own typed deadline, `DeliveryDeadlineError`, keeps its class and is marked where it is thrown, `markDeadlineIfSuspended`); `[CATCHUP] getUserGroups was cut ...` and `[CATCHUP] batch history was cut ...` (info; the catch-up no longer reads a cut as a link known down);
`[DELIVERY] send ... cut by the app's suspension` (info, kept for a retry). The consequence each line
names is unchanged.

**The limits, stated.** (1) An exposed request that fails after the return but before any answer is
still read as the suspension's; a real outage is told by the first request that starts after the return
(not exposed, so it keeps its verdict) and the first answer ends the window. (2) A body read cut
mid-stream (`BodyInterruptedError`) is not classified. (3) How many of the 33 logged lines were requests
started off screen could not be measured from the pulled log (no start stamp in it); they are covered
anyway, since the exposure is cheap and the window ends at the first answer.

**The suspension says itself once.** The first cut of a suspension is one `[SUSPENSION]` info line; the
others are counted - including a cut that lands after the return - and the count is said ONCE at the
first answer after the return, or at the next departure if none comes. A suspension that cut at most one
request adds nothing.

Tests: `suspensionEpoch.test.ts` (marked on the original and the subclass kept; the `cause` chain; no
verdict however many are cut; no edge keeps the verdict; a request started on screen after the edge keeps
it; a straggler is covered before the first answer and not after; started off screen; the first request
of a page born off screen; deadlines marked and uncounted; the one line, the late cut, the sum),
`mlsDeliveryApi.suspension.test.ts` (the user group list, the sweep line, the roster batch and the
pending pull driven with a fetch that rejects across a background edge). Closed 2026-12-11, mutation-proved:
these suspension test files.

## The durable owed writes (owner, 2026-11-30)

Owner's rule: *everything that can be done offline must be doable offline; whatever needs the internet is put on hold.* A write whose input would be LOST by a kill is owed to the device, not to the page.

**One base, `utils/chat/owedWrites.ts`.** Generic and per account (`ACCOUNT_KEY.owedWrites`, localStorage like the salon unsent ledger, swept by the account deletion; a sign-out keeps it for that account's next session and never sends under another). One entry per `kind:target`, latest wins, each with a `clientId` minted when the write is first owed and a JSON payload; no timestamp, no timer. It is written BEFORE the first attempt and flushed at session start, at every `connectivity.onReconnect` and when the page returns to the foreground (`OwedWritesService.svelte`, mounted once in the root layout, so a report made on the feed goes whatever the page). Handlers per kind live in `owedWriteHandlers.ts`; a handler's answer is decided by TYPE: resolved = delivered; a TERMINAL refusal (`isTerminalRefusal`: an `ApiRefusalError` answered below 500 other than 401, 408 and 429, or a `SalonNotLoadableError`) = DROP at error level; EVERYTHING ELSE (not ready, transport failure, 5xx, maintenance, 408, 429, an expired session, a split identity, a local error) = KEEP for the next trigger, at warn. A write is never lost to an error that is not a verdict. A live listener is keyed by client id, so a replaced write's outcome never reaches the write that replaced it; a replacement that arrives while the older one is in flight is flushed as soon as that delivery settles; nothing is flushed while the device is offline (the reconnect is the trigger); a deleted salon message forgets its owed edit and reactions. **A later SET write (a like, a vote, a follow, a preference) joins by registering a kind and a handler there - never a second queue.** Entries are independent (one waiting for its salon never holds another) and an entry already in flight is skipped, so a flapping link cannot send one twice from a page; another tab sending the same entry sends the same client id.

**Salon edit and reaction** go through it (`deliverSalonWrite`'s `durable` argument): the optimistic state and its rollback rules are unchanged, but an app kill no longer loses them - the next session sends them under the SAME row id once the salon is sealable (`whenSalonSendable`, and only under the session of the account that owes them). **Pin and vote stay memory-only** (a replayed pin or vote may overwrite what the community decided since) and now SAY so: a toast "held, lost if you close the app".

**Salon attachment.** The file is written to the DM outbox's blob store (`salonAttachmentBlob.ts`, same `CanariDBOutbox_<user>` database, id = the message id, AES-GCM under a random key) and an entry naming it joins the salon unsent ledger (`UnsentSalonText.attachment`) BEFORE the first byte leaves. The FILE entries live under their OWN key (`ACCOUNT_KEY.salonUnsentFiles`), which a build older than this one never reads: under the text key a rollback or a stale web tab would take the entry (empty text) and post an EMPTY message. The write window is held open on the store's shared in-flight set until the entry is recorded, so the sweep sees it by state and not only by the 10-minute grace. On resume only a file proven missing or corrupt (`OutboxBlobMissingError`, `OutboxBlobCorruptError`) is dropped; any other read failure keeps the entry. The blob sweep treats every id the ledger names as owned. The next session draws the row again (`mediaPlaceholder`, shared with the tap) and uploads the kept file under the same message id (`resumeUnsentSalonSends`'s attachment branch); a message that did land is answered with its stored row (migration 090), at the price of one repeated upload. The entry and the file go when the server answers, the member cancels or discards, or the file is found gone (told). A device that cannot keep the file (quota) says so and goes on in memory. The ledger holds the blob key next to the plaintext of unsent texts: it is the one guarded thing. A resumed attachment takes its place in the salon lane when its upload ends, as a fresh one does, so its order against texts resumed beside it is the upload's end.

**Moderation report** (post, comment): a report with no answer is owed under `post:<id>` or `comment:<id>` and the reporter is told "saved, sent as soon as the network is back". The server already deduplicates per reporter and content (`ALREADY_REPORTED`, no client id needed, no migration), and the handler reads that and `CONTENT_NOT_FOUND` as settled; a report re-owed with a CHANGED reason that meets `ALREADY_REPORTED` keeps the first one (logged at info). An owed report has NO live listener: the reporter was told "saved" and nothing more is said when it goes.

**Agenda.** Deleting an event is a verdict write (permissions, co-organisers) and is not queued; its failure is now logged and toasted instead of replaced by a generic load-error banner, worded from the status (a 403 is a refusal, never "try again with a connection").

Tests: `owedWrites.test.ts` (including the kill-then-reload), `owedWriteHandlers.test.ts`, `salonOwed.test.ts` (durable path), `salonAttachmentSend.durable.test.ts`, `salonAttachmentBlob.test.ts`, `messaging.attachmentResume.test.ts`, `reportComment.owed.test.ts`. **Owed on the Mi 9T and the iPhone 12:** a salon reaction and edit in airplane mode then a kill then the relaunch; a salon file picked in airplane mode then a kill then the relaunch; a report in airplane mode.

## A community poll created offline is queued (2026-12-07)

Slow-link chantier. A poll made in a salon while the link is down used to be refused (the modal kept its draft and said "could not create"). It is now a salon send like a text, through the SAME machinery, not a new one.

- **Drawn at once.** `queueSalonPoll` (`messaging.ts`, reached by `useMessaging.sendPoll`) mints the poll's message id once, draws the poll card as a `pending` echo (`awaitingServerId`, the pending presentation of a queued text), and registers a `SalonSend` carrying the sealed `PollMsg` (`pollPayload`) and the label-free descriptor (`pollDescriptor`) the server tallies with. `deliverSalonSend` then gives it what a text has: the salon gate, its place in the salon lane (a poll no longer throws `SalonLaneHeldError` behind a held text, it waits its turn), the offline hold owed to the reconnect (`salonOwed.ts`), `unconfirmed`, Retry and Discard. A pending poll cannot be voted on or closed (its id is the client's, the server does not know it yet).
- **Idempotence is the message id.** Every attempt (the in-page retry, the reconnect, the restart) sends the same id beside the ciphertext and the same author clock inside it; the server answers a repeat with the row it holds (migration 090). Never a clock.
- **Kept across a kill.** The poll is owed to the durable base (`owedWrites.ts`) under kind `salon-poll` (`salonPollOwed.ts`), written BEFORE the first attempt, `clientId` = the message id, payload = channel, draft, `sentAt`. It is cleared wherever a send ends (`clearSalonSendRecord`: answered, deleted after it landed, discarded). The handler (`owedWriteHandlers.ts`) WAITS while this page life still holds the poll as a live send (`liveSalonSendIds`), so one page never sends it twice; in a page life that did not draw it (after a kill) it delivers it under the entry's id. The restarted page does NOT redraw a pending row (a salon is never persisted locally): the poll arrives as the server's own row once delivered. A terminal refusal there (a deadline that passed while offline, a 400 on the reconnect) drops the entry at error level, as for any owed write, AND shows a toast naming the salon (`salonName`, kept in the payload) and the question so the author can make it again (charter 2: the essential is never lost; no row of that page life carries the failure). **The draft (question and labels) sits in plaintext in `localStorage` while owed**, the same exposure as a salon-edit owed write. A storage refusal is held in memory by the ledger (`memoryOnly`, logged at error), so `queueSalonPoll` needs no catch of its own.
- **A refusal is typed.** The failed state is the text's: a status below 500 is `error` with Retry and Discard; a 5xx or no answer with the link up is `unconfirmed`; a 502/503/504 is held for the server. Classified at the throw, by status, never by message.

Tests: `useMessaging.salonPoll.svelte.test.ts` (pending and nothing posted offline, one client id across the reconnect and a lost POST, the refusal row and its Retry, discard clears the entry), `owedWriteHandlers.test.ts` (kill-then-deliver under the message id and clock, waits while live, dropped when the salon is gone, the refusal toast and its silence on a 500). Each was mutation-checked. **Owed on the Mi 9T and the iPhone 12:** a poll created in airplane mode (pending card), the reconnect (one poll, no duplicate), and a kill with a poll owed then the relaunch (it arrives once).

### Post reactions and poll votes are owed (2026-12-08)

The first SET writes of the feed joined the durable base (`utils/chat/owedWrites.ts`) as kinds `post-reaction` (target the post id) and `post-vote` (target `<post id>:<poll id>`), declared in `posts/postSetWritesOwed.ts` and bound in `owedWriteHandlers.ts` - no second queue. The entry carries the TARGET STATE (the reaction held, or `null` for none; the whole poll answer, empty = withdrawn), never a toggle, so latest wins and a replay after a lost answer is a no-op.

**ONE path per target, so nothing stale can win.** There is no live send beside the ledger: `tapPostReaction` / `tapPostVote` (used by `PostCard` and the CanaReels viewer) ALWAYS write the entry first, then attempt it through `flushOwedWrites(user, 'tap', key)`. The entry's `clientId` is its version: a delivery that succeeds settles the entry only if it is still current, and publishes the served tally to the cards only if it is still current, so a replay in flight never draws over a newer tap and a stale entry cannot replay over a newer write (it was replaced, not kept beside it). A tap with no answer returns `pending` (the card says it is kept: `post_reaction_owed`, `post_vote_owed`, and a card mounted after a kill shows the owed state through `applyOwedToPost`); a terminal refusal returns `dropped` (the card rolls back). A refused replay is TOLD by a toast (`post_reaction_not_applied`, `post_vote_not_applied`) and the served state is refetched and published: the server's answer wins. A second tap on a key whose older write is in flight WAITS for that delivery (`flushOwedWrites` with a key awaits the running one and its replacement) and reports its own outcome, never a guessed `pending`. The mute pre-ask of the old direct path lives in the handlers (`assertNotMuted`); a `MutedError` is a TERMINAL refusal (`isTerminalRefusal`), so a muted account's entry is dropped and told with `post_action_not_allowed`, never replayed. A card mounted with an owed entry always shows the reader's state, and says "kept" only while the device is offline (online, the flush is already sending it). Tests: `postSetWritesOwed.test.ts` (owe then live success sends nothing stale; a replay in flight loses to a newer tap). **Since built on the same base**: comment likes, follows, blocks, notification preferences and bell mark-read ([offline-comment-writes-and-saved-copies](../offline-comment-writes-and-saved-copies.md)); joining an association has no self-service gesture to queue. **Reading owed on the Mi 9T and the iPhone 12:** a like and a poll vote in airplane mode, a kill, the relaunch with the network back.

## No network work starts, or keeps its deadlines armed, after the app leaves the screen (2026-12-09)

Cause, from one Mi 9T log (app 1.9.2): work that STARTED while hidden, or that was in flight at the
leave edge, was read as a server problem. ONE state decides it, in `utils/appForeground.ts`
(`isAppOnScreen`, `onAppScreenChange`); `utils/suspensionEpoch.ts` classifies at the throw; nothing
here is a clock.

| Instance | Mechanism now |
| --- | --- |
| Refresh retry storm off screen (37 failures in ~40 s) | `refresh()` stays single-flight; a refresh the suspension cut opens the no-network spell (`_noNetworkSpellSuspended`), which holds every later caller until the app is back on screen, whatever `navigator.onLine` says. |
| `[ROSTER] batch ... could not be sent`, `[SYNC] Failed to fetch user groups` | The delivery API's own `fetch` rejected with an untyped `TypeError` that `markIfSuspended` ignores. `guardFetchAcrossSuspension` now types it (`typeBareFetchRejection`, shared with `conformNativeFetch`) before marking. |
| STRAY roster pass started hidden | `syncConnectionAfterWsOpen` does not start it off screen: the candidates are owed to the return (`armStrayAtForeground`, one-shot, superseded by a sync on screen, dropped at sign-out). |
| History / catch-up sweep of ~170 unselected conversations, `[HISTORY] no answer` | `replayOwedArchives` does not start off screen and re-owes the rest if the app leaves mid-way (`oweArchiveReplaysAtForeground`); durable owed set `owedArchives` is the same one the reconnect drains. A history page cut by the suspension is an info line. |
| Five GETs "no response after 20000 ms", "slow, not unreachable" | While the app is still off screen an exposed request is the suspension's even if ANOTHER request was answered since the edge (an answer proves the link, not that this socket was not parked). `apiFetch` does not retry such a GET into the same freeze: it is replayed once at the return. |
| 4 MB media download cut at a network handover | `readMediaBody` and the media request type the cut at the throw (a bare stream/fetch `TypeError` becomes a `TransportFailureError`) and `markMediaCutIfSuspended` marks ONLY a typed transport cut or deadline expiry (`BodyInterruptedError`, `StalledRequestError`, `TransportFailureError`, `RequestDeadlineError`); an integrity or decode error thrown off screen keeps its warning. `logMediaFailure` says a marked cut at info. |
| A GET parked for the foreground when the user signs out | `releaseParkedApiRequests()` (session teardown, beside `disarmStrayOwed`) rejects every parked GET with `SignOutInProgressError` and drops its listener, so no replay reaches the next sign-in. |

**Audited 2026-12-13: the two sweeps left over.** Search indexing (`search/localMessageIndex.ts`) reads the device's own store only, on demand while the search is open, with no timer and no request: it has no network work to gate. The reel preload (`reels/reelPreload.ts`) is the media prefetch; it now starts nothing while `isAppOnScreen()` is false (state `skipped`, the player fetches for itself when the reel is current), pinned by `reelPreload.test.ts`.

**The off-screen rule ends with the screen.** Back on screen, the first ANSWER ends the window (`answeredSinceEdge && onScreen`), so a request that still fails after another was answered keeps its verdict: a dead server stays visible (`suspensionEpoch.test.ts`, "a dead server stays visible once the app is back on screen"). Off screen the server cannot be observed dead anyway, and the 2026-12-09 log shows an answer to another request while five GETs stayed parked.

**Why the stray pass at the foreground edge cannot interleave with the inbound drain.** `armStrayAtForeground` runs `removeStrayLeaves` outside the sync pass, on the edge the drain resumes on. Its only writes are the commits `removeDepartedMembers` / `removeMemberDevice`, which go through `runCommitTransaction` -> `runCommitUnderMlsLock` -> `MlsPerGroupScheduler.runCommitUnderMlsLock`, the SAME global MLS mutex every drained frame holds; the commit also holds back its group's frames. So a commit and a frame are strictly ordered (`mlsPerGroupScheduler.test.ts`, "a stray-leaf commit started at the foreground edge never interleaves with the drain"). What is not held is the READ before the commit (tree identities, roster); a frame applied between the read and the stage makes the diff stale, and the stage then finds nothing to remove or the epoch gate refuses the commit: logged, never applied wrong, and the same gap the on-screen pass has. No extra lock was added because the checkpoint (`persistMlsStateAfterMutation`) is a write of state the mutex already ordered.

The limit stays the one of [the suspension section](#a-request-the-suspension-cut-is-not-a-server-failure):
the first request that starts on screen after the return and fails keeps its verdict.

## 14. A read stuck on a dead pooled connection is re-sent on proof (2026-12-26)

Read on a phone (1.12.3): after a background pause the WebView reused pooled sockets the OS had killed. Two GETs got no response for the full 20 s `read` deadline while other requests answered; the retry after the deadline answered at once. The server had answered one and never received the other.

**Mechanism** (`utils/stuckReadResend.ts`, wired in `trackedFetchCore.ts`): every request is numbered as it leaves and reports its response head to a per-page ledger, synchronously in the fetch continuation (a plugin-http hop cannot let a condemn land on a read whose head already arrived). A dead pooled socket can only exist in the RESUME WINDOW: after a screen edge and before the first gateway answer (`isLinkUnprovenSinceEdge`, `suspensionEpoch.ts`). Only a GET/HEAD SENT IN THAT WINDOW is watched, and only if the caller opted in: `apiFetch`'s first attempt with no explicit `deadlineMs`, and the `MlsDeliveryApi` GETs that pass no `signal` of their own and may be replayed (`boundedReads`, 2027-01-02: not the key-package peek or claim nor the prekey count, which keep their own deadline and are never re-sent), while not `isOffline`. It is condemned when a request sent AFTER it, to the same origin, gets its head FROM OUR GATEWAY (the answer that also closes the window; a 5xx edge page, a cache 304 or a captive portal's HTML proves nothing): the link delivers, so this read is stuck on its own socket. It is aborted with a typed `StuckReadResentError`, logged at warn with the countable tag `[STUCK_READ] condemned`, and sent again once with a full deadline. Outside the window nothing is ever condemned, so a slow endpoint under normal load keeps its deadline and is never executed twice. No timer and no age floor is involved. If the proof is wrong (a heavy GET sent at the resume, ahead of faster requests that answer first), the server computes that read twice, once per resume: the tag's rate measures it.

**Once per logical request**: `apiFetch`'s deadline retry and its replay at the return are not watchable, and a read that failed after its re-send is not retried again (`wasResent`). POST/PUT/DELETE are never re-sent (the first attempt may have reached the server); a GET is idempotent, so a re-send cannot double-apply. A lone slow read has no later answer to be compared with and keeps its 20 s. The attempt is cut through a handle on `fetchUnderDeadline`'s own controller, so no extra listener is left on a long-lived caller signal. The connectivity store sees one tracked request; its "answers arrived meanwhile" classification is unchanged.

**Reusing pooled sockets from before the pause**: not avoidable from JavaScript. `fetch` has no option to drop idle sockets, and neither Android's WebView nor WKWebView exposes the socket pool to the page; no fallback path was invented. The proof above is the detection.

**Reading owed**: Mi 9T, background the app 30 s, foreground, read the log for `[STUCK_READ] condemned` and no 20 s `had no response`.

**No age floor (taken by the lead during the owner's absence, 2026-12-31).** Three reads condemned at about 160 ms on one resume (owner's 1.12.4 log) did not change the rule: a read is condemned on proof only. The re-send now logs `answered <status> N ms after its re-send (condemned after M ms)`; tens of ms means the socket was dead and the condemnation right, about M means the read was only slow. An age floor is considered only once that line shows a real rate of wrong condemnations.
