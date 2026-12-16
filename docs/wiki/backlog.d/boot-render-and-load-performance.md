## P2 - Boot, render and load performance

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - A notification tap takes 2.7 s to a usable conversation when killed, 5 s behind the PIN (measured 2026-10-11)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**Re-read 2026-11-11.** The goal (user): tap a message notification, be in the conversation, reply - fluid, killed or backgrounded. Measured on the Mi 9T on 2026-10-11: warm <= 0.35 s, killed 2.7 s, behind the PIN 5.0 s. F1-F3 and F9-F12 shipped since, F5 and F13 measured to nothing ([notification-to-conversation-latency](../frontend/notification-to-conversation-latency.md)). **Left**, ranked by evidence ([the page](../frontend/notification-to-conversation-latency.md#what-is-left-after-f9-to-f13-ranked-by-evidence-2026-10-12)): the thread mount, ~0.3 s of main thread warm or killed - the same work as the salon-page mount of [the community-open budget](../frontend/community-open-budget.md); the ~150-250 ms each request pays behind the edge (infrastructure); F6-F8, not built. F4 (making the no-PIN path the expected one) is the owner's call. T1 (push to banner) needs the dev Firebase secret, owed by the user. The readings (F1 on the Mi 9T, the four on an iPhone bench build) are a row of [the readings owed](../plan.md#readings-owed).

**2026-12-06: F14 built** ([the page](../frontend/notification-to-conversation-latency.md#f14---the-community-listing-waits-for-a-dm-or-group-landing-to-be-on-screen-2026-12-06-read-owed)): the community listing, the one boot job still running under the `/chat` mount without being needed by a DM or group landing, now waits until the target is on screen. Expected: the thread mount and first history rows lose the listing's main-thread share (a fraction of ~0.3 s; nothing on a DM-only account); not measured, no device in the build session. **Reading owed (rows of [the readings owed](../plan.md#readings-owed))**: the same cold-start tap on the Mi 9T (`am start` of the `fr.emse.canari://chat/<groupId>` link on a killed app, vault and PIN) and the iPhone (banner tap from the app switcher), timings from `[NotifTap] native tap taken`, `[notifNav] routing to /chat`, `[LANDING_PREVIEW] ... drawn`, `[SELECT] ... from=deep-link` and the `[WORKSPACE-LOAD] community listing waits` line, against alpha.6. Still left: the items above (thread mount, edge latency, F6-F8); this entry stays open until the reading is taken.

**2026-12-09:** the resumed-app tap that opened the tab with no conversation is fixed ([page](../frontend/notification-to-conversation-latency.md#a-tap-on-a-resumed-app-opened-the-tab-and-no-conversation-owners-log-2026-12-09)). The killed-start ask is BUILT in 1.10.0 ([page](../frontend/notification-to-conversation-latency.md#a-killed-app-tap-selects-from-the-device-copy-and-draws-the-tapped-message-before-mls-2026-12-09-reading-owed)): selection from the rail copy at router-ready, the FCM cache taken before the preview read, the pending-ask replay fixed. **Left:** the reading on the Mi 9T (cold tap, timings from the `[TAP #n]` lines, against alpha.1) and a salon's stored page drawn before key-ready.

### P2 - the leading tab's history replay takes 17-112 s after a load (owner web log `1.8.3`, 2026-11-28)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

After every load of the leading tab, phase 2 of the restore (`restoreConversations` in
`utils/chat/conversations.ts`: decrypt the stored pages and replay each conversation's remote
history, serialised, in one bulk-ingest window) runs between `[RESTORE] ... seeded - history follows`
and `[RESTORE] unread census`. In the owner's web log `1.8.3` (189 conversations) those two lines are
18 s apart (2026-11-27 13:59:35), 112 s (17:34:23), 17 s (2026-11-28 21:01:58), 23 s (21:09:33) and
42 s (21:42:03). Nothing said the duration: it was only the gap between two lines.

**Built in the pull request that filed this entry:** the census line now ends with
`the history replay of N conversation(s) took X ms on screen, Y ms hidden` (`startVisibleStopwatch`,
`utils/visibleClock.ts`), so the next log names the time and tells a hidden tab's throttling from
real work.

**Built 2026-12-16** (the pull request of `perf/boot-and-load`): the total could not separate the
causes, so the next line, `[RESTORE] replay breakdown`, splits it into groups, batch, repair, stored
page and replay, and the replay into the delivery-queue barrier, the decrypt-session open (the shared
MLS mutex), the network fetch and the decrypt and writes, with the count of walks that brought
something new and the three slowest conversations
([cold-start](../frontend/cold-start.md#one-owner-asks-for-every-person-the-list-names-and-the-replay-says-where-its-time-goes-2026-12-16)).

**Owed:** read that line on the next web log with a large account, then build the lever it names. A
candidate, not built: the barrier and the session are taken by every walk before it knows its
primed first page is empty, so a load where most conversations have nothing new may pay both 189
times. The `replayConversationHistory` calls are serial on purpose (one WASM client).

### P2 - the universal search's message index, kept SEALED between openings if the phone measures its rebuild too slow


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**The measured case.** The local message index ([design](../frontend/universal-search.md#the-local-message-index))
is rebuilt at every opening of the search by decrypting every stored message: **6.5 s for 50,000
messages on a desktop** (2026-11-26), one AES-GCM per message, paid in the background - the names and
the other sections answer during it, and the message matches arrive as it fills (review of
2026-11-27). The Mi 9T figure is not taken; it is the reading of [the entry](../device-readings-1-10-1-emulator-final.md)
(`[SEARCH] local index: N/N conversation(s) read (W whole) in T ms` in the in-app log). This entry is
worth building only if that figure is too long to bear on a large store.

**Why not SQLite FTS5.** The store is not encrypted as a whole: each message row is sealed by the app
under the device key, beside clear columns (`db/types.ts`, `EncryptedMessageRow`; no SQLCipher). An
FTS5 table would hold every word in clear in that file and undo the seal (charter principle 1). The
evidence is on [the design](../frontend/universal-search.md#why-in-memory-and-not-on-disk-the-evidence).

**The proposed index.** Persist what the index holds, SEALED like every other row: one AES-GCM blob per
conversation (its messages' ids, times, senders and folded text) under the device key, in a new
`SealedStore` so a device-key change re-seals it with the rest (`swapSealedPayloads`). An opening
decrypts one blob per conversation instead of one row per message. It stays true through the
existing seam (`db/messageWrites.ts`): a write names its rows, the snapshot of that conversation is
patched and re-sealed; `'all'` (clear, retention, re-seal) drops every snapshot. What must be decided
when it is built: the snapshot's own version (a store whose snapshot predates a write made by another
web tab must not be trusted - the store's `messageStoreIncarnation` or a per-conversation row count
is the witness, never a clock), and that it is erased with the account's local data at a wipe.

**Passes when** the Mi 9T reopens the search over the same store with the first pass at most the cost
of one decrypt per conversation, the snapshot is unreadable without the device key, and a message
deleted while the search was closed is never found.

### P3 - A jump to an old message loads a window around it, not the distance to it


The attachments tab jump (`ChatArea.jumpToMessage`, [chat](../frontend/modules/chat.md#an-attachments-tab-item-opens-its-message-2026-12-11)) tells a deleted message in ONE store read, then reaches a stored one through the thread's contiguous older-history paging. That ends by proof at any conversation size, but its memory cost is the distance to the message (every page between is decrypted and held), the same as scrolling up to it.

The O(1) shape is a window around the message: `getMessage` for its key, one page below it and one above it (a store read "newer than a key" does not exist in either backend yet), merged into the conversation, with the newer-side gap made explicit in the thread (the cursor `oldestPageKey` and every live append assume the held rows are contiguous to the tail, so a detached window needs its own "load newer" and "back to latest" affordance). Build both store reads, the gap state and its tests together, or not at all.

**The window would serve BOTH callers.** The attachment tap and the search hit (in-thread search, universal search) share `navigateToMessageEnsureLoaded`, so one window mechanism replaces the paging for both. **Search lost its cap in the attachments PR (#4748):** the loop used to stop after 120 pages (about 6000 rows), wrongly giving up on a hit deeper than that; it now ends by proof (message held or store exhausted), so a search hit that deep is reached, at the memory cost of the distance to it. The window removes that cost for both.

### P3 - every load of a web tab repeats the full boot: each community's distribution group and member list (owner web log `1.8.3`)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's web log `1.8.3`: 14 loads (`[RESTORE] ... seeded - history follows`) and 141
`GET /api/channels/workspaces/<id>/distribution-group`, one per community per load, each community's
member list beside it. A follower tab, a reload after a promotion and the leader all ask the same nine
communities again, within the same second when two tabs load together (2026-11-28 21:03:13). The
workspace snapshot already draws the rail from storage (`[WORKSPACE-SNAPSHOT] drew 9 community(ies)`).

**Owed:** a load reads what the device stored and asks the server only what changed since (a version
or an etag per community), and a follower tab takes the leader's answer over the tab channel instead
of asking again. See [frontend architecture](../frontend/architecture.md).

**Not built (2026-12-16), and what it needs.** The mechanism is not buildable without the server:
`GET .../workspaces/:id/distribution-group` returns the community key group's reference, the latest
GroupInfo and the device roster, and `GET .../members` the roster; neither carries a version, an epoch
or an etag, so the client has nothing to ask "what changed since" with. It needs (1) a per-community
monotonic version on the server, bumped by every membership change and every distribution-group
commit, returned by the already batched `workspaces/boot-reads` (no per-community call to learn it)
and accepted as `?since=` on both routes with a `304`-like "unchanged"; (2) the device storing the
last answer WITH its version, sealed like the other rows. The key-group reference carries the device
roster that is unsafe to read before MLS is ready (review of #3332), so a stale copy is a security
question and the change needs the MLS deep review, not a frontend-only pass. The follower-tab half
(take the leader's answer over the tab channel) shares the same stored answer and waits for it.

### P3 - At boot the web client sends 10 `GET /api/users/batch` and 10 `GET /api/users/avatar-presence` in the same millisecond: the count on a real boot (owner's Firefox console, production 1.6.8, 2026-11-09)

**Built 2026-12-16, not by a wider window** (a macrotask is a clock, as the 2026-11-25 note said):
the ten pairs are ten tiles mounting in ten turns, so the restore, which has just seeded every
conversation row, asks ONCE for every direct peer (`primeIdentities`). In the model, ten surfaces in
ten tasks cost 10 + 10 requests before and 1 + 1 after
([cold-start](../frontend/cold-start.md#one-owner-asks-for-every-person-the-list-names-and-the-replay-says-where-its-time-goes-2026-12-16)).

**Owed:** the count on a real boot of a large account (`[PrimeIdentities]` line and the network panel
of a cold load). Left: community member lists and salon authors still ask as their surface mounts.
Delete this entry once that count is read.

### P3 - the thread's render window only grows, at 0.13 MB a bubble: reopen it


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

`renderWindow.ts` never shrinks the mounted range; each `MessageBubble` adds a non-passive `touchmove` listener. Owed: a DOM-node and listener count on a seeded 5k thread, which decides whether the grow-only window (deliberate, see `renderWindow.ts`) is worth reopening. Still true on `main` (2026-11-11): `MessageBubble.svelte` binds its own non-passive `touchmove`. **The per-bubble `matchMedia` and window `keydown` are gone (#1998, `v1.3.0`)** ([performance-audit](../frontend/performance-audit-2026-10-12.md#findings-5-9-and-10---built-2026-10-17-draft-pr-perfpk13-message-storage)).

_Context, from the former backlog section "Seen in the 2026-10-12 heavy-state performance audit - what is open":_ Ranked, measured and located on [performance-audit-2026-10-12](../frontend/performance-audit-2026-10-12.md). Re-read 2026-11-11: what the pull requests #1771-#1775 left is the item below; the `unreadable_now` exit moved to [the web-checkpoint entry](mls-state-ownership-native-checkpoint-and-resume.md#p2---the-web-checkpoint-is-82--wasm-chacha20-seal---the-hardened-reader-merged-2074-the-writer-off-2026-10-12), whose writer flip it waits on.

**Read 2026-11-14 on dev (`1.6.12-alpha.2`, desktop Chrome, a seeded 5000-message thread):** per mounted text bubble, 28 DOM nodes in the thread, 4 listeners on its subtree (one the non-passive `touchmove`), about 5 page-wide JS listeners and about 0.13 MB of JS heap, linear from 60 to 1732 bubbles. At 1732: 48.5k thread nodes, 280k document nodes, 8.9k JS listeners, 251 MB of heap; 5000 mounted would be about 650 MB (extrapolated). **So the grow-only window is worth reopening for long threads.** The window never reached 5000 because of a separate defect ([older page throws the reader to the bottom](../frontend/local-first-ui.md) (fixed 2026-11-14)).

### P3 - Split the shared ~1 MB app chunk, then drop the raised chunk-size limit


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

The web build's shared app chunk measures 1,058.59 kB (324 kB gzip, 2026-12-08), which is why
`build.chunkSizeWarningLimit` is 1060 in `frontend/vite.config.js` instead of Vite's 500
([build warnings](../build-warnings.md#chunk-size)). The raise is a measurement, not a fix.

Done when: the stores, the MLS client and the services that only some routes use are reached
through route-level dynamic imports (the guard in `dynamicImportsSplit.test.ts` and the build
warning show which ones really split), the shared chunk is under 500 kB, and the limit is removed
from `vite.config.js` with the wiki section updated. Delete this entry in that PR.
