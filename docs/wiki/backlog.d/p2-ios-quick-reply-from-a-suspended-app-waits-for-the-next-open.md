## Reading owed - iOS: a quick reply from a suspended app is not sent in the background time, it waits for the next open

target: 1.8.4

**Read 2026-11-15 on dev (iPhone 12, TestFlight `1.6.12-alpha.2`, build `100601202`), 1 of 1 - the iOS
twin of check K.** The app left on the home screen about 12 s, a DM from the delta web seat, the card
held, "Répondre", a line typed and "Envoyer": `handleQuickReplyAction: the page holds the MLS state -
reply handed to it, the response held until it is settled`, then 25.9 s later `ERROR quick reply:
iOS ended the background time before the page settled it - read as still pending`, the pending-sync
notice ("Vous avez peut-être des messages en attente, ouvrez l'application pour les envoyer.") and
`BGTask outboxRetry scheduled`. The peer received nothing until the app was opened by hand, when the
reply went out at once.

[mobile](../frontend/mobile.md#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01)
says "A SUSPENDED PAGE GETS THE TIME TO SEND THE REPLY": the background task is begun, but the page
did not settle in the whole of it, so either the WebView's script stays suspended under the task or
the page's outbox waits on something that a suspended app cannot reach (its socket). Nothing is lost
- the fallback said so and the open sent it - but the fallback IS the path here. **Next:** the page's
`[OUTBOX]`/quick-reply lines over the same 26 s on a build whose WebView is inspectable, to tell the
two causes apart, then fix where the page stalls.

**Built (2026-11-30, `fix/ios-quick-reply-suspended-page`, the Objective-C verified by compiling
only): the reply is routed on the foreground guard, as on Android.** Neither cause above is fixed on
the page's side, and neither needs telling apart: when the app leaves, the page's own leave hands the
MLS state over (deliveries, the outbox hand-off that parks every later MLS operation until the
return, the checkpoint, `pause_mls_foreground`), so after it the page is not the sender whether its
WebView runs or not. `CanariHandleQuickReplyAction` now asks `canari_ios_foreground_guard_holds`
(Rust `foreground_is_active`, THE fact the native encrypt is refused on, read by Android's
`QuickReplyRoute` too): held, the running page sends the reply as before; released, the native drain
sends it from `mls.bin` (`CanariSendQuickReplyNatively`), and "delivered" is decided on the reply's
own id, never on the whole queue. An undelivered native reply now shows the pending-sync notice and
schedules the outbox retry. A warm page still takes a reply when there is NO push context at all.
Not closed here: a leave whose checkpoint failed still releases the guard
([entry](p2-a-failed-leave-checkpoint-releases-the-guard-over-a-live-manager-ahead.md)). The mechanism, the refused alternatives and what is left:
[mobile](../frontend/mobile.md#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01).

**Reading owed (iPhone 12, the first alpha carrying it; the Mi is not involved).**
1. Sign `gamma` in on the iPhone and open a conversation with `delta`, then press the home button
   and wait about 15 s (the app on the home screen, not killed).
2. From the web, `delta` sends `gamma` a DM. On the iPhone, hold the banner (or swipe it down in
   Notification Center), tap "Répondre", type a line, "Envoyer".
3. Within a few seconds the line appears on `delta`'s web seat, WITHOUT the iPhone app being opened.
4. The syslog (`python -m pymobiledevice3 syslog live`, filter `CanariPush`) carries
   `handleQuickReplyAction: route NATIVE (foreground guard released)`, then
   `drainOutboxBackground: N sent, M remaining` with N at least 1 - M may be above 0 when the page
   left lines of its own queued, and then `reply delivered, M other entr(ies) still queued` follows;
   NOT `reply id=... NOT delivered by this drain`, NOT `the page holds the MLS state - reply ...
   handed to it`, NOT `iOS ended the background time`, and no pending-sync notice. A `route NATIVE`
   reply that IS undelivered (no network) shows the pending-sync notice and `BGTask outboxRetry
   scheduled` instead: that is the expected answer, not a FAIL of the route.
5. Open the app: the reply is in the conversation once, as sent, and the banner is gone.
6. The counter-case, app in front: with the conversation list open, pull Notification Center down
   over the app and reply to a fresh DM from `delta` the same way. The syslog says `route PAGE
   (foreground guard held)`, the reply arrives, and it shows once in the open app.

**If step 4 says `route PAGE` with the app on the home screen**, the leave did not release the guard
(its `pause_mls_foreground` never ran, or the heartbeat still refreshed it): read the page's `[MLS]`
leave lines in the exported log before changing anything.


**2026-11-30 night, `1.8.4-alpha.8` (iPhone 12): BLOCKED by the bench account ([sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)).** Three DMs sent to the app on the Home screen produced no banner, no `[CanariNSE]` line and no push line in the syslog. The account has hit `DeviceLimitReachedError: The account already uses all 15 device slots` and every iPhone conversation shows "Waiting to be added": the device is in no group, so nothing reaches it. Revoke the stale devices of that test account on dev, then take steps 1 to 6.

**2026-12-01, `1.8.4-alpha.8` (iPhone 12): FAIL, the notification extension is killed by jetsam before it renders ([sitting](../device-verification.md#the-readings-of-2026-11-30-night-184-alpha8-build-100800408-the-mail-connection-after-the-background-the-process-exit-line-the-suspension-the-killed-app-push-log-the-keystore-rate-the-iphone-keyboard)).** The device was re-admitted (5 stale devices revoked through the app, composer back). A DM 15 s after the leave then produced the push, `[CanariNSE] didReceive type=message`, and ~40 ms later `exceeded mem limit: ActiveHard 65 MB (fatal)` / `killed by jetsam reason per-process-limit`, twice. The banner is the generic `New message` with no Reply action, so steps 4 to 6 (`route NATIVE`, `drainOutboxBackground`) cannot be taken. The entry stays open and gains a prior question: why the extension reaches 65 MB at once on this account.
