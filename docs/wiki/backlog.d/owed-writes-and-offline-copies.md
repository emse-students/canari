## P2 - Offline: owed writes, cached copies and cold start

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - an event create or edit and an association create or edit offline are told and kept as text only; the avatar upload is not queued (2026-11-30)

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 28, 36, 40). The post edit,
the post delete and the bio edit are queued since 1.12.6 ([posts](../frontend/modules/posts.md#a-post-edit-and-a-post-delete-are-owed-writes-1126), the bio in [offline](../offline.md)).
What is left: the typed fields of the association create and edit forms are kept on the device
(`lib/utils/localDraft.ts`) but SENT only when the member comes back and presses save.

**What a fix has to say**: an event create can carry a client id and a delete is idempotent, with the
server's permission and co-organiser checks answering at replay (needs a server client-id column, so
not code-only); an association create or edit needs the server's permission and uniqueness answers, so
it keeps the draft and says "needs a connection". An avatar upload is a file and rides the resumable
blob store.

### P3 - the reaction notice to the author is dropped when the reaction is made offline (2026-11-30)

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) row 7). `notifyReaction` is
fire-and-forget: a reaction made offline is durable, but the push to the author is dropped; it could
ride on the reaction's control entry. (Telling the member BEFORE the tap that a conversation or a
member add needs a connection was judged not worth building, 2026-12-17.)

### P3 - A leave made while the link is down loses its `memberLeft` notice for good (RM-8, 2026-10-25)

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
[chat](../frontend/modules/chat-composer.md).

### P3 - offline polish: composer images, comment media and the forms builder's reconnect trigger (2026-11-30)

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 15, 20, 24, 32, 52). Small,
and none loses what a member typed: the post composer's images before "Publier" are not in its draft
(held in memory, `postComposerDraft.ts`), nor is a GIF or an image of a comment; the forms builder's
autosave resends on the raw `window` `online` event rather than `connectivity.onReconnect` (a trigger to
try, fine, but not the shared signal).

### P3 - what the offline cold start fix still leaves open (Mi 9T, `v1.2.9-alpha.1`, 2026-10-15; re-read 2026-11-11)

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

Reading owed (prose, on the first alpha holding it): on the Mi 9T in airplane mode, (1) follow an association and kill the app, (2) open the bell and read its rows, (3) switch two notification categories off in the settings; reconnect each time and see the server hold the follow, the read rows (badge gone on the web too) and the latest set of categories, with "Tes choix seront enregistrés dès que la connexion revient" shown while owed.

Reading owed (prose, on the first alpha holding the post and bio writes): on the Mi 9T in airplane mode, edit a post's text, delete another post, edit the bio, kill the app, reconnect, and see the server hold each (the deleted card gone, the edit shown, the bio saved).
