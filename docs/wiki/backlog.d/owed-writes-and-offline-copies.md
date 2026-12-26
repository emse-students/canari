## P2 - Offline: owed writes, cached copies and cold start

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - an event create or edit and an association create or edit offline are told and kept as text only; the avatar upload is not queued (2026-11-30)

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 28, 36, 40). The post edit,
the post delete and the bio edit are queued since 1.12.6 ([posts](../frontend/modules/posts.md#a-post-edit-and-a-post-delete-are-owed-writes-1126), the bio in [offline](../offline.md)).
The event delete and the profile role-history delete are owed writes too (`eventDeleteWritesOwed.ts`, `roleHistoryDeleteOwed.ts`; [offline](../offline.md)). What is left: the typed fields of the association create and edit forms are kept on the device
(`lib/utils/localDraft.ts`) but SENT only when the member comes back and presses save.

**What a fix has to say**: an event create can carry a client id and a delete is idempotent, with the
server's permission and co-organiser checks answering at replay (needs a server client-id column, so
not code-only); an association create or edit needs the server's permission and uniqueness answers, so
it keeps the draft and says "needs a connection". An avatar upload is a file and rides the resumable
blob store.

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

### P3 - offline polish: composer images and comment media are not in a draft (2026-11-30)

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 15, 20, 24). Small, and none
loses what a member typed: the post composer's images before "Publier" are not in its draft (held in
memory, `postComposerDraft.ts`), nor is a GIF or an image of a comment. A fix keeps the picked files as
blobs on the device (the publish queue's store) and restores them with the text. (The forms builder's
reconnect trigger is now `connectivity.onReconnect`, 1.12.6.)

### P3 - what the offline cold start fix still leaves open (Mi 9T, `v1.2.9-alpha.1`, 2026-10-15; re-read 2026-11-11)

Item (c) of
[offline-and-weak-network section 15](../frontend/offline-and-weak-network.md#15-an-offline-cold-start-sends-nothing-it-knows-will-fail-2026-10-15)
is still true on `main` ((b) and (d) shipped in 1.12.6, WP-HOLD-NOTHING in #2027; its bench reading is a row of
[the readings owed](../plan.md#readings-owed)). It needs a per-device presence feed the server exposes only through the member listing, so a poll to design.

- **(c) Nothing re-asks our OWN other devices when one comes online.** `repair.ts` files the history
  as unanswerable for the epoch when only our own devices hold the group and none is online.
  `whenAnyComesOnline` watches USERS, and our own user is always online, so it would fire at once.
  The fix is a per-device presence waiter; the roster already carries `onlineDevices`. Until then the
  next start re-reads presence.

Reading owed (prose, on the first alpha holding it): on the Mi 9T in airplane mode, (1) follow an association and kill the app, (2) open the bell and read its rows, (3) switch two notification categories off in the settings; reconnect each time and see the server hold the follow, the read rows (badge gone on the web too) and the latest set of categories, with "Tes choix seront enregistrés dès que la connexion revient" shown while owed.

Reading owed (prose, on the first alpha holding the post and bio writes): on the Mi 9T in airplane mode, edit a post's text, delete another post, edit the bio, kill the app, reconnect, and see the server hold each (the deleted card gone, the edit shown, the bio saved).

Reading owed (prose, on the first alpha holding the event and role-history deletes): on the Mi 9T in airplane mode, delete an event in the agenda (it stays, labelled "suppression en attente") and a role-history entry on the profile, kill the app, reconnect, and see both gone on the server. Then repeat on an event that gets a registration from another account while the phone is offline: the delete must be refused with the "changed while you were offline" toast and the event must stay.

Follow-up once #5408 and the event delete are both merged: `apps/social-service/src/associations/event-delete-base.ts` and `event-edit-base.ts` duplicate a small minute-compare helper (and the title/description/date/kind comparison); fold them into one module with the two codes kept (`EVENT_EDIT_STALE`, `EVENT_DELETE_STALE`).
