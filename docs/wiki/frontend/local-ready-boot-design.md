# The `localReady` boot state - design for WP-W3 (2026-12-29, amended four times on 2027-01-01, reversible, steps (a) to (c) BUILT 2027-01-01)

**Status: built 2027-01-01 in one pull request, steps (a), (b), (c) as three commits; step (d), the readings, is owed
(section 8).** The classification table is [local-ready-readers](local-ready-readers.md). Fourth review
2027-01-01, approved with changes, all written in. It turns the diagnosis of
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
   **Read-only is a rule over EVERY handler mounted under a moving gate, not over `isLoggedIn` readers** (3).
   The one exception is the F1 landing thread, which keeps its held-send composer and drafts
   (`MainChatPage.svelte` ~249-252, ~1416-1425, `onMessageChange -> setDraft` ~2004); every other thread is
   read-only.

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
`ctx.setStorage(...)` (~2423), never from a component. **The phase carries an OWNER `loginId`**, as
`landingPreviewOwner` does (`useConversations.svelte.ts` ~345-349) and `loginFlowOwner` (`sessionAuth.ts`
~349-354): `handlePinSubmit` starts a second login beside a running one (`ChatBackgroundService.svelte` ~3355), so
an exit may drop the phase and clear the map ONLY while `phaseOwner === loginId` (2.2); `mlsReady` is the existing flag write (~2514). A tile
selected at `localReady` (the landing target) opens its thread READ-ONLY from the stored page.

### 2.2 Every exit of the phase, and the order on each

