# Push and notification checks

Purpose: checks of what reaches the lock screen and the shade of a killed or backgrounded app, and what a tap does. Setup, kill and log commands: [driving](device-driving.md); traps: [Android](device-traps-android.md), [iOS](device-traps-ios.md). A peer account (a web seat) sends; the screen is genuinely locked and the app genuinely killed.

Each check lists its devices, preconditions, steps, the expected result and what a failure looks like. "Owed" names where the check was last recorded as unread ([readings owed](device-readings-owed.md)).

## Reaction notification matrix (Mi 9T, 1:1 and group, web seat reacts)

1. Read with `dumpsys notification --noredact` and `logcat -s CanariFCM`.
2. Expected: background alive: a silent line of the conversation's own notification (no channel of its own since 2026-12-27, ~4 s, `type=wake` then `type=social reaction=true`); foreground in that conversation: none (`[PUSH_SHOW] outcome=suppressed-foreground-guard`); foreground another screen: notification; killed (`am kill`): notification; `am force-stop`: nothing (Android rule).
3. A click that removes an existing emoji notifies nobody (pick a fresh emoji).

## New-device notice on iPhone

1. True force-quit the app (app-switcher swipe), mint a new device on the account from a web seat, have a peer send a visible message in a shared group.
2. Expected NSE log: `frame ahead of the stored state ... the commit catch-up reads it`, `catchup: ... 1 new device(s) on this account - notified`, SpringBoard `Adding notification ... id=canari-new-device ... hasSound: 1`; the chat shows "a ajoute un appareil".
3. With `ios.mjs terminate` instead the notice is NOT announced (re-woken app persists epochs first).

## Failed quick reply on iPhone (removed-member case)

1. Sandbox group of three; app on the Home screen (not OS-killed: a killed app removes the banner within ~4 s of the removal, nothing left to reply from); peer sends a banner message then removes the account; hold the banner, Repondre, type, Send.
2. Expected: `route NATIVE`, `queued`, `sendQueuedMessagePush: HTTP 403 ... verdict=2`, `refused for good ... marked unsendable`, `showQuickReplyNotSent` (`hasSound: 1`), no pending-sync notice, no `BGTask outboxRetry scheduled`; on open the line shows red "Echec" + "Reessayer".

**Fails when:** `showPendingSyncNotification` plus a scheduled BGTask.

## Pushed message not announced twice at cold start (Mi 9T)

1. Two pushes with the app in background (`[PUSH_SHOW] outcome=posted` x2), swipe the recents card (kills the process on this phone), launch.
2. Expected: `[FCM_CACHE] Injection done: n/n` BEFORE `[PENDING] boot pull issued`, `n stored preview(s) ... upgraded`, no `[NOTIF] ... asking`, no new notification enqueued; tapped-banner variant logs `forgetTappedBanner` and `outcome=read-no-banner`.

## Android house sounds

1. Android house sounds (Mi 9T): `dumpsys audio` shows a `USAGE_NOTIFICATION` MediaPlayer in SystemUI started on the speaker the same second as the notification (post -> `canari_posts`, reaction/follow request -> `canari_engagement`, new device -> `canari_device`); `dumpsys notification` lists `canari_posts`, `canari_engagement`, `canari_device`, `canari_sync` with sounds, old `canari_social` silent; ringer normal, no DND.
2. Re-fire a follow-request notice by deleting its claim row (`user_follow_notices`, kind `request`) after the requester withdraws, then restore the row verbatim.

## B. Decrypted push, app killed, screen locked

**Devices / needs:** iPhone and Android. Pre: peer account, app really killed, screen locked.

1. Kill app, lock;
2. Peer sends a DM with recognisable text;
3. Read the lock-screen notification WITHOUT unlocking. Pass: the actual text. Logs: iOS Console.app on `fr.emse.canari.push`; keychain service `fr.emse.canari`, accounts `mls_key_<alias>` and `mls_bg_key_<alias>`; `[MLS] Keystore key failed to decrypt blob - key deleted.` means the same on both. Android tags `CanariFCM`, `MlsDeviceKeyStore`, ending `decryptProto: success type=... -> "..."`.

**Fails when:** generic "Nouveau message" (the fallback for a decrypt that did not happen).

**Status:** iOS first background-decrypt proof recorded once; re-run by D/E.

## B-bis. Dismissed notification does not return

**Devices / needs:** Android.

