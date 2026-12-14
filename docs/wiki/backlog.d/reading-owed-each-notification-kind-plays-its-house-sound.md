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

**Read on the iPhone (2026-12-14, [device-verification](../device-verification.md#the-readings-of-2026-12-14-1102-alpha4-a-manager-told-of-a-booking-the-house-sounds-salon-previews-the-photo-fan)):** the new-device notice PASSES (extension announces it, `shouldPlaySound: 1`), the song by ear is passed under the owner's rule of 2026-12-07.

**Still owed, the failed quick reply, re-read on the next alpha:** the first read FAILED (a reply to a conversation the account was removed from got HTTP 403, which `canari_push.mm` treated as transient: pending-sync notice, endless retry, no not-sent notice). The fix classifies the answer where it is known (`CanariClassifyQueuedSendStatus`, the same table as Android: a final 4xx other than 408, 425, 429 is permanent, a 401 or a push_secret_rejected 403 is the credential, everything else transient), marks the entry unsendable with cause `refused` and plays `showQuickReplyNotSent`; the page adopts the line failed with its Retry ([mobile](../frontend/mobile.md#a-quick-reply-the-server-refuses-for-good-is-told-not-sent-2026-12-14)). Pinned by source in `iosQueuedSendRefusal.test.ts`; a compile and a run need the iOS build. Same lever: remove the account from a sandbox group, answer a banner from the lock screen. PASS = the not-sent notice with its three descents, and NO pending-sync notice and no `BGTask outboxRetry` scheduled for it.
