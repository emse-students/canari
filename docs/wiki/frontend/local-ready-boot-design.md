# The `localReady` boot state - design for WP-W3 (2026-12-29, amended 2027-01-01 after a deep review, reversible, NOT built)

**Status: design for a second review. No code.** It turns the diagnosis of
[offline-and-weak-network 10.3](offline-and-weak-network.md#103-wp-w3-the-first-list-render-depends-on-the-wasm-only-by-order-and-the-order-is-the-session)
into a build plan. Goal ([local-first-ui](local-first-ui.md), owner 2026-11-10): the conversation list draws from
local state while the WASM, the gateway socket and the replay are still on their way. Charter: principle 2 (the
essential is never lost: nothing here may let a send or a decrypt run before MLS is ready), principle 7.

The 2027-01-01 review approved the first version WITH changes. Every change is folded into the sections below
(exits: 2.2, ticket: 2.4, removals: 2.5, composer: 3, table columns: 2.3, ring: 3, merge writes: 2.4) and each
claim about the code is cited, because a claim made from memory is what the review found wrong in two places (3).

## 1. What the list needs, and what it waits for

The list's rows and last messages come from IndexedDB, opened by `getStorage`, and are decrypted by WebCrypto
with the device key: no WASM. Today it waits for `ctx.setIsLoggedIn(true)` (`sessionAuth.ts` ~2514), which
follows `mlsService.init` (the `mls-init-and-storage` span, ~2264-2299: the WASM download and the state decrypt),
and the page then also awaits the gateway handshake and `loadExistingConversations`
(`utils/chat/conversations.ts` ~1816), whose single entry point runs the local phase (the store read, the stubs,
the stored page) and the network/WASM phase (`getUserGroups`, the history batch, the replay) in one call. So the
wait is structural: one flag gates the page, and one function mixes two kinds of work. About 193 sites in 45
files read `isLoggedIn` (`ChatBackgroundService.svelte` 44, `MainChatPage.svelte` 29, `sessionAuth.ts` 21,
`useChatSession.svelte.ts` 10, the rest single digits).

**Correction to the first version.** That function does not `clear()` the map: it prunes the rows the store no
longer holds (~1886-1900) and rebuilds the rest; the only `clear()` of the map is the sign-out's
(`sessionAuth.ts` ~4790). What "clear and rebuild" removed is listed in 2.5.

## 2. The proposal

### 2.1 A `bootPhase` that replaces the boolean's role, not the boolean

Values, in order: `signed-out`, `localReady` (device key known, storage open, no MLS), `securing` (MLS init
running, see 2.2), `mlsReady` (today's `isLoggedIn === true`), plus the terminal `mls-failed`. The boolean stays
as `bootPhase === 'mlsReady'` so no existing reader changes meaning; a new derived `isLocalReady` is
`bootPhase === 'localReady' || 'securing' || 'mlsReady' || 'mls-failed'`. `localReady` is set in `sessionAuth.ts`
after `ctx.setStorage(...)` (~2423), which is after the device key is read (~2399-2413), never from a component.
`mlsService.init` and the storage open run CONCURRENTLY today (`mls-init-and-storage`), so `localReady` may be
reached before or after init ends; the phase is then `mlsReady` directly and `localReady` is never shown, which
is the existing path unchanged.

### 2.2 Every exit of the phase, and the order on each

The phase only moves forward within a session; it leaves `localReady`/`mlsReady` by exactly these exits, each
a named transition, and EVERY ONE drops the phase to `signed-out` (or `mls-failed`) BEFORE the store is closed
or erased. Reason: a read throwing inside the reactive graph is permanent until a reload
([architecture](architecture.md#an-uncaught-error-in-the-reactive-graph-is-permanent-until-a-reload-so-boundaries-are-placed-by-blast-radius)),
and a list drawn from the store at `localReady` reads the store the exit is about to close. So the list UNMOUNTS
(the phase flips, a synchronous state write) first; `close()` and the erase come after.

| Exit | Site | Transition | What must come first |
| --- | --- | --- | --- |
| Wipe of a revoked device | `endAccountSessionLocally`, `sessionAuth.ts` ~860 | `any -> signed-out` (`wipe`) | the phase write moves ABOVE `getStorage()?.close()` and the erase: today `eraseAccountRecordsLocally` runs first (~847) and `setIsLoggedIn(false)` last (~860), which is fine while only MLS readers watch the flag and wrong once the list does |
| Login failed after going live | catch of the login, `sessionAuth.ts` ~3479 (`thisLoginWentLive`) | `mlsReady -> signed-out` (`login-failed`), or `-> mls-failed` for an init failure (below) | the reconnect rung is cleared (~3474) and the phase drops BEFORE `resetMls()`/`clearDeviceKey` (~3481-3484); a device restarted as new (`restartsAsNewDevice`) drops to `signed-out` like any other |
| Teardown | `tearDownLiveSession`, `sessionAuth.ts` ~4781 | `any -> signed-out` (`sign-out`) | it already writes the flag (~4781) before `cb.conversations.clear()` (~4790); the storage close the sign-out performs must stay AFTER the flag, and a test pins the order |
| Session expired | `sessionConnection.ts` ~229 | `mlsReady -> signed-out` (`expired`) | the state persister ends first (it does today, ~215-222); the list unmounts, then `gotoLoginAfterExpiry` |

**A failed MLS init is its own terminal state, `mls-failed`, never "securing" for ever.** The login catch
(`sessionAuth.ts` ~3460-3480) sees a failure of `mlsService.init` (`mls-init` span) with `thisLoginWentLive`
false when init was the first to fail, and true when the phase had already reached `localReady`. Rule: the
catch moves `securing -> mls-failed`. In `mls-failed` the list stays drawn (it is the user's own stored data,
charter principle 2) with a banner that names the failure and offers the existing retry/PIN path; the composer
is disabled with the same message (it cannot promise a send); nothing retries on a clock. The codes that already
mean "sign the user out" (`isVaultRefusal`, a dead session -> `onSessionExpired`, ~3486) keep doing that and
drop to `signed-out`, so `mls-failed` is only the "the local store is fine, MLS will not start" class. A test
per exit asserts the phase value AND that the store was still open when it was written.

### 2.3 `loadExistingConversations` split into `loadLocalConversations` and `loadNetworkConversations`

The first is today's phase 1 and 1b (stubs, names, `lastMessageAt`, the stored message page: `conversations.ts`
~1816-1965 and the stored read inside phase 2, ~2139); it makes NO network call and NO `mlsService` call.
Today it passes `ctx.mlsService` to `mergeDirectConversationDuplicates` (~1822) and calls
`ctx.mlsService.notifyConversationRowsSeeded()` (~1955); both move to the network phase (the duplicate merge
needs the tree for a DM repair, and the notification only matters once a pull can run). The second is phase 2
(`getUserGroups` ~2009, history batch, replay) and MERGES into the map by conversation id.

**The classification of every `isLoggedIn` reader** is a table in this page, filled when step (a) starts. Columns:
the reader (file and line), its kind (`needs MLS`, `needs only local`, `needs the account`), **whether its BODY
reads `mlsService`** (directly or through `ensureMls()`), and the decision. It covers components, stores,
composables AND EFFECT TEARDOWNS: an `$effect` that reads `isLoggedIn` also runs its cleanup when the flag
falls, and a cleanup that reads `mlsService` after the WASM state was reset (`ctx.resetMls()`) is the same
permanent throw as a read in the graph. The rule the column enforces: **a reader that moves to `isLocalReady`
must have `no` in the MLS column, its cleanup included**; a `yes` stays on `mlsReady`. The default for an
unclassified reader is `needs MLS`, so a miss costs speed, never correctness.

### 2.4 One local write, guarded by a session ticket; the network phase depends on it

`loadLocalConversations` writes the map ONCE per session and never clears it. It is a session-scoped write,
so it takes a TICKET before it reads the store and checks it before it writes, exactly as
`keyGroupConvergence.ts` does (`convergenceTicket` takes `{ session: sessionsEnded, ... }`, ~85-113; the record
is dropped when `sessionsEnded` moved): a local load that resolves after a sign-out or an account switch must
write nothing, or it would draw the previous account's rows into the next session. The ticket counter is the
same kind of value, bumped at every exit of 2.2, and it is compared, never a clock.

The network phase takes the local phase's PROMISE as a data dependency: `loadNetworkConversations` is
`await localLoaded` then its own work, so it cannot merge into a map the local phase has not written (that
would be a race, and a race that heals is still a defect). Two loads never overlap: a Welcome restore
mid-session calls the pair in the same order.

The merge writes ONLY CHANGED ROWS: for each id the phase compares the new fields with the row in the map and
calls `set` only when something differs (and only the changed fields, as the kept-row path at ~1908-1935 already
does: what the live row carries wins, only what it lacks is read back). A wholesale `set` per row would
re-trigger every tile's reactive read and flicker the list for nothing.

### 2.5 What the old rebuild removed by omission, and the verdict that covers each

The prune at `conversations.ts` ~1886-1900 deleted every map row the store did not hold (except salons, and rows
written after the store was read). With a merge, that removal is gone unless stated. Each case, and who owns it
after the split:

| Removal | Who removes it now |
| --- | --- |
| A community left, a salon deleted on another device | Rows of a salon are never removed by this restore (`isChannelConversationId` is kept at ~1893); the community load prunes them (`useChannelWorkspaces.svelte.ts` ~1122, ~2748, ~2789, ~3238). Unchanged |
| A DM blocked or hidden | `groupActions.ts` ~1132 deletes the map row first, then the store (the comment there: "the map first, then the writes in flight, then the store"). The map already lacks it; nothing to prune |
| A group retired or purged by this tab | `purgeConversation`, `conversations.ts` ~688-694, same order: map, then store |
| A group deleted or left and the store row removed by ANOTHER tab, the push service or the native drain | the only case the prune alone caught. `loadLocalConversations` KEEPS the same prune, keyed on the STORE (`rowsBeforeRead`, ~1820), not on the server; it runs on the FIRST load (an empty map: a no-op) and on a later restore. So a row absent from the store is still dropped |
| A group absent from the server's answer (deleted by a peer, we were excluded, never existed) | `discoverMissingGroups` (`actions.ts` ~1330) applying `decideAbsentGroupFate` (`groupLifecycle.ts` ~104): `purge` when the server confirms absent, `markRemoved` on a tombstone or an exclusion, `keep` only on doubt (network unknown, stale snapshot). It runs in the connection pass, after `mlsReady`, as today |
| A previous account's rows held in memory across a re-login on the same page | the sign-out `conversations.clear()` (~4790), plus the ticket of 2.4 |

**The network merge removes nothing and keeps nothing on the server's word: it never reads the server's answer
as a reason to keep a row.** A row is removed ONLY by one of the owners above. The merge therefore has one
test that the first version lacked: **a row present locally and absent on the server is NOT kept** - a local
list with conversation A and B, a server answer with B only, the verdict `absent` confirmed for A: after the
connection pass A is purged (not merged back, not left as a ghost of the local read), B stays, and with the
verdict `unknown` (network doubt) A is kept and said so. Together with the union test of 4.1 this pins both
directions: the merge never deletes, and never resurrects.

## 3. What the user sees, and what must refuse

- The list and a stored thread draw at `localReady`. The connection ring
  ([offline-and-weak-network](offline-and-weak-network.md#the-connection-ring-owner-2026-11-11)) says
  "no connection": it is a CONNECTIVITY signal. **It is NOT reused for "MLS not ready"**: a device that is
  online and still loading the WASM would be shown as offline, a false statement that sends a user to check
  their wifi. `securing` gets its own, calm marker on the composer (below) and nothing on the ring; `mls-failed`
  gets its banner (2.2).
- **The composer's enqueue path must call nothing on `mlsService`, and the flush must key on `mlsReady`. The
  first version asserted the first half without evidence, and the code says three different things:**
  1. `sendChatMessage` (`utils/chat/messaging.ts` ~1238-1372) reads no `mlsService` between its entry and its
     `enqueueOutboxMessage` (~1372) except through `deps.confirmSelf` for a "Mes notes" row (~1255), which
     checks the MLS tree: **that row type must keep the composer disabled until `mlsReady`**, every other
     kind queues.
  2. The controller's `enqueue` (`utils/chat/outbox.ts` ~5919) writes the durable row and then calls
     `runFlush()` itself (~6008, ~6022). `enqueueOutboxMessage` REJECTS with `no active outbox controller`
     while none is registered (~6497), and the controller is registered at `sessionAuth.ts` ~2663, AFTER
     `setIsLoggedIn(true)` (~2514). So the claim "the outbox already accepts before MLS" is **false
     today**: before `mlsReady` nothing accepts. The build therefore registers the controller at `localReady`
     (the queue only needs `storage` and `deviceKey`, both known then: `makeOutboxDeps`, ~500), or the
     composer queues through a separate durable write. Recommendation: register at `localReady`.
  3. **Once it accepts early, the flush is the hazard.** `runFlush` reads `mlsService`
     (`waitForMessageQueueIdle`, ~4232; `getGroupMeta`/`isGroupActive`, ~3426/3486; `sendMessage`, ~3621) and is
     gated only by `canFlush = !isOfflineSession() && !isIdentitySplit()` (`sessionAuth.ts` ~510): **nothing
     there keys on `mlsReady`**, and `enqueue`, `connectivity.onReconnect` and `visibilitychange` all call it. The
     flush would start a send before the WASM exists. The change: `canFlush` gains `&& bootPhase ===
     'mlsReady'` (a gate, as its own doc says: "a gate answers may I send, a trigger answers now", ~6472), and
     the trigger stays the one that already exists, `sessionAuth` after `initializeConnection`, which is at
     `mlsReady`; the early `enqueue` flush then logs `[OUTBOX] Flush skipped - session not ready to send yet.`
     (~4161) and the row waits. No new trigger (a fifth one has to be argued for, ~6455-6476). Tests: an enqueue
     at `localReady` writes the row and calls `mlsService` zero times (a stub that throws on any method); the
     flush at `localReady` sends nothing; at `mlsReady` the row is sent once, in queue order.
  The `BaseMlsService` barrier the first draft pointed at (~3388-3394) is the inbound pipeline's guard, not a
  readiness gate, and is not relied on.
- Opening a thread whose newest messages need a replay shows the stored page and the existing "catching up"
  line; nothing decrypts through the WASM before `mlsReady`.
- Sign-out and the PIN gate are untouched: `localReady` begins after them.

## 4. Risks to review before any code

1. **The merge.** A row that flickers or vanishes when the network phase merges. Gate: a test replays a stored
   list and a server list with one conversation each side and asserts the union, in order, with no
   intermediate empty frame, plus the absent-row test of 2.5.
2. **A reader that draws sensitive state at `localReady`** (a settings page reading the MLS state). The
   classification table (2.3) is the control; the default-to-MLS rule bounds a miss.
3. **`ChatBackgroundService.svelte`** holds 44 reads and starts services on login. It is the likeliest place
   for a service to start too early; each effect keeps `isLoggedIn` unless the table moves it, and its cleanups
   are in the table.
4. **Two tabs and the leader election.** A follower tab shows the list from the same IndexedDB at `localReady`;
   the leader keeps the socket. No change to the election. The follower's flush is already refused by the leader
   gate; `canFlush` adds the phase.
5. **A signed-in device with no stored list** (first install after login): `localReady` shows the empty state
   the offline session already shows; the network phase fills it. No new empty state.
6. **An exit during the local read.** The ticket of 2.4 makes a late local load write nothing; the phase drop of
   2.2 makes the list unmount before the store closes.

## 5. Measurement that closes it

The number is the one the chantier uses: the first paint of the list on a throttled link, before and after, in
the [audit method](weak-network-audit-2026-11-10.md#1-method-and-what-it-cannot-see), on a signed-in rig (the rig
of 2026-10-09 was unauthenticated, which is why 10.3 stopped at a diagnosis). Expected: the list at the end of the
JS download (about 23 s on Slow 3G in the 2026-10-09 trace) instead of after the WASM, the socket and the replay.

## 6. Build order, when the review passes

(a) the `bootPhase` plus the classification table and the exit order of 2.2, no behaviour change (every reader
keeps `mlsReady`, the phase write merely moves above the store close); (b) the split of
`loadExistingConversations` with the ticket, the data dependency and the merge tests (union, absent row,
changed rows only) first; (c) the controller at `localReady`, `canFlush` keyed on `mlsReady`, the enqueue and
flush tests of 3; (d) move the list and the stored-thread reads to `isLocalReady`, then the composer's "securing"
state and the `mls-failed` banner; (e) the Mi 9T and throttled-dev reading. Each step is its own commit; (a) and
(b) are safe to land alone.
