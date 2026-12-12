## Reading owed - a campus trend for a post this device already displayed shows nothing, on both phones (2026-11-24)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: a dev fixture (post over the trend threshold, followers, a reader under the caps, a control post, a second account) and a way to trigger a dev trend push
reading-procedure: Mi 9T: scroll the post on screen, background, let the trend push arrive; PASS = no banner, sound or bell row, one "[SEEN_TREND] ... withheld" line (outcome=suppressed-seen-trend, no post id); the never-displayed control still banners and opens; a post opened from a link is withheld too; after sign-out and another account the trend is NOT withheld. iPhone: items 1, 2, 5 via "[CanariNSE] [SEEN_TREND]" and seen-trend in "[NSE_OUTCOME]", item 4 (blank stamped row removed after a foreground).

_2026-12-12: Mi 9T half counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): a dev trend push cannot be raised on demand and the "[SEEN_TREND]" line is not in the release build's logcat. Left: the iPhone half._

_2026-12-12: owner rule (c) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): read on production, read-only ([production evidence](../device-readings-1-10-1-prod-evidence.md)): no trend push in the window and the withholding is a client decision with no server line; the entry stays._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-25: moved to 1.8.1 when 1.8.0 shipped._

**Built and compiled, never run on a device** ([engagement](../engagement.md#a-campus-trend-for-a-post-this-device-already-displayed-shows-nothing-2026-11-24); owner decision of 2026-11-24, [decisions](../decisions/owner-decisions-of-2026-11-24.md); charter principles 1 and 3). The web and the bell are covered by tests; the Rust writer and the Kotlin rule run their tests in CI; **the Kotlin service hook, the iOS extension, `canari_push.mm` and the iOS App Group copy are verified by COMPILING only, which proves nothing about running.** What is owed is the reading below on BOTH bench phones, on a build carrying this change.

**What to read, per phone** (a post of the bench account's space that reaches the trend threshold; a second reader of the same space on the other device, or a dev-side trend row, supplies the push):

1. **The post displayed, then the trend.** On the phone, scroll the feed until the post's card is on screen (most of it visible), background the app, then let the trend push arrive. Expected: NO banner, NO sound, NO screen wake, and NO "Suggestion" row in the bell. The exported log carries one `[SEEN_TREND] ... withheld` line (Android: a recorded info line; iOS: the extension's `[CanariNSE] [SEEN_TREND]` notice and a `[NSE_OUTCOME]` of `seen-trend`) and NO post id.
2. **The post never displayed, then the trend.** Same trend for a post the phone never drew (kill the app first, or use a second post): the banner and the bell row appear exactly as before. This is the control: it proves the rule does not swallow every trend.
3. **The post opened from a link** (never scrolled past in the feed), then its trend: withheld too.
4. **iOS only: the blank row is cleaned up.** The extension cannot drop an alert push (no filtering entitlement), so the trend is delivered blank and passive, stamped `canariWithheld`; the app removes the stamped rows at every foreground and when its process runs for a push. Read that a **blank row never stays in the notification centre**: gone after a FOREGROUND (check in the notification centre after opening the app), and gone when the app ran for a silent frame (and, with the app running in the foreground, that none appears for a trend whose post this session displayed), and that the log carries `blank notification(s) of withheld trends removed`.
7. **A post displayed in the open session, then its trend, with the app in the FOREGROUND**: nothing is shown (the native file is written at the note, not at the background; review of #4065).
8. **The bell keeps what the reader saw**: a trend already shown in the bell, or tapped from a shown push, is still listed after its post is displayed; and a withheld row stays out of the list and the badge after more than a day (the post aged out of the record).
5. **Sign-out erases it.** Sign out, sign in as another account, let the first account's trend push arrive for a post the first account displayed: it must NOT be withheld for the second (`seen_posts.json` names its owner and the sign-out removed it).
6. **A post seen on another device is not recognised** (the accepted limit): confirm the trend still shows on a phone that never displayed the post.

**What closes it**: items 1, 2 and 5 pass on the Mi 9T AND the iPhone 12; item 4 is answered. A failure names the surface that did not obey (the service hook, the extension's file read, the App Group copy, or the writer's flush at background).

**2026-11-25, `1.8.1-alpha.2` (Mi 9T): still deferred, it needs a dev trend fixture.** The fixture: a post over the trend threshold, followed likers, a reader under the daily and weekly caps, a control post, and a second account (for the sign-out check).

**2026-11-27, `1.8.3-alpha.1` (Mi 9T): item 1 FAILED, item 2 passed, and the cause is the SERVER.** The trend push carried no `postId` (it was spread beside `pushNotice`'s fields and dropped), so `SeenTrends` could not recognise the displayed post - and said nothing, and the banner opened the feed. Fixed in the push data, every end of the device's decision now logged ([engagement](../engagement.md#a-campus-trend-for-a-post-this-device-already-displayed-shows-nothing-2026-11-24)). The reading is owed again on a build carrying that fix, **on BOTH phones** - the iOS readers had the same gap (no `postId`, so nothing was ever withheld there either), so no iOS item has been read at all yet:
- **Mi 9T**: item 1 shows `[PUSH_SHOW] outcome=suppressed-seen-trend`; the banner of item 2 opens the post (`fr.emse.canari://post/<id>`) with a `[SEEN_TREND] a campus trend shown: not-displayed` line.
- **iPhone 12**: items 1, 2 and 5 as written above (`[CanariNSE] [SEEN_TREND]` notices, the `seen-trend` outcome of `[NSE_OUTCOME]`), AND item 4 - the blank, passive row the extension delivers for a withheld trend is stamped `canariWithheld` and REMOVED by the app (gone after a foreground and when the app runs for a push; `blank notification(s) of withheld trends removed` in the log). The Mi 9T cannot answer item 4: Android drops the push outright.

**2026-11-28, `1.8.3-alpha.3`:** NOT READ again, the dev trend fixture (above) still does not exist; nothing else changed.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T): NOT READ, and the fixture now exists on dev's Campus feed.** Posts "RD trend P2 (controle) - ne pas afficher sur les telephones avant sa tendance" and "RD trend P4 (lien) - a ouvrir par son lien seulement" are on the feed. This lane scrolled the Campus tab to reach an unrelated five-picture post and passed over the lower part of P4's card and the whole of P2's card for about ten seconds at 16:00. The native record did not grow (`[SEEN_TREND] mirrored 1 post(s) for the native readers, 1 held` before and after, the line the app logs every minute), so P2 does not look recorded as displayed, but the reader of the control should confirm that before trusting item 2.
