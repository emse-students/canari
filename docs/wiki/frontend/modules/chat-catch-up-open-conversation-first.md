# Chat: the open conversation leads a catch-up

Code: see the table under "Where it lives".

Purpose: this page states how a return after a long background lets the conversation the member opened draw first, and what else the same catch-up no longer pays for. It does not cover how frames are queued and applied ([chat-inbound-pipeline.md](chat-inbound-pipeline.md)), the durability order of rows and ratchet ([chat-rows-before-ratchet.md](chat-rows-before-ratchet.md)) or the notification itself ([services/chat-delivery-push-client.md](../../services/chat-delivery-push-client.md)).

Principle 2 of the [charter](../../../principes.md) (the essential is never lost) is untouched: every change below moves WHEN a row is shown or a derived effect runs, never whether a row is stored before its ratchet advance is made durable.

## What was measured (owner's Android log, 1.12.2, 2026-12-24)

After 3.5 h in the background the return drained 875 frames in 41 s, strictly one frame at a time, round-robin across groups; 401 of them were `read_watermark` frames. The UI shows the rows of a drain only when the whole drain's window closes (by design: the close is the drain's own completion, no clock). Other members' newest messages appeared at once, because the push service had decrypted them into the FCM cache; the owner's OWN messages (sent from his other device) and every older message waited about 38 s after he tapped the conversation. Two more facts came out of the same log: the server sends a member's own-device copy SILENT, which is why only those rows never reached the FCM cache; and a group joined natively while the app was in the background was titled with initials in its notifications, because the native side never read the group's picture.

## Where it lives

| Piece | File / symbol |
| --- | --- |
| The opened conversation leads the scheduler | `composables/session/leadSelectedConversation.ts`, wired by an effect in `MainChatPage.svelte` (`leadGroupId`) |
| The scheduler serves a lead first and announces its drained edge | `mls-client/mlsPerGroupScheduler.ts` (`leadGroup`, `pickNext`, `announceLeadGroupDrained`, hook `onLeadGroupDrained`) |
| The edge reaches the observers, the window stays open | `services/BaseMlsService.ts` (`announceGroupDrained`, `leadGroup`), `BulkIngestObserver.onGroupDrained` in `IMlsService.ts` |
| One group's rows are stored and shown | `composables/useMessaging.svelte.ts` (`storeGroupRows`, `storeOneConversationRows`) |
| Read marks applied once per reader | `mls-client/messagePipeline/catchupWrites.ts` (`deferReadMarkEffects`), `systemMessageHandler.ts` (`read_watermark`) |
| The group picture of a background join | `PushController.markMembershipActivePush` (answer), `GroupPictureAnswer.kt`, `GroupPictures.put` |
| Which picture a banner carried | `ConversationShortcutIcon.Source`, the `icon=` field of the `[PUSH_SHOW]` line |

## The opened conversation leads, and draws when its queue is empty

`leadGroup(groupId)` already existed for a call answered on the ring: the scheduler applies that group's frames ahead of the round-robin, in the group's own order. The selected conversation is now its second holder. The page leads the selected conversation's group for as long as it is selected, through the session's readiness record (`mlsReadyClient`, never `ensureMls()`, which builds a client when none exists), rerun when `isLoggedIn` flips so a cold start from a notification leads once the client exists (a salon page has no MLS group, so nothing is led there), and again after an account switch, which builds a new client whose scheduler holds no lead.

Leading only changes WHICH group the drain serves next. THE LEAD KEEPS STRICT PRIORITY, as `leadGroup` always promised: its frames are served ahead of every other group's, Welcomes and commits included (a call answered on the ring must not wait behind a backlog of other groups' Welcomes: its proof would miss the ring). A delayed commit or Welcome only delays ITS OWN group, whose frames cannot be read before it anyway, and the opened conversation's lead is bounded by its finite queue, after which the round-robin resumes where it was. Inside the lead, its own frames keep the tiers' order: in `tauri` mode a group reset (control tier) then a Welcome (welcome tier) then messages; in `web` mode a Welcome is unshifted into the single messages tier so it precedes the group's messages, and there is no separate reset tier. Order inside a group is unchanged, a frame the commit holding the mutex holds back stays held back, and the Welcome buffer is the scheduler's own, untouched.

