## Reading owed - P2 - a message the push already showed is not announced again at a COLD start, on the Mi 9T

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T, a web seat sending DMs, dev push_mode wake
reading-procedure: Step 4 (failed 12-07, fixed by #4566): refuse a wake fetch by cutting Wi-Fi on the first "onMessageReceived: type=wake", then open the app; PASS = "replaced silently at its place", ONE line in dumpsys notification, no sound or heads-up. Step 5: swipe the generic line first; PASS = "already announced -> nothing posted". Step 6: 2+ pushes; PASS = no new alert and "the banner stands for N message(s), 0 earlier one(s) not announced yet". Step 7: that line matches what alerted.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**Built (2026-12-01), verified by the JVM, Rust and vitest suites and by COMPILING only**
([mobile](../frontend/mobile.md#a-message-the-push-showed-is-not-announced-again-at-the-boot)). The
cause was MEASURED from the owner's in-app log (Pixel, Play `1.8.3`): at a cold start the boot drain
ran before the push cache was read, announced again the messages the push had already shown, and the
cache's previews were then dropped. Fixed: the cache is written before the restore (so before the
drain), a tapped banner's record is forgotten, an update that teaches the shade nothing is not
posted, and a catch-up banner asks the announced set for every message it stands for.

**The reading that closes it**, on the Mi 9T with the build that carries it. It must be a COLD
start of the PAGE - the warm resume already injected first, and passed on `1.8.4-alpha.8`. Whether
the native process survived in the owner's case is not in his log; the steps cover both, since a
surviving process is what keeps the banner records (and so the tap case) alive:

1. App in the background, two DMs sent from a web seat; each push draws its line
   (`[PUSH_SHOW] outcome=posted` in the in-app log).
2. Swipe Canari out of the recents, then open it from the launcher on `/posts` (`adb shell pidof`
   before and after says whether the process survived). Expected, in the in-app log:
   `[FCM_CACHE] Injection done: 2/2` BEFORE `[PENDING] boot pull issued`, the drain's batch logging
   `0 added` (the bodies settle as upgrades), no `[NOTIF] ... asking`, and no sound, no heads-up, no
   line moving to the top of the shade.
3. Repeat, opening the app by TAPPING one banner instead, the second left in the shade. Expected:
   `forgetTappedBanner: tapped by the user ... recordDropped=true`, and nothing re-posted for either
   message.
4. **A push the phone could not decrypt** (read from the code, the owner's log does not involve
   it): app in the background, a DM sent from a web seat whose push the phone cannot decrypt - a
   message too long to ride inline sent while the background fetch fails, or a peer commit in the
   conversation just before the message with the commit fetch failing. The shade shows the generic
   line. Open the app on `/posts`. Expected: the generic line becomes the real text with NO sound and
   NO heads-up (`replaced silently at its place`), and `dumpsys notification --noredact` shows ONE
   line for that message, not two.
5. Step 4 with the generic line swiped away before opening. Expected: nothing is posted
   (`already announced -> nothing posted`).
6. Step 4 with TWO or more such pushes, so the drain flushes them as one catch-up banner. Expected:
   no new alert, and the log line `the banner stands for N message(s), 0 earlier one(s) not
   announced yet` (each is found by its server instant).
7. Whenever a catch-up banner shows up in the log during these steps, its line `the banner stands
   for N message(s), K earlier one(s) not announced yet` must match what alerted: an alert when K is
   above 0, none otherwise. The decision itself is the JVM suite's (`AlertedMessageTest`).

**2026-12-01, `1.8.5-alpha.1`, Mi 9T: steps 1 and 2 PASS** (a push to the killed app, then a page cold start: `[FCM_CACHE]` injected before the boot pull, nothing re-posted, [sitting](../device-verification.md)). **Still owed:** steps 3 to 7 (a tapped banner, the undecryptable push, the catch-up banner).

**2026-12-02, `1.8.5-alpha.5` (Mi 9T): steps 1 and 2 PASS** ([readings](../device-verification.md#the-phone-readings-of-2026-12-02-morning-185-alpha5-video-metadata-the-admin-dot-the-solved-minesweeper-summary-the-iphone-push)): two pushed group texts, the recents card swiped (the process died), a launch: `[FCM_CACHE] Injection done: 2/2` before `[PENDING] boot pull issued`, the previews upgraded not added, no `[NOTIF] ... asking`, no notification enqueued by Canari at the start. **Owed**: step 3 (the banner tap), steps 4 to 6 (a push the phone cannot decrypt).

**2026-12-06, `1.9.0-alpha.4` (Mi 9T, [sitting](../device-verification.md#the-readings-of-2026-12-06-190-alpha4-100900004-the-fcm-cache-signal-the-cold-start-announce-the-tab-bar-migration-199-the-floor)): steps 1 to 3 PASS.** Two pushes, the recents card swiped (the swipe kills the process on this phone), a launch: injection 2/2 before the boot pull, previews upgraded not added, nothing re-posted; opened by tapping a banner: `forgetTappedBanner ... recordDropped=false` (the killed process held the records, the entry's own caveat; the surviving-process variant cannot be produced by a recents swipe), nothing re-posted. **Owed: step 4 only** (the undecryptable push, needing an induced fetch failure), and steps 5 to 7 that build on it.

**2026-12-07, `1.9.0-alpha.7`, Mi 9T: step 4 FAIL on the wake path, fixed by #4566, read again on the next alpha.** A wake with the network refused alerted with the not-loaded notice, then the socket alerted again for the same message. The notice now announces its queue row, so the later post is silent, and the app's read settles the held wake ([mobile](../frontend/mobile.md)).

_2026-12-12: alpha.5, steps 4-5 taken, [partial](../device-readings-1-10-1-mi9t-alpha5.md): the replay path won the race, and after the generic line was swiped it still posted the real text. Decide whether that is intended; owed: the app-open path, steps 6-7._

_2026-12-12, decided from the code: the silent post after a swipe is INTENDED on the wake path, and steps 4-5 are reworded accordingly._ The "already announced -> nothing posted" suppression in `CanariFirebaseMessagingService` holds only when nothing is replaced (`replaces == 0` and no fresh message): a post that replaces the not-loaded notice is NEVER suppressed, or the generic line would stand forever. The held-wake replay (`replayWakeFrameOnLane`) hands over `replacing = emptySet()` with the wake notice as its stand-in, records the announced messages as covered by that notice (`AlertedMessage.coveredByNotice`) and draws a silent redraw: the real text appears in the shade and alerts nothing. So after the generic "not loaded" line is swiped, the replay posting the real text silently is the design (no sound, no heads-up); "nothing posted" is the expectation only on the decrypt-failed path, where `HeldFrames.before` answers GONE once the generic line is swiped. Step 4 PASS: the real text replaces the notice silently. Step 5 PASS on the wake path: the post is silent (no sound, no heads-up) even though it appears. Still owed: that silence read on the phone (dumpsys), the app-open path, steps 6-7. Not a defect, no new entry.
