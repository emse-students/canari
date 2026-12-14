## P2 - Offline: owed writes, cached copies and cold start

target: 1.10.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - a comment's edit or delete tapped offline is refused; it must be an owed write on the comment's client id (2026-12-08)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) row 21). The CREATE half is built:
a comment of text tapped offline, or that got no answer, is queued under its client id by the publish
queue and a picture comment always was ([posts](../frontend/modules/posts.md#the-other-composers-on-the-same-queue)).
What remains is the comment's EDIT and DELETE, which still act on the server at once: offline they are
told ("unable to edit/delete the comment") and the tap is discarded.

**What a fix has to say**: both are SET-like writes on a comment that now has a durable client id, so
they ride the durable base of [owedWrites](../../../frontend/src/lib/utils/chat/owedWrites.ts) (one
kind each, `comment-edit` latest-wins per comment, `comment-delete` idempotent, handlers in
`owedWriteHandlers.ts`, as the report is), not a new queue. The row shows the edit as pending; a replay
the server refuses (the comment is gone, moderation removed it) says so and the server's answer wins.
A queued comment that has not landed is not editable (its controls are withheld); deleting it is the
queue's own Delete.

_2026-12-13: not built in the P2 batch G; it needs a new comment-edit and comment-delete kind in `owedWrites` plus the row pending state, a slice of its own. Still 1.10.2._

### P2 - the forms list and a form to fill, the associations and the directory open on nothing offline (2026-11-30)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 27, 30, 35, 38). None keeps a
stored copy: the agenda fetches by month range, a form is read per open, the associations sit in
`SharedCache` (memory, five minutes, gone at a restart) and `/profile/me` has no copy although `/profile/[id]` does.

_2026-12-08: the agenda (27) and the reader's own profile (38) shipped on the shared primitive `lib/localCopies/lastAnswerCache.ts` ([offline](../offline.md#the-last-answer-cache-192)). Left: rows 30 and 35 below, which are to be built on that same primitive; and move `profileCopies.ts` (opened profiles, which predates it) onto `createLastAnswerCache`. The primitive recalls only after a `TransportFailureError` / `RequestDeadlineError`: a 5xx the server answered shows the error, not the copy (whether a 5xx should recall is open)._

**One mechanism fixes them**: the sealed `localCopyStore` slot the feed, the bell, the opened profiles
and the community list already use. Keep the last viewed agenda months, the questions of the forms
opened, "my associations" with the first page of the directory and the last details, and the reader's
own profile (the machinery of `profileCopies` exists). The fill page still needs the server for seat
holds, prices and the waitlist: it opens from the copy and says so before the send. A screen never
spins forever offline; that needs a measurement on the Mi 9T in airplane mode, which the audit did not
take.

### P2 - the admin screens still fail after the tap offline; they must say "needs a connection" before it (2026-11-30)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: the shared pre-flight shipped (`lib/utils/needsConnection.ts`, `<Button requiresServer>`, `ui/NeedsConnectionNote.svelte`, [offline](../offline.md) section 0) and is used by the form submit (payments, seats), the booking and block sheets, the call buttons and the group invite modal. What is left is the admin screens._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) row 37). An admin or moderator acting
on a stale copy is worse than not acting, so these are VERDICTS and cannot be queued: the rule (decision
12 of [owner-decisions-of-2026-11-30](../decisions/owner-decisions-of-2026-11-30.md)) is to say so UP FRONT.

**What remains**: put `requiresServer` on the action buttons of `routes/admin/*` (moderation, users,
platform, storage) and a `NeedsConnectionNote` in each screen's header, with a test per screen. No new
mechanism: the primitive exists. Also still raw: the forms resume-payment and the cotisation pay
buttons, if a reading shows them reachable offline.

### P2 - a post edit or delete, a profile edit, an event create or edit, and an association create or edit offline are told and kept as text only; they must be queued (2026-11-30)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 16, 17, 28, 36, 40). **Built in
1.8.5**: the typed fields of a post edit, the bio and the association create and edit forms are kept
on the device (`lib/utils/localDraft.ts`), so nothing typed is lost. They are still SENT only when the
member comes back and presses save.

**What a fix has to say**: a post delete is idempotent by id (tombstone semantics, like the salon
delete); a post edit and a profile edit are SET writes, latest-wins per target, on the durable
owed-write base, with the conflicts to moderation and multi-media edits decided (the text-only edit
first); an event create can carry a client id and a delete is idempotent, with the server's
permission and co-organiser checks answering at replay; an association create or edit needs the
server's permission and uniqueness answers, so it keeps the draft and says "needs a connection".
An avatar upload is a file and rides the resumable blob store.

### P2 - a comment like, a follow, a block, a preference or a join tapped offline is discarded; it must be an owed write that survives a kill (2026-11-30)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 18, 19, 21 (like), 22, 25, 41,
44, 55 and the join of 36). Today each is attempted at once; on a transport failure the optimistic row
is ROLLED BACK ("could not reach the server") and the tap is thrown away. The owner's rule says these
are queued, not refused.

**One mechanism fixes them all**: they are SET writes (state per account and target: a post like or
reaction, a poll vote, a follow or follow request, a comment like, a block or mute, the notification
preferences, joining an association, marking a bell row read). Make `salonOwed.ts` (latest-wins per
`<kind>:<target>`, fired by `connectivity.onReconnect`) DURABLE and generic - an IndexedDB table
beside the outbox, per account, wiped by `accountLocalWipe` - instead of a queue per feature. The
sibling pull request of the same date builds that base for the salon's edit, reaction and
attachment, the moderation report and the agenda delete; this entry moves the SET writes of the
other screens onto it.

**What a fix has to say**: the screen keeps the optimistic state and shows it as pending; a replay the
server refuses (the poll closed meanwhile, the post is gone) says so ("your vote was not applied"),
the server's answer winning. A block that cannot reach the server is told, never silent: it is a safety
act. This reverses "no offline queue is added" of 2026-10-15 in [posts](../frontend/modules/posts.md),
superseded by decision 12 of [owner-decisions-of-2026-11-30](../decisions/owner-decisions-of-2026-11-30.md).

#### Done and what remains (2026-12-08)

The durable base exists (`owedWrites.ts`, #4334). **Shipped on it:** the post reaction (rows 18, 25 for the reel double tap) and the poll vote (row 19), kinds `post-reaction` and `post-vote` in `posts/postSetWritesOwed.ts` ([offline-and-weak-network](../frontend/offline-and-weak-network.md#post-reactions-and-poll-votes-are-owed-2026-12-08)). **Remains, one kind and one handler each:** comment like (21; the comment ADD is the sibling entry), follow, unfollow and follow request (22), block, mute and unblock (55; a block that cannot reach the server must be TOLD, a safety act), notification preferences (41), joining an association (36), bell mark-read (44).

### P3 - creating a conversation or adding a member offline is told after the tap, and the reaction notice to the author is dropped (2026-11-30)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 6 and 7). Creating a DM or a
group and adding a member need the peer's KeyPackage and a server-ordered commit, so they cannot be
queued as a frame; the INTENT ("create a DM with X", "add Y") could be held and run at reconnect, value
moderate, and until then the pre-flight message of
[p2-an-action-that-needs-the-server-says-so-before-the-tap-when-offline](owed-writes-and-offline-copies.md#p2---the-admin-screens-still-fail-after-the-tap-offline-they-must-say-needs-a-connection-before-it-2026-11-30)
covers it. `notifyReaction` is fire-and-forget: a reaction made offline is durable, but the push to the
author is dropped; it could ride on the reaction's control entry.

### P3 - A leave made while the link is down loses its `memberLeft` notice for good (RM-8, 2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

When a member leaves while every request fails, `leaveGroupAndBroadcast`'s notice send throws:
`[GROUP] memberLeft notice for <8>… NOT delivered, and not sent later - the members see the roster
change without it: DeliveryUnreachableError`. The exit itself is kept and replayed on reconnect
(`pendingGroupExits.ts`, `[EXIT] ... leave replayed - server removed this user`), but the notice is
not: the local state is already forgotten, so nothing can encrypt it later. The others see the
roster change and the leaver's leaf goes at their next connection (`strayLeaves.ts`), but no
"X left" line ever appears in the conversation. Read on `1.4.1-alpha.3` (dev.9335201) by RM-8. Either
the owed exit carries the notice and its replay sends it before the server step, or the exit
replay produces the notice. RM-8 names the line as expected, in that row only, until then. The
online cousin of this is the GRP-6 entry below (a 403 race), whose fix is ordering.
Re-read 2026-11-11: still real - `pendingGroupExits.ts` carries no notice. Re-read again 2026-12-11.

### P3 - an edit of a queued message whose file is then withdrawn or fails for good still goes out, naming a message nobody receives


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Found** in the review of #3368 (caption edits, 2026-11-11). An edit of a DM or group message still
in the outbox is queued as its own `edit_message` control frame. `dependsOnAny` (`outbox.ts`) holds it
behind the message while the message is unsent. But if the message then never leaves, the hold is
lifted and the edit is sent anyway. That happens when its file is withdrawn ("Annuler", a delete of
an unsent message) or its upload fails for good. Each peer then keeps the edit as a parked mutation
(`keepPendingMutation`, `pendingMutations.ts`) for a target that will never arrive, with no end. A
text message's edit has the same shape, though a text rarely fails to send for good.

**What a fix has to say:** a withdrawal or final failure of a message also retires the control frames
still queued that name it (the same byte match `dependsOnAny` already makes). A parked edit whose
target never came also needs a bound decided from durable state, not from a clock. Mechanism:
[chat](../frontend/modules/chat.md#a-media-messages-edit-is-a-caption-edit-2026-11-11).

### P3 - offline polish: composer images, comment media, the forms builder's reconnect trigger, the reels and the leaderboard caches (2026-11-30)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 15, 20, 24, 32, 52). Small,
and none loses what a member typed: the post composer's images before "Publier" are not in its draft
(held in memory, `postComposerDraft.ts`), nor is a GIF or an image of a comment; the forms builder's
autosave resends on the raw `window` `online` event rather than `connectivity.onReconnect` (a trigger to
try, fine, but not the shared signal); CanaReels keep no cache beyond what was already played (a "last N
reels" copy is the only gain, low value); the Minesweeper leaderboard and replay are not stored.

### P3 - offline, the profile page shows only "Impossible de charger le profil"


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Seen on the Mi 9T, `1.9.0-alpha.7`, 2026-12-07, network off: the avatar button (top right) opens a page that says only "Erreur - Impossible de charger le profil", with no cached profile. The profile the app already holds (name, avatar) should draw from the device and say it is the kept copy, as the mail does ([offline](../offline.md)).

### P3 - what the offline cold start fix still leaves open (Mi 9T, `v1.2.9-alpha.1`, 2026-10-15; re-read 2026-11-11)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

Three of the four items from
[offline-and-weak-network section 15](../frontend/offline-and-weak-network.md#15-an-offline-cold-start-sends-nothing-it-knows-will-fail-2026-10-15)
are still true on `main`. The fourth, WP-HOLD-NOTHING, shipped (#2027); its bench reading is a row of
[the readings owed](../plan.md#readings-owed).

- **(b) The push context is not written again after an offline start.** `storeSessionPushContext`
  (`TauriMlsService.ts`) is fire-and-forget behind `getToken()`, and on an offline start that throws
  `TransportFailureError`. The catch logs and stops; the code comment says it is not retried at the
  reconnect. The native side keeps the previous launch's context until the next start. A retry on
  reconnect must first check that the device key has not changed meanwhile.
- **(c) Nothing re-asks our OWN other devices when one comes online.** `repair.ts` files the history
  as unanswerable for the epoch when only our own devices hold the group and none is online.
  `whenAnyComesOnline` watches USERS, and our own user is always online, so it would fire at once.
  The fix is a per-device presence waiter; the roster already carries `onlineDevices`. Until then the
  next start re-reads presence.
- **(d) A stale `navigator.onLine === false` can outlive a server outage.** A no-network spell ends
  on the reconnect (`online`, or any answered request) or on the return to the foreground. If the one
  spell refresh failed while the server was down, and the server comes back with no `online` event
  and no foreground, every later refresh is refused until one of the two happens.