The phase leaves `localReady`/`mlsReady` by the exits below. EVERY ONE does four things, in this order: (1) drops
the phase to `signed-out`, (2) clears the conversation map, (3) retires the restore generation (2.4), (4) only
then closes or erases the store. **A login's own exits (its catch ~3398, `releaseLoginStoppedBySignOut`
~1377-1403, ~3420, ~3442) do steps 1 and 2 only while `phaseOwner === loginId`, and retire ONLY the generation
that login captured**: `invalidateRestores` retires the CURRENT global generation, which after an overlapping
login B reached `localReady` is B's. Global exits (teardown, expiry, lost session, wipe) are not owner-guarded. Reason: a read throwing in the reactive graph is permanent until a reload
([architecture](architecture.md#an-uncaught-error-in-the-reactive-graph-is-permanent-until-a-reload-so-boundaries-are-placed-by-blast-radius)),
and a list drawn at `localReady` reads the store the exit is about to close. With the outbox untouched there is
no controller step. `thisLoginWentLive` is set only at ~2515, so the exits BEFORE it are new territory.

| Exit | Site | Transition |
| --- | --- | --- |
| Login stopped by a sign-out, or by a promotion reload | the login catch returns EARLY through `releaseLoginStoppedBySignOut` (~1377-1403; returns at ~3420 and ~3442), before the `thisLoginWentLive` branch (~3473) | `localReady -> signed-out`: the four steps go at the TOP of the catch (before ~3398), or inside `releaseLoginStoppedBySignOut`, so no early return skips them; owner-guarded |
| Login failed before going live (a throw between ~2423 and ~2514: `stopIfSignedOut` ~2451/2473/2503, the binding refusal through `resetRefusedDeviceImpl` ~2445-2448, `auth-token-final` ~2499) | the same catch, `thisLoginWentLive` false | `localReady -> signed-out`; the phase drop is unconditional (owner-guarded), the flag write stays conditional (~3474). The binding refusal is covered because `runRevokedDeviceWipe` calls `tearDownLiveSession` first (~1092, before `endAccountSessionLocally` ~842); test 1 asserts the phase was down before the erase for this exit |
| Login failed after going live | catch, ~3479 | `mlsReady -> signed-out`, before `ctx.resetMls()` (~3481) and `clearDeviceKey` |
| A sign-out during a login | `endSessionImpl`, branch "signed out during a login" (~4855-4869): retires the client and returns, no `tearDownLiveSession` | the branch gains the four steps (owner-guarded) |
| A lost session | `endLostSessionImpl` (~4933-4951): stops a login in flight and may find the flag raised | the four steps, before it retires the holder |
| Teardown | `tearDownLiveSession` (~4781) | the flag falls before `cb.conversations.clear()` (~4790); the phase rides the flag, the generation is retired there, the store close stays after. At `localReady` the flag is already false, so `setIsLoggedIn(false)` (~4781) writes `signed-out` from EITHER phase |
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
needs the tree; the list shows one row or none for that peer, never two. **A hold-back never hides a legitimate
row.** `decideCrossedPair` (`conversations.ts` ~1395-1590) answers `hold` (peer not folded, tree unconfirmed,
group not held here, server lists it as a group, outbox not followed or delete unanswered, list offline), and the
prune (~1886-1900) deletes map rows from `rowsBeforeRead` that were not written. Rule: a held-back id already in
the map joins `kept`, never the prune; `loadNetworkConversations` writes every meta the fold RETURNS (both rows
of a kept pair) FIRST, before any network step can throw. The second is phase 2 (`getUserGroups`
~2009, history batch, replay) and MERGES into the map by id. It also takes `primeIdentities` (~1959,
`users/batch` and avatar-presence) and the archived-ids prune (~1832-1838, `persistArchivedConversations`), which
never runs on a set excluding held-back rows. The push cache is written at ~2997-3011 before the restore
(`notifyConversationRowsSeeded` starts the pull); `loadNetworkConversations` keeps seeding after the take.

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
- **Under every moving gate, handlers are absent before `mlsReady`.** `Sidebar` mounts at `MainChatPage.svelte`
  ~1979 under `isLoggedIn || isWorkspacePreview`. `onAddContact` (`startNewConversation` -> `ensureMls` /
  `startConversation`), `onCreateGroup` (`createNewGroup`) and the community create/rename/reorder/leave/delete
  writes are absent before `mlsReady`, as `onOpenSelfConversation` is (~717): `previewOnly` gates only the rail
  (`Sidebar.svelte` ~667, 750, 808). A tile tap (`handleSelectConversation` ~1342) at `localReady` runs
  `renderStoredPage` only, never `loadHistoryForConversation` / `loadDiscussionHistory` (`useConversations`
  ~778-900: network plus WASM replay). This protects "nothing is published past this line without the binding"
  (~2426-2430). The classification table of 2.3 covers every SUBTREE mounted under a moved gate, not only readers.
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

(a) the `bootPhase` with owner `loginId`, `setIsLoggedIn(false)` writing `signed-out` from either phase, the four
steps at ~3398 (owner-guarded), ~4855, ~4941 and `sessionConnection.ts` ~229, and the classification table over
every subtree under the moved gates; no behaviour change; (b) the
split behind the restore generation, the landing-preview wait, the fold hold-back and the merge tests;
(c) mount the list and the stored thread on `isLocalReady`, with the absences of section 3; (d) the Mi 9T and throttled-dev reading.
Each step is its own commit; (a) and (b) are safe to land alone.

**Where it lives:** the phase machine is `composables/session/bootPhase.ts` (`createBootPhase`, mirrored into
`useChatSession`'s `$state`); the exits are `dropBootPhaseOwnedBy` (a login's own exit) and
`dropBootPhaseGlobally` in `sessionAuth.ts`, plus `sessionConnection.ts` for the expiry; the halves are
`loadLocalConversations` and `loadNetworkConversations` in `utils/chat/conversations.ts`, the generation and
`openConversationThread` in `useConversations.svelte.ts`; the gates and absences are in `MainChatPage.svelte`,
`Sidebar.svelte` and `ChatArea.svelte`. The local half starts from `loginImpl` right after `ctx.setStorage`
(`cb.startLocalConversations`); the first restore runs the network half on its result.

## 7. The tests the build owes

0. **Two overlapping logins**: A stops after B reached `localReady`; B's stored rows still show.
1. One test per exit of 2.2, including the two pre-live ones and the early-return catch: the phase is
   `signed-out`, the map is empty, the generation is retired; "the store was still open when the phase was
   written" only for the teardown and wipe exits.
2. A sign-out during `auth-token-final` leaves an empty map; a session expiry clears the map and retires the
   generation itself.
3. A local load that resolves after the generation was retired writes nothing.
4. Union of a stored and a server list with no empty frame; a row absent on the server is purged when the verdict
   is `absent` and kept on `unknown`; a duplicate DM pair shows no two rows at `localReady` and ends as one row,
   both asserted on the LIVE map. On a `hold` or an offline list, BOTH rows are on the live map after the network
   phase; on a second restore the open held row is never deleted; the landing target held back stays.
5. The merge sets only changed rows (a spy on the map's `set`).
6. The local load awaits `landingPreview` before writing, BEHAVIOURALLY: the preview promise is held open and the
   local load has written nothing until it settles. The old source-order check (`landingPreviewOrder.test.ts`
   ~18-22, ~106-110) passes without the fix, as `at()` is `indexOf` and the await also appears at
   `sessionAuth.ts` ~2310, ~2446, ~2997; if kept, slice `loginBody` from the local-load call site first.
7. A tap at `localReady` calls neither `ensureMls` nor the history fetch; `onAddContact`, `onCreateGroup` and the
   community writes are absent.

## 8. Step (d): the readings (owed, not taken here)

Procedures, for the lead at the pre-release carrying this build. No `Reading owed - ` entry and no
`READING_CEILING` change exist for it yet.

1. **First paint of the list, throttled.** A signed-in account on dev with a few hundred messages, DevTools at
   Slow 3G, cache disabled, cold load of `/chat`: note the instant the first conversation tile draws, before
   and after, in the [audit method](weak-network-audit-2026-11-10.md#1-method-and-what-it-cannot-see). The
   anchor is after `mlsService.init`, so the gain is what comes after it (binding, key-group hydration,
   the token wait, the handshake): if it is small against the WASM, stop at (a) and (b) and leave the anchor
   to the owner (F1).
2. **Mi 9T, cold start of the installed alpha.** Read the log for the `[BOOT_PHASE] localReady` line, then
   `[RESTORE] local load done`, then the `mlsReady` write: the list must be on screen between the first two and
   the third. Tap a tile in that window: the thread shows its stored page and the composer is dimmed; no
   `[HISTORY]` network line appears before the live one. Then the same tap after `mlsReady` sends normally.
3. **A crossed 1:1 pair** (two DM groups for one peer, on the dev seed): the list shows ONE row or none for the
   peer at `localReady`, and both rows (a hold) or one (a fold) after the network half.
4. **Exits.** On the phone, sign out while the list is up but before the session is live (airplane mode at the
   PIN, then sign out), and kill the session on another device: the list empties and nothing of the previous
   account shows after the next sign-in.
