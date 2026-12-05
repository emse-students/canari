# Offline: what the app can do without a connection, audited against the owner's rule

> **THE RULE (owner, 2026-11-30):** *"tout ce qui peut se faire hors ligne dans Canari doit pouvoir se
> faire hors ligne. L'app hors ligne doit être parfaitement utilisable, sauf que tout ce qui a besoin
> d'internet est mis en attente."* Recorded as decision 12 of
> [owner-decisions-of-2026-11-30](decisions/owner-decisions-of-2026-11-30.md); the durable form is in
> [durable-rules](durable-rules.md#offline---offline): **every user action that can be queued is queued durably,
> every action that cannot be queued says so BEFORE the tap, and a screen opens on what the device has.**
> The charter principle it serves is the second, *the essential is never lost* ([principes](../principes.md)).

Three tests per area: (a) the screen opens on what the device has, (b) an action that could finish later
is queued DURABLY, (c) an action that cannot be queued says so, never silently fails, never spins.

**Scope.** The rule applies to the NATIVE apps (Android, iOS, the desktop builds), which embed the
frontend. **The web stays an online client** (decision 15): there is NO service worker and none is
planned, so a browser with no connection shows the browser's own error page on a cold start. The mail
client's device copy is the one deliberate exception to "the server holds the truth", decision 14.

This page is the audit of 2026-11-30 (read-only when it was written; paths are relative to
`frontend/src/` unless prefixed `docs/`). Evidence tags: **V** = read in the code during the audit, **W** =
taken from the wiki ([offline-and-weak-network](frontend/offline-and-weak-network.md) = OWN,
[chat](frontend/modules/chat.md), [posts](frontend/modules/posts.md), [forms](frontend/modules/forms.md),
[local-first-ui](frontend/local-first-ui.md) = LFU), not re-read in source.

## 0. What has been fixed, and where the rest is planned

| Rows | What | Where |
| --- | --- | --- |
| 31 (answers draft), 16 (edit draft), 40 (bio draft), 36 (create and edit form draft), 47 (mail draft) | What the member is typing survives a failed send and an app kill: ONE per-account helper, `lib/utils/localDraft.ts`, form answers and the mail draft SEALED under the device key by ONE shared store (`lib/utils/sealedDraftStore.ts`: the answers can be personal; the mail draft is bound to its mailbox, `lib/mail/mailLocalDraft.ts`); the rest in the clear, since the server is about to hold it; a draft typed against a server value that has since changed is dropped, never laid over it; everything erased at sign-out, at the mailbox sign-out (mail) and by the account deletion | the pull request of this page (1.8.5) |
| 11, 12 (salon attachment, edit, reaction), 54 (moderation report), 28 (the agenda delete swallowing its error) | The durable owed-write base and its first users | the sibling pull request (1.8.5) |
| 18-22, 25, 41, 44, 55 and the pre-flight of 33, 34, 37, 53 | SET writes on the durable base, comments queued, "needs a connection" said before the tap | planned for 1.8.6 ([plan](plan.md)) |
| 27, 30, 35, 38, 45, 46, 48, 16-17 and 40 (queued), 28 and 36 (queued) | Stored copies, the mail device copy, the queued mail send, post/profile/event writes queued | planned for 1.8.7 |
| 6, 7, 15, 24, 32, 52 | The polish | planned for 1.9.1 |
| 56 | The web service worker | **declined**, decision 15 |
| 51 | Ranked Minesweeper | PR #4326, decision 13 |

The audit table below is kept as it was written, so a row can still be read against the code it
described; the table above says which rows have since moved.

## 1. The queue mechanisms that already exist (reuse these, build no second outbox)

| # | Mechanism | Durability | Who uses it | Evidence |
| --- | --- | --- | --- | --- |
| Q1 | **MLS outbox** (`enqueueOutboxMessage`, `enqueueOutboxTake`): IndexedDB / SQLite rows, backoff ladder, reconnect trigger, 5xx park + Retry, media bytes in a blob store beside the row, native background mirror | Survives kill | DM/group text, media, edits, deletes, reactions, pins, read watermarks, nickname | V `utils/chat/outbox.ts:5986,6069`; `utils/chat/retryLadder.ts:12,31`; `utils/chat/messaging.ts:1072,1274,1338,1381,1403,1457`; W OWN 2, 13.7, 17 |
| Q2 | **Salon unsent ledger** (`salonUnsent.ts`): localStorage per user, written BEFORE the POST, server idempotence on `clientMessageId` (migration 090) | Survives kill (text only) | Salon text/reply | V `utils/chat/salonUnsent.ts:17,95-107`; W OWN 16 |
| Q3 | **Salon owed-writes map** (`salonOwed.ts`): latest-wins per key, fired by `connectivity.onReconnect` | **Memory only** by design | Salon edit, reaction, pin, vote | V `utils/chat/salonOwed.ts:1-50` |
| Q4 | **Salon read-mark queue** and **DM read-mark flush** | Survives kill | Read receipts | V `utils/chat/salonReadMarkQueue.ts`; `messaging.ts:1481,1502`; W OWN 2 |
| Q5 | **Background publish queue** (`posts/publishQueue/*`): IndexedDB rows + file store, resumable chunks, client post id, Pause/Retry/Delete, banner, Web Lock across tabs, waits for `/api/version` readiness | Survives kill | Posts, CanaReels publish | V `lib/posts/publishQueue/publishQueue.ts:1-60`; `publishQueueStore.ts:244-328`; `components/posts/CreatePostForm.svelte:719`; `components/reels/ReelPublishSheet.svelte:42,216` |
| Q6 | **Pending group exits / pending rename** (durable rows, idempotent, cleared only by an answer) | Survives kill | Leave/delete conversation, group rename | V `lib/db/types.ts:618`; `utils/chat/groupActions.ts:417,464`; W chat.md "An exit is owed to the SERVER (DEL-10)" |
| Q7 | **Form draft device copies** (`CanariDBFormDrafts_<user>`, resent at `online`) | Survives kill | Form BUILDER autosave only | V `lib/forms/autosave.svelte.ts:11-20`; `forms/draftCopies.ts:41-84`; `forms/draftResend.ts:79-95` |
| Q8 | **Local copies** (`localCopyStore`, sealed slot in `feed_pages`): feed first pages (4 tabs), bell (50 rows), 12 opened profiles, peer names, workspace snapshot | Survives kill, READ side | Feed, bell, profiles, communities list | V `lib/localCopies/localCopyStore.svelte.ts`; `stores/postNotifStore.svelte.ts:100-125`; `routes/profile/[id]/+page.svelte` (imports `profileCopies`); W LFU 4ter, posts.md 2596+, community-open-budget F1/F4 |
| Q9 | **Comment draft** (localStorage per post) | Survives kill (text only) | Post comment box | V `components/posts/CommentComposer.svelte:271-290` |
| Q10 | **Post composer draft** (localStorage, "images are not persisted") | Survives kill (text only) | Post composer | V `posts/postComposerDraft.ts:20-21` |
| Triggers | `connectivity.isOffline` and `connectivity.onReconnect` are THE signal (event, never a clock); the ring shows grey/amber | - | everything above | V `stores/connectivity.svelte.ts:173`; W OWN "connection ring" |

Observation V: outside chat, posts and forms-builder, **no feature reads `connectivity` at all** (the only `.svelte` files importing it: `components/layout/ChatBackgroundService.svelte`, `components/messages/MessageBubble.svelte`, `routes/posts/+page.svelte`). Every other screen just attempts the request and maps the failure to a sentence. So "told" is real everywhere I checked, but it is told AFTER the attempt, with no hold and no queue.

## 2. Audit table

Legend. Opens offline: YES (device copy), PART, NO. Queued: durable (survives kill) / memory (page life only) / none. Failure: QUEUED, TOLD (sentence, row rolled back, text kept on the page), SILENT. Size S <= 1 day, M = a PR of its own, L = multi-PR.

| # | Area / action | Opens offline? | Queued? | On failed send | Could it be queued, and why not | Fix | Evidence |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | **DM/group: open conversation, history** | YES (local store, offline unlock) | n/a | n/a | n/a | done | W OWN 2, auth.md |
| 2 | **DM/group: text send** | YES | durable (Q1), optimistic bubble `pending`, ladder, 5xx park -> "Echec + Reessayer" | QUEUED | done. MLS encrypts at flush (epoch-bound), which is why Q1 is the right place | done | V `messaging.ts:1072`; W OWN 2/3.1/17 |
| 3 | **DM/group: media send** | YES | durable, bytes in blob store, resumable | QUEUED; storage refusal handed back to composer (P3 entry) | done | done | W OWN 13.7, chat.md 2620-2633; V `useMessaging.svelte.ts:4658` |
| 4 | **DM/group: edit, delete, react, pin, nickname** | YES | durable control entries (Q1); delete of unsent withdraws | QUEUED | done. Open entry: edit of a queued message whose file is later withdrawn still goes out (`backlog.d/p3-an-edit-of-a-queued-message-...`) | S (existing backlog) | V `messaging.ts:1274,1338,1381,1403,1428`; W |
| 5 | **DM/group: read receipts** | YES | durable (DM watermark control; salon localStorage queue) | QUEUED | done | done | V `messaging.ts:1457,1481`; `salonReadMarkQueue.ts` |
| 6 | **DM/group: reaction notice to author** (`notifyReaction`) | n/a | none (fire-and-forget) | SILENT (the push to the author is dropped; the reaction itself is durable) | Could ride on the reaction control entry server-side; low value | P3 S | V `messaging.ts:1274-1300` (comment "fire-and-forget, non-fatal") |
| 7 | **DM/group: create conversation / add member / remove member** | n/a (action) | none | TOLD (inferred: no `isOffline` consult in `groupCreation.ts`/`groupActions.ts`) | Needs the peer's KeyPackage and a server-ordered commit: not queueable as a frame. The INTENT (create DM with X, add Y) could be held and run at reconnect; value moderate | M (intent queue) | V grep: no connectivity use in `utils/chat/groupCreation.ts`; W OWN 6.3 |
| 8 | **DM/group: leave / delete conversation; rename** | YES | durable (Q6) | QUEUED | done | done | V `db/types.ts:618`, `groupActions.ts:464`; W chat.md DEL-10 |
| 9 | **Salon (community channel): open** | YES (last page kept, F1 list) | n/a | n/a | n/a | done | W community-open-budget F1/F4, OWN 2 |
| 10 | **Salon: text/reply send** | YES | durable (Q2), echo `pending`, offline hold, lane order, `unconfirmed` + Retry/Discard | QUEUED | done. Server idempotence on client id | done | V `messaging.ts:552,658-660,725`; `salonUnsent.ts:17`; W OWN 16 |
| 11 | **Salon: attachment send** | YES | **memory only**: file lives in the page's `File`; a reload or kill drops row AND file | Offline: held for reconnect while the page lives; **after a kill: row and file vanish with no trace** | Yes: DM media already persists file bytes in `outboxBlob` (Q1). Reuse its blob store + a ledger entry keyed by the client id; the upload is resumable | **M** | V `utils/chat/salonAttachmentSend.ts` header ("MEMORY ONLY ... A reload mid-upload loses the row and the file together"), `:344`; `messaging.ts:716-723` ("not written to the unsent ledger") |
| 12 | **Salon: edit, reaction, pin, vote** | YES | **memory only** (Q3), latest-wins, fired at reconnect | Told never; kill while owed = **the optimistic edit/reaction is silently dropped** (the row reloads from the server with the old text/state) | Edit and reaction: yes, they are idempotent on the client message id (server 090) -> persist them in the ledger. Pin/vote: deliberate (replaying a day-old pin overrides what the community did) -> keep memory-only but SAY it (toast "will be sent when back online, lost if you close") or drop with an explicit message | **S-M** (edit+reaction); S (message for pin/vote) | V `salonOwed.ts:11-14` ("Memory only, on purpose"); W OWN 16 |
| 13 | **Salon: poll/pin/vote result display, read mark** | YES | read mark durable (Q4) | n/a | done | done | V `salonReadMarkQueue.ts` |
| 14 | **Feed: read** (Pour toi, tabs) | YES (first page of 4 bare tabs, sealed, no age limit) | n/a | n/a | n/a | done; infinite scroll beyond page 1 needs the link | W posts.md 2596-2670; V `routes/posts/+page.svelte` imports `connectivity` |
| 15 | **Post create (text/media/poll/scheduled)** | YES (composer opens) | durable (Q5), composer closes when the post is on the device | QUEUED (Retry, Pause, Delete) | done. Gap: composer images before "Publier" are not in the draft (P3) | P3 S | V `CreatePostForm.svelte:625-770`, `publishQueue.ts:1-60`, `postComposerDraft.ts:20-21` |
| 16 | **Post edit** | PART (card from copy; editor needs the post) | none | TOLD (`publishFailureMessage`, editor stays with the text); kill/leave loses the edit | Yes, with a per-post latest-wins owed write; but conflicts with moderation and attachments (multi-media edit) -> M. Cheaper S step: persist the edit text as a draft like Q9 | M (queue) or S (draft) | V `components/posts/EditPostForm.svelte:414-428` |
| 17 | **Post delete** | PART | none | TOLD | Yes, idempotent by id (tombstone semantics like the salon delete) | S-M | V `posts/postDeletion.ts` (not read in depth; call site `PostCard.svelte:510-515`) |
| 18 | **Post like / reaction** | YES (card from copy) | none | **TOLD + ROLLED BACK** ("could not reach the server"): the tap is discarded | Yes, textbook case: a reaction SETS state per (user, post) -> latest-wins owed write, same shape as `salonOwed` but durable | **S-M** | V `PostCard.svelte:421-456`; `posts/postReaction.ts:71-80`; W posts.md 2867 ("no offline queue is added", a decision from 2026-10-15) |
| 19 | **Poll vote on a post** | YES | none | TOLD + ROLLED BACK | Yes (SETs the whole answer; `votePoll` replaces it) unless the poll closed meanwhile -> server decides at replay and says so | S-M | V `PostCard.svelte:383-410` |
| 20 | **Comment add** | YES (thread from the card) | none; **draft kept** (Q9) and text handed back to the composer | TOLD; text safe; GIF/image media not in the draft | Yes: client id like the post's (`post-client-id`) makes a replay one row. Needs a durable row + ordering inside a thread | **M** | V `postCommentThread.svelte.ts:175-228`, `CommentComposer.svelte:289` |
| 21 | **Comment like / edit / delete** | YES | none | TOLD, row rolled back (like), "unable to edit/delete" | like: yes (S); edit/delete: yes once the comment has a durable client id (depends on #20) | S (like), M (edit/delete) | V `postCommentThread.svelte.ts:242,272,292` |
| 22 | **Follow / unfollow, follow request** | PART (state copy for followed? no: statuses are read per session) | none | TOLD, optimistic UI restored | Yes, SET-semantics, latest-wins | S-M | V `follows/followState.svelte.ts:1-30` |
| 23 | **CanaReels: publish** | YES | durable (Q5) | QUEUED | done | done | V `ReelPublishSheet.svelte:42,216` |
| 24 | **CanaReels: watch** | PART (blob cache only for what was already played; the stream/ordering is server) | n/a | skeleton/error "unreachable" typed | Watching never queues; a short "last N reels" cache is the only gain | L, low value | W posts.md 1759-1765, OWN 2 ("Media view") |
| 25 | **CanaReels: like / comment** | as 18/20 | none | TOLD | as 18/20 | as 18/20 | V `components/reels/ReelViewer.svelte:455` |
| 26 | **Reel / media sent in chat** | YES | durable (Q1) | QUEUED | done | done | W reels-in-chat.md:383 |
| 27 | **Agenda / calendar: open** | **NO** (no stored copy; `agendaMonth` fetches by range, no cache) | n/a | spinner/empty or error (inferred) | Read side is cacheable: last viewed months in a sealed `localCopyStore` slot | **M** | V `lib/calendar/agendaMonth.svelte.ts` (no cache), grep of `lib/calendar`, `routes/calendar` shows only `agendaSpaceFilter` in localStorage |
| 28 | **Event create / edit / delete (association agenda)** | NO | none | TOLD (inferred: `catch {}` at `+page.svelte:390`: **the delete path swallows the error with an empty catch**) | Admin actions with server-side permission and co-organiser checks; create can carry a client id; delete idempotent. Low frequency | M; **S** for the empty catch (it must say something) | V `routes/calendar/+page.svelte:378-390,579-601` |
| 29 | **Event "add to my calendar" / ICS export** | YES for an event already on screen (inferred) | n/a | n/a | local op | done | W calendar.md |
| 30 | **Forms: list and open a form to fill** | **NO** (no copy; `getForm` per open) | n/a | error state | Cacheable per form (questions are static between revisions); the fill page needs the server for seat holds, prices, waitlist | **M** | V `routes/forms/[id]/+page.svelte:506,523` |
| 31 | **Forms: submit an answer** | NO | none | TOLD, answers kept on the page; **kill/navigate = answers lost** | Free, uncapped, un-gated forms: yes (client submission id + replay). Anything with seats, price, waitlist, payment: **no, it needs the server's verdict (seat hold, checkout)** and must say so explicitly | M for the free subset; **S** for a local answers-draft that survives a kill | V `routes/forms/[id]/+page.svelte:1050-1110`; W forms.md seat holds |
| 32 | **Forms: builder / editor** | YES (builder autosave) | durable (Q7), status "Non enregistre - hors ligne", resend at `online` | QUEUED | done. Divergence: resends on raw `window` `online` (`draftResend.ts:87`), not `connectivity.onReconnect`; a trigger-to-try, fine, but not the shared signal | P3 S | V `forms/autosave.svelte.ts:11-20`, `forms/draftResend.ts:79-95`, `forms/draftCopies.ts:41` |
| 33 | **Forms: payments / cotisations / shop / checkout** | NO | none | TOLD | **Cannot be queued: a payment needs the processor's live answer.** Must say "needs a connection" up front instead of failing after the tap | S (pre-flight message from `connectivity.isOffline`) | W public-paid-forms-chantier.md, V form submit above |
| 34 | **Bookings / reservations** | NO | none | TOLD (inferred) | **Not queueable in the value sense**: a slot must be granted or refused by the server (conflicts). A "request" intent queue is possible but misleading | S (pre-flight message) | V `lib/bookings/api.ts` exists, no connectivity use (grep) |
| 35 | **Associations: list/detail, directory, members** | **NO** (SharedCache = memory, 5-minute TTL, cleared on restart) | n/a | error state | Read side: sealed copy of "my associations", directory first page, last N details | **M** | V `lib/utils/sharedCache.ts:1-35` ("NOT a store"), `associations/api.ts:776,1209` |
| 36 | **Associations: join, request membership, create, edit settings** | NO | none | TOLD; forms keep fields on the page only (no draft in `routes/associations`, `components/associations`: grep found none) | Joins: SET semantics, queueable (S-M). Create/edit: needs permissions and uniqueness answers -> keep a local draft instead | S (draft) / M (queue join) | V grep (no drafts), `associations/api.ts:1404` |
| 37 | **Admin screens (moderation, users, platform, storage...)** | NO | none | TOLD | **Not queueable: they act on shared state and need the server's current view** (a moderator acting on a stale copy is worse). Must stay online-only but say so | S (say it) | V `routes/admin/*` exist; W moderation-authority.md |
| 38 | **Profile: view own** | **NO** (`/profile/me` has no copy; only `[id]` uses `profileCopies`) | n/a | error | Add own profile to the sealed slot (the machinery exists) | **S** | V `profile/myProfileModel.svelte.ts:59-75`; `grep profileCopies` -> only `routes/profile/[id]` and `lib/profile/profileCopies.ts` |
| 39 | **Profile: view others** | YES for the last 12 opened | n/a | n/a | n/a | done | W LFU 4ter |
| 40 | **Profile edit (bio, role history, avatar, display name)** | PART | none | TOLD, field stays until leave | SET-semantics, queueable latest-wins (S-M); avatar upload = file, resumable (M) | S-M | V `components/profile/ProfileBioSection.svelte:35-45`; `profile/api.ts:115-154` |
| 41 | **Settings: notification preferences** | YES (device copy of last answer) | none | **TOLD**, switch reverted, `saveError` | SET-semantics, queueable (S), but a revert + sentence is acceptable | S | V `stores/notificationPreferences.svelte.ts:208-245`; `components/settings/SettingsNotificationsSection.svelte:49-53` |
| 42 | **Settings: local prefs** (sounds, theme, vibrations, mail-watch switch, retention?) | YES | local | n/a | n/a | done | V `stores/settingsStore.svelte.ts:34-56` |
| 43 | **Bell: open** | YES (copy, 50 rows) | n/a | n/a | n/a | done | V `postNotifStore.svelte.ts:100-125` |
| 44 | **Bell: mark read** | YES | none: skipped while the list is the device copy; on failure nothing local either | **Silent but self-healing**: a read made offline is not recorded (badge stays), re-derived at next page visit | Trivial: apply locally at once and owe the server call to `onReconnect` | **S** | V `postNotifStore.svelte.ts:129-165,267` |
| 45 | **Mail (Zimbra): open inbox/thread** | **NO** (nothing stored: list/thread in memory; only sealed password, watch cursor, watch switch in localStorage) | n/a | error panel (classified) | Reading cached mail is a privacy decision (school mail on the device); the wiki says a later lot "that persists mail (a cached list, a draft) adds its key HERE". Owner call taken: decision 14 (kept encrypted) | L (+ decision) | V `lib/mail/mailLocalData.ts:10-24`; `mail/mailStore.svelte.ts:204-225` |
| 46 | **Mail: send** | PART (composer opens) | none | TOLD (`failure` kind on the composer, composer stays open); **kill/background = text lost** | Yes in principle (message carries its own `suid`, so replay is idempotent), but SOAP needs the sealed password + relay session at replay time -> only when "Retenir" was ticked | M-L | V `components/mail/MailCompose.svelte:8-10,88-102` |
| 47 | **Mail: save draft on close** | PART | none | Offline: save fails -> toast, composer stays open (not lost while the page lives) ; **no device copy of the draft** | Yes: local draft in the sealed store, resend later. S for a local draft (add key to `mailLocalKeys`) | S-M | V `MailCompose.svelte:106-130`; `mailLocalData.ts:14-15` |
| 48 | **Mail: flag/move/trash/read actions** | NO | none | TOLD | SET-semantics, queueable once a mail cache exists | M (after #45) | V `mail/mailApi.ts` |
| 49 | **Search (directory, users, in-app)** | NO | n/a | error | Search is "not stored" by decision; local search of conversations works (local store, inferred) | n/a | W posts.md 2867, search-contract.md |
| 50 | **Games: Minesweeper unranked** | YES | local | n/a | n/a | done | V `MinesweeperModal.svelte:144-147` |
| 51 | **Games: ranked start / submit** | NO | - | - | covered by PR #4326; note: start needs a server challenge (seed) -> not queueable | covered | PR #4326 |
| 52 | **Games: leaderboard / replay** | NO | n/a | error | cacheable but low value | P3 M | V `minesweeper/api.ts:193-285` |
| 53 | **Calls** | n/a | none | `network` wait while the socket is down (W calls.md:830), missed call created from the hangup | **Not queueable: needs a live peer**; must say so | S (pre-flight message) | V `utils/callsAvailability.ts:22`; W calls.md 135,830 |
| 54 | **Moderation reports** (post, comment, nickname, live, live chat line) | n/a | none | **TOLD, and the dialog closes** (`reportingPost = false` regardless): the reporter's chosen reason is discarded | Yes: a report is idempotent-ish and valuable; owed write with the target id + reason + snapshot for live chat lines (`message` text is captured client-side) | **S-M** | V `PostCard.svelte:727-735`; `posts/reportComment.ts:46,64`; `components/live/LiveChatReportDialog.svelte:63`; `moderation/api.ts:192,213` |
| 55 | **Block / mute / unblock a user** | PART | none | TOLD | SET-semantics, queueable; a block that fails to apply offline is a safety gap for the blocker | S-M | V `users/blocks` (called in `followState.svelte.ts:35`); W moderation-and-blocking.md |
| 56 | **Web cold start (no native shell)** | **NO**: browser error page (`ERR_INTERNET_DISCONNECTED`), no service worker; native Tauri apps embed the frontend and are unaffected | n/a | - | Service worker with app-shell precache (WP-W6 in the plan, never built) | **L** | V grep `serviceWorker` in `src/` and `static/` = empty; W OWN 2 (Cold start row), R10, WP-W6 |
| 57 | **Sign-in / refresh while offline** | YES for an unlock (offline unlock), no refresh storm | n/a | n/a | n/a | done | W OWN 15, auth.md offline-unlock |
| 58 | **Account-level reads at boot** (unread counts, workspaces, presence) | YES | n/a | one accusing line per spell | n/a | done | W OWN 15/22 |

## 3. Notes

**N1. The big picture.** Chat (DM, group, salon text) and post/reel publishing meet the rule: optimistic row, durable queue, reconnect event, told and Retry on a permanent failure. Everything else is "try, and say it failed". The rule asks for queueing wherever it makes sense, so the question for each remaining area is whether it is a SET (idempotent state: a reaction, a vote, a follow, a preference, a block, a read mark) or a CREATE (needs a client id) or a VERDICT (a seat, a slot, a payment, a moderator acting on shared state).

**N2. The three categories, which decide the fix.**
- *SET writes* (reaction, poll vote, follow, block, mute, notification prefs, bio, bell read, join): one tiny durable "owed writes" store keyed by `<kind>:<target>`, latest-wins, fired by `connectivity.onReconnect`. `salonOwed.ts` is already exactly this shape in memory; the cheapest design is to make it durable and generic (IndexedDB table beside the outbox, keyed per account, wiped by `accountLocalWipe`), not to write a new queue per feature. Replay hazard: a stale SET overriding a newer decision of someone else (why pin/vote were kept memory-only). Mitigation already in the wiki: let the server's answer win and say so ("your vote was not applied: the poll closed").
- *CREATE writes* (comment, event, form answer without seats, report, mail send): need a client-minted id the server stores (post and salon already have `post-client-id.ts` and migration 090). Comments are the most valuable; reports the cheapest (a report is rarely order-sensitive).
- *VERDICT writes* (payment, booking, seat-capped form, ranked game start, admin and moderator actions, calls, add member to an MLS group): cannot be queued honestly. The rule then asks for an explicit statement BEFORE the user invests effort: a pre-flight "needs a connection" from `connectivity.isOffline`, not a failure after the tap. Today none of these consult connectivity (V: only three `.svelte` files do).

**N3. Silent-loss paths found (the P1 list), each verified.**
1. Salon attachment: memory only; reload or kill drops row and file (`salonAttachmentSend.ts` header and `messaging.ts:716-723`).
2. Salon edit and reaction owed offline: memory only; a kill discards them and the row comes back unedited (`salonOwed.ts:11-14`). Deliberate for pin/vote, but not told, and not necessary for edit/reaction (idempotent on the client id).
3. Moderation report: the dialog closes on failure after showing a sentence; the reporter must start over (`PostCard.svelte:727-735`). Told, not silent, but the reason is thrown away; counted here because a report is a safety act.
4. Mail: no device copy of an unsent or unsaved message; closing offline keeps the composer open (good) but a kill loses the text (`MailCompose.svelte:106-130`, `mailLocalData.ts:10-15`).
5. Form answer: kept on the page only; a kill or a back-navigation after a transport failure loses it (`routes/forms/[id]/+page.svelte:1100-1110`).
6. Event delete in the agenda: `catch {}` with no sentence (`routes/calendar/+page.svelte:390`): the one SILENT failure found in a UI action, regardless of queueing.
7. Post edit / association create-edit forms / profile bio: fields live on the page only; told on failure, lost on kill. Lower value than 1-6.

**N4. Existing decision to revisit.** `docs/wiki/frontend/modules/posts.md:2867` records "Reactions, votes and comments act on the server as before; no offline queue is added" (2026-10-15). It predates the owner's rule of 2026-11-30 and is the main reason rows 18-21 are open. It is a decision the owner's new rule supersedes; the wiki entry should be reconciled when the first of them ships.

**N5. What was NOT verified (inferred).** Behaviour of agenda, forms list, associations, directory, bookings, shop and admin screens when opened offline was inferred from absence of any stored copy (greps for `localStorage`, `indexedDB`, `localCopyStore` and `SharedCache` use in those folders) and from their code paths awaiting a request on mount; I did not run them offline. Whether native shells show a spinner, an empty state or an error is unmeasured (could be a spinner that never ends, which the rule forbids: needs a measurement on the Mi 9T in airplane mode). Post delete (row 17), block/mute (row 55), `/profile/me` redirect behaviour (row 38) and conversation creation (row 7) were not read in depth.

**N6. Wiki and backlog items already in flight that touch this** (so nothing is double-built): `backlog.d/p2-outbox-entries-follow-their-conversation.md`, `p3-an-edit-of-a-queued-message-whose-send-never-happens.md` (target 1.9.1), `p3-what-the-offline-cold-start-fix-still-leaves-open.md` (1.9.2), `p3-the-offline-reconnect-reads-owed-of-batch-10.md`, `p3-connectivity-stays-reachable-through-a-captive-portal-so-the-send-waits-for.md`, `p3-a-media-send-refused-by-storage-is-handed-back-to-the-composer.md`, `p2-uploads-of-several-photos-are-slow-on-a-bad-network-and-stop-in-the-background.md`; and in OWN the unbuilt WP-OFF-7 (re-POST the same MLS bytes) and WP-W6 (service worker), WP-W7 (thumbnails).

**N7. Charter check** (`docs/principes.md`): principle 2 ("the essential is never lost") is the one that decides the order: lost input (N3) before unusable screens, unusable screens before polish.
