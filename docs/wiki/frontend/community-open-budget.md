# Opening a community: what it waits on, measured, and the budget - 2026-10-14

The goal (user, 2026-10-14, `v1.2.7` in production): **on a slow network and a poor phone, opening a
community - the rail, its salon list, a salon's first messages - is almost instantaneous.** This
page is the measurement that goal starts from: a reproducible protocol, the numbers per condition,
what each open waits on (backed by the trace), a budget, and the smallest set of fixes the evidence
proves. It reuses the method of
[the 2026-10-13 reading](community-open-slowness-mi9t-2026-10-13.md) (CDP on the WebView socket,
logcat beside it) and does not re-derive what that page, the
[performance audit](performance-audit-2026-10-12.md) or [local-first-ui](local-first-ui.md)
established.

**Nothing here is a fix.** The only code that changed is the instrument (and one defect in it).

## 1. Protocol

**Bench:** Mi 9T, `fr.emse.canari` `1.2.7 (100200703)` = the `v1.2.7-alpha.3` release APK (the
same code as the `v1.2.7` stable, built for dev), `dev.canari-emse.fr`, bench account `fourth`
("Canari Test Delta") on the vault path ("Rester connecte": no PIN on a cold start). Two bench
shapes: **small** = the account's two communities (`Bench126` with `général`, 56 rows / a 39 kB
server page; `Bench127` with one salon whose 6 rows are unreadable here), and **big** = the
ten-community bench (section 5).

