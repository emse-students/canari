# Chat: the open conversation leads a catch-up

Code: see the table under "Where it lives".

Purpose: this page states how a return after a long background lets the conversation the member opened draw first, and what else the same catch-up no longer pays for. It does not cover how frames are queued and applied ([chat-inbound-pipeline.md](chat-inbound-pipeline.md)), the durability order of rows and ratchet ([chat-rows-before-ratchet.md](chat-rows-before-ratchet.md)) or the notification itself ([services/chat-delivery-push-client.md](../../services/chat-delivery-push-client.md)).

Principle 2 of the [charter](../../../principes.md) (the essential is never lost) is untouched: every change below moves WHEN a row is shown or a derived effect runs, never whether a row is stored before its ratchet advance is made durable.

## What was measured (owner's Android log, 1.12.2, 2026-12-24)

After 3.5 h in the background the return drained 875 frames in 41 s, strictly one frame at a time, round-robin across groups; 401 of them were `read_watermark` frames. The UI shows the rows of a drain only when the whole drain's window closes (by design: the close is the drain's own completion, no clock). Other members' newest messages appeared at once, because the push service had decrypted them into the FCM cache; the owner's OWN messages (sent from his other device) and every older message waited about 38 s after he tapped the conversation. Two more facts came out of the same log: the server sends a member's own-device copy SILENT and the native service returned before the cache write, which is why only those rows were late; and a group joined natively while the app was in the background was titled with initials in its notifications, because the native side never read the group's picture.

## Where it lives

| Piece | File / symbol |
| --- | --- |
| The opened conversation leads the scheduler | `composables/session/leadSelectedConversation.ts`, wired by an effect in `MainChatPage.svelte` (`leadGroupId`) |
| The scheduler serves a lead first and announces its drained edge | `mls-client/mlsPerGroupScheduler.ts` (`leadGroup`, `pickNext`, `announceLeadGroupDrained`, hook `onLeadGroupDrained`) |
| The edge reaches the observers, the window stays open | `services/BaseMlsService.ts` (`announceGroupDrained`, `leadGroup`), `BulkIngestObserver.onGroupDrained` in `IMlsService.ts` |
| One group's rows are stored and shown | `composables/useMessaging.svelte.ts` (`storeGroupRows`, `storeOneConversationRows`) |
| Read marks applied once per reader | `mls-client/messagePipeline/catchupWrites.ts` (`deferReadMarkEffects`), `systemMessageHandler.ts` (`read_watermark`) |
| An own-device copy is cached, never announced | `push/OwnDeviceCopy.kt`, the `silent` branch of `CanariFirebaseMessagingService.kt` |
| The group picture of a background join | `PushController.markMembershipActivePush` (answer), `GroupPictureAnswer.kt`, `GroupPictures.put` |
| Which picture a banner carried | `ConversationShortcutIcon.Source`, the `icon=` field of the `[PUSH_SHOW]` line |

## The opened conversation leads, and draws when its queue is empty

`leadGroup(groupId)` already existed for a call answered on the ring: the scheduler applies that group's frames ahead of the round-robin, in the group's own order. The selected conversation is now its second holder. The page leads the selected conversation's group for as long as it is selected (a salon page has no MLS group, so nothing is led there), and again after an account switch, which builds a new client whose scheduler holds no lead.

Leading only changes WHICH group the drain serves next. Order inside a group is unchanged, a frame the commit holding the mutex holds back stays held back, and a Welcome still precedes the frames queued behind it in its group (the Welcome buffer is the scheduler's own, untouched).

THE EDGE IS A PROOF, NOT A CLOCK. After each frame the drain asks `isGroupIdle(group)` for a leading group: its buckets are empty, nothing of it is parked behind a Welcome, no frame of it is in flight. Only then `onLeadGroupDrained` fires (never for a group nobody leads, so every other conversation keeps the batched close and the list is not re-rendered per conversation). `BaseMlsService` hands it to the observers that hold rows, each isolated like the window's close, without awaiting them: the drain never waits on a store. A group opened when it is already idle in a running drain gets the same announcement at once, since no frame of it will produce an edge.

The UI observer then runs `storeGroupRows`: through the SAME chain a window's close and a checkpoint's hold go through (so neither overtakes the other), it takes only that group's buffered rows, stores them and renders them, the window staying open. It deliberately does NOT settle the framed orphans or rerun kept batches of other conversations: a Welcome mid-drain may still bring their conversation into the map, and settling now would drop their rows as removed. A frame of the group arriving later is buffered again (the window is open) and stored by the next edge or the close.

What stays as it was: the frames' acks still wait for the window's close and for `framesLeftUnstored`, so an early store can only make a row durable sooner, never later than its ratchet; the overlay and the one end-of-catch-up trill belong to the whole drain.

## Read marks are applied once per reader

A mark's tab broadcast, native banner decision and UI receipt update are functions of the mark alone and monotone in it. Inside a catch-up window the handler still updates the conversation row per frame (a later frame may read it, and the row's save is already one per window), but the derived effects are held and run once at the close with the greatest mark per (conversation, reader, clock). The proof is a test that the receipts the UI ends with equal those of applying every frame, plus one that a later frame stating the same mark does not hide that an earlier one changed the row. The frames themselves cannot be skipped: each is an MLS message whose generation must be spent, and the server envelope does not say which frames are receipts.

## An own-device copy is cached, never announced

The server sends this account's own message to its other devices `silent`, and the push service returned on `silent` before `writeFcmCache`. `OwnDeviceCopy.cachesRow` now lets a decrypted silent frame through to the cache when the sender is this account and the frame is a message bubble (`text`, `reply`, `media`, `poll`; an allow-list, so a reaction, a system event or a call signal is never a row). The consumer already builds an own row from `senderId == account` (never counted unread) and the silent return after the write is unchanged, so no banner is raised. Another member's silent message (a muted conversation, a disabled category) is deliberately NOT cached: what the member silenced stays out of their badge until the drain reads it.

## A group joined in the background carries its picture from its first banner

`POST mls/push/membership-active`, which the native join already calls under the PushSecret right after it installs the group, now answers the group's public picture id beside `status` (`null` when it has none) - only after the activation proved the device's seat. `GroupPictureAnswer` accepts only the shape of a media id (it is later concatenated into one public-media route), `GroupPictures.put` adds that one entry to the set the page states (the page replaces the whole set whenever it runs) and `prefetch` fetches the bytes, so the next banner finds the picture.

Why the answer and not the push payload: the payload travels through Google's FCM, the answer stays on the app's own HTTPS channel, and the join already makes this call. The id is the same one `GET mls/users/:id/groups` gives every member.

## Reading which icon a banner got

Every recorded `[PUSH_SHOW]` line of a post now carries `icon=<group-picture | initials | sender-face | large-icon>`: the group's picture, the initials drawn from its title, a direct message's peer face, or a post with no conversation shortcut (a salon, a reaction, a refused shortcut) whose large icon is the sender's. A decision that never reached the point choosing one (suppressed, withheld) has no field.

## What a phone reading owes

- Return after a long background with a large backlog: the conversation tapped first shows its own and older messages in seconds, not at the whole drain's end, and the other conversations still appear at the close.
- A message sent from the other device while this one is in the background shows at once after the tap, is not counted unread and raised no banner.
- A group the phone is added to while the app is closed: its first banner shows the group's picture (read `icon=group-picture` in the exported log).