1. Kill app, peer sends DM;
2. Swipe the notification away without opening;
3. Launch app, let catch-up finish. Pass: nothing reappears and the message is in the conversation. Then: kill again, peer sends 2nd message (leave undismissed), open app, dismiss nothing, peer sends 3rd: the third must notify (silent third = record behaving as a watermark, not a set). Log `adb logcat -s CanariFCM`: `showMessageNotification: already announced and dismissed -> nothing posted`.

**Fails when:** the same message notifies again (record did not recognise a redelivery).

**Status:** owed on Android.

## B-reel. A CanaReel announces itself on the lock screen of a killed app

**Devices / needs:** both phones. Pre: SENDER has the reel writer on (RC-4 switch); receiver any build with RC-7.

1. Set app language French inside Canari, kill app, lock;
2. Peer sends an uncaptioned CanaReel in a DM, a group, a salon;
3. Read lock screens without unlocking;
4. Send one more in the DM with a caption;
5. Open the app once (locale mirrored), switch to English, kill, lock, repeat. Pass: FR `🎬 CanaReel` under the sender (group/salon under their own titles), captioned `🎬 CanaReel : <caption>`; EN `🎬 CanaReel` / `🎬 CanaReel: <caption>`; NO picture. Logs: Android `decryptProto: success type=media -> "🎬 CanaReel"`; iOS Console `[CanariNSE]`; the Rust `[MediaBG] ... reel=true` line is debug and may be absent (not evidence).

