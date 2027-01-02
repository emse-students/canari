## P2 - App speed: notification tap, slow history restore, search index and long freeze after load

target: 1.12.6

Nothing here is buildable without a reading or a decision; each item says which.

### P2 - A notification tap selects the conversation 2.0-2.15 s after a killed start, 5 s behind the PIN

Goal: tap a message notification, be in the conversation, killed or backgrounded. The 5 s behind the PIN is of 2026-10-11, as was the former killed figure of 2.7 s.

**Read 2026-12-29, Mi 9T, `1.12.5-alpha.2`** (three cold taps: `am force-stop`, then `am start` of the chat deep link, signed in, no PIN gate): `am start -W` TotalTime 291 ms (one tap); from `[UNLOCK_FACTS]` the conversation is drawn from the device copy after 1.24, 1.08 and 1.21 s (`[LANDING_PREVIEW]`, 60 messages, store open 241-353 ms) and `[TAP #1] selected` follows after 2.15, 2.01 and 2.11 s (1.63-1.75 s after `[TAP #1] deep-link`). NOT taken: that build's in-app log had no `login-start` line (it writes `[BOOT] login-start` since 2027-01-02), so the unlock reads could not be laid against it; the iPhone and the PIN-gate case were not run.

**Readings owed** (Mi 9T and iPhone, killed app, `am start` of `fr.emse.canari://chat/<groupId>`):
- `[UNLOCK_FACTS]` against `[TAP #n]` for the reads moved beside the gates ([page](../frontend/notification-to-conversation-latency.md#the-unlock-reads-run-beside-the-gates-2026-12-26-reading-owed)); the iPhone and the PIN-gate case were never run.
- A tap on a SALON: `[LANDING_PREVIEW] ... salon copy drawn before the session`, built 2027-01-01 and not yet read.

**Blocked on a reading:** the thread mount (~0.3 s of main thread) and F6 to F8 need the CDP instrument on a signed-in phone to rank them ([ranking](../frontend/notification-to-conversation-latency.md#what-is-left-after-f9-to-f13-ranked-by-evidence-2026-10-12)); F8 is high risk (durable before send). The ~150-250 ms per request behind the edge is an infrastructure question.

### P2 - the leading tab's history replay takes 17-112 s after a load (owner web log `1.8.3`, 2026-11-28)

Built: the lazy barrier, the per-group barrier ([page](../frontend/restore-replay-group-barrier.md)) and the `[RESTORE] replay breakdown` line ([cold-start](../frontend/cold-start.md#one-owner-asks-for-every-person-the-list-names-and-the-replay-says-where-its-time-goes-2026-12-16)).

**Blocked on a reading:** the seconds saved on a real large account, from that line on its next web log (`queue` near 0 for the `nothing` walks, low for walks with a row).

### P2 - the universal search's message index, kept SEALED between openings if the phone measures its rebuild too slow

The index ([design](../frontend/universal-search.md#the-local-message-index)) is rebuilt at every opening: 6.5 s for 50,000 messages on a desktop, in the background.

**Blocked on a reading:** the Mi 9T figure (`[SEARCH] local index` lines in the in-app log). Build only if it is too long on a large store. Proposed then: one AES-GCM blob per conversation under the device key in a new `SealedStore` (re-sealed by `swapSealedPayloads`), patched through the `db/messageWrites.ts` seam, its version from durable state (`messageStoreIncarnation` or a row count, never a clock), erased at a wipe. SQLite FTS5 is refused ([why](../frontend/universal-search.md#why-in-memory-and-not-on-disk-the-evidence)). It is key storage, so it takes the deep review.

### P2 - the ~2.5 s main-thread stall after the restore seeds its rows (owner web log `1.12.0`, 2026-12-20)

**Blocked on a reading:** `[LONGTASK]` (with its slow-frame line, which names the script and splits render from layout) against `[RESTORE]` on the next large-account Chromium web log ([cold-start](../frontend/cold-start.md#a-boot-asks-for-ids-in-many-turns-one-round-in-flight-per-kind-2026-12-20)). Candidates: 207 row sets and tile mounts, the boot drain through the in-page MLS WASM, the 11.4 MB state load. Also, 49 expired key packages sit in that state (MLS area). **Exit:** once fixed, remove `utils/longTaskWatch.ts` or raise its threshold.

### P3 - every load of a web tab repeats the full boot: each community's distribution group and member list

The bodies are revalidated (304 when unchanged, `common/revalidate.ts`).

**Readings owed:** a dev boot twice in a row showing 304s on `distribution-group` and `members`, community and salon.

**Refused by the MLS deep review (2027-01-01), as asked:** the request COUNT by persisting the key-group version pass across a reload, because the version does not cover a device revoked while its member stays ([verdict](../decisions/2027-01-01/the-leads-decisions-of-2027-01-01.md), item 5, with the four conditions that would make it acceptable). The follower tab taking the leader's answer waits on a design that meets them.
