## P2 - App speed: notification tap, slow history restore, search index, long freeze after load and a big shared code chunk

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - A notification tap takes 2.7 s to a usable conversation when killed, 5 s behind the PIN (measured 2026-10-11)

Goal: tap a message notification, be in the conversation, reply, killed or backgrounded. Measured on the Mi 9T (2026-10-11): warm <= 0.35 s, killed 2.7 s, behind the PIN 5.0 s. F1-F3, F9-F12 and F14 shipped, and the killed-start selection from the device copy (1.10.0); F5 and F13 measured to nothing ([notification-to-conversation-latency](../frontend/notification-to-conversation-latency.md)).

**Left**, ranked on [the page](../frontend/notification-to-conversation-latency.md#what-is-left-after-f9-to-f13-ranked-by-evidence-2026-10-12): the thread mount (~0.3 s of main thread, the same work as the salon-page mount of [community-open-budget](../frontend/community-open-budget.md)); the ~150-250 ms each request pays behind the edge; F6-F8 not built; a salon's stored page drawn before key-ready. F4 (no-PIN path as the expected one) is the owner's call; T1 (push to banner) needed the owner's own console secret and is dropped (2026-12-07 rule).

**Built 2026-12-26:** the biometric flag and prompt cadence start beside the two gates of the Android cold start instead of after them (keystore and vault stay after the gates) ([page](../frontend/notification-to-conversation-latency.md#the-unlock-reads-run-beside-the-gates-2026-12-26-reading-owed)); the token refresh and the MLS init stay serialized on purpose (the init overlapped with the refresh needs the MLS deep review). The first cold tap of the next alpha reads `[UNLOCK_FACTS]` against `login-start`.

**Not built 2026-12-24 (owed on the bench, prose, no reading entry):** the thread mount, F6-F8 and the stored-page-before-key-ready item each need the CDP instrument of the page and a signed-in phone run; the first cold-start tap of the next alpha on the Mi 9T is the measurement that ranks them.

**Check:** the cold-start tap on the Mi 9T (`am start` of `fr.emse.canari://chat/<groupId>` on a killed app) and the iPhone, timings from the `[TAP #n]` lines and `[WORKSPACE-LOAD] community listing waits`, against the last alpha.

**Read 2026-12-29, Mi 9T, `1.12.5-alpha.2` (three cold taps: `am force-stop`, then `am start` of the chat deep link, signed in, no PIN gate in the way):**
`am start -W` TotalTime 291 ms (one tap); from `[UNLOCK_FACTS]` the conversation is drawn from the device copy after 1.24, 1.08 and 1.21 s
(`[LANDING_PREVIEW]`, 60 messages, store open 241-353 ms) and `[TAP #1] selected` follows after 2.15, 2.01 and 2.11 s (1.63-1.75 s after
`[TAP #1] deep-link`). Killed 2.7 s was the figure of 2026-10-11. NOT taken: a `login-start` line does not exist in the in-app log of this
build, so the unlock reads cannot be laid against it, and the iPhone and the PIN-gate case were not run. The ranking of F6-F8 still waits
on a thread-mount instrument (CDP), which adb and logcat alone cannot give.

### P2 - the leading tab's history replay takes 17-112 s after a load (owner web log `1.8.3`, 2026-11-28)

Phase 2 of the restore (`restoreConversations`, `utils/chat/conversations.ts`) runs between `[RESTORE] ... seeded - history follows` and `[RESTORE] unread census`: 17-112 s on 189 conversations. The census line now carries the on-screen and hidden time, and `[RESTORE] replay breakdown` splits it (barrier, decrypt-session open, fetch, decrypt and writes, three slowest conversations; [cold-start](../frontend/cold-start.md#one-owner-asks-for-every-person-the-list-names-and-the-replay-says-where-its-time-goes-2026-12-16)).

**Built (2026-12-17):** the archive replay's whole-mailbox barrier is taken by the first page that carries a row, not before a walk knows its page is empty ([cold-start](../frontend/cold-start.md#one-owner-asks-for-every-person-the-list-names-and-the-replay-says-where-its-time-goes-2026-12-16)); counted on a 189-conversation bench, 189 barriers before and 0 when nothing is new.

**Built (2026-12-31):** the walk's barrier is scoped to its group (`waitForGroupReplayBarrier`: its own sessions, a listing on this link, its bucket, the untagged bucket and every Welcome; the two refusals kept; key groups and salons keep the whole-mailbox barrier), after the MLS deep review's four conditions ([page](../frontend/restore-replay-group-barrier.md)).

**Left:** the seconds saved on a real large account - read `[RESTORE] replay breakdown` on the next web log of one (`queue` near 0 for the `nothing` walks, and low for the walks WITH a row). No reading entry.

### P2 - the universal search's message index, kept SEALED between openings if the phone measures its rebuild too slow

The local message index ([design](../frontend/universal-search.md#the-local-message-index)) is rebuilt at every opening by decrypting every stored message: 6.5 s for 50,000 messages on a desktop, in the background. The Mi 9T figure is not taken (`[SEARCH] local index` lines in the in-app log). Build only if that figure is too long on a large store.

SQLite FTS5 is refused: it would hold every word in clear (charter principle 1; [why](../frontend/universal-search.md#why-in-memory-and-not-on-disk-the-evidence)). **Proposed:** persist one AES-GCM blob per conversation (ids, times, senders, folded text) under the device key in a new `SealedStore` (re-sealed by `swapSealedPayloads`), patched and re-sealed through the `db/messageWrites.ts` seam, dropped on `'all'`. Decide its own version (a snapshot older than another web tab's write must not be trusted: `messageStoreIncarnation` or a row count, never a clock) and erase it at a wipe.

**Passes when** the Mi 9T reopens the search with the first pass costing one decrypt per conversation, the snapshot is unreadable without the device key, and a message deleted while the search was closed is never found.

### P2 - the ~2.5 s main-thread stall after the restore seeds its rows (owner web log `1.12.0`, 2026-12-20)

After `[RESTORE] 207 conversation row(s) seeded` the page was busy for ~2.5 s (three responses logged in the SAME millisecond, 1-1.5 s silent gaps). The request fan-out of that boot is fixed ([cold-start](../frontend/cold-start.md#a-boot-asks-for-ids-in-many-turns-one-round-in-flight-per-kind-2026-12-20)); the stall is NOT, because it needs a profile of a real large account. `[LONGTASK]` lines now carry it. **Exit:** once the stall is found and fixed, remove `utils/longTaskWatch.ts` (and its `+layout.svelte` line) or raise its threshold; it is a probe, not a permanent log source.

**Not built 2026-12-24:** the culprit is found only by a profile of a real large account; nothing to chunk before it.

**Built 2026-12-27:** the probe also emits `[LONGTASK] slow frame ...` with the longest scripts of the frame (long-animation-frame attribution, [cold-start](../frontend/cold-start.md#a-boot-asks-for-ids-in-many-turns-one-round-in-flight-per-kind-2026-12-20)), so the culprit is named by the log itself.

**Built 2026-12-27 (second half):** the slow-frame line also splits the frame into scripts, render and style-and-layout time and names a script by its char position in a minified chunk.

**Next:** read `[LONGTASK]` against `[RESTORE]` on the next large-account web log (Chromium), then chunk the culprit (candidates: 207 row sets and tile mounts, the boot drain through the in-page MLS WASM, the 11.4 MB state load). Also: 49 expired key packages sit in that state (MLS area).

### P3 - every load of a web tab repeats the full boot: each community's distribution group and member list

Owner log `1.8.3`: 14 loads and 141 `GET /api/channels/workspaces/<id>/distribution-group`, one per community per load, each with its member list; a follower tab and the leader ask the same nine communities within the same second.

**BUILT (2026-12-24, the body half):** `distribution-group` (community and private salon) and `members` (community and salon) of social-service answer `Cache-Control: private, no-cache` (`common/revalidate.ts`, twin of chat-delivery's), so the browser's own disk copy is revalidated with the ETag of the exact body: unchanged is a 304 with no body, a changed roster is a 200 (`channels.revalidate.http.spec.ts`, fails without the decorators; the reasoning is that of [repeated-reads](repeated-reads-of-the-same-answer.md)). The request COUNT of a boot is unchanged, by design: a reuse that skipped the request would be a clock.

**What is left:** (1) a dev boot twice in a row showing 304s on these four families (reading owed, taken on the next alpha); (2) the request count itself. A version already skips the roster pass within a session (`keyGroupConvergence.ts`, `listKeyGroupVersions`); across a reload the record is session memory ON PURPOSE (a revoked device whose member stays is invisible to both answers, so the first pass of a process is full), so persisting it is a security question for the MLS deep review, not a cache one; (3) the follower tab taking the leader's answer over the tab channel, which waits on (2).

### P3 - the thread's render window only grows while the reader is above the bottom

_Built 2026-12-24: the window gives its rows back when the reader returns to the live end (`returnedWindowStart`, [chat-thread-render-window](../frontend/modules/chat-thread-render-window.md#the-render-window)). Left: a reader who STAYS far up a very long thread still holds every row paginated through, at ~0.13 MB and 4 listeners per bubble (measured on dev 2026-11-14, linear to 1732 bubbles = 251 MB). Dropping the NEWEST end is refused by design (the end anchor), and dropping the oldest rows while reading above needs the scroll compensation that only a browser and a phone can judge._

**Build:** while the reader is above the bottom, release rows far BELOW the viewport only if the end anchor is given up for a measured bound, or virtualize. **Check:** a DOM-node and listener count on a seeded 5k thread read upward then back, on a phone, that stays bounded.

### P3 - Split the shared ~1.2 MB app chunk, then drop the raised chunk-size limit

_Measured 2026-12-24 ([composition](../build-warnings.md#chunk-size)); since 2026-12-28 the measurement is a command, `bun tools/chunk-composition/composition.mjs <built client dir> --limit 1180` (sourcemapped build, tested in `make test-ci-scripts`). Why nothing was split blind: the only large separable member is `CallService` (317 kB of source of ~1,170), it is built synchronously at login and the ring arrives through it, and removing it still leaves the chunk near 850 kB, not under 500._

**Procedure (needs the Mi 9T):** load `CallService` through a dynamic import STARTED at login and awaited by the ring handler (readiness is a promise the ring awaits, never a timer), build, run the command above, then ring a killed app and compare the call-to-first-frame reading of [calls](../frontend/modules/calls.md) with today's. Done when that time holds, the shared chunk is under 500 kB, and the limit is removed with the wiki section updated. Delete this entry in that PR.
