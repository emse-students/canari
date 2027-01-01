## P2 - Offline: things written with no network (leave notice, presence), and cached copies

target: 1.12.6

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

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
Re-read 2026-11-11: still real - `pendingGroupExits.ts` carries no notice. Re-read again 2026-12-11. **Lead decision 2027-01-01 (reversible): the design goes to a deep review first (the notice encrypted at leave time and stored in the pending exit), target 1.12.7.** **Not built in 1.12.6, and why:** the notice is an MLS application frame, so carrying it means encrypting it BEFORE the local state is dropped and sending that ciphertext later into an epoch the others may have left (or committing the leaver's state to keep it); that is an MLS design change for the deep review, not an offline-queue edit.

### P3 - what the offline cold start fix still leaves open (Mi 9T, `v1.2.9-alpha.1`, 2026-10-15; re-read 2026-11-11)

Item (c) of
[offline-and-weak-network section 15](../frontend/offline-and-weak-network.md#15-an-offline-cold-start-sends-nothing-it-knows-will-fail-2026-10-15)
had (b) and (d) shipped in 1.12.6 and WP-HOLD-NOTHING in #2027 (its bench reading is a row of
[the readings owed](../plan.md#readings-owed)). Item (c) is built (2027-01-01, a socket push of the account's own devices' edges: [presence](../services/chat-gateway-presence.md#our-own-other-devices-decision-2027-01-01-taken-by-the-lead-during-the-owners-absence)); **owed**, on a pre-release: with the Mi 9T's other device (a web tab) closed, a missing seed minted there logs `waiting for it to come online`, and opening the tab logs `our other device came online - asking again`.

Reading owed (prose, on the first alpha holding it): on the Mi 9T in airplane mode, (1) follow an association and kill the app, (2) open the bell and read its rows, (3) switch two notification categories off in the settings; reconnect each time and see the server hold the follow, the read rows (badge gone on the web too) and the latest set of categories, with "Tes choix seront enregistrés dès que la connexion revient" shown while owed.

Reading owed (prose, on the first alpha holding the post and bio writes): on the Mi 9T in airplane mode, edit a post's text, delete another post, edit the bio, kill the app, reconnect, and see the server hold each (the deleted card gone, the edit shown, the bio saved).

Reading owed (prose, on the first alpha holding the event edit): on the Mi 9T in airplane mode, edit the title of an event of an association agenda, save ("Modification conservee" shown), kill the app, reconnect, and see the server hold the new title; then do it as a member who lost the right meanwhile and see the toast naming the event.

Reading owed (prose, on the first alpha holding the composer media copy): on the Mi 9T, pick two photos in the new-post composer without publishing, kill the app, reopen the composer and see the text and both photos back ("Brouillon restauré (texte, options et médias)"); then publish and kill again and see none come back.

Reading owed (prose, on the first alpha holding the comment picture copy): on the Mi 9T, pick a GIF in the comment box of a post without sending, kill the app, reopen the post and see the text and the GIF chip back; then send and kill again and see none come back.

Reading owed (prose, on the first alpha holding the event create): on the Mi 9T in airplane mode, create an event in an association agenda and save ("Evenement conserve" shown), kill the app, reconnect, and see exactly one pending event on the server; then repeat, delete the event from another device before reconnecting, and see the replay refused with the toast naming the event and no event back.

Reading owed (prose, on the first alpha holding the event and role-history deletes): on the Mi 9T in airplane mode, delete an event in the agenda (it stays, labelled "suppression en attente") and a role-history entry on the profile, kill the app, reconnect, and see both gone on the server. Then repeat on an event that gets a registration from another account while the phone is offline: the delete must be refused with the "changed while you were offline" toast and the event must stay.
