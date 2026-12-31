# The `localReady` boot state - design for WP-W3 (2026-12-29, lead, reversible, NOT built)

**Status: design for review. No code.** It turns the diagnosis of
[offline-and-weak-network 10.3](offline-and-weak-network.md#103-wp-w3-the-first-list-render-depends-on-the-wasm-only-by-order-and-the-order-is-the-session)
into a build plan. Goal ([local-first-ui](local-first-ui.md), owner 2026-11-10): the conversation list draws from
local state while the WASM, the gateway socket and the replay are still on their way. Charter: principle 2 (the
essential is never lost: nothing here may let a send or a decrypt run before MLS is ready), principle 7.

## 1. What the list needs, and what it waits for

The list's rows and last messages come from IndexedDB, opened by `getStorage`, and are decrypted by WebCrypto
with the device key: no WASM. Today it waits for `ctx.setIsLoggedIn(true)`, which follows `mlsService.init` (the
WASM download and the state decrypt), and the page then also awaits the gateway handshake and
`loadExistingConversations`, whose single entry point runs the local phases and the network/WASM phase in one
call that clears and rebuilds the map. So the wait is structural: one flag gates the page, and one function
mixes two kinds of work. About 193 sites in 45 files read `isLoggedIn` (`ChatBackgroundService.svelte` 44,
`MainChatPage.svelte` 29, `sessionAuth.ts` 21, `useChatSession.svelte.ts` 10, the rest single digits).

## 2. The proposal in three pieces

1. **A `bootPhase` that replaces the boolean's role, not the boolean.** Values, in order: `signed-out`,
   `localReady` (device key known, storage open, no MLS), `mlsReady` (today's `isLoggedIn === true`). The
   boolean stays as `bootPhase === 'mlsReady'` so no existing reader changes meaning; a new derived
   `isLocalReady` is `bootPhase !== 'signed-out'`. The phase only moves forward within a session and resets
   on sign-out; it is set in `sessionAuth.ts` right after `getStorage()` resolves and the device key is
   available (`sessionAuth.ts` near the `storage-open` span), never from a component.
2. **`loadExistingConversations` split into `loadLocalConversations` and `loadNetworkConversations`.**
   The first is today's phases 1 and 1b (stubs, names, `lastMessageAt`, the stored message page); it
   writes the map ONCE and never clears it. The second is phase 2 (`getUserGroups`, history batch, replay)
   and MERGES into the map by conversation id instead of `clear()` and rebuild. A conversation present
   locally and absent from the server's answer is judged by the existing absent-group verdicts, unchanged.
3. **A classification of every `isLoggedIn` reader**, done once, as a table in this page when the
   build starts: `needs MLS` (send, decrypt, group actions, push registration, the gateway), `needs only
   local` (draw the list, open a stored thread read-only, the search over local text), or `needs the
   account` (token). Only the second kind moves to `isLocalReady`. The default for an unclassified reader is
   `needs MLS`, so a miss costs speed, never correctness.

## 3. What the user sees, and what must refuse

- The list and a stored thread draw at `localReady`, marked with the existing offline treatment (the
  connection ring, [offline-and-weak-network](offline-and-weak-network.md#the-connection-ring-owner-2026-11-11)),
  not a new indicator.
- The composer shows a "securing" state until `mlsReady`; a press queues to the durable outbox exactly as it
  does offline (the outbox already accepts before MLS: it holds plaintext intent, encrypts at send). No new path.
- Opening a thread whose newest messages need a replay shows the stored page and the existing "catching up"
  line; nothing decrypts through the WASM before `mlsReady`.
- Sign-out and the PIN gate are untouched: `localReady` begins after them.

## 4. Risks to review before any code

1. **The merge.** The one regression the split can cause is a row that flickers or vanishes when the network
   phase merges. The gate is a test that replays a stored list and a server list with one conversation each
   side and asserts the union, in order, with no intermediate empty frame.
2. **A reader that draws sensitive state at `localReady`** (a settings page reading the MLS state). The
   classification table is the control; the default-to-MLS rule bounds a miss.
3. **`ChatBackgroundService.svelte`** holds 44 reads and starts services on login. It is the likeliest
   place for a service to start too early; each effect keeps `isLoggedIn` unless the table moves it.
4. **Two tabs and the leader election.** A follower tab shows the list from the same IndexedDB at
   `localReady`; the leader keeps the socket. No change to the election.
5. **A signed-in device with no stored list** (first install after login): `localReady` shows the empty
   state the offline session already shows; the network phase fills it. No new empty state.

## 5. Measurement that closes it

The number is the one the chantier uses: the first paint of the list on a throttled link, before and after, in
the [audit method](weak-network-audit-2026-11-10.md#1-method-and-what-it-cannot-see), on a signed-in rig (the rig
of 2026-10-09 was unauthenticated, which is why 10.3 stopped at a diagnosis). Expected: the list at the end of the
JS download (about 23 s on Slow 3G in the 2026-10-09 trace) instead of after the WASM, the socket and the replay.

## 6. Build order, when the review passes

(a) the `bootPhase` plus the classification table, no behaviour change (every reader keeps `mlsReady`);
(b) the split of `loadExistingConversations`, behind the same call site, merge test first;
(c) move the list and the stored-thread reads to `isLocalReady`; (d) the composer's "securing" state;
(e) the Mi 9T and throttled-dev reading. Each step is its own commit; (a) and (b) are safe to land alone.
