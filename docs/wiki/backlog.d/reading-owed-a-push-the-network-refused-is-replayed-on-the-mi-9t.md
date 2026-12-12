## Reading owed - P2 - a DM push whose catch-up could not reach the server becomes its real text once the network is back, on the Mi 9T

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T, 4+ dev DM conversations, a web seat that commits
reading-procedure: Step 4: on the generic new-message line the actions are Reply and Mark as read with NO smart-reply chips (read with `dumpsys notification --noredact` filtered to fr.emse.canari). Step 5: cut the network, 4+ DMs each push while their state is behind, queue a reply from the shade, restore; PASS = logcat "CanariOutboxRetry doWork: outbox drained - success" without waiting for the replays and every generic line becomes its real text at its place.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

**Built (2026-11-25), verified by the JVM suite and by COMPILING only**
([mobile](../frontend/mobile.md#a-push-the-network-refused-is-held-and-replayed-2026-11-25)): the
catch-up's transport failure is `PushDecrypt.Unreachable`, the frame is held with its generic line's
instant, and a `NetworkType.CONNECTED` job (`HeldFrameWorker`) replays it on the push lane and
replaces the generic line. No test runs WorkManager, the shade or the JNI decrypt.

**What closes it, on the bench Mi 9T, on the first pre-release that carries it:**

1. **The replay.** A DM whose stored state is one commit behind (the peer commits - adds a device or
   renames the conversation - while the bench app is in the background), then a push of that DM
   arriving while the app's own requests cannot reach the server (for instance Private DNS pointed at
   a host that does not resolve; whether FCM still delivers then is part of the reading). The shade
   shows "Nouveau message"; the exported log holds `fetchCommitsFromBackend: Unreachable` and
   `hold: server unreachable -> frame held`, and NO `MlsBackgroundWorker enqueued` for that frame.
   Restore the network: the line becomes the real text, with NO second sound or vibration, and the log
   holds `doWork: replay UPGRADED`.
2. **The app opens first, online.** Same setup, but open the app (its drain reads the message) and
   send it back to the background: no line is re-posted - logcat holds `handBack`, then
   `doWork: replay CONSUMED` (or `GONE`) at debug, never a `replay UPGRADED`.
2b. **The app opens first, offline.** Same setup, open the app while the network is still cut, send
   it back to the background, then restore the network: the frame was KEPT, so the line still becomes
   the real text (`doWork: replay UPGRADED`).
3. **The line is read first.** Same setup, swipe the generic line away, then restore the network: nothing
   is posted, logcat holds `doWork: replay GONE` at debug.
4. **No smart reply to a placeholder.** On the generic line of item 1, the notification offers
   "Répondre" and "Marquer comme lu" and NO suggested-reply chips; on a real line the chips are back.

5. **Several conversations held while the outbox retries.** Cut the network, let four or more DMs
   each push a message while their stored state is behind, and queue a reply from the shade's
   "Répondre" (it lands in the outbox). Restore the network: the outbox retry sends the reply
   (logcat: `CanariOutboxRetry doWork: outbox drained - success`) WITHOUT waiting for the replays, and every conversation's generic
   line then becomes its real text, each at its place among the lines that came after it.

A failure names the step: the hold (no `hold:` line), the job (no `doWork` after the network came
back), or the replace (two lines for one message).

**2026-12-03, `1.8.6-alpha.1` (build `100800601`), Mi 9T on dev (`push_mode = wake`): steps 1, 2, 2b and 3 PASS; steps 4 and 5 NOT TAKEN** ([sitting](../device-verification.md#the-mi-9t-readings-of-2026-12-03-186-alpha1-a-wake-or-a-push-the-network-refused-the-reaction-kept-the-smoke)). Under `wake` the content-bearing path is reached after a SUCCESSFUL wake fetch: the web seat added a member to a test group (a commit) while the app was in the background, and a trigger on the phone (`logcat -e "frame ahead of the stored state" -m 1`, then airplane mode ON) cut the radio between the wake fetch and the commit catch-up. Step 1: `decryptProto: frame ahead of the stored state`, `fetchCommitsFromBackend: i3 (UnknownHostException) net(...)`, `catchup: the server could not be reached (UnknownHostException) epoch=2 group=g:<group> -> Unreachable` (the text above names it `fetchCommitsFromBackend: Unreachable`), `hold: frame held for a replay group=g:<group> held=1`, no `MlsBackgroundWorker` in the whole capture; the shade line read "Nouveau message de ..." (`placeholder=true`). Network back: `catchup: replay since epoch=2 ... outcome=Message`, `[PUSH_SHOW] outcome=redrawn`, `doWork: replay UPGRADED group=g:<group> lines=1`; the line now carries the real text, `placeholder=false`, flags `ONLY_ALERT_ONCE`. Step 2 (opened online): `takenOverByApp`, the app's own socket replaced the generic line in place ("replaced silently at its place"), `handBack`, `doWork: replay GONE` at `D`, no `replay UPGRADED`. Step 2b (opened offline, sent back, then the network): `takenOverByApp`, `handBack`, then `doWork: replay UPGRADED`. Step 3 (the line swiped: `forgetPostedBanner: dismissed by the user`): `doWork: replay GONE`, nothing posted. **Not taken:** step 4 (the chips need a picture of the shade, which shows other apps on this phone) and step 5 (a reply typed in the shade, same reason, and four conversations behind at once). **Seen on the way, not a verdict:** the group's line is titled with the sender's name (`android.conversationTitle` = the sender) for a group the web seat had renamed minutes before; the cause was not looked into. **Still owed:** steps 4 and 5.

_2026-12-12: alpha.5, step 4 [not produced](../device-readings-1-10-1-mi9t-alpha5.md): the wake notice has no reply action; a decrypt-failed generic line is needed._
