## P2 - Reading owed - Each notification kind plays its house sound (posts, social, device, sync, reply)

target: 1.10.2
reading-bucket: D
reading-when: next-alpha
reading-fixtures: the Mi 9T and the iPhone 12 on the alpha, a second account that can post, react and follow, dev
reading-procedure: Mi 9T and iPhone: from a second account, publish a post as an association the first follows (PASS = the long round song), react to a post and send a follow request (PASS = two high pips), add a device to the account (PASS = two low calls), iPhone only: fail a quick reply (PASS = three descents). Android: the app settings list `Nouvelles publications`, `Reactions et abonnes`, `Nouvel appareil` and `Envoi en attente`, each sounding, and the old `canari_social` still silent.

Built (2026-12-13): [the decision](../decisions/2026-12-13/house-sounds-chosen.md), [sounds](../frontend/sounds.md#five-more-gazouillis-for-the-kinds-that-had-none-owner-2026-12-13). The rendered files are a little quieter than the candidates the owner heard (social -7.5 dBFS against -3.2); if a phone finds one too quiet, raise its `peak` in `soundPalette.ts` and re-render. Delete this entry once the reading passes.

Read on `1.10.2-alpha.4` (Mi 9T and iPhone 12, [2026-12-14](../device-verification.md#the-readings-of-2026-12-14-1102-alpha4-a-manager-told-of-a-booking-the-house-sounds-salon-previews-the-photo-fan)): on Android the post (audible), reaction, follow request, device and the channel list all PASS. On the iPhone the post, reaction and follow request pushes are delivered with a sound.

**Closed by tests (2026-12-14, bucket T, no bench lever exists):**
- The pending-send ticks (`canari_sync`): a drain posts them only for a frame the server refuses for good (a final 4xx), and no drain runs with the network denied (the retry waits on a connectivity constraint, the restored network sends everything). Test: `PendingSyncTickTest.kt` (mutation: `OutboxRetry.tells` forced false, 2 of 4 fail) and `houseSoundProvoking.test.ts` (mutation: the constraint dropped, 1 fails), with the channel and its sound pinned by `notificationChannels.test.ts`.
- The silent birthday, agenda, live and booking notices: `SocialSoundKindsTest.kt` (Android channel), `push-payload.spec.ts` (APNs carries no `sound`) and `iosNotificationSounds.test.ts` (the iPhone local twin).

**Still owed, on the iPhone only:**
- The failed quick reply (three descents). Lever on dev, the product's real path: from the second account remove the first from the conversation, then answer an earlier banner of that conversation from the iPhone lock screen; the server refuses the frame, the outcome is `failed` or `lost`, and the notice plays. To confirm on the first sitting which of the two the refusal gives. A test would need the outcome switch of `canari_push.mm` extracted as a pure function an XCTest in `canari_NSETests` can call; its routing and sound are pinned by source in `houseSoundProvoking.test.ts` meanwhile.
- The new-device notice. Missing lever: minting a device sends silent pushes only, and the notification extension announces only while decrypting an ALERT message that carries the commit. Next try: with the app killed on the iPhone, mint the device from the second account, then have it send a visible message in a group the iPhone shares. The test that would lift it: an XCTest over `announceOwnDevicesAdded` with the foreground flag, the claim and the content injected (the decision order is pinned by source meanwhile).
- The iPhone song by ear (the syslog redacts the file name).