**Fails when:** `🎥 Vidéo`/`🎥 Video` (receiver lacks RC-7 or sender did not declare intent), generic "Nouveau message" (decrypt failed: check B's failure), any thumbnail.

**Status:** owed on both phones for the salon, caption and English cases (DM and group French uncaptioned passed on both phones on an earlier alpha); iPhone killed-just-after-DM re-read owed on a build with the App Group copy fix.

## C. Push-created row carries the GROUP name

**Devices / needs:** both platforms.

1. Peer creates a group with a distinctive name and adds this device;
2. KILL the app (cache path runs only when the app was down);
3. Peer sends one message;
4. Open the app and read the sidebar BEFORE the MLS sync finishes. Pass: row = group name. Logs: `adb logcat -s CanariFCM` for the `data` map, then `[FCM_CACHE]`; a `[DISCOVERY] ... relabelled "<sender>" -> "<group>"` line means the repair fired and step 4 was read too late [unchecked: not found in frontend/src].

**Fails when:** sender name (the defect) or group id/"Groupe" (`groupName` arrived empty: look at the server half).

**Status:** owed on both platforms.

## D. PIN change then repeat B

1. Steps: change the PIN in the app; repeat B.
2. Verdict: `[MLS][Tauri] Device key changed - state re-encrypted and persisted.` then a full pass of B.
3. Pass before and fail after = alias rewritten in a format its reader rejects.

**Status:** standing check.

## E. Fresh install + login then repeat B

1. Uninstall completely, install (TestFlight on iOS), log in, repeat B.
2. Only install path still tested (upgrade path retired 2026-07-31).

**Status:** standing check.

## H. Deep link from an OS notification tap

**Devices / needs:** Android re-opened. RUN IT TWICE: backgrounded and from a KILLED app (different paths: a running app gets `onOpenUrl` as an event, a cold start must ask with `getCurrent()`, gated by the Tauri capability file; a pass on backgrounded alone proves nothing about what users hit).

1. Kill app, peer sends a DM then a channel message;
2. Tap each notification: right conversation, not merely right tab;
3. Repeat backgrounded (HOME);
4. With the session dead (delete the session server-side, kill app) tap a POST push: lands on `/login?returnTo=%2Fpost%2F<id>`, then the post after sign-in; log `[AUTH] Session expired - logging out and redirecting to /login?returnTo=...`; a bare `/login` means the deep link never reached `goto` (then `[hooks] Processing URL` is also absent: read `[hooks] launch URL read on attempt N`).
   - Read the log, not the screen: `[notifNav] deep link received: fr.emse.canari://chat/<id> -> target <id>` (absent = upstream of product code; split with `[hooks] Deep-link listener registered` and `[hooks] deep-link getCurrent() failed` = capability gap), `[notifNav] routing to /chat|/communities for pending conversation <id>`, then the thread on screen with its history (a DM that lands then empties = landing ended by its own selection).
   - `/c/<groupId>` and `/chat/<groupId>` are not routes: a conversation opens by publishing to `notifNav`, a channel only on `/communities`.

## J. Outbox retry worker (short)

1. Airplane on, send a message, close the app; airplane off, wait about 1 min; the message must arrive without reopening. iOS schedules `fr.emse.canari.outboxRetry` via BGTaskScheduler on the OS's own schedule, so an iOS failure is inconclusive, not a defect.
2. Android (tag `CanariOutboxRetry`) already passed.
3. The three-failure branch needs the network down long enough to exhaust the backoff and is not covered.

## K. Notification quick reply

**Devices / needs:** Both platforms.

1. Kill app, peer sends a DM;
2. Answer from the notification without opening the app;
3. Peer receives it (`sendQueuedMessagePush: HTTP 201`, `1 sent, 0 remaining`);
4. Reopen: the reply is in your own conversation (written to `fcm_message_cache.ndjson` under OUR user id);
5. Android only: your own avatar drawn in the notification thread (iOS has no self Person). K2 undelivered reply:
6. Airplane mode AFTER the peer's DM arrived;
7. Answer from the notification, the drain must FAIL;
8. Reopen app still offline: reply present, marked pending;
9. Restore network: it sends on its own, no retyping. Verdict lines: `[OUTBOX_MIRROR]` adoption at login (`adoptOrphanedMirrorEntries`, runs before conversations load), then ordinary `[OUTBOX]` flush; a silent proto stays `control` and is sent verbatim with no push (intended).
   - BACKGROUNDED re-measurement of the pending-secret fix (precondition NOT ambient): (a) HOME then `am kill`, `pidof` empty; (b) `bun run.mjs --preflight A1` (foregrounds, goes to /chat, unlocks the PIN which calls `/register` and writes the file); (c) assert `run-as fr.emse.canari ls -l /data/data/fr.emse.canari/pending_push_secret.txt` shows 32 bytes (ABSENT = window closed, measures nothing, go back to a); (d) `bun tools/cross-client-harness/archive/k.mjs` and answer from the shade (it does a-c itself; SKIPPED not FAIL if no reply;
   - backgrounded can be answered since the WebSocket trigger posts through the same Kotlin builder); (e) verdict lines `retrievePushSecret: newer secret adopted from pending_push_secret.txt -> Keystore`, `sendQueuedMessagePush: HTTP 201`, `1 sent, 0 remaining`; a `403` means the fix is wrong, not the rig.

**Status:** owed on both platforms; Android killed-app steps 1-4 measured OK once; step 5, K2 and the backgrounded re-measurement never run on the fixed build.

## iOS extension log readings

1. IOS extension log readings (iPhone, TestFlight build, `python -m pymobiledevice3 syslog live` running).
2. R1a: `ios.mjs terminate`, send a DM from a web seat: syslog `[CanariNSE] outcome=decrypted cause=- stage=attach peakMB=...` readable (FAIL: `<private>`).
3. R1b: sign out, tap "Se connecter": `[CustomTabsPlugin] openCustomTab: presenting a session`, `session completed - re-dispatching the callback to the app scheme`, subsystem `fr.emse.canari` category `customtabs`.
4. R2: signed in A with app in the foreground, switch to B, stay foreground, `terminate`, DM to B: banner carries the text, `outcome=decrypted` (FAIL: generic "Nouveau message de ..." or `outcome=fallback`).
5. R3a: no `kern.bootsessionuuid unreadable` line.

## Notification tap to conversation, cold, behind the PIN (Android)

**Devices / needs:** Mi 9T, release APK, vault box UNTICKED.

1. Steps: 1. force-stop the app.
2. 2. fire the notification's exact PendingIntent with `am start` (`fr.emse.canari://chat/<id>`, flags `0x34000000`).
3. 3. the instrument types the PIN.
4. 4. read `performance.now()` markers over CDP (PIN gate, MLS ready, route `/chat`, composer usable, first history row).
5. Same method as frontend/notification-to-conversation-latency.md; n=5-6 medians.

## A push into a shut Android phone

1. Stage a push into a shut Android phone: MCS heartbeat checked, `am kill` the app, another seat acts (add to community, grant a private salon, message); read logcat `CanariFCM` (`isWelcome=true ... background join`, `processReceivedWelcomeBackground: group joined`, `notification posted showsMessage=true`), the shade row in clear, then tap it: the app starts (PIN) on the salon with the rows drawn on first open.

## See also

[Index of device verification](device-verification.md), [bench rules](device-bench.md), [driving the phones](device-driving.md).
