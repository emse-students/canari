## Reading owed - P2 - "Synchronisation en attente" is no longer raised with the app open, on the Mi 9T

target: 1.10.1
reading-bucket: D
reading-when: now
reading-fixtures: Mi 9T bench account + dev peer seats
reading-procedure: Refused-frame path: make a DM one commit behind (the peer commits while the phone's push cannot decrypt); PASS = logcat CanariWorker "doWork: pending DB swept" at debug, no "giving up", and `dumpsys notification fr.emse.canari` has no "Synchronisation en attente" with the app open, backgrounded and opened from the message. If the bench cannot produce the refused frame, record the attempt with date.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: kept as a reading the lead takes on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

**Built (2026-11-26), verified by the JVM suite, `cargo test` and by COMPILING only**
([mobile](../frontend/mobile.md#the-pending-db-sweep-raises-its-notice-on-real-failures-only-2026-11-26)):
`MlsBackgroundWorker` no longer defers to the foreground or to `MlsStateLock`, and the "open the app"
notice is raised by three consecutive REAL sweep failures (`SweepFailureLedger`), never by
WorkManager's `runAttemptCount`. No test runs WorkManager, the shade or the JNI sweep.

**What closes it, on the bench Mi 9T, on the first pre-release that carries it:**

1. **App open.** With the app in front, receive several messages from another account over a few
   minutes, including one the push cannot decrypt (a DM one commit behind) so a refused frame
   enqueues the sweep. No "Synchronisation en attente" notification appears; logcat
   (`adb logcat -s CanariWorker`) holds `doWork: pending DB swept` at debug and no
   `giving up` line.
2. **App in the background.** Same, with the app sent to the background (not swiped away). Same
   result: real message lines only, no "Synchronisation en attente".
3. **App opened from the message.** Tap a message notification to open the app, receive two more
   messages, leave it open two minutes: no "Synchronisation en attente".

**Read on the Mi 9T, 1.8.2-alpha.7 (2026-11-26):** across background and foreground cycles no false "Synchronisation en attente" appeared. Still owed: the sweep path with a frame the MLS layer refuses (item 1's undecryptable DM), which the bench did not produce.

**Read on the Mi 9T, `1.8.2-alpha.8` (2026-11-26, [sitting](../device-verification.md#the-readings-of-2026-11-26-182-alpha8-mi-9t-the-v22-store-upgraded-a-picked-file-sent-the-person-filter-tous-in-a-salon)):** across an upgrade, two cold starts and seven trips to the system pickers no "Synchronisation en attente" appeared (none of the app's notifications in `dumpsys notification`). The refused-frame sweep path is still not produced.

**2026-11-30, `1.8.4-alpha.6` (Mi 9T, [sitting](../device-verification.md#the-mi-9t-readings-of-2026-11-30-afternoon-184-alpha6-build-100800406-photos-replies-jumps-links-the-sync-notice)): items 2 and 3 PASS, item 1 PASS without its refused frame.** Sent from a dev peer seat: with the app sent to the background by Home, one message posted its banner (`[PUSH_SHOW] outcome=posted`) and no "Synchronisation en attente"; tapping it opened the app, two more messages arrived over about a minute and the app stayed open for two minutes with the log reading only `CanariWorker: resetFailureFlag: flag and failure streak reset`, no `giving up` line, and no notification of the sync kind in `dumpsys notification`. The refused-frame sweep path (the DM one commit behind) is still not produced: entry stays for that one clause.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. Mi 9T, a build carrying the change, `adb logcat -s CanariWorker` running, a dev peer seat sending.
2. Produce a refused frame: make a DM one commit behind on the Mi 9T (peer commits while the phone's push cannot decrypt it) so a refused frame enqueues the pending-DB sweep.
3. PASS: logcat holds `doWork: pending DB swept` at debug, no `giving up` line, and `dumpsys notification` for `fr.emse.canari` holds no "Synchronisation en attente", with the app open, backgrounded and opened from the message.
4. Items 1 to 3 already passed without the refused frame (2026-11-30); if the bench cannot produce the refused frame, record that attempt with the date.
