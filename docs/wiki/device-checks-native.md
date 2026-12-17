# Native shell checks (Android and iOS)

Purpose: checks of what only the native shells do: foreground services, Back handling, lifecycle, the file backup, the checkpoint. Traps: [Android](device-traps-android.md), [iOS](device-traps-ios.md).

Each check lists its devices, preconditions, steps, the expected result and what a failure looks like. "Owed" names where the check was last recorded as unread ([readings owed](device-readings-owed.md)).

## MAIL-N. A new school mail is notified once, and the switch's battery cost

**Devices / needs:** Mi 9T and iPhone 12. A build with mail lot 4; `mail_mode` on for the estate; a test account with an eligible school mailbox signed in with "remember" ticked; "Notifications de nouveaux mails" on in Settings > Notifications. Logs: Android `adb logcat -s MailWatchService MailWatchBridge` plus the page `[MAIL-WATCH]`; iOS `python -m pymobiledevice3 syslog live` filtered on `CanariMail`.

### Android (Mi 9T)

1. Switch on, app still open. Expect a silent persistent "Reception des mails" notification and `the watch is handed to the native watcher`, then `Resume in OFF` and `native run N started`; the page runs no loop of its own.
2. Put the app in the background and send one mail from another mailbox. Expect ONE notification: title the sender, body the subject, lock screen "Nouveau mail" only; a tap opens the conversation in the Mail tab.
3. Kill and reopen the app. Expect the same mail is not notified again. Read a mail in the webmail and send nothing: no notification. Switch off: the persistent notification goes.
4. Close the app from Recents. Expect the persistent notification stays (`PageGone in NATIVE ... Ignore`); on MIUI the swipe kills the process (`PageGone in OFF (armed=true, suspended=false) -> ResumeLost` in the new pid, then `in the foreground`), and a `startForeground refused` there is the platform refusing a background restart. Send a mail: one notification.
   - Reopen: the native run is NOT stopped, no page watcher starts, the same mail is not notified again; with the Mail tab on screen a new mail is not notified (`the Mail tab is on screen, nothing posted`).
5. With the watch native, `adb shell am force-stop fr.emse.canari`, then open the app. Expect `back on screen with a copy sealed and nobody watching - the native watch resumes` before the page arms; a mail sent then is notified once.
6. Sign in with "remember" unticked. Expect the switch's hint to say alerts come only while Canari is open, no persistent notification, the page watching on screen (`watching for new mail`) and stopping when the app leaves the screen (`stop: a fact turned false`).
7. Reboot, unlock once, send a mail. Expect one notification without opening Canari (`CanariBoot`, then `resume (android.intent.action.BOOT_COMPLETED)`).
8. With "remember" ticked open the app, then put it in the background and run `adb shell am kill fr.emse.canari` (the system killing it reads the same). Expect the service to restart with a null intent (`Resume in OFF`), the native watcher to sign in from the copy, and a mail sent then to be notified once (the service is sticky whenever a persistent watch is armed).
9. Sign out of the mailbox, or switch off. Expect `MailWatchService` to leave and `mail_watch/vault_<id>.bin` to be gone (`adb shell run-as fr.emse.canari ls files/../mail_watch`).
10. With "remember" unticked and the app open on another tab, wait for the page's `empty waits in a row` debug line, then send a mail inside a pause (up to 30 s). Expect the next wait to answer AT ONCE (`the mailbox changed - reading the delta` within a second) and one notification.

### Battery (Mi 9T)