**Instrument:** [`tools/cold-start/community-open.mjs`](../../../tools/cold-start/community-open.mjs),
its report [`community-open-report.mjs`](../../../tools/cold-start/community-open-report.mjs) and
the bench seed [`community-bench-seed.mjs`](../../../tools/cold-start/community-bench-seed.mjs)
([README](../../../tools/cold-start/README.md#opening-a-community---community-openmjs)). One run is
the gesture a member makes, every mark taken IN THE PAGE in the `requestAnimationFrame` where its
condition first held (so a blocked main thread delays the mark exactly as it delays the paint):

1. cold: `am force-stop`, `am start`; warm: Feed tab, HOME, 10 s, `am start` (a resume);
2. tap "Communautes" (a CDP touch) **as soon as the bottom nav is on screen** - the impatient member;
3. `rail` = one community button visible; `salons` = one `data-channel-row` visible;
4. tap the target community if the hub shows another one; `target salons` = its rows visible;
5. tap its first salon: `pane` = the composer visible; `msgs` = one `msg-*` bubble visible;
6. back, tap ANOTHER community (`switch`), open its first salon (pane only);
7. back, the target again, the same salon again (`reopen`: a salon already opened in this process).

Recorded per run: every first-party API call (path, start, response head, end, bytes), the
WebView's requests (assets and `ipc.localhost`), long tasks, 50 ms heartbeat gaps, the app's console
and the app's logcat. Median and worst of N per condition; durations are ms from the tap that asked.

**What the conditions are, exactly.**

| condition | how | blind to |
| --- | --- | --- |
| `none` | the bench Wi-Fi (dev RTT ~150-250 ms per small call) | - |
| `slow3g` | `window.fetch` wrapped in the page: every first-party API response handed back `400 ms + bytes / 50 kB/s` LATER than it arrived | the MLS delivery client (`TauriMlsService`'s own `plugin-http`), the WebSocket, `<img>` avatars, and the first ~350 ms before the attach |
| `airplane` | `svc wifi disable` + `svc data disable` before the launch, restored after | - |
| `cpu4`, `cpu6` | CDP `Emulation.setCPUThrottlingRate` on the WebView renderer | native code (MLS, `plugin-http`), so a slow phone is UNDER-stated |
| `cold` / `warm` | process killed / backgrounded 10 s | - |

**Why not CDP's network emulation**, which was the first plan and is wrong on this app: on Tauri
Android `hooks.client.ts` routes every first-party `/api` call through `plugin-http` (reqwest, in
Rust), so the WebView's own stack carries only the bundled assets and the IPC
(`http://ipc.localhost/plugin:__TAURI_CHANNEL__|fetch`). `Network.emulateNetworkConditions` would
have delayed every IPC read and every local chunk and left the API untouched. The shaping TCP proxy
of [local-first-ui section 5](local-first-ui.md#5-the-tools-and-where-they-live) covers everything
but needs the local estate; the shim is the dev-estate approximation, and it ADDS to the real link.

## 2. The numbers - small bench

Median / worst, ms. `tap>` columns count from the tap on "Communautes"; `salon>` from the tap on
the salon row; `nav` is from process start (`performance.timeOrigin`).

| condition | n | nav | tap>rail | tap>salons | tap>target salons | salon>pane | salon>msgs | switch>salons | reopen>msgs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| cold, Wi-Fi | 7 | 1147 / 1214 | 907 / 1035 | 1500 / 1697 | 1700 / 1929 | 267 / 282 | **1907 / 1971** | 147 / 164 | 564 / 658 |
| cold, slow3g | 5 | 1116 / 1173 | 1437 / 1608 | 3327 / 3471 | **3543 / 3710** | 274 / 297 | 2830 / 3502 | 147 / 171 | 593 / 648 |
| cold, cpu4 | 5 | 3131 / 3478 | 2751 / 2929 | 3859 / 4358 | 4326 / 4721 | 768 / 838 | 6392 / 6614 | 198 / 207 | 1932 / 2113 |
| cold, cpu6 | 5 | 4550 / 5223 | 4070 / 4240 | 5658 / 5865 | 6165 / 6487 | 1120 / 1215 | **9881 / 10360** | 237 / 241 | 2846 / 3127 |
| cold, slow3g + cpu4 | 5 | 3312 / 3500 | 3252 / 3336 | 5478 / 5617 | **5982 / 6073** | 766 / 801 | **6245 / 6481** | 197 / 211 | 1851 / 1910 |
| warm, Wi-Fi | 5 | - | 326 / 343 | 426 / 448 | 607 / 639 | 500 / 609 | 593 / 2558 * | 137 / 149 | 564 / 593 |
| warm, slow3g + cpu4 | 5 | - | 2031 / 2283 | 2381 / 2507 | 2977 / 3027 | 1815 / 1881 | 1962 / 9019 * | 276 / 343 | 1867 / 2179 |
| cold, airplane | 3 | 1117 / 1178 | **never** | **never** | **never** | - | - | - | - |

\* the worst is run 1, the first open of that salon in the process (a network fetch); runs 2-5 are
the salon already held in memory.

**Read as a member:** on the bench Wi-Fi, a cold app shows its salons 1.7 s after the tap and a
salon's messages 1.9 s after the next one - **~3.6 s of waiting for two taps**. With a slow link
and a 4x slower renderer it is **~12 s**. Offline the communities never appear at all. The only
open that is already fast is the switch between two communities of a loaded process (~150 ms).

The Pixel 6a reading the user took on production `1.2.7` the same day (observation only, the
user's own phone and gestures) agrees on the shape: Communities tab under 0.4 s and a salon's
content at ~0.6 s on Wi-Fi, ~0.9 s on LTE (salon skeleton ~0.3 s then content on Wi-Fi; tab ~0.17 s, skeleton ~0.7 s on
LTE); **airplane mode: no community at
all ("Selectionner ou creer une communaute") and "Impossible de charger les posts"** - the
community list is not local-first. Its exported log also shows 79 MLS checkpoints in ~3 min at
94-238 ms each (135 in the whole file, median 114 ms, max 586) - one per bulk ingest, read
watermarks included - and 45 identical `[HISTORY_RECONCILE] ... asked 30s ago` lines in 250 ms at
cold start (section 6). Evidence: `<workstation>/canari-harness\pixel-r1014\` (off the
repository: a real account).

## 3. What each open waits on - the critical chains

From `community-open-report.mjs` (medians, ms, cold). "at" = ms after process start.

| link | Wi-Fi | slow3g | cpu4 | cpu6 | slow3g + cpu4 |
| --- | --- | --- | --- | --- | --- |
| session (`[A] refresh✓`) at | 1269 | 1434 | 3412 | 5086 | 4041 |
| `[INIT] MLS ready` at | 1918 | 1983 | 5284 | 8542 | 5786 |
| listing `GET /channels/workspaces/user/me` sent at | 1990 | 2061 | 5733 | 9231 | 6200 |
| listing round trip | 245 | 727 | 429 | 620 | 814 |
| rail drawn after the listing answers | 38 | 40 | 140 | 196 | 121 |
| key-group links (`distribution-group` then `members`) before the salons call | 466 | 1326 | 959 | 1253 | 1766 |
| salons call `GET /channels/workspace/<id>/user/me` | 164 | 594 | 327 | 420 | 639 |
| history request sent, after the salon tap | 323 | 294 | 1120 | 1665 | 1094 |
| history `GET /channels/<id>/messages?limit=200` (39 kB) | 808 | 1781 | 2526 | 3973 | 2324 |
| decode + render after the history arrives | 756 | 742 | 2730 | 4298 | 2830 |

One Wi-Fi run, read end to end (`--chain cold-none-cpu1 3`), is the whole story in order: refresh
POST at 655 ms answered at 1413 (the first request of the process pays the TLS handshake); vault
restore 1206; `Initialising MLS` 1585; `MLS ready` 1967; listing 2043 -> 2269; **rail 2308**;
`distribution-group` x2 2295 -> 2623; `members` x2 2634 -> 2812; `[GRAINE] community ... agrees with
its roster`; salons call 2775 -> 2913; **salons 2928**; `[WORKSPACE-LOAD] communities/channels loaded`
2972. Salon tap 3248; a 107 ms long task; `members` + `pins` 3492; **pane 3528**; history 3564 ->
4390; a 366 ms long task at 4764; **messages 5137**.

### The blockers, ranked by what they cost the member

Every one is on the path from a tap to pixels; everything else the trace shows (unread counts,
presence, avatars, the feed, push registration, the history reconcile, checkpoints) runs BESIDE
these and was measured not to gate a mark.

1. **There is no local workspace list: the rail and the salon rows are a network answer.**
   `channelWorkspaces` is filled only by `executeWorkspaceLoadAttempt`
   (`composables/useChannelWorkspaces.svelte.ts:323`), which starts on `globalSession.isLoggedIn`
   (`components/layout/ChatBackgroundService.svelte:1171`). Airplane: the rail never appears (3/3
   Mi 9T, and the Pixel on production). Cold Wi-Fi: rail = MLS ready + one listing round trip
   (2.3 s after process start); with a slow link and a slow CPU, `tap>target salons` 6.0 s. **This
   is the one that decides "almost instantaneous"**: every other fix below shortens a network
   chain that should not be on the path at all.
2. **The listing waits for MLS initialisation it does not need.** `isLoggedIn` flips "as soon as
   the PIN is validated and MLS is initialised" (`composables/session/sessionTypes.ts:128`), so the
   listing - a REST call that needs only the access token - leaves 650 ms (Wi-Fi), 1.9 s (cpu4),
   3.5 s (cpu6) after the token is there. The per-community key-group step that DOES need MLS
   already awaits `ctx.ensureMls()` inside its own chain (`useChannelWorkspaces.svelte.ts:421`).
3. **Every community's salon rows wait for its key-group check.** `loadCommunitySalons` awaits
   `ensureCommunityDistributionGroup` (`distribution-group`, then `members`, then the roster
   comparison) BEFORE `listChannels` (`useChannelWorkspaces.svelte.ts:421-428`): two serial round
   trips, 466 ms on Wi-Fi, 1.3 s on slow3g, 1.8 s on slow3g + cpu4, between the rail and the salons.
   The reason given in the code (register the key group before a seed frame arrives) is about
   RECEIVING, not about drawing rows.
4. **A salon's history is network-only, and its local rows are deleted before the fetch.**
   `loadChannelHistory` (`composables/useConversations.svelte.ts:565`, "from the server ... into
   memory only - never IndexedDB") calls `deleteMessagesForConversation` then
   `listMessages(rawId, 200)` on every first open in a process - [local-first-ui ledger row 9](local-first-ui.md#4-the-ledger---what-is-fixed-what-is-not),
   open since 2026-09-23, now measured: **1.9 s (Wi-Fi), 6.4 s (cpu4), 9.9 s (cpu6) from the tap to
   the first bubble, and offline an empty salon.** Inside it, three costs in series:
   - the request leaves only once the pane is mounted - 323 ms after the tap (1.1 s at cpu4);
   - the "round trip" is mostly the CLIENT: the 39 kB body arrives through `plugin-http` in ~48
     `plugin:__TAURI_CHANNEL__|fetch` IPC reads (one every ~17 ms), and the duration scales with
     the renderer's speed (808 -> 2526 -> 3973 ms at 1x / 4x / 6x) while a small call barely moves
     (245 -> 429 -> 620). Split on the ten-community bench (section 5): **head 180 ms, body 888 ms**
     for the 116 kB page at 1x - the server answers fast, the body's crossing is the cost;
   - decode + render 756 ms: `decodeChannelMessageRow` is awaited row by row
     (`useConversations.svelte.ts:633-634`), each row a native `graine_verify_signature` invoke
     with its bytes as JSON number arrays (`services/TauriMlsService.ts:1336`), then one 340-370 ms
     long task mounting the bubbles.
5. **Drawing a salon already in memory costs 550-600 ms at 1x, 1.9 s at 4x, 2.8 s at 6x.** The
   reopen fetches nothing; it is one long task mounting the 56-row page (340 ms at 1x). The warm
   pane at 500-600 ms is the same render. On the warm slow3g + cpu4 resume, **the tap itself waits
   ~2 s**: the resume runs a series of 300-400 ms long tasks (and a 1.7 s heartbeat gap) before the
   tab's tap is handled, although the rail is already in memory (`tap>rail` 2.0 s warm vs 326 ms at
   1x). What those tasks are needs a CPU profile on a resume (section 7).

## 4. The budget

Measured on the Mi 9T at 1x and at 4x (the "poor phone"), dev, slow3g as defined above. The rule is
[local-first-ui](local-first-ui.md)'s: **an open the device can answer from local state never
awaits the network; the network only refreshes what is already drawn.**

| gesture | budget at 1x | at 4x | today, 1x / 4x (slow3g + cpu4 for the network row) |
| --- | --- | --- | --- |
| tap "Communautes" -> rail + salon rows of the last community, cold, ANY network incl. offline | **<= 200 ms** after the nav is visible | <= 500 ms | 1700 / 5982, offline never |
| same, warm | <= 150 ms | <= 300 ms | 607 / 2977 |
| tap a community in the rail -> its salons | <= 150 ms | <= 300 ms | 147 / 197 (holds) |
| tap a salon opened before (this process or a previous one) -> pane + last messages | **<= 200 ms** | <= 500 ms | 564 / 1851 (this process); 1907 / 6245 (previous one) |
| tap a salon never opened on this device -> pane | <= 300 ms | <= 600 ms | 267 / 766 |
| ... -> its messages, from the network | 1 round trip + <= 150 ms | 1 round trip + <= 400 ms | 1907 / 6245 |
| long task on any of these paths | none > 100 ms | none > 250 ms | 340-370 ms / 1.4 s |
| requests on the first-paint path | **0** | 0 | 5 serial (listing, key group x2, salons, history) |

The 200 ms budget is the member's "instant": the Pixel's warm tab already sits at ~0.17-0.4 s, and
the in-session community switch proves the hub renders in ~150 ms when its data is in memory.

## 5. The ten-community bench

`bun tools/cold-start/community-bench-seed.mjs --communities 8 --salons 8 --messages 200` gave
`fourth` ten communities (`Bench126`, `Bench127`, `BancOuverture-1` to `-8`), `BancOuverture-1` nine
salons, and its `général` 200 short messages (a 116 kB server page, the full `limit=200`). Target
`BancOuverture-1`, cold, 5 runs each, median / worst:

| condition | tap>rail | tap>salons | tap>target salons | salon>pane | salon>msgs | switch>salons | reopen>msgs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Wi-Fi | 1144 / 1173 | 2114 / 2285 | **2471 / 2507** | 258 / 267 | **2976 / 3128** | 177 / 199 | 821 / 934 |
| cpu4 | 3247 / 3441 | 5684 / 6163 | 6337 / 6811 | 792 / 930 | 11649 / 14544 | 285 / 317 | 3195 / 3493 |
| slow3g + cpu4 | 3667 / 3850 | 6936 / 7196 | **7755 / 7898** | 794 / 838 | **13259 / 13755** | 260 / 286 | 3248 / 3553 |

| link (median) | Wi-Fi | cpu4 | slow3g + cpu4 |
| --- | --- | --- | --- |
| key-group links, ten communities side by side | 1375 | 2993 | 4164 |
| salons call | 356 | 709 | 967 |
| history: response HEAD | **180** | 248 | 230 |
| history: BODY read (116 kB) | **888** | 3442 | 5366 |
| decode + render after the history | 1623 | 6742 | 6443 |
| long tasks inside the salon open | 806 | 3932 | 4085 |
| long tasks inside a cached reopen | 635 | 2815 | 2818 |

What size changes:

- **The server is not the slow part of a salon open.** The 200-row page's head comes back in
  180-250 ms whatever the CPU; reading its 116 kB body through `plugin-http`'s channel takes 888 ms
  at 1x and 3.4 s at 4x. That is blocker 4's "round trip", now split, and it is the renderer's work.
- **Decode is half CPU, half waiting.** Of the 1623 ms after the body (1x), 806 ms are long tasks
  (render, and the per-row JavaScript); the rest is 200 awaited native signature checks in series.
- **Ten communities make the key-group step 3x longer** (466 -> 1375 ms at 1x, 1.8 -> 4.2 s on the
  slow link + 4x): ten chains of two requests compete for the same client while the salon rows of
  every community wait for their own.
- **The switch between two loaded communities stays at ~180-290 ms** - the in-memory hub is fine at
  this size; the 200-row salon's in-memory render is 0.8 s at 1x and 3.2 s at 4x.

## 6. The smallest set of fixes the evidence proves

Each names the blocker it removes and the gain it should measure; the instrument re-measures each
one unchanged. **None is built here.**

| # | fix | blocker | expected gain (Mi 9T) |
| --- | --- | --- | --- |
| F1 | **A local workspace list.** Persist, per account, what the last listing drew (communities in rail order, image ids, salon rows with name / private / access / write, the selected community) and hydrate `channelWorkspaces` from it at boot, before the session; the listing stays authoritative and reconciles (same upsert + prune path, so a removed community still disappears once the server says so). Write the snapshot on every successful listing and on the in-session mutations that already update the sidebar (create, rename, reorder, leave, delete) | 1 | tap -> salons: 1.7 s -> render only (~150 ms, the measured in-memory switch) at 1x; 6.0 s -> ~0.3 s at slow3g + cpu4; offline: never -> instant. The Pixel's airplane case is this one |
| F2 | **List on the token, not on MLS ready.** Start `loadChannelWorkspacesFromBackend` when the access token is there; the key-group step keeps its own `ensureMls()` await | 2 | 650 ms (1x), ~1.9 s (cpu4) off the network path - what is left once F1 exists is the first sign-in and a new device |
| F3 | **Draw salon rows before the key-group check.** Run `listChannels` beside `ensureCommunityDistributionGroup` and add the rows on its answer; keep the send gate (`openSalonSendGate`) behind the key group, as the code comment requires | 3 | 2 round trips: 466 ms (Wi-Fi), 1.3 s (slow3g), 1.8 s (slow3g + cpu4) |
| F4 | **Keep a salon's last decoded page locally and draw it first** (ledger row 9): stop deleting before the load, render the stored rows, merge the server page after (`mergeMessagePage` already merges) | 4 | first open in a process: 1.9 s -> the in-memory render (~0.56 s, then F6) at 1x, 6.2 s -> ~1.9 s at slow3g + cpu4; offline: history shown |
| F5 | **Issue the history request at the tap**, not after the pane mounts | 4 | 323 ms (1x), 1.1 s (cpu4) on a first-ever open |
| F6 | **Mount the visible bubbles first**: the render window opens on the last ~20 rows and grows after the first frame | 5 | the 340 ms long task of a 56-row page scales with rows: a cached reopen 564 -> ~200 ms at 1x (estimate, to be measured), 1.9 s -> ~0.6 s at 4x |
| F7 | **A body that crosses the bridge once, and one native call for a page's signatures.** The body: read a first-party JSON response in one transfer instead of `plugin-http`'s chunked channel reads (or route these GETs through the WebView's own `fetch`, which already carries the refresh POST - `utils/fetchRouting.ts` holds why reads go to the plugin, and that reasoning decides which). **Built for `window.fetch` on 2026-10-15: every first-party `GET`/`HEAD` is the WebView's ([mobile](mobile.md#a-response-body-through-the-http-plugin-takes-seconds-at-launch-so-every-first-party-read-is-native-2026-10-15)); a salon's history page joined on 2027-01-02 ([mobile](mobile.md#the-delivery-clients-reads-are-the-webviews-too-2027-01-02))**; the signatures: batch `graine_verify_signature` for the page - **built 2026-10-22, [below](#f7s-second-half-one-engine-call-for-a-pages-signatures-built-2026-10-22)** | 4 | body: **888 of the 1114 ms** of a 116 kB page at 1x, 3.4 of 3.7 s at 4x (measured, section 5); signatures: the ~800 ms of the decode that is not a long task, at 200 rows (inferred from the split, to be measured with the batch) |

**F1 + F4 + F6 are what reach the 200 ms budget**; F2, F3, F5, F7 shorten the network refresh that
follows and the first-ever case (new device, first sign-in), which no cache can serve.

### F1-F3: built 2026-10-14

**What was built.**

- **F1, the saved list.** `utils/chat/workspaceSnapshot.ts` holds one slot per account,
  `canari_workspace_snapshot:v1:<userId>`. The owner is repeated inside the payload, and a slot
  that is foreign or malformed is deleted, never drawn. `globalChatSingleton` draws it at module load.
  - Left out on purpose: unread counts, the `viewerCan*` verdicts and `historyVisibility`.
  - Before the session, `MainChatPage` shows the rail and the salon rows (`isWorkspacePreview`), but
    nothing that acts. A salon tap becomes a `notifNav` landing, selected once the session and its
    conversation exist. Reordering and settings are withheld, and the add and join buttons answer
    with a toast.
  - It is drawn ONLY while this account's unlock prompts nobody (`stores/unlockPath.svelte.ts`).
    That is set by the fact that the key is in hand without a prompt: a vault slot whose owner is
    proven, or a keystore read with no prompt due. The PIN gate and every sign-out clear it. The
    default is locked, so nothing is drawn before the gate, under it, or after it is left for
    another page (its "delete my account" link). The same rule holds back the listing on the token
    (F2).
  - A spinner in the header says the list is being refreshed until the first listing answers
    (`workspacesConfirmed`).
  - Two web tabs: the save is also checked against the device's durable sign-in record
    (`canari_saved_user`), so a tab still showing an account that another tab signed out never
    writes that account's list back.
- **F2.** `ChatBackgroundService` starts the listing when the server has answered for the account
  on screen (`sessionAnsweredFor() === currentUserId()`, set when a token is issued and cleared by a
  401/403 or a sign-out), or when `isLoggedIn` is true, whichever comes first.
  - The key-group step waits on `whenMlsReady()`: it never creates an MLS client before the login
    has initialised it.
  - A sign-out during that wait rejects it (`abandonMlsReadyWaiters`). It also bumps the listing
    generation (`forgetAccount`), so nothing is written for the next account.
- **F3.** `loadCommunitySalons` sends `listChannels` beside the key-group chain and draws the rows
  and conversations as soon as it answers. The send gate opens only after the key group, as before.

**The invalidation rule is durable state, not a clock.** The saved list is a copy of the last
listing, rewritten by an effect whenever `channelWorkspaces` changes. Every listing that answers
prunes the communities and salon rows the server no longer names, including saved rows that have
no conversation yet. A community whose access was lost therefore leaves the screen, and the copy,
at the first answer. In-session events (leave, delete, a removal) rewrite it too. A listing that
fails leaves the copy on screen as unconfirmed data being refreshed. It is logged once, and the
spinner, then the error, says so.

**The sign-out decision.** Every sign-out erases every slot, with or without "Rester connecte",
and so does a change of account. The in-memory list goes as well, which it never did before. The
reasoning is in [auth](modules/auth.md#a-sign-out-ended-the-session-on-the-server-and-left-it-live-on-the-device---fixed-2026-10-14).

**A defect the earlier tap exposed.** A salon tapped as soon as its row is drawn now overlaps two
other events: the live stream coming back, and the end of the community listing. Each of them used
to ask for the same 116 kB page again and supersede the first request. That happened 2-3 times per
open on this build, and also on `main` when the tap was fast (one main run in three).
- The fix: a load in flight is now JOINED, unless the copy was declared stale after its request
  left (`staleDeclarationsOf` in `useConversations`: the every-salon declarations plus this salon's own, since 2026-11-25 - a neighbour's declaration no longer splits a load). One request per open now.

**What review closed (2026-10-15).**
- **The F3 window.** A salon's rows, and a restored conversation, can be opened before the listing
  registers the community's key group. A history page decoded then asks for its missing seeds on a
  group that is not registered yet. The repair refuses (`key-group-unregistered`), and the request
  is lost until the next load.
  - Now `loadChannelHistory` fetches the page at once but DECODES it only when no listing or entry
    still in flight can enter the salon (`whenSalonEntryDecided` in `salonSendGate.ts`).
  - An entered salon waits for no listing, and nothing ever waits for a listing that has not started.
    Since 2026-11-16 a row whose seed is MISSING while the salon's key group is still draining is
    deferred and decoded after the drain (`salonKeysNow`); every other row is drawn at once, so no
    row reads `missing seed` for a seed still in the queue and nothing else waits
    ([channel-encryption 4.5](../protocols/channel-encryption.md#45-a-missing-seed-is-requested-and-said-out-loud)).
  - **The wait is bounded by LISTING STATE, not by a clock.** It ends when the salon is entered,
    when the last listing or entry in flight settles, or when the session ends
    (`resetSalonSendGate` wakes every reader). A listing whose fetch HANGS therefore holds
    decoding for as long as it hangs. `apiFetch` has no per-request timeout
    ([local-first-ui ledger row 6](local-first-ui.md#4-the-ledger---what-is-fixed-what-is-not)), so
    a hung fetch is held for as long as the platform's HTTP stack keeps the request open. The fix
    belongs to that row, not to a timer here.
- **Every keypad marks the unlock owed.** One function draws the keypad (`showPinGate` in
  `ChatBackgroundService`), and it resets the unlock fact. Before this fix, the keypad could be
  drawn with the device still marked as unlocked unattended, which left the rail drawn and the
  listing running behind it. Two paths did this: a saved unlock that failed after an unattended
  read, and a PIN reset.
- **A press that joins a background load** raises the skeleton; the joined load owns it.
- **A saved row tapped early, for a salon closed to the member since,** becomes a landing that ends
  at the listing's own answer: the landing was published before the request, and the answer does
  not name the salon.
  - Before, `landingRecovery` asked for a second full listing before giving up.
  - A landing published after the request keeps its refresh (for example, a notification for a
    salon the listing could not know about).

**Measured.** Mi 9T, the ten-community bench, target `BancOuverture-1`, cold, 3 runs, median.
BEFORE is `main` at `b722983f0`, which already has F5 and F6 (#1875). AFTER is this branch.
Same protocol and instrument as sections 1 and 5.

| condition | tap>rail | tap>salons | tap>target salons | salon>msgs |
| --- | --- | --- | --- | --- |
| Wi-Fi, 1x | 999 -> **452** | 1818 -> **626** | 2207 -> **1082** | 3251 -> 4171 |
| Wi-Fi, cpu4 | 2948 -> **1385** | 5239 -> **1755** | 6056 -> **2955** | 11102 -> 14726 |
| slow3g + cpu4 | 3715 -> **1445** | 6923 -> **1846** | 7661 -> **3063** | 12343 -> 16995 |
| airplane, 1x | never -> **415** | never -> **571** | never -> **896** | never (no history offline: F4) |

**How to read these numbers.**

- **The tab got 2-4x faster and now works offline.** It is still not at the 200 ms budget. In
  airplane mode, with no request at all, the rail takes 415 ms and the salon rows 571 ms after the
  tap, against 160-170 ms for a `switch` once the hub is mounted. What remains is the FIRST MOUNT of
  the communities page (a 220-260 ms long task at 1x, 1.4 s at 4x). That is a render cost, the next
  package, and not a data cost any more. It was profiled and cut on 2026-10-15
  ([the first mount](#the-first-mount-profiled-and-cut-2026-10-15)), and most of that task was not the
  communities page at all.
- **`salon>msgs` is longer, but the messages arrive at the same moment.** The member now reaches the
  salon about 1-3 s earlier. The salon open then overlaps the boot work (MLS initialisation, ten
  key-group chains, roster checks) instead of following it. Counted from the tap on the tab, the
  first message lands at about the same time on both builds: ~5.4 s at 1x, ~17-20 s at 4x.
- **The history request leaves 750 ms after the tap at 1x** (360 ms on `main`). The chain shows the
  load started at the tap and left unsent for ~700 ms. The only await in front of the request is the
  `deleteMessagesForConversation` that runs before every salon load, on a SQLite store busy with the
  boot (inferred, not profiled). F4 removes that delete.

### F4: built 2026-10-15

**What changed.**
- A salon's last page is kept on the device as a COPY: the page the last load drew, sealed under the
  device key like a DM's rows.
- `loadChannelHistory` sends the server request first. While that request is in flight, it draws the
  stored page (`drawStoredSalonPage`), only on the salon's first draw in the process. When the
  server page answers, it merges as before.
  - EVERY row drawn from the store that the fresh page does not name is withdrawn, wherever it sits
    and even when the page is empty. The server HARD-deletes a salon message (no tombstone), so a
    missing row is the only sign that it is gone. A message that arrived live after the draw is
    kept, because it was not drawn from the store. Review of #1892 (2026-10-15) found what the first
    version missed: it withdrew only rows OLDER than the page, while the merge keeps rows newer
    than a page as live arrivals. A deleted newest message, or an emptied salon, therefore
    reappeared from the copy for the life of the process.
  - **The drawn rows belong to the SALON, not to the load that drew them** (2026-10-22,
    `salonRowsDrawnUnconfirmed`). Whichever load merges withdraws every drawn row its page does not
    name, then clears the set. Before this, the load that drew kept its own list. If a newer load
    superseded it, that load returned without merging. The newer load then found the drawn rows
    already in memory, drew nothing, and so had nothing to withdraw. A row the server no longer
    served stayed on screen. GRAINE-AUTH-1 saw it once in five runs: a row the reader had refused
    was still shown. Every early return of the draw now says why it drew nothing. The early
    returns log at debug level, one line per load, because the rig's GRAINE-AUTH trail reads them.
    A whole-history search confirms every row it decodes, so a later page cannot withdraw a row
    the server still holds. Sign-out forgets the set with the conversations
    (`forgetUnconfirmedSalonDraws`).
  - **A residual, by design.** Suppose a row reached memory live, or from an earlier load, and was
    never drawn from the store. If a later page refuses it while it is the newest row, it stays on
    screen: it was verified when it arrived, and the merge keeps rows newer than a page. GRAINE-AUTH-1
    cannot tell this case from the drawn-row one, so the instrumented repeat on the estate decides
    which of the two the 2026-10-22 FAIL was.
  - The two-tab race below predates this change and is unchanged.
  - Only then is the copy replaced in the store (`storeSalonPage`: delete, then save).
- Nothing is deleted BEFORE the server answers any more. That includes the boot restore, which used
  to erase every salon's rows (`conversations.ts`).
- An open that fails keeps the copy on screen and in the store, so the salon can be read offline.

**What is unchanged.**
- The server stays the source of truth: the copy is replaced at every load.
- Live salon messages are still not written one by one (`skipDbSave`).
- **A landing before the session draws the copy too** (2027-01-01): `previewLandingTarget` gives the salon its
  row from the community list, then `drawStoredSalonPage` draws the copy and records its rows as
  unconfirmed, so the server page still withdraws what it no longer names. Reads only; nothing is drawn
  once the session is up or while a load of the salon is in flight. A salon opened at `localReady`
  (`openConversationThread`) takes the same draw: it used to go through the DM read, whose rows are
  never withdrawn, so a message deleted meanwhile stayed on screen.
- A salon pruned by the listing is deleted with its rows (`deleteConversation`).

**The sweep that replaced the boot delete.** A salon gets a conversation only once a listing names it
in this process. The prune's loop over the conversations therefore never reaches the stored page
of a salon the member lost, or that was deleted, while the app was closed. Each complete listing
now deletes the stored page of every salon it does not name, except a salon created on this device
after the request (`sweepStoredSalonPages`, over `IStorage.getMessageConversationIds`). A listing
that failed sweeps nothing.

**Two narrow windows left open on purpose (P3, review of #1892, 2026-10-15).**
- **Another tab stores a newer page between this load's request and its draw.** This load then
  draws that newer copy. Its own server answer, older than that copy, withdraws the rows the copy
  has and the answer lacks, then writes its older page back over the copy. The screen shows what
  this tab's server answer said, which is correct for that answer. A row posted in between is
  missing only until the live stream delivers it or the next load runs. Closing the window would
  need a version on the stored page that both tabs compare. One web user with two tabs, on the
  same salon, inside one round trip, does not justify that.
- **A tap's load that is still in flight when the sweep deletes its salon's page writes that page
  back.** The load was asked before the listing answered and does not know the salon is gone. The
  orphan page is sealed, belongs to this account only, and is never drawn: no listing names the
  salon, so nothing opens it. The next listing's sweep deletes it. Closing this window would mean
  checking the listing generation inside `storeSalonPage`, which is a second source of truth about
  membership.

**What a sign-out does not sweep, deliberately.** A sign-out keeps the message database: the user
chose "deconnecter seulement, garder l'etat" (`ChatBackgroundService`, the PIN gate's exit). A salon
copy follows the same rule as a DM's rows: sealed under the device key, in the account's own
database. Account DELETION (`SettingsDangerZone`) also leaves that whole database, DMs included, at
rest. That is a question about the database as a whole, not about salons, and it is owed in
[backlog](../backlog.md).

**Measured** on the Mi 9T (2026-10-15). Both builds are 1.2.8, measured with
`tools/cold-start/community-open.mjs` on target `BancOuverture-1`. The baseline is #1886's head;
the F4 build adds this change on top. Each figure is the median of 3 runs, in ms.

| Condition | salon>msgs before | salon>msgs F4 | reopen>msgs before | reopen>msgs F4 |
| --- | --- | --- | --- | --- |
| none, 1x | 4177 | 978 | 911 | 572 |
| none, 4x | 14190 | 4246 | 3587 | 2003 |
| slow3g, 4x | 17404 | 3832 | 3643 | 2089 |
| airplane, 1x | never | 606 | never | 646 |

The tab (`tap>salons`) is unchanged within noise: 556/619, 1765/1719 and 1851/1902. That is
expected, because F4 only touches the salon pane. In the airplane condition, one run of three timed
out at `tap>target salons` in both builds, so the airplane medians cover 2 runs.

**The one unexplained FAIL in 44 (a refused salon row still drawn), closed 2026-11-14.** Its two
candidates are both answered: a drawn row left by two overlapping loads is fixed by #2245 (its test
fails on the old code; 35 instrumented runs never had the tampered row in the drawn copy), and a live
row verified on arrival and kept by the merge's window rule is this section's design. Every path a
salon message reaches memory by was read on 2026-10-22: the live frame (`openChannelMessage`), the
history page, search and reconnect (`decodeChannelMessageRow`), reactions and edits are checked
before they are shown; the stored-page draw is withdrawn by the next merged page (#2245); the own
echo, the tab sync from the leader and a v1 session's rows are the documented exceptions. A
recurrence carries its evidence: GRAINE-AUTH's trail keeps the load lines and every line naming the
tampered row.

### Reaching under 200 ms: the tab, and a cached salon's first messages

What the measurements say is already within reach, and what stands between it and 200 ms:

- **The tab.** The hub itself renders in ~150 ms when its data is in memory (`switch>salons` 147 ms
  small, 177 ms on ten communities, at 1x). So the tab is a DATA problem, not a render problem: F1
  puts the last listing in front of the first frame, read synchronously from a per-account snapshot
  at module load (no `await` of SQLite, no session, no MLS) - the same reason the feed's audience
  verdict is persisted ([local-first-ui section 3](local-first-ui.md#3-the-fil-tab-and-what-it-cost-2026-09-23)).
  The listing then reconciles behind it. Expected: cold tap -> rail + salons ~150 ms on Wi-Fi, under
  300 ms at 4x, and the same offline - where today it is never (Mi 9T 3/3, the Pixel on
  production). The warm resume at 4x (2 s before the tap is even handled) is a separate cost and
  needs its profile first (section 7).
- **A cached salon's first messages.** Today a reopen in the same process is 564 ms (56 rows) to
  821 ms (200 rows) at 1x with NO request: it is the render of the whole page in one long task (339
  / 635 ms). Two changes, both needed: F4 so "cached" also covers a salon opened in a PREVIOUS
  process (today that is a 1.9-3.0 s network open), and F6 so the first frame mounts only what the
  viewport shows (~15-20 bubbles on the Mi 9T) and the rest after it. At 1x the long task should
  then fall with the row count (56 rows -> 339 ms, so ~20 rows ~120 ms, inferred, to be measured),
  which is what puts the pane and its messages under 200 ms. The skeleton the Pixel shows for
  ~0.3 s before content is this same render.
- **What must NOT be on that path**: the history request (F4 draws first, F5 refreshes), the 200
  serial signature checks (they apply to the network page, not to rows already decoded and stored),
  the key-group check (F3), and any `await` of the session or MLS (F2).

**Two Pixel findings that are not on the open path** and go to the queue as their own items: the
checkpoint per bulk ingest, read watermarks included, is the parked decision of
[open-questions](../open-questions.md#decided-2026-11-07-lead-owners-delegation-build-with-k100-behind-checkpoint_skip_mode-off-flip-after-the-dev-readings-below)
(94-238 ms each, off the JavaScript thread since #1826); the 45 identical `[HISTORY_RECONCILE] ...
asked 30s ago` lines in 250 ms were a noise defect (P3), FIXED 2026-10-17: `reconcileAllGroups` counts the groups already asked inside the window and reports them once in its pass line.

### The first mount: profiled and cut, 2026-10-15

**Method.** The Mi 9T on `1.2.8`, account BancOuverture-1, at 1x CPU. `community-open.mjs` now takes
three new options: `--profile` (a V8 CPU profile sampled every 200 us, from the tab tap to the target
salon's rows), `--trace` (a Chrome trace over the same window, with the run's marks) and
`--before-tap <js>` (an expression evaluated in the page before the tap). `profile-summary.mjs` and
`trace-summary.mjs` read both files, aligned on the `touchstart` dispatch. A local bundle cannot
reach the phone: Tauri serves `tauri.localhost` from `shouldInterceptRequest`, which CDP `Fetch`
does not see (0 requests paused). Building a local APK would need the release keystore and an
uninstall. So each cut was first EMULATED on the installed build through `--before-tap`, in arms
interleaved run by run, and the built code reaches the phone with the next pre-release.

**What the 220-260 ms task was made of.** Most of it was not the communities page.
- **The click waited for a double tap.** The bottom bar sits outside `.page-scroll-wrap`. That
  wrapper's `pan-y pinch-zoom` turns double-tap zoom off for the page, but not for the bar. The
  Android System WebView therefore held the click ~120 ms after `touchend` (measured on that one
  engine; Chrome's documented behaviour is not to wait on a `width=device-width` page, and iOS was
  not measured). In the trace, `click` lands 266 ms after
  `touchstart`, and 158 ms after with `touch-action: manipulation` on the bar (`gesturetap` 27 ms
  after `touchend` instead of 120).
- **Every navigation re-preloaded every visible tab.** `data-sveltekit-preload-code="viewport"` is
  re-scanned after each navigation and calls the route's node loaders again. Each call goes through
  Vite's `__vitePreload`, which resolves ~250 dependency URLs BEFORE its cache check. That cost
  60-118 ms of main thread per tab tap, for modules loaded since boot. The layout's swipe-neighbour
  `preloadCode` did the same on each arrival.
- **The feed mounted a panel it never draws on a phone.** `ConversationsMiniPanel` is `hidden
  xl:flex`, yet it was mounted at every width. The cold-tap profile ATTRIBUTES 45 ms to it, inside
  the feed's teardown and mount. No arm measured the gain of removing it.
- **What is the communities page itself** is ~130 ms: the feed's teardown (25-35), `MainChatPage` +
  `Sidebar` (35), SvelteKit's focus reset forcing a layout (33), and `ChatArea` (12).

**The cuts.**
- `touch-manipulation` on `#bottom-nav`. It is set on the bar and NOT on `html`, because the
  drag-and-drop rows were not measured under it.
- One code preload per route per document: `preloadRouteCodeOnce`
  (`src/lib/navigation/routeCodePreload.ts`). It is a memo of the promise. A failure is logged and
  forgotten, so the next CALLER of the memo retries. The bar and the sidebar now use
  `{@attach fromAction(preloadRouteOnView)}`, which makes ONE attempt the first time a link is on screen: a link
  whose preload failed does not retry by itself (its observer is one-shot, and re-observing a
  visible link would retry in a loop while offline). A link drawn again, or a swipe neighbour, asks
  the memo anew, and the navigation itself loads the route's code regardless. The layout's swipe
  neighbours go through the same memo.
- The feed mounts `ConversationsMiniPanel` only when `overlayLayout()` is false. That is the `xl`
  boundary, read through a reactive `matchMedia` (`phoneViewport.svelte.ts`).

**Measured.** Medians of 5 interleaved runs, in ms. `s0` is a tap as soon as the bar shows; `s6` is
a tap 6 s after it. The arms are emulations on the installed build:
- `manip` injects `#bottom-nav{touch-action:manipulation}`;
- `manip+nopre` also removes the bar's preload attribute.

The mini panel is not in either arm (its 45 ms is attribution only), and neither is the
swipe-neighbour memo. Neither can make the tap slower, so the built code should gain at least what
is shown; how much more is owed to the pre-release measurement.

| Tap | tap>rail = tap>salons, base | manip | manip+nopre |
| --- | --- | --- | --- |
| cold (`s0`) | 453 | 359 | **343** |
| settled (`s6`) | 449 | 394 | **389** |

**The instrument was lying by up to 120 ms (fixed).** `until()` armed a mark only after the
PREVIOUS mark had been polled. A mark drawn in the same frame as the previous one was therefore
timed at the next poll, never at its frame. With arming moved BEFORE each tap, the salon rows land
in the rail's own frame (`tap>rail` = `tap>salons`). The earlier `tap>salons` figures on this page
are 80-120 ms high.

**Arming early had its own lie, also fixed (review of #1897).** A watch armed before its tap
marked at once if its condition was ALREADY true. Before a reopen, the previous salon's composer and
bubbles can still be on screen during the back animation. A first version of the fix read
`reopen>msgs` ~370 ms that way, and that figure is WITHDRAWN. A watch now marks only the first frame
its condition holds AFTER a frame where it did not. `until()` also refuses (prints, and records
`null`) any mark that precedes its tap. Re-measured with both, cold, 1x, 2 x 3 runs:
- `tap>salons` 415-456, unchanged;
- `salon>msgs` ~950-1030, as F4's table;
- `reopen>msgs` **965-1020**.

**OWED: which of two readings that reopen number is.** Either F4's 572 was the old bubbles too, or
the reopened salon draws its stored page, then goes EMPTY for a frame before the server page, and
the edge times the second appearance. That would be a flicker defect of its own. Telling the two
apart needs a watch for a frame with no bubble after one with bubbles.

The rules are in [durable-rules](../durable-rules.md).

**What remains above 200 ms (~340-390 at 1x), and why.**
- **The press itself, ~150 ms.** The CDP press takes ~125 ms, plus 27 ms of gesture detection.
  While navigation starts on `click`, a 200 ms budget counted from the finger landing is nearly out
  of reach. Counted from `click`, the tab is ~190-230 ms.
- **SvelteKit's navigation chain, ~55 ms.**
- **The mount, ~130 ms** (above). SvelteKit's focus reset forcing a layout is the largest single
  item that is not ours to delete.
- **Paint, ~30-50 ms**, plus the instrument's per-frame rAF probe.

Not changed, and noted: the hub does not remember the selected community across mounts.
`Sidebar`'s `selectedCommunityWorkspaceId` is local, so a return to the tab opens the first
community.

**Owed:** the same table on the phone with the built code, from the next pre-release. Evidence is in
`<harness-dir>/a1-bench/r1015-first-mount/`: `runs.ndjson`, the profiles, the
traces, and `src128/` (the dumped `1.2.8` chunks the profiles resolve against).

### F7's second half: one engine call for a page's signatures, built 2026-10-22

**What changed.** `loadChannelHistory` and `searchChannelHistory` decode through
`decodeChannelMessagePage`, which opens the page with `openChannelMessagePage`. The 200 awaited
`graine_verify_signature` invokes, each carrying three JSON number arrays, are ONE
`graine_verify_signatures` invoke carrying one base64 string (WASM on the web: one call, one
slice). The Rust command is `async` and verifies on a blocking thread, where the single one ran on
the main thread. Semantics, keys, refusals and logs are the single path's
([channel-encryption](../protocols/channel-encryption.md), "Where each half lives"); the rules
that keep them identical are on that page and in `channelSeal.ts`.

**Measured without a device** (this workstation, so a shape and not the phone's number):

- Rust, release, 200 checks: 10.2 ms as 200 single calls, 11.1 ms as one packed batch. The
  verification costs the same; the batch removes the crossings, not a check
  (`cargo test --release -p mls-core page_of_200 -- --ignored --nocapture`).
- The bridge payload of a 200-row page: **356 504 characters over 200 invokes** as number arrays,
  **135 488 in one invoke** as the packed base64 string; built in 6.6 ms vs 1.9 ms on desktop V8
  (`CANARI_BENCH=1`, `graineV2.test.ts`).

**Owed: the Mi 9T re-measure** with `community-open.mjs`, cold, ten-community bench, `salon>msgs`
and the "decode + render after the history" link of section 5 (1623 ms at 1x, of which ~800 ms was
not a long task and was inferred to be these invokes), against the 200 ms budget of section 4. It
needs a build carrying this change, so the next pre-release.

### The budget reading on `1.6.0`, 2026-11-01/02: over budget on every row

**Bench.** Mi 9T, a sideloaded rig build `1.6.0 (100600002)` (the rig does not record its bundle; it
is the build the phone held, signed out, when the dev estate had just been reset). Dev estate, the
rig's `owner` test account on a fictional seed, signed in with "Rester connecte" ticked
(`login.mjs`, then `pin.mjs --stay`: the vault path, no PIN on a cold start). The ten-community bench
of section 5 was seeded again with
`community-bench-seed.mjs --communities 10 --salons 8 --messages 200` (`BancOuverture-1` to `-10`,
nine salons in the first, 200 short messages in its `general`). Target `BancOuverture-1`;
instrument and protocol exactly as sections 1 and 5; no network shim, and no CPU throttle except
where named. Evidence: `<harness-dir>/a1-bench/r1101-budget/`.

**Readings** (ms from the tap that asked; median / p90 by interpolation / n; the raw values are in
`runs.ndjson`). In these runs `tap>rail`, `tap>salons` and `tap>target salons` are one number: the
rows land in the rail's frame.

| condition | n | tap>rail+salons | salon>pane | salon>msgs | switch>salons | reopen>msgs |
| --- | --- | --- | --- | --- | --- | --- |
| cold, Wi-Fi, 1x | 7 | **530 / 737** | 441 / 542 | 919 / 1093 | 176 / 190 | 328 / 344 |
| cold, airplane, 1x | 5 | **376 / 408** | 587 / 611 | 996 / 1012 | 183 / 192 | 354 / 366 |
| cold, Wi-Fi, cpu4 | 5 | **1747 / 1992** | 1501 / 1600 | 3850 / 3963 | 249 / 254 | 847 / 949 |
| warm, Wi-Fi, 1x | 5 | **319 / 355** | 291 / 330 | 299 / 578 | 167 / 183 | 339 / 344 |
| warm, airplane, 1x | 3 | **314 / 318** | 306 / 326 | 332 / 618 | 155 / 161 | 340 / 341 |

`salon>msgs` on a cold run is a salon opened in a PREVIOUS process (F4's stored page), so it is the
"a salon opened before" row of section 4. A warm run keeps the process, so its `salon>msgs` is the
in-memory case; its worst value is the run that did the one network open.

**Against the section 4 budget (1x unless said):**

| gesture | budget | measured (median) | verdict |
| --- | --- | --- | --- |
| tab -> rail + salons, cold, any network incl. offline | <= 200 | 530 Wi-Fi, 376 offline | over, 1.9x-2.6x |
| same, cold, 4x | <= 500 | 1747 | over, 3.5x |
| same, warm | <= 150 | 319 Wi-Fi, 314 offline | over, 2.1x |
| tap a community in the rail -> its salons | <= 150 | 176 | over by ~25 ms (was 147-177) |
| a salon opened before, previous process -> pane + last messages | <= 200 | 919 Wi-Fi, 996 offline | over, 4.6x-5x |
| a salon opened before, same process | <= 200 | 328 Wi-Fi, 354 offline | over, 1.6x-1.8x |
| same, 4x | <= 500 | reopen 847; previous-process open 3850 | both over |
| a salon never opened here -> pane | <= 300 | not run (the seed had opened this one) | not measured |
| long task on these paths | none > 100 | hub 172-225, salon open 546-551, cached reopen 340-348 | over |

**Verdict: the 200 ms budget is not met on any row.** What F1-F7 bought is unchanged: the tab works
offline (rail and salons in 376 ms with no request; "never" before F1), a salon opened in a previous
process draws from its stored copy (919 ms against 1.9-3.0 s from the network, and 996 ms offline
against an empty salon), and a switch between loaded communities stays at ~175 ms. Against the
2026-10-15 readings on `1.2.8` (tab 384-453, `salon>pane` ~300, `salon>msgs` 978) the tab and the
salon pane read HIGHER here (530 and 441), on a different build, a different account and a re-seeded
estate. That comparison is to be re-made on one build; it is not a regression to attribute.

**Where the time goes.**
- **The tab, 376 offline -> 530 Wi-Fi.** The ~155 ms between the two is boot work on the same main
  thread while the member taps: 32-52 first-party API calls in the window and the MLS start-up
  (`mlsReady` at 2.4 s offline, 3.0 s on Wi-Fi). The trace of one Wi-Fi run (`--profile --trace`, rail
  at +642) shows the main thread busy for the whole window: 627 ms of exclusive time, 226 ms in
  microtasks and 216 ms in function calls, style and layout 38 ms, paint 6 ms. Before any of it, the
  press: `click` lands 135 ms after `touchstart` (the CDP press, ~120 ms, plus gesture detection), so
  ~135 ms of the 530 is the instrument's finger.
- **A salon open, 919 ms.** One long task of ~550 ms mounting the page (546-551 in every condition,
  offline included, so it is render and not network). The history request is off the path (stored
  page first) and its body no longer crosses `plugin-http` in ~48 reads: one IPC call in the open
  window, against ~48 on `1.2.7`.
- **A same-process reopen, 328-354 ms** is one 340-350 ms long task for the already-decoded page: the
  same mount again.
- **The biggest single cost on every row is the mount of a salon page (340-550 ms), then the boot work
  sharing the thread with the tab tap (~155 ms), then the instrument's press (~135 ms).** At 4x
  everything scales ~3.3x (tab 1747 ms, long tasks 1.3-2.1 s): main-thread work.

**Not read, and why.** The F7 signatures batch is not isolated: the "decode + render after history"
link of section 5 cannot be computed on these runs (its line goes negative, since the stored page is
drawn before the response), and no earlier build was on the phone for a before/after. A `slow3g` cell,
the warm-resume profile and a never-opened salon were not run.

**What it says about the next package.** The remaining distance is rendering and main-thread
contention, not data: (1) mount only the visible bubbles in a salon's first frame and measure
`longtask ms, salon open` falling from ~550 ms; (2) defer boot work that does not gate the first frame
(MLS start-up, listing reconcile, key-group chains) until after the tab's first paint, then re-read
`tap>rail` on Wi-Fi against its offline twin (target: within noise); (3) count the budget from
`click`, as the first-mount analysis suggests, or the instrument's ~135 ms press keeps every row 135 ms
over by construction.

### The salon mount, named: 60 rows mounted before the reveal, not 20 (2026-11-02)

**Method.** `community-open.mjs --profile-salon` (new): one V8 CPU profile per salon open, from the
tap on the row to the first bubble, on the Mi 9T (`1.6.0`, the build of the reading above, cold
start, BancOuverture-1 and its 200-message `general`). The release bundle is minified, so the chunks
were dumped from the running WebView (`Debugger.getScriptSource`) and the hot positions of
`profile-summary.mjs --sources` read against them. A profiled run is slower than a bare one
(200 us sampling): the profile gives the SHAPE, and the milliseconds against the budget stay the bare
runs' (the table above).

**What the profile says.** In a 1064 ms window (tap to first bubble, the open is 570-920 ms of it),
~450 ms is ONE Svelte flush mounting the page: `ChatMessageGroups` 262 ms (the bubbles; `MessageBubble`
218 ms inclusive, the message text 59 ms of it), the chat header, the composer and the page chrome
~190 ms, and 187 ms of native `(program)` (style and layout) after it. A DOM count after the open read
**60 `msg-*` rows mounted**, not the 20 of the first frame.

**Why 60.** `ENTRY_FIRST_FRAME_GROUPS` is 20 (F6, #1875) and works. But `fillViewportThenPin`
then wants the pane to overflow, so that a scroll event, and with it pagination, can happen.
On this seed the rows are one line, 37 px: 20 rows are 740 px in a ~750 px pane, short of
the overflow by a few pixels. The old rule for a short pane was "widen to the FULL 60-group entry", so
the thread mounted 40 more hidden rows (~260 ms of the task, ~4.4 ms a row) for 40 px of overflow
and only then revealed. The wiki's own test pinned it: "a thread of one-line rows settles on the
60-row entry window" (it was documented as intended, and it was the cost).

**What changed** (`ChatArea.svelte`, `renderWindow.ts`, review of #2914 folded in):
- The fill pass reads what the first frame measured. `fillStart` takes the height the mounted ROWS span
  (first row's top to last row's bottom, plus the scroller's padding) and the rows mounted, and asks for
  the rows the deficit needs, rounded up (floor of 4 groups, never more than the full entry window on
  a measure alone). It reads the rows and not `scrollHeight`: a browser clamps `scrollHeight` to the
  pane's height, so a short list cannot say how short it is. The last of the four passes keeps the old
  jump, so the loop still converges whatever a measure says. A one-line thread of this seed fills with
  24 rows instead of 60 before the reveal.
- The overflow it aims for, `ENTRY_OVERFLOW_PX`, clears the older-groups trigger,
  `OLDER_TRIGGER_PX` (80): ONE constant pair, read by `measureScroll` too. A thread pinned to the
  bottom sits at `scrollTop = overflow`; an entry filled with 40-80 px of overflow made the reveal's own
  scroll event call `loadOlderGroups` (one task of 140 groups). Pinned by a test over row heights.
- The widen after the reveal (`widenEntryWindow`) was one task of 40 rows. It is now steps of 10
  groups, a yield between each (`widenStepStart`), the scroll position compensated per step. No task of
  the widen is longer than 10 rows (~45 ms on the phone) whatever the thread holds. It and the fill are
  keyed on an ENTRY COUNTER (`entryEpoch`, bumped at every entry and every fill pass): a repin or an
  A -> B -> A inside one yield retires the earlier pass instead of running a second widen beside it.
- `isCoarsePointerDevice` reads ONE shared `MediaQueryList`, created on first use (every bubble asked
  `matchMedia` in its `$state` initialiser, ~3 ms of the open in all).
- Known cost, not removed: the widen's `scrollTop` writes (one per step, up to four for the 60-row
  window) can cancel a fling already under way on iOS. They touch the reader only when the reader has
  started scrolling inside the ~200 ms of the widen.

**What the instrument now does.** `--profile-salon`, and the `click` of every tap is recorded: the
report carries `click>rail`, `click>salon msgs` and `click>reopen msgs`. Navigation starts on the
click, and the CDP press holds the finger ~120 ms before it, so a budget counted from the finger
landing is over by that much by construction; the `click>` columns are the ones to read against the
200 ms, the `tap>` ones stay for continuity with the tables above. The tap columns still book the
instrument's per-frame predicate (`querySelectorAll` and `getBoundingClientRect` once a frame), a few
milliseconds, not removed.

**Not done, and why.** The boot work that shares the thread with the tab tap (~155 ms: 32-52 API calls
and the MLS start-up) is NOT moved in this step: nothing in the profile above names which part
sits on the tap's critical path, and moving it blind could break the ordering that F2/F3 pin.
The `--profile` window of the tab tap, read against this page's sources, is the next step. The
Mi 9T re-measure needs a build carrying this change (the installed APK holds `1.6.0`).

### The budget reading on `1.6.3-alpha.2`, 2026-11-02: #2914 shipped, and the clock did not move

**Bench.** Mi 9T, the dev pre-release `1.6.3-alpha.2 (100600302)` read in Paramètres > À propos,
the build that carries #2914 (the salon mount above). Same dev estate, same rig account, same
`BancOuverture-1` seed and target, same instrument and protocol as the `1.6.0` reading; no network
shim, CPU 1x. The run was capped at 15 min and closed after **4 of 7 cold runs** (each run is a full
cold start plus the gesture chain). Evidence: `<harness-dir>/a1-bench/r1102-budget-163a2/`
(`runs.ndjson`, `log-cold-none-cpu1.txt`).

| condition | build | n | tap>rail+salons | salon>pane | salon>msgs | switch>salons | reopen>msgs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| cold, Wi-Fi, 1x | `1.6.0` | 7 | 530 / 737 | 441 / 542 | 919 / 1093 | 176 / 190 | 328 / 344 |
| cold, Wi-Fi, 1x | `1.6.3-alpha.2` | 4 | **529** / 669 (worst) | 414 / 455 | **918** / 966 | 174 / 206 | 330 / 365 |

(median / p90 for `1.6.0`; median / worst for the four new runs.) Long tasks, median: hub open 209
(was 172-225), salon open 537 (was 546-551), cached reopen 332 (was 340-348). Requests per run: 34,
133 kB, one IPC call - unchanged.

**Verdict: no row moved beyond the run-to-run spread, and the 200 ms budget is still met on none.**
The salon open still costs one ~540 ms long task, and `salon>msgs` from the stored page is 918 ms
against 919. The fill change of #2914 cuts the rows mounted BEFORE the reveal; the reading says the
reveal's critical path is not where those rows were spent on this build, or that the widen's steps
land inside the same window the instrument measures. Which of the two is owed a `--profile-salon`
run on this build (and the DOM row count after the open) before any further change to the mount.
**Owed:** the remaining three cold runs, the warm and airplane rows, and the `click>` columns of the
report, on this build.

### Why #2914 did not move the clock, and the two cuts after it (2026-11-07)

**The answer to the question above: neither reading - the widen never ran.** A salon reveal mounted
60 rows, not 20, on every build since F6. The render window's floor is `ENTRY_FIRST_FRAME_GROUPS`
(20) only while `entering` is true; the reveal sets `entering = false`, and in that same flush the
floor became `INITIAL_RENDER_GROUPS` (60), so `clampWindowStart` lowered the window to 60 groups at
once. The 40 rows the stepped widen of #2914 was built to spread out were mounted in the reveal's
own task, before its paint, and `widenEntryWindow` then found nothing to do. The happy-dom test of
#2914 could not see it: it counted rows after the timers had run, not at the reveal.

**The instrument that found it: `frontend/bench/salon-mount/`** (new, a desktop shape, not the
phone). A production Svelte build of the real components with the app's stylesheet, mounted in a
headless Chrome over CDP at the Mi 9T's viewport (411 x 891 CSS px), CPU throttled, nothing else on
the thread (no session, no MLS, no network). `--scene pane` mounts `ChatArea` over a 200-message
salon of one-line own messages (the bench seed's shape); `--scene hub` draws the communities hub
first (ten communities, nine salons each, `Sidebar` beside an always-mounted `ChatArea`, as in
`MainChatPage`), then times the tap on a salon row: the pane takes the salon, the sidebar hides, the
listing hands in fresh objects. It reads the reveal in the microtask that commits it (a per-frame
poll read it a frame late, after the widen's first tasks), the rows mounted at that moment, the long
tasks, and every warning the ENGINE printed (CDP `Log`). `--compare <dir>` interleaves a baseline
build run by run. Usage: [the bench's header](../../../frontend/bench/salon-mount/run.mjs).

**It also reproduced the phone's console storm.** The `1.6.3-alpha.2` runs carry ~480
`Invalid keyframe value for property transform: translate(NaNpx, NaNpx) scale(Infinity, Infinity)`
lines per run, ~100 inside the salon open's first long task. The hub scene prints 108 per open. The
rail and the salon rows carry `animate:flip`; Svelte measures and re-measures every row of a keyed
list at each reconcile, and the open hides the sidebar (`display: none`) in the same flush that
hands it a fresh listing. Each row's box "moved" to 0 x 0, and `flip` divides by it.

**What changed.**
- `ChatArea`: `entryWidening`, set in the reveal's own flush and cleared when the widen ends (or by
  the next entry), keeps the floor at the entry frame until the widen has grown the window itself.
  The reveal now paints 20 rows; the other 40 follow in steps of 10, one task each, after the paint.
  Pinned by `ChatArea.entryWindow.svelte.test.ts` ("reveals the entry frame alone"), which reads the
  rows at the reveal and FAILS on the previous `ChatArea` (60, not 20).
- Review of #3117: a RETIRED entry's reveal callback now returns at once. It used to drop `entering`
  even after a switch during its frame, revealing the NEW conversation before its own fill with
  both flags false (60 rows in one flush) - pinned by "a switch during the reveal frame", which fails
  on the first version. A switch after the first widen step reaches 60 rows on the new conversation
  (no stuck `entryWidening`). The widen's target is computed once: a message arriving meanwhile
  widens the window a few groups past 60, harmlessly.
- The widen takes no step while a finger is on the thread (`$lib/utils/chat/touchHold.ts`: the
  touches themselves, released by the last `touchend`/`touchcancel`, no timer), since each step
  writes `scrollTop` and a write under a drag fights it. It does NOT cover a fling's momentum AFTER
  the finger lifts: iOS WebKit may cancel momentum on that write.
- `Sidebar`: `animate:flipShown` (`$lib/utils/flipShown.ts`): `flip` when the row is drawn before and
  after, NO animation (`duration: 0`, which Svelte answers without touching the element) when either
  box is empty. A row that appears or disappears has no path to slide along. The drag reorder keeps
  its animation: both boxes are drawn.

**Measured** (medians of 9 interleaved runs per arm at CPU x4, 7 at x1; this workstation; `first` is
a fresh page's first open, `reopen` a second open in the same page; ms from the gesture):

| scene, CPU | open | reveal, before | reveal, after | rows at reveal | engine warnings |
| --- | --- | --- | --- | --- | --- |
| pane, x4 | first | 711 | **609** | 60 -> 20 | 0 -> 0 |
| pane, x4 | reopen | 375 | **157** | 60 -> 20 | 0 -> 0 |
| hub, x4 | first | 563 | **386** | 60 -> 20 | 108 -> 0 |
| hub, x4 | reopen | 340 | **171** | 60 -> 20 | 108 -> 0 |
| hub, x1 | first | 99 | **68** | 60 -> 20 | 108 -> 0 |
| hub, x1 | reopen | 59 | **26** | 60 -> 20 | 108 -> 0 |

The gesture's own task (the mount, before the reveal) did not move beyond the spread (hub x4: 384 ->
378 first, 172 -> 162 reopen): the gain is the second task, the reveal's, which no longer mounts 40
rows. The widen's steps after the paint are 55-160 ms each at x4. `flipShown`'s own milliseconds are
within the noise on desktop; what it removes for certain is the storm and the per-row style reads on
hidden rows.

**What this does not prove.** The bench is a desktop V8 under throttling, so a SHAPE: the Mi 9T's
JIT, GPU and WebView differ, and the first open on the phone also pays for code never run before in
that process, which the bench's `first` only partly reproduces. **Owed on the Mi 9T, with the next
pre-release:** `community-open.mjs` cold and warm at 1x on the `BancOuverture-1` seed, reading
`salon>msgs`, `reopen>msgs`, the salon-open long tasks (the first should lose the ~175 ms of 40 rows,
the reopen fall from ~330 ms), and the console: zero `Invalid keyframe` lines. **And on the iPhone 12
(WebKit):** open a 200-message salon and fling upward IMMEDIATELY after the reveal, within the
~200 ms of the widen; the fling must keep its momentum (a `scrollTop` write of a widen step can
cancel it). If it stops dead, the step must also wait for the scroll to settle.

**Next, by the profile of the reveal-first open** (`--scene pane --profile`, readable build): the
mount itself, ~145 ms at x4 for a same-page reopen, is the template pass (~80 ms, of which the 20
bubbles ~63, `MessageTextBody` the largest share inside them) and the mount's effects (~60 ms), whose
bulk is two synchronous layout reads - `publishComposerHeight`'s first `offsetHeight` (~22 ms) and
`observeThreadGrowth`'s first `threadReach` (~16 ms) - plus that observer's `MutationObserver` follow
(~31 ms), which reads layout again after every flush of the entry.
Moving those reads to a `ResizeObserver`'s first callback (after layout, as `watchClampOverflow` did
in #2926) is the next candidate; it touches the thread's anchor mechanism, so it needs the
media-frame bench beside this one. **Measured 2026-11-08 and refuted - see the next subsection.**

### The mount's layout reads, moved and measured: the layout is paid anyway (2026-11-08)

**What was tried** (a variant, built and benched, not shipped): `observeThreadGrowth` read nothing
at setup nor in its `MutationObserver` while `entering` (its baseline marked stale, re-seeded in the
observer's next callback, the scroller re-observed to guarantee one), and `publishComposerHeight`
published its first value from its `ResizeObserver`'s first callback instead of the mount.

**The instrument gained what the CPU profile lacks:** `run.mjs` now prints the engine's own
counters per open (`Performance.getMetrics`: layouts and style recalculations, and their time,
whoever triggered them) and counts every window `error` event as an engine warning (a
`ResizeObserver` loop error is one, and neither `console.*` nor the `Log` domain reports it). A CPU
profile books a forced layout to the JavaScript that read: remove that read and the same layout is
booked to the NEXT reader - the composer's textarea sizing, the chat chrome's `--chat-header-height`
publish, and the entry fill's own measure (`fillViewportThenPin`), which must read. The "~60 ms of
effects" of the profile above is the pane's one necessary layout and style pass, attributed to
whoever read first.

**Measured** (medians, this workstation, variant vs `origin/main` interleaved run by run; 9 runs per
arm at CPU x4, 7 at x1; ms from the gesture):

| scene, CPU | open | gesture task | reveal | layouts (ms) | style recalcs (ms) | rows at reveal | warnings |
| --- | --- | --- | --- | --- | --- | --- | --- |
| pane, x4 | first | 278 -> 269 | 291 -> 283 | 10 (106) -> 10 (105) | 10 (33) -> 10 (32) | 20 -> 20 | 0 -> 0 |
| pane, x4 | reopen | 69 -> 60 | 78 -> 69 | 9 (11) -> 9 (11) | 9 (28) -> 9 (28) | 20 -> 20 | 0 -> 0 |
| hub, x4 | first | 201 -> 192 | 206 -> 196 | 13 (130) -> 13 (128) | 13 (42) -> 13 (41) | 20 -> 20 | 0 -> 0 |
| hub, x4 | reopen | 82 -> 79 | 84 -> 80 | 12 (15) -> 12 (16) | 12 (30) -> 12 (31) | 20 -> 20 | 0 -> 0 |
| pane, x1 | first | 53 -> 51 | 56 -> 54 | 11 (20) -> 10 (19) | 11 (6) -> 10 (6) | 20 -> 20 | 0 -> 0 |
| pane, x1 | reopen | 11 -> 10 | 13 -> 14 | 9 (2) -> 9 (2) | 9 (5) -> 9 (5) | 20 -> 20 | 0 -> 0 |
| hub, x1 | first | 37 -> 36 | 38 -> 36 | 13 (24) -> 13 (23) | 13 (7) -> 13 (7) | 20 -> 20 | 0 -> 0 |
| hub, x1 | reopen | 15 -> 15 | 15 -> 16 | 12 (3) -> 12 (3) | 12 (5) -> 12 (6) | 20 -> 20 | 0 -> 0 |

**Verdict: no layout and no style recalculation was removed, on any row.** The thread observer's
half alone moved nothing (a 9-run pane x4 pass: reopen gesture 68 vs 66 ms); the few milliseconds
of the table are the composer's half, and a ceiling run that dropped BOTH root custom-property
writes of the mount (`--chat-composer-height`, `--chat-chrome-bottom`) bought one layout and ~8 ms
of style at x4 (pane reopen 68 -> 62 ms) - the most this lead can be worth. No `ResizeObserver`
loop error either way: the composer's first write lands in the step that also observes the
composer band for the first time, a node shallower than the scroller, so the scroller's resize is
still deliverable in that step.

**Why neither half shipped.**
- **The composer's first publish stays in the mount: it is an INPUT of the entry fill.**
  `fillViewportThenPin` reads the scroller's `padding-bottom`, which IS the published height. Read
  before the publish it is the stylesheet's fallback (`6rem` or `7.5rem` + inset, against 64 px
  measured on the bench), so the fill believes the content is 30-60 px taller than it will be,
  stops short, and the reveal can land under `OLDER_TRIGGER_PX` - the one 140-group
  `loadOlderGroups` task on the reveal that #2914 removed, on exactly the one-line thread of the
  phone seed. A few ms of desktop gesture do not pay for that.
- **The thread observer's reads are where the layout is paid, not extra layouts.** Removing them
  hands the same layout to the fill's measure. Its `MutationObserver` judgement outside an entry
  must stay synchronous anyway: a widen step restores `scrollTop` by absolute assignment after its
  own `await tick()` in the same task, so a judgement deferred to the layout step always runs after
  that restore and adds the prepend's height a second time. (`loadOlderGroups` made the same write
  for the store's page until 2026-11-14; it now leaves the prepend to the observer's row anchor -
  [chat](modules/chat-thread-scroll.md).)

**Where the mount's time is, then:** the template pass (Svelte creating the rows, `MessageBubble`
and `MessageTextBody` first), and the style recalculations that each write of a measured value
back into a ROOT custom property triggers for the whole document. A next step, if any, is the
second: publish those values on the nearest element that holds every consumer instead of the
root - the consumers of each must be enumerated first. **Owed:** nothing on the phones for this
step (nothing in the app changed). The media-frame bench the paragraph above asks for is not in the
repository (only its readings are, [media-frame](media-frame.md)); the anchor did not change, so
none was owed.

### The budget reading on `1.6.8-alpha.1`, 2026-11-08: the reopen halved, the first open did not move

**Bench.** Mi 9T, the dev pre-release `1.6.8-alpha.1 (100600801)`, sideloaded; it carries the two
cuts of 2026-11-07 (#3117: the reveal paints 20 rows, `flipShown`) and the Feed-card cuts of the tab
tap. Same dev estate, rig account, `BancOuverture-1` seed and protocol as the `1.6.3-alpha.2`
reading; no network shim, CPU 1x. Evidence: `<harness-dir>/a1-bench/co-168a1/` (`runs.ndjson`).

| condition | build | n | tap>rail+salons | salon>pane | salon>msgs | switch>salons | reopen>msgs |
| --- | --- | --- | --- | --- | --- | --- | --- |
| cold, Wi-Fi, 1x | `1.6.3-alpha.2` | 4 | 529 / 669 | 414 / 455 | 918 / 966 | 174 / 206 | 330 / 365 |
| cold, Wi-Fi, 1x | `1.6.8-alpha.1` | 6 | **452** / 806 | 601 / 616 | 1041 / 1090 | 154 / 165 | 314 / 335 |
| warm, Wi-Fi, 1x | `1.6.8-alpha.1` | 3 | 284 / 343 | 267 / 317 | 317 / 605 | 170 / 205 | 330 / 352 |

(median / worst.) `click>` columns, cold: rail 314, salon msgs 958, reopen msgs 229; warm: rail 168,
salon msgs 230, reopen msgs 241. Long tasks, cold median: hub 172, salon open 464 (was 537), cached
reopen **168 (was 332)**; warm: 111, 165, 172. Probe ms, cold: 4.3 / 9.8 / 10.4. 35-38 API calls,
224 kB, one IPC call per cold run. **`Invalid keyframe` lines: 0 on all nine runs** (about 480 a
run before `flipShown`).

**Verdict.** The cached reopen's long task halved, as the desktop bench predicted, and the console
storm is gone. The first open did not follow: cold `salon>pane` reads 601 against 414 and
`salon>msgs` 1041 against 918, beyond the spread of these runs, while the salon-open long task fell
(537 -> 464). So this build spends the first open's time OUTSIDE its longest task, or before the pane
is drawn. **Owed next:** a `--chain` / `--profile-salon` run of the cold first open on this build,
to name where the ~190 ms before the pane went, before any further change to the mount. The 200 ms
budget is still met on no row.

**And on the iPhone 12:** a fling started at the earliest moment after the reveal, while the widen
may still be stepping, kept its momentum 3 times out of 3 (plus one at +150 ms) and carried a
192-message salon to its top, so the widen's `scrollTop` writes do not cancel a fling there.

### Per-bubble and per-day work, cut (2026-11-08)

**Method.** `frontend/bench/salon-mount/` on a readable build (`BENCH_READABLE=1 ... --profile`),
hub scene, CPU x4, read with `profile-summary.mjs`: the inclusive time per function across the open
(the reveal's 20 bubbles and the widen's 40). Nothing on the phone: the cold first open's profile the
section above asks for still needs the Mi 9T.

**What the profile named, before** (one open of 60 bubbles, x4, inclusive ms; a profiled run is
slower than a bare one, so this is the SHAPE):

| cost | first open | reopen | what it is |
| --- | --- | --- | --- |
| `MessageBubble`, all of it | 212 | 222 | the bubbles |
| `isEmojiOnlyText` | 33 | 17 | a NEW `Intl.Segmenter` per bubble, and the whole text split before counting, to decide the jumbomoji |
| `calendarDay` / `formatDayLabel` | 18 | 2 | three `Intl.DateTimeFormat` built per day separator, on every regrouping of the WHOLE conversation (`groupMessages` is not windowed) |
| `MessageMediaRenderer` | 1 | 10 | mounted under every TEXT bubble, where it draws nothing |
| the four closed overlays (`Modal`, `MessageMobileActions`, `MessageInfoTooltip`, `MessageEmojiPicker`) | 13 | 22 | per bubble, not moved (below) |

**What changed.**
- `emoji.ts`: ONE segmenter for the page and a lazy `graphemes` (shared with `emojiSvg.ts`, which had
  its own copy); `isEmojiOnlyText` stops at the first grapheme that is not an emoji, or at the one
  past `maxCount`. An ordinary message is answered after its first letter, whatever its length.
  Pinned: one segmenter for every call, a 50 000-character message answered.
- `dates.ts`: `calendarDay` answers the browser's own zone from the `Date` getters (no `Intl`; a
  named zone still goes through `Intl`), and `dayLabeler` names many days against one clock with one
  formatter per label shape. `groupMessages` makes one labeler per pass. `formatDayLabel` is a
  one-day labeler, so its tests pin both.
- `MessageBubble`: the media renderer is mounted only for a bubble that has an attachment.
- The bench: `--days N` spreads the salon over N days (a separator each), the `mixed` shape's senders
  are seeded in the directory (an unknown one was looked up on the bench server, a 404, a refresh
  attempt and an engine warning per open), a failed load's warning names its URL, and a temp
  profile Windows keeps locked no longer throws away the summary.

**Measured** (medians, interleaved run by run against `origin/main` at `519a5693b`, this
workstation under a heavy foreign load - the absolute milliseconds are 2-3x the 2026-11-07 tables
and swing by 100 ms run to run, so read the arms against each other, never against those tables):

| scene, shape, CPU | runs | open | gesture task, base -> this | reveal, base -> this |
| --- | --- | --- | --- | --- |
| pane, 200 rows over 200 days, mixed senders, x4 | 9 | first | 751 -> **495** | 831 -> **556** |
| same | 9 | reopen | 347 -> **125** | 377 -> **161** |
| hub, 200 rows in one day, own, x4 | 9 | first | 425 -> 350 | 433 -> 363 |
| same | 9 | reopen | 151 -> 164 | 157 -> 169 |
| hub, one day, own, x1 | 7 | first / reopen | 58 / 25 -> 55 / 23 | 60 / 25 -> 57 / 24 |

Layouts and style recalculations are unchanged on every row (same counts; this cut is script only),
rows at the reveal unchanged (20, or 10 groups plus their separators on the 200-day salon), engine
warnings 0 on both arms once the bench's own 404 was removed.

**How to read it.** A salon read for months - one separator a day - paid ~220 ms at x4 per
REGROUPING for its day names alone, on every open and every message that arrives (`groupMessages`
runs over the whole conversation, not the render window): that is the size-dependent cost, and it is
gone. On the bench seed's shape (one day, one-line ASCII messages) the gain is the per-bubble part,
~0.3 ms a bubble at x4 in the profile, inside the noise of a loaded machine.

**Not moved, and why.** The four overlays every bubble mounts closed (~0.3 ms a bubble at x4) keep
their place: they play an intro (`Modal`'s `in:fly`, the sheet's `transition:fly`) that a local
transition plays only when its OWN block is created, so mounting them on demand would drop the
animation of the first open of each. Mounting them on the bubble's first `pointerdown`/`focusin`,
before any of them can open, is the candidate; it changes when `bindHistoryOverlay` registers and
needs its own review.

**Read on the Mi 9T, `v1.6.9-alpha.1` (2026-11-09).** The release APK sideloaded, dev, `community-open.mjs --community "nse banc communaute" --runs 5 --cpu 1 --net none`, the bench account on the vault path; the community is the dev bench one of the test accounts (one salon `general`; not the `BancOuverture-1` seed, so it is NOT the table above's shape and the two are not compared). Medians over five runs, worst in brackets, ms:

| milestone | cold | warm (HOME, 10 s, resume) |
| --- | --- | --- |
| tap Communautes to the rail | 434 (723) | 332 (449) |
| tap to the target community's salons | 782 (1095) | 545 (818) |
| tap a salon to the pane (composer) | 368 (519) | 291 (328) |
| tap a salon to its first bubble | **891** (1072) | **299** (558) |
| reopen of the same salon to its bubbles | 359 (377) | 370 (383) |
| other community, its first salon, to the pane | 248 (603) | 293 (645) |
| long tasks over the open | 627 (755) | 246 (573) |
| longest main-thread gap | 285 (325) | 199 (298) |
| API calls / kB | 49 / 131 | 5 / 1 |

Cold: `attach` 412 and `nav` 1459. The warm `attach`/`nav` columns (240 s) are not a reading (the tool's attach on a resume waited minutes; cause not investigated). **What this says:** the salon-open milestone is 891 ms cold and 299 ms warm at 1x, still above the 200 ms budget cold (the cold run also makes 49 API calls and holds 627 ms of long tasks over the whole open); the cached reopen is 359-370 ms in both starts, so the per-bubble cut did not move it on a salon of this size, as the note above predicted for a one-day seed. A salon spanning weeks, where the cut was expected to show (`reopen>msgs`, the cached-reopen long task), is still owed: no bench seed holds one. No before/after on the phone: the previous build was not run in the same session.

### The composer's idle warm-up ran a 60 ms task inside every first open, and what is next (2026-11-09)

**What was found.** The bench had hidden it: the page `fetch`ed `/emoji-data-fr.json` against a
server that did not serve `static/`, so the composer's `warmEmojiPicker` (2026-11-08, so after the
last phone reading above) failed at its fetch and cost nothing. With the file served, a FIRST open
shows one more long task, 51-72 ms at x4, 350-550 ms after the gesture and before the widen's steps:
the warm-up's `buildCatalog` over the ~1900 entries of the dataset. 85 % of it (7 of 8-10 ms on
desktop at x1; `sort` 0.1, the picture check ~1) was `searchTokens` folding every entry's words
(NFD, ligatures, a split) for a search box the member has not opened. It runs once per process, at
the composer's first paint, which is exactly the window the first open is measured over and the
widen is stepping in.

**What changed.**
- `EmojiEntry.words` is computed on first read, once per entry (`emojiCatalog.ts`, a memoised
  getter). Only `EmojiGrid`'s search reads it, so the catalogue the warm-up builds folds nothing, and
  a typed query folds the entries it ranks, once. Pinned by `emojiCatalog.lazyWords.test.ts`, which
  counts reads of the one dataset field only the folding touches (0 after the build, 1 after a read,
  the same array on a second read).
- `isEmojiOnlyText` answers a text without a pictograph with its regex alone: no segmenter built on
  the first bubble, no grapheme iterator per row after it. Same answer (a cluster with no
  pictograph code point cannot match, and a text with none has no such cluster); pinned by "builds no
  segmenter and pulls nothing for a text without a pictograph" in `emoji.test.ts`.

**Measured** (`frontend/bench/salon-mount`, pane scene, 200 one-line own rows, x4, 9 runs
interleaved against `origin/main`; a desktop V8 - a SHAPE, not the Mi 9T):

| open | gesture task, base -> this | reveal | long tasks after the gesture, base -> this |
| --- | --- | --- | --- |
| first | 288 -> **279** | 303 -> **294** | 1 task, **70 ms** -> **0** (the median of nine; one run of nine kept a 50 ms task) |
| reopen | 70 -> 66 | 80 -> 75 | 0 -> 0 |

Layouts and style recalculations are unchanged (111 ms / 36 ms on the first open, both arms). The
gain on the phone is the same task, which the Mi 9T runs at its own speed (4-6x slower than this
workstation's x1 for script), so a task in the 60-150 ms range that no longer sits in the first
open's window. **Owed on the Mi 9T, with the next pre-release:** `community-open.mjs`, cold, long
tasks inside the salon open and `salon>msgs`; the first-open `salon>pane` that read 601 against 414
on `1.6.8-alpha.1` pre-dates the warm-up and is still unexplained.

**The bench now serves `static/`** for a root-relative fetch of the app's own (`/emoji-data-*.json`)
and prints the long tasks AFTER the gesture next to the longest one. The 72 engine warnings of a
first open are the emoji SVGs the bench does not serve (`/emoji/<hash>/*.svg`, 404): a bench gap, not
an app defect, and the same on both arms.

**Where the rest of a first open's cost is (profile of the same scene, x4; nothing here is fixed).**
- The first open's LAYOUT is 111 ms of its 279, against 12 ms for the reopen of the same page: the
  second open hits the engine's text-shaping caches for the same strings. It is paid by whoever
  reads layout first (`pullToRefresh`'s `scrollTop` read in `syncMoveBinding`, then
  `publishComposerHeight`): this is the finding of 2026-11-08 again, and moving the read moves the
  cost. Fewer or shorter text runs in the first frame is the only lever left on it.
- The 20 bubbles are ~140 of the 290 ms inclusive, flat: no function above 9 ms self (Svelte's
  `append`, `update_reaction`, then `alternate_3`/`alternate_2` of `MessageBubble`).
- `Icon` (`@lucide/svelte`) is ~30 ms inclusive on the hub's first open: each icon spreads its
  attributes through Svelte's `get_attributes`/`get_setters`. A bubble or row icon drawn as a plain
  inline SVG is the candidate, to be counted (how many icons does a first open mount?) before it is
  built.
- Ordered next steps: (1) the four closed overlays per bubble, mounted on first intent (above;
  built 2026-11-17, [below](#the-four-closed-overlays-mounted-on-first-intent-2026-11-17));
  (2) the `Icon` count and cost ([done 2027-01-02](#the-icon-count-and-the-one-icon-that-was-per-row-2027-01-02)); (3) the Mi 9T first-open reading that names the 190 ms before the
  pane on `1.6.8-alpha.1`, which no desktop bench can.

### The four closed overlays, mounted on first intent (2026-11-17)

**What changed.** Step (1) of the list above. `MessageBubble` mounts the reaction picker, the info
panel, the actions sheet and the delete confirmation under `{#if overlaysMounted}`, which turns true
on the bubble's first `pointerdown` or `focusin` (capture phase, on the bubble's root) and stays true
for the bubble's life. Every opener - a tap, a hold, a right-click, a toolbar button, the video
chip, a key on the focused bubble - starts with one of those events, in an EARLIER event than the
open, so the overlay is mounted closed first and its local intro still plays (Svelte plays a local
transition only when its own `{#if}` is created after its parent has run; the reason the "Not
moved" note above refused a plain `{#if open}`). The open states are part of `overlaysMounted` too,
as a guarantee and not a path: an open with no intent before it (an assistive-technology click, a
test's `.click()`) still draws its overlay, without the intro. Nothing else moves:
`bindHistoryOverlay` in the sheet now registers at the first intent instead of at the mount, both
times closed, so the history stack sees the same entries. A first touch on a bubble while
scrolling mounts that one bubble's four, once, outside any open. Pinned by
`MessageBubble.overlaysOnIntent.svelte.test.ts` (none mounted with the bubble, all four on a
pointerdown or a focusin, once, and on an open with no intent).

**Measured** (`frontend/bench/salon-mount`, 200 one-line own rows, x4, 9 runs interleaved against
`origin/main` at `0ac9830b9`, this workstation shared with other sessions - the arms against each
other only):

| scene | open | gesture task, base -> this | reveal | long tasks after the gesture |
| --- | --- | --- | --- | --- |
| hub | first | 487 -> 434 | 502 -> 449 | 3 (254 ms) -> 1 (104 ms) |
| hub | reopen | 174 -> 166 | 183 -> 171 | 2 (214 ms) -> 3 (209 ms) |
| pane | first | 511 -> 512 | 562 -> 530 | 2 (217 ms) -> 3 (181 ms) |
| pane | reopen | 106 -> 109 | 144 -> 130 | 3 (195 ms) -> 1 (70 ms) |

Layouts and style recalculations are unchanged (same counts on every row). The run-to-run spread on
this machine was 100-400 ms, so the profile's estimate (~0.3 ms a bubble at x4, 60 bubbles once the
widen has run) is the size of the gain and these medians only say it is not negative. **Owed on the
Mi 9T** with the next pre-release: `community-open.mjs`, cold and warm, `salon>msgs` and the long
tasks inside the salon open, against the `1.7.0-alpha.7` reading taken in the same sitting.

### The icon count, and the one icon that was per row (2027-01-02)

**The count** (`frontend/bench/salon-mount`, hub scene, which now reports every `@lucide/svelte`
icon at the reveal, by name): the hub's first open held 18, of which **one** was inside a message
row (the own last message's sent check; none with another sender's rows), 10 were the `#` of the
nine salon rows plus the header's, and 7 the header and composer chrome. A bubble draws no icon by
default, so there is nothing per bubble to cut. The salon row is the one place an icon is drawn once
per row.

**Its cost was measured, and the icon is kept.** A trial drew the row's `#` or lock as a static
inline SVG (hub scene, CPU x4, 9 runs interleaved against the unchanged build, a desktop V8: a
SHAPE, not the Mi 9T), drawing the hub (rail and salon rows), median:

| salons per community | `@lucide/svelte` (kept) | inline SVG (refused) |
| --- | ---: | ---: |
| 9 | 228 ms | 206 ms |
| 40 | 322 ms | 261 ms |

About 1.5 ms per row at x4. That does not buy an exception to the `@lucide/svelte` only rule, so no
code changed. The row already passes only a constant `size`, and no cheaper variant inside the rule
was found. The tap to the salon itself did not move by more than the noise. The bench also takes
`--salons N`, and its Vite config now applies the app's transcription compile switch (without it the
page threw on load).

## 7. Not measured, and owed

- **A CPU profile of the warm resume at 4x** (blocker 5's 2 s before the tap is handled):
  `Profiler.start` on the same socket during the resume, as the 2026-10-13 page did.
- **iOS.** The same protocol needs the WKWebView inspector; the bench iPhone runs TestFlight builds.
- **The MLS delivery and the WebSocket on a slow link** - the shim does not reach them; the shaping
  proxy on the local estate does.
- **What a read-only Pixel 6a capture would add**: the same chain on a 15.5 MB production state
  and a production-sized account (dozens of salons, 60-70 readers per message), which no bench
  account has. Ask the user to (1) close Canari from the recent apps, (2) wait 10 s, (3) open it,
  tap "Communautes" as soon as the bar shows, (4) open the salon they read most, (5) back, another
  community, its first salon, (6) back, the first salon again; then "Enregistrer le journal" in
  Settings > A propos. With USB debugging already on, an agent may only READ: `adb logcat -v epoch
  --pid <canari pid>` during the gestures and, if the store build exposes no inspectable WebView,
  the exported log alone (its `[A] refresh✓`, `[INIT] MLS ready`, `[WORKSPACE-LOAD]` and `[API]`
  lines carry the chain of section 3). Nothing is installed, driven or signed in.

### The tab tap's boot work, named: Feed cards, not boot (2026-11-02)

A `--profile` of a cold tab tap (1.6.0, Mi 9T at 1x CPU, three runs, read with
`tools/cold-start/profile-summary.mjs --sources` against the dumped chunks) puts the ~155 ms of
"boot work" next to the tap in two groups.

- **On the tap's critical path, and moved:** the Feed's `PostCard`s, mounted by the tap itself.
  Emoji segmentation (`splitEmojiText` through `Intl.Segmenter`) about 52 ms, the first
  `scrollHeight` read of `watchClampOverflow` (a forced style + layout per card, interleaved with
  the next card's writes) about 43 ms, markdown lexing about 23 ms.
- **Overlapping the tap only because the bench taps early, and NOT moved:** MLS
  `syncGroupCachesFromNative` 24 ms, `apiFetch` + plugin-http about 53 ms, the gateway 10 ms,
  `reconcileSendRatchets` about 6 ms. They end with the vault unlock; a person's first tap comes
  later. Moving them later would delay `whenMlsReady()`.

What changed: `splitEmojiText` returns at once for an all-ASCII string (the shape that cannot hold
an emoji picture; a test runs every code point 0..127 and CRLF through `emojiSvgSrc` to pin it),
and `watchClampOverflow` takes NO read inside the mount: the ResizeObserver's first callback is
the first read. The browser delivers it for every newly observed box in the rendering step that
lays it out, after the rAF callbacks and before paint, so layout is already clean (the
`scrollHeight` read forces nothing, no forced layout per card) and a card mounted at any point of
the frame, even inside a rAF callback, is answered before it paints (no "Voir plus" arriving a
frame late and shifting the page by ~20 px). No timer, no batch. A first version batched the read
on `requestAnimationFrame`; review showed it shifts a card mounted from a rAF callback, so it was
dropped. Without `ResizeObserver` (server rendering) nothing is watched.

**Ordering kept, untouched:** F2 (the key-group step waits on `whenMlsReady()`) and F3
(`loadChannelHistory` fetches at once, decodes only after `whenSalonEntryDecided`). No MLS or API
call moved, so the existing F2/F3 tests still pin them. The observer-first read is pinned by
`clampOverflow.test.ts` (nothing read while mounting, answered on the first callback, teardown
disconnects) on a stubbed ResizeObserver (`src/test/resizeObserverStub.ts`).

**The instrument:** each frame the harness runs a predicate per watcher; its cost used to land in
the booked number. `community-open.mjs` now times that loop and the report books it as
`probe ms, hub open / salon open / cached reopen`, separate from the open's own time. **The
`tap>` and `click>` columns still INCLUDE that cost** (it is reported beside them, not subtracted);
read the probe columns to correct a number.

Owed: the Mi 9T before/after, after the next pre-release.

## 8. Evidence

`<harness-dir>/a1-bench/r1014-community-open/` (off the repository):
`runs.ndjson` (one row per run with its console, API calls, requests, long tasks and logcat),
`report.txt`, `batch1.log`, and `discarded/` - the rows taken before two instrument defects were
fixed (a nested `window.fetch` wrapper that recorded and delayed some calls three times, and the
warm flow tapping a Feed tab a salon open hides). Instrument defects fixed on the way:
`forwardDevtools` took the FIRST debuggable WebView socket listed, and the Mi 9T listed four
(three other apps); it now takes the one named after the app's pid.

See also: [cold-start](cold-start.md), [notification-to-conversation-latency](notification-to-conversation-latency.md),
[offline-and-weak-network](offline-and-weak-network.md), [chat](modules/chat.md).
