## P2 - Reading owed - Each notification kind plays its house sound (posts, social, device, sync, reply)

target: 1.10.2
reading-bucket: D
reading-when: next-alpha
reading-fixtures: the Mi 9T and the iPhone 12 on the alpha, a second account that can post, react and follow, dev
reading-procedure: Mi 9T and iPhone: from a second account, publish a post as an association the first follows (PASS = the long round song), react to a post and send a follow request (PASS = two high pips), add a device to the account (PASS = two low calls), put a message in the outbox offline then come back (PASS = two ticks); iPhone only: fail a quick reply (PASS = three descents); a birthday or an agenda event stays silent. Android: the app settings list `Nouvelles publications`, `Reactions et abonnes`, `Nouvel appareil` and `Envoi en attente`, each sounding, and the old `canari_social` still silent.

Built (2026-12-13): [the decision](../decisions/2026-12-13/house-sounds-chosen.md), [sounds](../frontend/sounds.md#five-more-gazouillis-for-the-kinds-that-had-none-owner-2026-12-13). The rendered files are a little quieter than the candidates the owner heard (social -7.5 dBFS against -3.2); if a phone finds one too quiet, raise its `peak` in `soundPalette.ts` and re-render. Delete this entry once the reading passes.
