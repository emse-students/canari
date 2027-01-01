# The `localReady` boot state - design for WP-W3 (2026-12-29, amended three times on 2027-01-01, reversible, NOT built)

**Status: design for a fourth review. No code.** It turns the diagnosis of
[offline-and-weak-network 10.3](offline-and-weak-network.md#103-wp-w3-the-first-list-render-depends-on-the-wasm-only-by-order-and-the-order-is-the-session)
into a build plan. Goal ([local-first-ui](local-first-ui.md), owner 2026-11-10): the conversation list draws from
local state earlier than `setIsLoggedIn(true)`. Charter: principle 2 (nothing here may let a send or a decrypt
run before MLS is ready), principle 7.

**Two decisions taken by the lead during the owner's absence (2027-01-01, reversible).**
1. **The anchor stays at `sessionAuth.ts` ~2423**, after `mlsService.init` and the storage open settle. A
   `localReady` before the WASM would extend the owner's F1 decision of 2026-10-12 (the landing preview) and
   raise the native-mirror fork question. Section 5 states the gain honestly.
2. **`localReady` draws a READ-ONLY list.** The composer (DM, group, salon, "Mes notes") stays disabled until
   `mlsReady`; `whenSessionUp` and the held sends are unchanged; the outbox registration stays where it is
   (`sessionAuth.ts` ~2663) and `canFlush` is unchanged. Nothing is enqueued before `mlsReady`, so the earlier
   drafts' enqueue story, early controller registration, flush gate and two-tab hand-over concern are deleted.

## 1. What the list needs, and what it waits for

The list's rows and last messages come from IndexedDB, opened by `getStorage`, and are decrypted by WebCrypto
with the device key: no WASM. Today it waits for `ctx.setIsLoggedIn(true)` (~2514), which follows
`mlsService.init` (the `mls-init-and-storage` span, ~2264-2299), and the page then also awaits the gateway
handshake and `loadExistingConversations` (`utils/chat/conversations.ts` ~1816), whose one entry point runs the
local phase (store read, stubs, stored page) and the network/WASM phase (`getUserGroups`, history batch, replay).
One flag gates the page and one function mixes two kinds of work. About 193 sites in 45 files read `isLoggedIn`.
That function does not `clear()` the map: it prunes rows the store no longer holds (~1886-1900); the only
`clear()` is the sign-out's (~4790). What the prune removed is listed in 2.5.

## 2. The proposal

### 2.1 A `bootPhase` that replaces the boolean's role, not the boolean

Values: `signed-out`, `localReady` (device key known, storage open, MLS state loaded, login not yet live),
`mlsReady` (today's `isLoggedIn === true`). The boolean stays as `bootPhase === 'mlsReady'`, so no existing
reader changes meaning; `isLocalReady` is `bootPhase !== 'signed-out'`. `localReady` is set right after
`ctx.setStorage(...)` (~2423), never from a component; `mlsReady` is the existing flag write (~2514). A tile
selected at `localReady` (the landing target) opens its thread READ-ONLY from the stored page.

### 2.2 Every exit of the phase, and the order on each

The phase leaves `localReady`/`mlsReady` by the exits below. EVERY ONE does four things, in this order: (1) drops
the phase to `signed-out`, (2) clears the conversation map, (3) retires the restore generation (2.4), (4) only
then closes or erases the store. Reason: a read throwing in the reactive graph is permanent until a reload
([architecture](architecture.md#an-uncaught-error-in-the-reactive-graph-is-permanent-until-a-reload-so-boundaries-are-placed-by-blast-radius)),
and a list drawn at `localReady` reads the store the exit is about to close. With the outbox untouched there is
no controller step. `thisLoginWentLive` is set only at ~2515, so the exits BEFORE it are new territory.

| Exit | Site | Transition |
| --- | --- | --- |
| Login stopped by a sign-out, or by a promotion reload | the login catch returns EARLY through `releaseLoginStoppedBySignOut` (~1377-1403; returns at ~3420 and ~3442), before the `thisLoginWentLive` branch (~3473) | `localReady -> signed-out`: the four steps go at the TOP of the catch (before ~3398), or inside `releaseLoginStoppedBySignOut`, so no early return skips them |
| Login failed before going live (a throw between ~2423 and ~2514: `stopIfSignedOut` ~2451/2473/2503, the binding refusal through `resetRefusedDeviceImpl` ~2445-2448, `auth-token-final` ~2499) | the same catch, `thisLoginWentLive` false | `localReady -> signed-out`; the phase drop is unconditional, the flag write stays conditional (~3474) |
| Login failed after going live | catch, ~3479 | `mlsReady -> signed-out`, before `ctx.resetMls()` (~3481) and `clearDeviceKey` |
| A sign-out during a login | `endSessionImpl`, branch "signed out during a login" (~4855-4869): retires the client and returns, no `tearDownLiveSession` | the branch gains the four steps |
| A lost session | `endLostSessionImpl` (~4933-4951): stops a login in flight and may find the flag raised | the four steps, before it retires the holder |
| Teardown | `tearDownLiveSession` (~4781) | the flag falls before `cb.conversations.clear()` (~4790); the phase rides the flag, the generation is retired there, the store close stays after |
| Session expired | `sessionConnection.ts` ~215-231 | `mlsReady -> signed-out`. It MUST clear the map and retire the generation ITSELF: the sign-out that follows (`gotoLoginAfterExpiry`) finds `!isLoggedIn` and no login in flight (~4871-4884) and does neither |
| Wipe of a revoked device | `runRevokedDeviceWipe` already tears down (~1092, `tearDownLiveSession`) before `endAccountSessionLocally` (~1110); the erase is at ~842, `ctx.resetMls()` at ~857, the flag at ~860 (reached from `resetDeviceAsFreshImpl`, ~818) | the phase is already down from the teardown; a direct `endAccountSessionLocally` caller writes it above the erase, `resetMls()` and the close |

A failed MLS init needs no state: with the anchor after init it never reaches `localReady`.

### 2.3 `loadExistingConversations` split into `loadLocalConversations` and `loadNetworkConversations`

The first is today's phase 1 and 1b (`conversations.ts` ~1816-1965 and the stored read ~2139). It makes NO network
call and NO `mlsService` call: `mergeDirectConversationDuplicates` (~1822) and
`ctx.mlsService.notifyConversationRowsSeeded()` (~1955) move to the network phase. **It awaits `landingPreview`
first** (`sessionAuth.ts`: `if (landingPreview) await landingPreview;`), as the restore does today, so the
preview lands before the map is rebuilt; `landingPreviewOrder.test.ts` ~106-110 moves with it. **It holds back
the fold candidates**: direct rows sharing a peer are NOT written until the network phase rules, since the fold
needs the tree; the list shows one row or none for that peer, never two. The second is phase 2 (`getUserGroups`
~2009, history batch, replay) and MERGES into the map by id.

**The classification of every `isLoggedIn` reader** is a table filled when step (a) starts. Columns: the reader
(file and line), its kind (`needs MLS`, `needs only local`, `needs the account`), **whether its BODY reads
`mlsService`** (directly or through `ensureMls()`), and the decision. It covers components, stores,
composables AND EFFECT TEARDOWNS: a cleanup that reads `mlsService` after `ctx.resetMls()` is the same permanent
throw as a read in the graph. A reader that moves to `isLocalReady` must have `no` in that column, cleanup
included. Every composer is `needs MLS`. The default for an unclassified reader is `needs MLS`.

### 2.4 One local write, guarded by the restore generation; the network phase depends on it

`loadLocalConversations` writes the map ONCE per session and never clears it. It must not land after its
session ended (it would draw the previous account's rows into the next). **The guard is the existing
`RestoreGeneration`**, not a new ticket (`useConversations.svelte.ts` ~1645-1700, `invalidateRestores`
~1803-1830): the load captures the generation before it reads the store and checks `gen.retired` before it
writes, as the restore chain does (~1711, ~1730, ~1760). Step (3) of every exit in 2.2 retires it, so the guard
and the exits are one mechanism (precedent: `sessionsEnded` in `keyGroupConvergence.ts` ~85-113).

`loadNetworkConversations` is `await localLoaded` then its own work: a data dependency, never a race that heals.
A Welcome restore mid-session calls the pair in the same order behind the chain's slots. The merge writes ONLY
CHANGED ROWS (only the changed fields, as the kept-row path ~1908-1935 does): a wholesale `set` per row would
re-trigger every tile's reactive read for nothing.

### 2.5 What the old rebuild removed by omission, and who owns each removal now

| Removal | Owner now |
| --- | --- |
| A community left, a salon deleted elsewhere | salon rows are never removed by this restore (~1893); the community load prunes them (`useChannelWorkspaces.svelte.ts` ~1122, ~2748, ~2789, ~3238) |
| A DM blocked or hidden; a group retired or purged here | the map row is deleted FIRST, then writes in flight, then the store (`groupActions.ts` ~1129-1132, `purgeConversation` ~688-694); nothing to prune |
| A row whose store row ANOTHER tab, the push service or the native drain removed | the store-keyed prune (`rowsBeforeRead`, ~1820) stays in `loadLocalConversations`; a no-op on the first load, live on a later restore |
| A group absent from the server (deleted by a peer, excluded, never existed) | `discoverMissingGroups` (`actions.ts` ~1330) with `decideAbsentGroupFate` (`groupLifecycle.ts` ~104): `purge` when confirmed absent, `markRemoved` on tombstone or exclusion, `keep` only on doubt. Runs after `mlsReady`, as today |
| Two rows of one DM (the fold) | `mergeDirectConversationDuplicates` (~1395-1440, called ~1822): map delete, writes in flight, store (`groupActions.ts` ~1129-1132). Network phase; the local phase held the pair back (2.3) |
| A previous account's rows across a re-login | the sign-out `conversations.clear()` (~4790) and the generation of 2.4 |

**The network merge removes nothing and never reads the server's answer as a reason to keep a row.** A row
present locally and absent on the server is NOT kept: that is test 4 below, in both verdicts.

## 3. What the user sees, and what must refuse

- The list and a stored thread draw at `localReady`, read-only. The connection ring
  ([offline-and-weak-network](offline-and-weak-network.md#the-connection-ring-owner-2026-11-11)) is a
  CONNECTIVITY signal and is NOT reused for "MLS not ready": an online device would read as offline. The window to
  `mlsReady` is short (section 5), so the composer shows its existing unavailable treatment and no new marker.
- Every send path is untouched and reads `mlsReady` as today: `sendChatMessage` (`messaging.ts` ~1238-1372) and
  `enqueueOutboxMessage` (rejects without a controller, ~6497, registered at ~2663 after the flag), the salon
  path `queueSalonSend` (~935-994), "Mes notes" (`confirmSelf`). No `canFlush` change.
- A thread whose newest messages need a replay shows the stored page and the existing "catching up" line; nothing
  decrypts through the WASM before `mlsReady`. Sign-out and the PIN gate are untouched.

## 4. Risks to review before any code

1. **The merge**: a row that flickers or vanishes. Gate: the union and absent-row tests below.
2. **A reader that draws sensitive state at `localReady`**: the classification table is the control.
3. **`ChatBackgroundService.svelte`** (44 reads) starts services on login; each effect keeps `isLoggedIn` unless
   the table moves it, and its cleanups are in the table.
4. **A signed-in device with no stored list**: the empty state the offline session shows; no new one.
5. **An exit during the local read**: the generation makes a late load write nothing; the phase drop unmounts the
   list before the store closes.

## 5. What it gains, and the measurement that closes it

With the anchor at ~2423 the list does NOT draw before the WASM: it draws after `mlsService.init` and the storage
open, and BEFORE device binding (~2440-2450), `hydrateDistributionGroups` (~2465), the push-join takes, the
`auth-token-final` wait (~2499) and, after `setIsLoggedIn(true)`, the handshake, `getUserGroups` and the replay.
Whether that pays is a measurement: first paint of the list on a throttled signed-in link, before and after, in
the [audit method](weak-network-audit-2026-11-10.md#1-method-and-what-it-cannot-see). If the gap is small against
the WASM, the chantier stops at step (a); moving the anchor before the WASM is the owner's decision (F1).

## 6. Build order, when the review passes

(a) the `bootPhase`, the classification table and the four-step exit order of 2.2, no behaviour change; (b) the
split behind the restore generation, the landing-preview wait, the fold hold-back and the merge tests;
(c) move the list and the stored-thread reads to `isLocalReady`; (d) the Mi 9T and throttled-dev reading.
Each step is its own commit; (a) and (b) are safe to land alone.

## 7. The tests the build owes

1. One test per exit of 2.2, including the two pre-live ones and the early-return catch: the phase is
   `signed-out`, the map is empty, the generation is retired; "the store was still open when the phase was
   written" only for the teardown and wipe exits.
2. A sign-out during `auth-token-final` leaves an empty map; a session expiry clears the map and retires the
   generation itself.
3. A local load that resolves after the generation was retired writes nothing.
4. Union of a stored and a server list with no empty frame; a row absent on the server is purged when the verdict
   is `absent` and kept on `unknown`; a duplicate DM pair shows no two rows at `localReady` and ends as one row,
   both asserted on the LIVE map.
5. The merge sets only changed rows (a spy on the map's `set`).
6. The local load awaits `landingPreview` before writing.