THE EDGE IS A PROOF, NOT A CLOCK. After each frame the drain asks `isGroupIdle(group)` for EVERY leading group with a frame applied since its last edge (not only the one just picked: the frame that empties the orphan bucket, which counts against every group, can be what makes the lead idle): its buckets are empty, nothing of it is parked behind a Welcome, no frame of it is in flight. Only then `onLeadGroupDrained` fires (never for a group nobody leads, so every other conversation keeps the batched close and the list is not re-rendered per conversation). `BaseMlsService` hands it to the observers that hold rows, each isolated like the window's close, without awaiting them: the drain never waits on a store. A group opened when it is already idle in a running drain gets the same announcement at once, since no frame of it will produce an edge. Only inside a real catch-up window, read from the frames the drain has TAKEN IN so far (or the several it started with), never from its start count alone: a drain begun by one live frame and then fed hundreds by the pull is a catch-up too. A live single-frame drain closes at once on its own, and an edge per ordinary message would be a store and a log line each for nothing.

The UI observer then runs `storeGroupRows`: through the SAME chain a window's close and a checkpoint's hold go through (so neither overtakes the other), it takes only that group's buffered rows, stores them and renders them, the window staying open. It deliberately does NOT settle the framed orphans or rerun kept batches of other conversations: a Welcome mid-drain may still bring their conversation into the map, and settling now would drop their rows as removed. A frame of the group arriving later is buffered again (the window is open) and stored by the next edge or the close.

What stays as it was: the frames' acks still wait for the window's close and for `framesLeftUnstored`, so an early store can only make a row durable sooner, never later than its ratchet; the overlay and the one end-of-catch-up trill belong to the whole drain.

## Read marks are applied once per reader

A mark's tab broadcast, native banner decision and UI receipt update are functions of the mark alone and monotone in it. Inside a catch-up window the handler still updates the conversation row per frame (a later frame may read it, and the row's save is already one per window), but the derived effects are held and run once at the close or at the next checkpoint hold (a kill after a checkpoint could never replay them; an older mark of the same reader arriving after the hold is applied later but moves nothing, the effects being monotone in the mark) with the greatest mark per (conversation, reader, clock). The proof is a test that the receipts the UI ends with equal those of applying every frame, plus one that a later frame stating the same mark does not hide that an earlier one changed the row. The frames themselves cannot be skipped: each is an MLS message whose generation must be spent, and the server envelope does not say which frames are receipts.

## Decision: a silent own-device copy is NOT decrypted on the push lane (lead, 2026-12-24, reversible)

The first draft of this change cached the decrypted own-device copy. It could never run: `handleMlsFrame` returns on `if (silent && isKeyDistribution != true) return` BEFORE any decryption (the held-frame replay stops at the same guard), and the server marks own copies silent (`drawNothing = silent || recipientId === senderId`, `messaging.service.ts`). Moving the cache write is not enough: the frame would have to be decrypted, and that guard is what saves about 10.7 s of Argon2 per frame on the Mi 9T (NOTIF-11) for frames that draw nothing.

Decided: keep the guard, decrypt nothing silent, cache nothing. The own messages are not late for want of a cache row once the first item is in: the opened conversation leads the drain and shows its own rows (own copies included) when ITS queue is empty. To reopen it, the decrypt cost has to be answered first (a cheaper key path for the push lane), not the order of two statements.

## A group joined in the background carries its picture from its first banner

`POST mls/push/membership-active`, which the native join already calls under the PushSecret right after it installs the group, now answers the group's public picture id beside `status` (`null` when it has none) - only after the activation proved the device's seat. `GroupPictureAnswer` accepts only the shape the server stores (`^[a-zA-Z0-9_-]{1,128}$`, so never `.` or `..`; the id is later concatenated into one public-media route) and drops anything else with a log line. `GroupPictures.put` adds that one entry to the set the page states (the page replaces the whole set whenever it runs) and `prefetch` fetches the bytes, so the next banner finds the picture.

Why the answer and not the push payload: the payload travels through Google's FCM, the answer stays on the app's own HTTPS channel, and the join already makes this call. The id is the same one `GET mls/users/:id/groups` gives every member.

## Reading which icon a banner got

Every recorded `[PUSH_SHOW]` line of a post now carries `icon=<group-picture | initials | sender-face | large-icon>`: the group's picture, the initials drawn from its title, a direct message's peer face, or a post with no conversation shortcut (a salon, a reaction, a refused shortcut) whose large icon is the sender's. A decision that never reached the point choosing one (suppressed, withheld) has no field.

## What a phone reading owes

- Return after a long background with a large backlog: the conversation tapped first shows its own and older messages in seconds, not at the whole drain's end, and the other conversations still appear at the close.
- A message sent from the other device while this one is in the background shows with the rest of the conversation in seconds after the tap, not counted unread.
- A group the phone is added to while the app is closed: its first banner shows the group's picture (read `icon=group-picture` in the exported log).