1. One hour with the switch off, one hour with it on, each read with `dumpsys batterystats`, following [mail-client-transport](mail-client-transport.md#battery-measurement-owed).

### iPhone 12

1. Switch on, background the app, send a mail, force a refresh from Xcode: `e -l objc -- (void)[[BGTaskScheduler sharedScheduler] _simulateLaunchForTaskWithIdentifier:@"fr.emse.canari.mailRefresh"]`. Expect one notification and `[CanariMail] refresh ended: done success=1`.
2. Cold launch: kill the app, send a mail, force a refresh. Expect `refresh ended` before the expiration line.
3. Periodic push (lot 4c): tick "Se souvenir du mot de passe" first (else no subscription), switch on, background the app and leave it until the system suspends it (never swipe it away: a force-quit app gets no silent push), send a mail and wait up to 10 min. Expect one notification, `[CanariPush] onMessage background frame type=mail_check` then `[CanariMail] push check ended: page-done success=1`, and dev `[MAIL_CHECK] round=<n> slot=<k> subscribed=1 sent=1`.
4. Leave it suspended about 2 h (12 rounds) and count syslog `type=mail_check` wakes against dev's `sent=1` lines (Apple advises 2-3 background pushes an hour; the mail check sends 6). After a COLD launch by a push, dev `push_token."mailCheck"` is still true; switch off, and the next round logs `subscribed=0`.
5. In a background cold launch read `[MAIL-WATCH] iOS start: on screen <bool>, visibilityState <state>`. Expect off screen (`hidden`).

**Fails when:** a wait blocks its full 60 s before seeing a mail sent inside a pause (the rate bound's premise is wrong); on the iPhone `refresh ended` comes after the expiration line (it then notifies only when the app was in memory); the background cold launch reports `visible` (the waiting loop would start from a frozen app).

**Status:** unread on both phones; the watcher is proven only against a fake Zimbra.

## WMP. wry main pipe after activity destroy

**Devices / needs:** Mi 9T, a build carrying the vendored wry fork. Filter: `adb logcat | grep -E "WRY_MAIN_PIPE|SIGABRT|ANR in"`.

1. `adb shell settings put global always_finish_activities 1`.
2. Open the app, sign in, open a conversation, press Home. Expect the process alive (`adb shell pidof fr.emse.canari`).
3. From a second device send three messages and wait a minute. Expect exactly ONE `[WRY_MAIN_PIPE] no WebView for activity N: it was destroyed, so its queued messages are dropped` (proof the trigger was reached; without it the row proves nothing), no SIGABRT, the process alive.
4. Reopen from the launcher. Expect the conversation to load, no `ANR in fr.emse.canari`, and no other `[WRY_MAIN_PIPE]` line.
5. Repeat 2-4 five times, then set the setting back to 0.
6. Field reading: after a release carrying the fork has served a fortnight, `bun tools/play-vitals/vitals.mjs` must show no report for either issue at or above its versionCode; then add both to `tools/play-vitals/known-issues.json` with `fixedInVersionCode`.

**Fails when:** a `failed`, `left a Java exception pending`, `stopped waiting`, `the wake pipe reached end of file` or `the wake pipe read failed` line appears (each names a defect; the last two are followed by the deliberate SIGABRT).

**Status:** unread on the Mi 9T, plus the field reading.

## Android Back with overlays

**Devices / needs:** Mi 9T, a build carrying `window.canariBack.setOverlayDepth`, freshly launched. Method: `adb forward` to `webview_devtools_remote_<pid>`, read `location.pathname`, the `<html>` classes and the console `[historyOverlay]`.

1. Film a take, press Back (question "Abandonner cette capture ?"), press Back again. Expect the second Back to close the question, not the app; a third asks again.
2. Press two Backs fast on a review. Expect one overlay closed per press and the page under the camera never reached.
3. Press Back on an incoming call's full-screen overlay. Expect it minimised, not hung up.
4. Press Back on a conversation opened from a notification. Expect it to close to the list.
5. Press Back at a root screen with no overlay and no history. Expect the app to go to the BACKGROUND, not to leave: `MainActivity` logs `Back at the root with no history on API N - moving the task to the background`, the pid is unchanged, no `onDestroy`, 0 FORTIFY lines.

**Fails when:** the app finishes at step 5 (a cold start follows), or the `/camera` route stays with `<html class="fullscreen-place-open">` and `[reel-capture] leaving (navigation) ... the camera stays closed` with no `a navigation ended on this screen` line after.

**Status:** unread on the Mi 9T (the Kotlin half has been compiled in CI, never run).

## F. Login end to end

1. On the login of E confirm in the app log: `[DB] Using SQLite storage (Tauri)` and NEVER the IndexedDB fallback (means `SqliteStorage.init()` threw); `KeyPackage published.` (without it no peer can invite the device); a relaunch restores the conversation list (only proof the state was saved).

## Check LA - read state follows the iPhone leaving and coming back

**Devices / needs:** iPhone 12 (step 7 on the Mi 9T). Preconditions: TestFlight pre-release carrying the iOS read-lifecycle fix (`utils/appForeground.contract.test.ts` covers only the source contract), a second device of the SAME account (a web tab), a peer account that writes to it, in-app log open for `[FOREGROUND]` (page) and `[CanariIOS]` (shell) lines.

1. Open a conversation, Home, come back: exactly one `[FOREGROUND] app in the background` and one `... back in the foreground` per transition, no `[CanariIOS] ERROR foreground=... not published`.
2. On the open conversation pull down Control Centre, then trigger the Face ID sheet: NO foreground edge; a message sent meanwhile is marked read once the sheet closes.
3. Home, peer sends within 5 s: web tab badge 1, no "Vu" on the peer; return: mark leaves (badge 0, "Vu").
4. Leave iPhone on another conversation, read the first on the web tab, come back: iPhone badge 0 without reload.
5. Open X, Home, peer sends in X then Y, tap Y's notification: Y shown; on web X keeps its badge and peer shows no "Vu" in X; Y falls to 0.
   - THE ONE ORDERING RULE: `[CanariIOS] notification tap during a resume (...)` comes BEFORE `round trip answered: publishing the foreground edge (opening: yes)`; its `state`/`resumePending` may be anything accepted; a tap line AFTER `round trip answered`, or `opening: no`, refutes the ordering argument.
6. Same but open from the icon: X marked read.
7. Mi 9T: steps 5-6 with the app on X tapping Y: X keeps badge, Y read; launcher reads X; logcat `onResume: opens a link=true`.
8. Open X, Home FIRST, then within the few seconds before suspension the peer sends in Y so the page raises its own notification (push suppressed); tap it: `notification tap during a resume` and `notification tap on a page notification - handed to the plugin` BEFORE `round trip answered ... (opening: yes)`; Y opens, X keeps badge.
9. Tap X's OWN notification, X a DM: marked read AT ONCE (hold must recognise its own conversation although the link names a group id and the selection a map key).
10. Tap a banner for Y while the app is foreground on X: `notification tap on an active app - not a resume, nothing held`, Y opens and is read.

**Status:** OWED on iPhone 12; ANY failure blocks the stable carrying the fix.

## Check LF - a read reaches other devices when the iPhone leaves the app

**Devices / needs:** iPhone 12 (step 3 Mi 9T). Preconditions: as LA plus Xcode device console or Console.app filtered on `leave flush` (verified in canari_push.mm).

1. Online: peer sends; open the conversation and press Home within ONE second (inside the 2 s debounce): expect in order `[CanariPush] leave flush N begun`, the mark's send, `leave flush N ended: done`, no `ERROR leave flush`; the web tab shows it read and the peer shows "Vu" without reopening the iPhone; repeat 5 times, all 5 must pass.
2. Offline: airplane mode, open a fresh unread conversation, Home within a second: begin, then `ended: failed` or (if the send hangs to iOS's deadline) the expiration logged as ERROR by the shell (expected here only); airplane off and open the app: the owed mark leaves at once.
3. Mi 9T: no `leave flush` line, mark leaves as before. Decides the next step: if the hold begins and EXPIRES with no settle, the WebContent process was suspended under the task and delivery moves native (design in frontend/modules/chat.md).

**Status:** OWED on iPhone 12; blocks the stable.

## Backup exclusion check on iOS

1. `pymobiledevice3 backup2 backup --full` (encryption off: `backup2 encryption` answers `off`), read `Manifest.db` on the workstation; expect `mls.bin`, `push_context.json`, `graine_seeds.lock` present and `graine_seeds.json`, `fcm_message_cache.ndjson` absent; control: the file exists on the phone (house_arrest pull, starts `CNSEAL1`).
2. Delete the backup afterwards.

## Native MLS checkpoint

1. Native MLS checkpoint check: grep logcat for `[MLS] checkpoint: manager lock held N ms (export), seal + write M ms off it`; expect N 0-2 ms, and zero `reload REFUSED`, `reload DROPS KEY MATERIAL`, `mls.bin write FAILED`, `ordering lock was poisoned`.

## See also

[Index of device verification](device-verification.md), [bench rules](device-bench.md), [driving the phones](device-driving.md).
