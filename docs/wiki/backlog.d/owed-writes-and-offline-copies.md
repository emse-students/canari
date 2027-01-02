## P2 - Offline: readings owed on things written with no network, and cached copies

target: 1.12.6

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
