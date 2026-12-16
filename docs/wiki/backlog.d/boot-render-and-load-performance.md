## P2 - Boot, render and load performance

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - A notification tap takes 2.7 s to a usable conversation when killed, 5 s behind the PIN (measured 2026-10-11)

Goal: tap a message notification, be in the conversation, reply, killed or backgrounded. Measured on the Mi 9T (2026-10-11): warm <= 0.35 s, killed 2.7 s, behind the PIN 5.0 s. F1-F3, F9-F12 and F14 shipped, and the killed-start selection from the device copy (1.10.0); F5 and F13 measured to nothing ([notification-to-conversation-latency](../frontend/notification-to-conversation-latency.md)).

**Left**, ranked on [the page](../frontend/notification-to-conversation-latency.md#what-is-left-after-f9-to-f13-ranked-by-evidence-2026-10-12): the thread mount (~0.3 s of main thread, the same work as the salon-page mount of [community-open-budget](../frontend/community-open-budget.md)); the ~150-250 ms each request pays behind the edge; F6-F8 not built; a salon's stored page drawn before key-ready. F4 (no-PIN path as the expected one) is the owner's call; T1 (push to banner) needs the dev Firebase secret.

**Check:** the cold-start tap on the Mi 9T (`am start` of `fr.emse.canari://chat/<groupId>` on a killed app) and the iPhone, timings from the `[TAP #n]` lines and `[WORKSPACE-LOAD] community listing waits`, against the last alpha.

### P2 - the leading tab's history replay takes 17-112 s after a load (owner web log `1.8.3`, 2026-11-28)

Phase 2 of the restore (`restoreConversations`, `utils/chat/conversations.ts`) runs between `[RESTORE] ... seeded - history follows` and `[RESTORE] unread census`: 17-112 s on 189 conversations. The census line now carries the on-screen and hidden time, and `[RESTORE] replay breakdown` splits it (barrier, decrypt-session open, fetch, decrypt and writes, three slowest conversations; [cold-start](../frontend/cold-start.md#one-owner-asks-for-every-person-the-list-names-and-the-replay-says-where-its-time-goes-2026-12-16)).

**Left:** read that line on the next web log of a large account, then build the lever it names. Candidate: the barrier and session are taken by every walk before it knows its primed first page is empty, so a load with little new may pay both 189 times (the calls are serial on purpose, one WASM client).

### P2 - the universal search's message index, kept SEALED between openings if the phone measures its rebuild too slow

The local message index ([design](../frontend/universal-search.md#the-local-message-index)) is rebuilt at every opening by decrypting every stored message: 6.5 s for 50,000 messages on a desktop, in the background. The Mi 9T figure is not taken (`[SEARCH] local index` lines in the in-app log). Build only if that figure is too long on a large store.

SQLite FTS5 is refused: it would hold every word in clear (charter principle 1; [why](../frontend/universal-search.md#why-in-memory-and-not-on-disk-the-evidence)). **Proposed:** persist one AES-GCM blob per conversation (ids, times, senders, folded text) under the device key in a new `SealedStore` (re-sealed by `swapSealedPayloads`), patched and re-sealed through the `db/messageWrites.ts` seam, dropped on `'all'`. Decide its own version (a snapshot older than another web tab's write must not be trusted: `messageStoreIncarnation` or a row count, never a clock) and erase it at a wipe.

**Passes when** the Mi 9T reopens the search with the first pass costing one decrypt per conversation, the snapshot is unreadable without the device key, and a message deleted while the search was closed is never found.

### P3 - A jump to an old message loads a window around it, not the distance to it

`ChatArea.jumpToMessage` reaches a stored message through the thread's contiguous older-history paging: it ends by proof at any size, but its memory cost is the distance to the message (every page between is decrypted and held). Both the attachment tap and the search hit share `navigateToMessageEnsureLoaded` (search lost its 120-page cap in #4748).

The O(1) shape is a window around the message: `getMessage` for its key, one page below and one above (a "newer than a key" store read does not exist yet), merged, with the newer-side gap explicit in the thread (its own "load newer" and "back to latest"; `oldestPageKey` and live appends assume contiguity to the tail). Build both store reads, the gap state and tests together, or not at all.

### P3 - every load of a web tab repeats the full boot: each community's distribution group and member list

Owner log `1.8.3`: 14 loads and 141 `GET /api/channels/workspaces/<id>/distribution-group`, one per community per load, each with its member list; a follower tab and the leader ask the same nine communities within the same second.

**Not buildable frontend-only:** neither route carries a version, epoch or etag, so there is nothing to ask "what changed since" with. It needs (1) a per-community monotonic version on the server, bumped by every membership change and distribution-group commit, returned by the batched `workspaces/boot-reads` and accepted as `?since=` on both routes with an "unchanged" answer; (2) the device storing the last answer WITH its version, sealed. The key-group reference carries the device roster that is unsafe to read before MLS is ready (review of #3332), so a stale copy is a security question: it needs the MLS deep review. The follower-tab half (take the leader's answer over the tab channel) waits for the same stored answer.

### P3 - the thread's render window only grows, at 0.13 MB a bubble: reopen it

`renderWindow.ts` never shrinks the mounted range; each `MessageBubble` adds a non-passive `touchmove` listener. Measured on dev (2026-11-14, seeded 5000-message thread): per mounted text bubble 28 DOM nodes, 4 listeners, ~0.13 MB of heap, linear to 1732 bubbles (48.5k thread nodes, 251 MB heap; 5000 mounted would be ~650 MB). The grow-only window is therefore worth reopening for long threads.

**Build:** let the window shrink (drop rows far from the viewport) while keeping scroll anchoring. **Check:** a DOM-node and listener count on a seeded 5k thread that stays bounded.

### P3 - Split the shared ~1 MB app chunk, then drop the raised chunk-size limit

The shared app chunk is 1,058.59 kB (324 kB gzip, 2026-12-08), which is why `build.chunkSizeWarningLimit` is 1060 in `frontend/vite.config.js:167` ([build warnings](../build-warnings.md#chunk-size)). The raise is a measurement, not a fix.

Done when the stores, the MLS client and the services only some routes use are reached through route-level dynamic imports (`dynamicImportsSplit.test.ts` and the build warning show which split), the shared chunk is under 500 kB, and the limit is removed with the wiki section updated. Delete this entry in that PR.
