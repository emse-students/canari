# The `localReady` boot state - design for WP-W3 (2026-12-29, amended 2027-01-01 twice, reversible, NOT built)

**Status: design for a third review. No code.** It turns the diagnosis of
[offline-and-weak-network 10.3](offline-and-weak-network.md#103-wp-w3-the-first-list-render-depends-on-the-wasm-only-by-order-and-the-order-is-the-session)
into a build plan. Goal ([local-first-ui](local-first-ui.md), owner 2026-11-10): the conversation list draws from
local state earlier than `setIsLoggedIn(true)`, without waiting for the rest of the login. Charter: principle 2
(the essential is never lost: nothing here may let a send or a decrypt run before MLS is ready), principle 7.

**Decision taken by the lead during the owner's absence (2027-01-01, reversible): the anchor stays at
`sessionAuth.ts` ~2423, AFTER `mlsService.init` and the storage open have settled.** A `localReady` before the
WASM would extend the owner's F1 decision of 2026-10-12 (the landing preview) and raise the native-mirror fork
question; neither is the lead's to settle. The first drafts promised "before the WASM"; that promise is
withdrawn (section 5 restates the gain). The `securing` and `mls-failed` values of the earlier draft are
deleted: with the anchor after init, a failed init never reaches `localReady`, and the login catch already
handles it.

## 1. What the list needs, and what it waits for

The list's rows and last messages come from IndexedDB, opened by `getStorage`, and are decrypted by WebCrypto
with the device key: no WASM. Today it waits for `ctx.setIsLoggedIn(true)` (`sessionAuth.ts` ~2514), which
follows `mlsService.init` (the `mls-init-and-storage` span, ~2264-2299: the WASM download and the state decrypt),
and the page then also awaits the gateway handshake and `loadExistingConversations`
(`utils/chat/conversations.ts` ~1816), whose single entry point runs the local phase (the store read, the stubs,
the stored page) and the network/WASM phase (`getUserGroups`, the history batch, the replay) in one call. So the
wait is structural: one flag gates the page, and one function mixes two kinds of work. About 193 sites in 45 files read `isLoggedIn`.

That function does not `clear()` the map: it prunes the rows the store no longer holds (~1886-1900); the only
`clear()` is the sign-out's (~4790). What the prune removed is listed in 2.5.

## 2. The proposal

### 2.1 A `bootPhase` that replaces the boolean's role, not the boolean

Values, in order: `signed-out`, `localReady` (device key known, storage open, MLS state loaded, but the login
not yet live), `mlsReady` (today's `isLoggedIn === true`). The boolean stays as `bootPhase === 'mlsReady'` so no
existing reader changes meaning; a new derived `isLocalReady` is `bootPhase !== 'signed-out'`. `localReady` is
set in `sessionAuth.ts` right after `ctx.setStorage(...)` (~2423), never from a component; `mlsReady` is the
existing `setIsLoggedIn(true)` (~2514). The window between them is what the page gains (section 5): device
binding (~2440-2450), `hydrateDistributionGroups` (~2465), the push-join takes, `auth-token-final` (~2499), and
after the flag the handshake, `getUserGroups` and the replay.

### 2.2 Every exit of the phase, and the order on each

The phase only moves forward within a session and leaves it by exactly these exits. EVERY ONE does the same five
things, in this order: (1) drops the phase to `signed-out`, (2) clears the conversation map, (3) unregisters the
outbox controller, (4) retires the restore generation (2.4), and only then (5) closes or erases the store.
Reason: a read throwing inside the reactive graph is permanent until a reload
([architecture](architecture.md#an-uncaught-error-in-the-reactive-graph-is-permanent-until-a-reload-so-boundaries-are-placed-by-blast-radius)),
and a list drawn at `localReady` reads the store the exit is about to close.

**`thisLoginWentLive` is set only at ~2515, so the exits BEFORE the flag are new territory** (today they
never had a raised phase to drop): `localReady -> signed-out` for each of them.

| Exit | Site | Transition |
| --- | --- | --- |
| Wipe of a revoked device | `endAccountSessionLocally`, `sessionAuth.ts` ~860, reached from `resetDeviceAsFreshImpl` (~818) | `any -> signed-out`. The phase write goes ABOVE `ctx.resetMls()` (~857) and `getStorage()?.close()`, and above the erase (`eraseAccountRecordsLocally`, ~847); today the flag falls last |
| Login failed after going live | catch of the login, ~3479 (`thisLoginWentLive`) | `mlsReady -> signed-out`; the phase drops before `ctx.resetMls()` (~3481) and `clearDeviceKey`; a device restarted as new (`restartsAsNewDevice`) is the same |
| Login failed BEFORE going live, after `localReady` | the same catch, `thisLoginWentLive` false: a throw between ~2423 and ~2514 - `stopIfSignedOut` (~2451, ~2473, ~2503), the device-binding refusal that wipes through `resetRefusedDeviceImpl` (~2445-2448), `LoginStoppedForPromotionError` (~2511), the `auth-token-final` wait (~2499) | `localReady -> signed-out`. This catch does NOT write the flag today (`if (thisLoginWentLive)`, ~3474); the phase drop is unconditional, the flag write stays conditional |
| A sign-out during a login | `endSessionImpl`, branch "signed out during a login" (~4855-4869): it retires the MLS client and returns, and does NOT call `tearDownLiveSession` | `localReady -> signed-out`: the branch gains the five steps (it is the only exit that reaches neither the login catch nor the teardown) |
| Teardown | `tearDownLiveSession`, ~4781 | `any -> signed-out`; the flag already falls (~4781) before `cb.conversations.clear()` (~4790); the phase rides the same write and the store close stays after it |
| Session expired | `sessionConnection.ts` ~229 | `mlsReady -> signed-out`; the state persister ends first (~215-222), the list unmounts, then `gotoLoginAfterExpiry` |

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
must have `no` in the MLS column, its cleanup included**; a `yes` stays on `mlsReady`. The default for an unclassified reader is `needs MLS`.

### 2.4 One local write, guarded by the restore generation; the network phase depends on it

`loadLocalConversations` writes the map ONCE per session and never clears it. It is a session-scoped write, so
it must not land after its session ended: a late local load would draw the previous account's rows into the
next session. **The guard is the existing `RestoreGeneration`, not a new ticket** (`useConversations.svelte.ts`
~1645-1700, `invalidateRestores` ~1803-1830): the load captures the generation before it reads the store and
checks `gen.retired` before it writes, as the restore chain already does (~1711, ~1730, ~1760). Step (4) of
every exit in 2.2 retires the generation, so the guard and the exits are one mechanism. (Precedent: the `sessionsEnded`
counter of `keyGroupConvergence.ts` ~85-113, the same idea.)

The network phase takes the local phase's PROMISE as a data dependency: `loadNetworkConversations` is
`await localLoaded` then its own work, so it cannot merge into a map the local phase has not written (that
would be a race, and a race that heals is still a defect). A Welcome restore mid-session calls the pair in the same order, behind the chain's slots.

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
| Two rows of one DM (the duplicate fold) | `mergeDirectConversationDuplicates` (`conversations.ts` ~1395-1440, called at ~1822) folds a duplicate pair into one: the folded row is removed in the order of `groupActions.ts` ~1129-1132 - map delete first, then the writes in flight, then the store. It reads the tree (`ctx.mlsService`), so it runs in the NETWORK phase (2.3); the local phase shows both rows until then, and the test of 2.5 pins that the fold leaves ONE |
| A previous account's rows held in memory across a re-login on the same page | the sign-out `conversations.clear()` (~4790), plus the generation of 2.4 |

**The network merge removes nothing and keeps nothing on the server's word: it never reads the server's answer
as a reason to keep a row.** A row is removed ONLY by one of the owners above. The merge therefore has one
test that the first version lacked: **a row present locally and absent on the server is NOT kept** - a local
list with conversation A and B, a server answer with B only, the verdict `absent` confirmed for A: after the
connection pass A is purged (not merged back, not left as a ghost of the local read), B stays, and with the
verdict `unknown` (network doubt) A is kept and said so. A third case pins the fold: a duplicate DM pair in the store ends as one row after the network phase. Together with the
union test of 4.1 this pins both directions: the merge never deletes, and never resurrects.

## 3. What the user sees, and what must refuse

- The list and a stored thread draw at `localReady`. The connection ring
  ([offline-and-weak-network](offline-and-weak-network.md#the-connection-ring-owner-2026-11-11)) is a CONNECTIVITY
  signal and is NOT reused for "MLS not ready": an online device would read as offline. The window to `mlsReady`
  is short (section 5) and needs no marker: a send queues, a salon or "Mes notes" composer is disabled with the
  existing unavailable treatment.
- **The composer's enqueue path must call nothing on `mlsService`, and the flush must key on `mlsReady`. The
  first version asserted the first half without evidence, and the code says three different things:**
  1. `sendChatMessage` (`utils/chat/messaging.ts` ~1238-1372) reads no `mlsService` between its entry and its
     `enqueueOutboxMessage` (~1372) except through `deps.confirmSelf` for a "Mes notes" row (~1255), which
     checks the MLS tree: **that row type keeps the composer disabled until `mlsReady`**, every other DM and
     group kind queues. **A salon send is NOT this path**: `queueSalonSend` (`messaging.ts` ~935-994) writes the
     echo and the unsent-salon ledger and delivers through `deliverSalonSend` and the salon send gate, which need
     the group-key runtime (`isGraineReady`, as `keyGroupConvergence.ts` `keyOf`); a salon composer therefore
     stays disabled until `mlsReady`, and the classification table (2.3) lists it as `needs MLS`.
  2. The controller's `enqueue` (`utils/chat/outbox.ts` ~5919) writes the durable row and then calls
     `runFlush()` itself (~6008, ~6022). `enqueueOutboxMessage` REJECTS with `no active outbox controller`
     while none is registered (~6497), and the controller is registered at `sessionAuth.ts` ~2663, AFTER
     `setIsLoggedIn(true)` (~2514). So "the outbox already accepts before MLS" is **false today**. The change:
     **register the controller on the level** - the first phase `>= localReady`, ONCE - and REMOVE the ~2663
     registration. `registerOutbox` is not idempotent: it disposes the active controller and builds a new one
     (`outbox.ts` ~6385), so a second registration on the same session would drop the queue's in-memory state;
     the level registration is guarded by "no controller of this session yet" and the exits of 2.2 unregister.
     `onOutboxRegistered` listeners (`messaging.ts` ~1740, the owed DM read marks) fire at the earlier
     registration and enqueue early: harmless, because the flush behind them is gated (below).
  3. **Once it accepts early, the flush is the hazard.** `runFlush` reads `mlsService`
     (`waitForMessageQueueIdle`, ~4232; `getGroupMeta`/`isGroupActive`, ~3426/3486; `sendMessage`, ~3621) and is
     gated only by `canFlush = !isOfflineSession() && !isIdentitySplit()` (`sessionAuth.ts` ~510): **nothing
     there keys on `mlsReady`**, and `enqueue`, `connectivity.onReconnect` and `visibilitychange` all call it. The
     change: `canFlush` gains `&& bootPhase === 'mlsReady'` (a gate, as its own doc says: "a gate answers may I
     send, a trigger answers now", ~6472), and the trigger stays the one that already exists, `sessionAuth`
     after `initializeConnection`, which is at `mlsReady`; an early flush logs `[OUTBOX] Flush skipped - session
     not ready to send yet.` (~4161) and the row waits. No new trigger (a fifth has to be argued for, ~6455-6476).
  The `BaseMlsService` barrier (~3388-3394) is the inbound pipeline's guard, not a readiness gate.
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
4. **Two tabs.** A follower tab shows the list from the same IndexedDB at `localReady`; the leader keeps the
   socket and the election is unchanged; `canFlush` adds the phase.
5. **A signed-in device with no stored list:** `localReady` shows the empty state the offline session already
   shows; no new empty state.
6. **An exit during the local read.** The generation of 2.4 makes a late local load write nothing; the phase drop of
   2.2 makes the list unmount before the store closes.

## 5. What it gains, and the measurement that closes it

**Honest gain (restated 2027-01-01).** With the anchor at ~2423 the list does NOT draw before the WASM: it
draws after `mlsService.init` and the storage open, and BEFORE device binding (~2440-2450),
`hydrateDistributionGroups` (~2465), the push-join takes, the `auth-token-final` wait (~2499), and, after
`setIsLoggedIn(true)`, the handshake, `getUserGroups` and the replay. The saving is those steps, not the
download. Whether it pays is a measurement: the first paint of the list on a throttled signed-in link, before
and after, in the [audit method](weak-network-audit-2026-11-10.md#1-method-and-what-it-cannot-see). If the gap
is small against the WASM, the chantier stops at step (a); moving the anchor before the WASM is the owner's
decision of the owner (F1, the native-mirror fork).

## 6. Build order, when the review passes

(a) the `bootPhase` plus the classification table and the five-step exit order of 2.2 (including the two
pre-live exits), no behaviour change (every reader keeps `mlsReady`; the phase writes merely move above the
store close); (b) the split of `loadExistingConversations` behind the restore generation, the data dependency and
the merge tests first; (c) the controller registered on the level, `canFlush` keyed on `mlsReady`, the enqueue
and flush tests; (d) move the list and the stored-thread reads to `isLocalReady`; (e) the Mi 9T and
throttled-dev reading of section 5. Each step is its own commit; (a) and (b) are safe to land alone.

## 7. The tests the build owes (the reviewer's seven)

1. One test per exit of 2.2, the two pre-live ones included (a throw after `localReady` and before the flag; a
   sign-out during a login): the phase is `signed-out`, the store was still open when the phase was written, the
   controller is unregistered, the generation is retired.
2. A sign-out during `auth-token-final` leaves an empty map and no controller.
3. A local load that resolves after the generation was retired writes nothing.
4. Union of a stored list and a server list, with no empty frame; a row absent on the server with the verdict
   `absent` confirmed is purged, with `unknown` it is kept; a duplicate DM pair folds to one row.
5. The merge sets only changed rows (a spy on the map's `set`).
6. An enqueue at `localReady` makes zero `mlsService` calls (a stub that throws on any method); a flush at
   `localReady` sends nothing; at `mlsReady` the row is sent once, in queue order.
7. The level registration is idempotent: two ticks at `localReady` and `mlsReady` leave one controller, and
   the queue survives the phase change.
