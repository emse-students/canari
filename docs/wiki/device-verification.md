# Device verification runbook

Everything native in Canari is verified by **compiling**, which proves nothing about running. A
manual `workflow_dispatch` of either release workflow is the only way to compile Swift/ObjC/Kotlin
from a Windows machine, so that is what the mobile work has been gated on - and it is why several
Work Packages sit open with correct-looking code that has never executed on hardware.

This file is the single ordered pass that closes them.

**Its sibling is [cross-client-testing](cross-client-testing.md).** This page asks "does this native
path work on hardware at all?" - one device, one check. That one asks "does the system stay correct
when several clients, several lifecycles and a damaged store meet?" - two browsers and a phone at
once. Checks H, K, L and M below are re-exercised there, in context, rather than in isolation.

**It is the only place they are tracked.** On 2026-08-04 every Work Package whose sole remaining
debt was "run this on a device" was deleted from `CLAUDE.md` and folded in here - a check owed is
not a work package, it is a line in this table. The WP ids are kept in the table because commits and
`CHANGELOG.md` name them. **A check that FAILS earns a new WP; a check that passes earns a PASS
here and nothing else.**

**The bench is the Mi 9T and the iPhone 12. The Pixel 6a is the user's personal phone: observation only** (user, 2026-10-11) - no agent installs, resets, signs in over or drives it; a reading on it is the user's own look.

**A reading that needs a human hand on the phone and is not a regression is DEFERRED, not blocking** (owner, 2026-11-18, [decisions](decisions/owner-decisions-of-2026-11-18.md)): rotating the device, lighting a scene, a physical button - what WebDriverAgent and adb cannot do and no hand is at the bench for. The lead moves it to the next version's alpha alone, here and in its entry's `target:` line. A regression since the last stable stays blocking whatever it needs.

## The readings of 2026-12-01 (`1.8.4-alpha.9`, build `100800409`): the extension memory, the quick reply, the notes avatar, the offline writes and drafts

The iPhone 12 went from `100800408` to the TestFlight build `100800409`. It is signed in as the owner test account and holds the large MLS state (about 31 MB). It was driven over WDA, with the syslog captured on the side and the app log read with `applog.mjs`. The web rows were taken on the harness seats (the owner test account and the third account) against dev. **The Mi 9T could not be moved to `alpha.9`.** It carries `alpha.8`, sideloaded with the release APK's own signing certificate (installer `com.android.shell`). The Play Store therefore offers no update over it: the tester track's page shows "Ouvrir". Sideloading `alpha.9` was not authorized for this sitting, and an uninstall would destroy the MLS state. Every Mi 9T row below is therefore taken on a substitute surface or marked BLOCKED. **Unblocker:** an `adb install -r` of the `alpha.9` release APK keeps the data, because it carries the same certificate. Verdicts only. The logs, screenshots and syslog stay outside the repository.

| Reading | Surface | Verdict |
| --- | --- | --- |
| #4337: the notification extension stays under its memory limit on a large MLS state | iPhone 12 | **PASS.** Two DMs from a web seat to the killed app, and a third a minute later. Each logged `[CanariNSE] didReceive type=message footprintMB=2 processPeakMB=2`, then the stages `push-context`, `load-state`, `decrypt`, `attach`, `donate` with `footprintMB` 2 to 5 and `processPeakMB=40`, and `outcome=decrypted cause=- stage=donate`. `[ANNOUNCED] shown first by the extension` followed, with no `memorystatus` or `jetsam` line. The app log at the next open carries `[NSE_OUTCOME] 1 notification(s) handled by the extension since the last read: decrypted=1`. The peak was 40 MB, under the ~50 MB budget, against `alpha.8`, which was killed at 65 MB about 40 ms after `didReceive` |
| #4304: a quick reply from a backgrounded app, steps 1 to 5 | iPhone 12 | **PASS.** The app was on the Home screen for about 15 s when a DM came from the third account. The card was held in Notification Center, then "Répondre", a line, "Envoyer". The syslog logged `handleQuickReplyAction: route NATIVE (foreground guard released)`, `drainOutboxBackground: 1 message(s) queued`, `sendQueuedMessagePush: HTTP 201`, `drainOutboxBackground: 1 sent, 0 remaining`, `cancelConversationNotification removed=2`, `setBadgeCount: badge=0`, then `the notification response is completed on the main queue`. There was no `NOT delivered`, no `the page holds the MLS state` and no `iOS ended the background time`. The web seat received the line once, without the app being opened. Opened afterwards, the app shows the reply once. The entry is closed and deleted |
| The same, step 6 (the app in front, `route PAGE`) | iPhone 12 | **NOT PRODUCIBLE.** A DM sent while the app was in front raised no push on the device: no `Received remote notification` and no banner, because the open page takes it over the socket. So there is no card to reply from. The foreground case has no surface on this build, so it does not hold the entry open |
| The share sheet entry (sign-out) | iPhone 12 | **PARTIAL.** The extension now runs to its end, logging `donation ledger: owner recorded` and `communication style applied`. A Photos share sheet offered Canari-badged suggestions (test conversations and the notes conversation). It did not yet offer the sender donated about 6 minutes earlier. The sign-out steps were not taken: they would discard the bench account's 31 MB state and its device slot |
| #4341: the Discussions widget draws the notes row as the account | web (owner test account, cold load) | **PASS.** On the stored baseline, before the live previews land, the "(Notes)" row is round and wears the account's photo, the same image as the header. In the first ~370 ms every avatar, the header included, is still initials, so there is no group-initials frame specific to that row. The live list kept the photo. The entry is closed and deleted |
| Offline salon writes: react, edit, attach, report, kill, relaunch offline, reconnect | Mi 9T | **BLOCKED** (the update route, above) |
| The same | iPhone 12 (substitute) | **PASS for delivery.** In a dev test salon, a line was sent online, then airplane mode was turned on. Offline, a reaction (`[SALON-OWED] reaction ... owed to the reconnect`, `[OWED] salon-reaction owed`), an edit (`[OWED] salon-edit owed`), a photo ("Waiting for a connection - retrying automatically") and a post report ("Report saved, it will be sent as soon as the network is back"). The app was killed, then relaunched offline ("Feed saved on this device: the server did not answer"). Back online, the log carries `[OWED] flush (reconnect): 3 owed write(s)`, `report:post:... delivered`, `salon-reaction delivered`, `salon-edit delivered`, `[MEDIA] salon attachment ... of a past page life drawn again, uploaded from the kept file` and `attachment uploaded`. The web seat shows the edit, ONE reaction and ONE image: nothing lost and nothing doubled. **Observation:** in the offline relaunch, the salon drew neither the line sent online earlier that day nor the pending photo. Both appeared only at the reconnect |
| Drafts: a post and a comment, kill and relaunch | Mi 9T | **BLOCKED** (the update route) |
| The same | iPhone 12 (substitute) | **PASS.** A comment draft and a post-composer draft, each followed by a kill (a new pid at each relaunch), were both put back as typed |
| Drafts: a form answer, reload | iPhone 12 | **NOT PRODUCIBLE.** The form manager's "View the form" calls `window.open(..., '_blank')`, which does nothing in the iOS app. It predates 1.8.4 (#3454, 2026-11-13), so it is not a regression of this version: [entry](backlog.d/p3-ios-view-the-form-opens-nothing.md) |
| The same | web (owner test account) | **PASS.** An email typed in a dev test form survived a reload |
| The mail draft | - | **NOT TAKEN** (it needs the mail connector on a test account) |
| A ranked Minesweeper win offline, sent once online | Mi 9T | **BLOCKED** (the update route) |
| The same | web (owner test account, `navigator.onLine` false via CDP) | **PASS.** The ranked game started on the stored spare challenge (`ranked game starts on the spare challenge`). It was won offline: `submitting ranked result`, `pending submit kept`, then a `TransportFailureError` `kept for the next trigger`. Online again, the log reads `resending pending entries 1`, `201 POST .../submit`, `pending entry cleared`, `submit accepted`, and the pending key is gone from storage. The result card reads "Temps enregistré" with a rank, i.e. the server's leaderboard answer. The moves were played by a script from the replicated board, so the server's pace check may log a WARN, which is not a refusal |
| #4338, #4340, #4342, #4343, #4344 | - | **NOT IN `alpha.9`**: not carried by its commit, so owed on the next pre-release |
| The iPhone rotation with the keyboard up, and the fast focus-then-blur | iPhone 12 | **NOT TAKEN**, still owed to a hand (WDA cannot rotate, and a synthetic tap never raises the keyboard) |

**What the sitting left on the devices.** The iPhone is on `alpha.9`, signed in, on the Home screen. A comment draft typed for the reading may still sit in a test post's composer. Several "r9 ..." lines, one reaction, one photo and one report went to test conversations, a test salon and a test post. One ranked result was recorded for the owner test account on dev. The Mi 9T is unchanged on `alpha.8`.

## The readings of 2026-11-30 night (`1.8.4-alpha.8`, build `100800408`): the mail connection after the background, the process-exit line, the suspension, the killed-app push log, the keystore rate; the iPhone keyboard

The Mi 9T (adb, Android 16, release APK sideloaded over `alpha.7`) ran on dev with the owner's own account; only Canari was opened, and no mailbox content was read or written down (the mail rows are read from logcat lines and from the presence or absence of the error text in the page, never from a screenshot). The app log was read from its IndexedDB ring over CDP after a Home press (the log flushes on leave); the Rust half and the native lines from `adb logcat`. The peer was a harness web seat (the third account, for the DM sent to a killed app). The iPhone 12 went from `100800406` to the TestFlight build `100800408` (offered only once the IPA's upload had been processed, about 90 minutes after the tag), signed in as the owner test account, driven over WDA with the syslog captured on the side. Verdicts only; the logs, screenshots and the syslog stay outside the repository.

| Reading | Surface | Verdict |
| --- | --- | --- |
| #4321: a mail connection left off screen is never reused ([mail-client-transport](mail-client-transport.md)) | Mi 9T | **PASS**. The Mail tab on screen, Home for 6 min 57 s, back on screen: no `[MAIL-*]` warning, no "ne repond pas" text. The first thread opened after the return (a real SOAP call, about a minute after the return) logged `[MAIL-SOCKET] open <host>:443` then `2 open` in logcat, i.e. a NEW native socket opened by the first call; the thread was drawn, no "Reessayer". The socket logged `2 ended: PeerClosed` and `close asked` 80 s later, on the page's back navigation, with no warning in the page |
| The same: the kernel keepalive and the 80-minute dead socket | Mi 9T | **NOT PRODUCED.** The keepalive itself is not logged at debug, and a path that dies after an hour was not waited for. What was read is the half the page decides: the connection of a leave is retired and the return opens a fresh one |
| #4311: the next start says why the last process died | Mi 9T | **PASS.** `am force-stop`, reopen: logcat, then the in-app log after the next flush, carry `[NATIVE_PUSH] ... [PROCESS_EXIT] the previous process ended at ...: reason=user-requested importance=foreground-service status=0`, at `I`. A second cold start (after an `am kill`) added exactly ONE line for the new death (`reason=user-requested importance=cached`, `I`) and repeated none of the earlier ones. The first start of the build also reported the three deaths it had never reported (`package-updated` twice, `user-requested`). **Two things the entry's text gets wrong:** the name for `am force-stop` AND for `am kill` is `user-requested` on this phone, never `user-stopped` (that is `am stop-user`), and `am kill` never produced `other` or `signaled`. Item 3 (a real on-screen death) is still owed |
| #4313: work cut by the suspension is not a server failure | Mi 9T | **PASS for the classification, with a SYNTHETIC cut.** Four leaves of 10 to 30 s over a busy page showed no `server unreachable`, no `UNDRAINED`, no `[SYNC] ... no answer`, but also no cut at all: the OS did not cut a request in any of them (the link died only after about 30 s, as `[WS] 4 pings without server response` and a DNS failure), so there was no `[SUSPENSION]` line to read. The cut was then made by hand with the DevTools Fetch domain: 8 requests started by an in-app navigation held at the request stage, Home, `Fetch.failRequest ConnectionReset` on the 8 while the app was off screen, return 3 s later. The log carries ONE `[SUSPENSION] a request was cut by the app's suspension (edge 12)` at the first cut, `[SUSPENSION] 8 request(s) were cut across this suspension` at the first answer after the return, the sites' own info lines (`[postNotifStore] no answer`, `[LIVE] feed card: no answer`) and NO `[CONNECTIVITY] server unreachable`. The same failure injected 1 s AFTER the return (an answer already in) kept its verdict: `server unreachable` then `server reachable again`. Airplane mode on screen: `[CONNECTIVITY] server unreachable (transport failure: string, plugin stack)` once, `server reachable again` at the return. **Left over:** `[LIVE] feed card: no limits ... TransportFailureError` is still logged at WARN for a cut (a site outside the five), and a mail socket cut by a suspension still logs `[MAIL-SOCKET] ended {"kind":"failed"}` at WARN (seen once, 3 s after a cold start left to Home) |
| #4314: the Rust half of a push in a killed app logs | Mi 9T | **PASS for the logger.** A normal start: `[LOG] the plugin's sink took over from logcat` and `[Path] app_data_dir = ...` in logcat, and not one line written twice (the lines of one start grouped by stamp and text: none repeated). A DM sent by a web seat to the app after an `am kill` (the mail watch had to be switched off for the process to be killable: its foreground service keeps it alive; it was switched back on afterwards): the process started for the FCM broadcast and logcat carries its Rust lines (`[mines_app_lib::mobile::push_text] [PushText] locale tag ...`, `[mls_core::state] load_or_create: state composition ...`), which no killed-app push logged before. The literal `[PushBG]` string was NOT produced: a plain text push reaches no `[PushBG]` branch (those are `log::debug!` sites of the key-based and control paths), and the re-admission Welcome with its `[BG_JOIN]` line was not taken. `am force-stop` cannot be used for this reading: Android delivers no FCM to a stopped app |
| The keystore rate (#4321, second half) | Mi 9T | **PASS.** On `alpha.7` logcat carried `[KEYSTORE] retrieve_device_key: unattended read` every 5 s (46 lines from 23:39:41 to 23:43:26). On `alpha.8`, after the 5 reads of the start (all within 1.5 s), the same kind of on-screen window (3 min 14 s) carried NONE, and nothing in the following 20 minutes but the two reads of a mail-watch start (a real event) |
| #4310: the export header counts a line lost at a record seam | Mi 9T | **PASS on the stored records.** The header was not exported (the save goes through the system dialog, where a one-time grant kills the process, see the afternoon sitting). The build's own algorithm (`countSeamGaps`, copied) was run over the 193 stored records over CDP: 21 carry a session and a sequence (3 sessions of this build, about thirty Home trips), `missing 0`, `overlap 0`, no `droppedFront`. The 172 older records carry no sequence and are not judged |
| The same | iPhone 12 | **NOT TAKEN.** `applog.mjs` returns the text without the header or the record numbers |
| #4325: the keyboard, ten rises in a DM | iPhone 12 | **PASS.** 16 rises by tapping the composer: every `[CHAT_VIEW]` line reads `keyboard open 301px` (32 lines, none of another value); every syslog `keyboard settled` reads `native offset=0.0` and `inset bottom=0.0` (rise `content=543.0`, fall `844.0`). The send button sits at y=489 with the keyboard at y=560; the screenshot shows the composer on the keyboard with no gap, the "+" level with it. In the in-app log: no `a second keyboard inset`, no `the layout viewport left the shell's frame`, no `outlived its frame`; in the syslog: no `survives the settle` |
| The same: a height change while open (emoji keyboard) | iPhone 12 | **PASS.** `keyboard overlap=388 -> webview height 456`, settled `native offset=0.0 inset bottom=0.0`, the send button ended at y=402-442 inside the 456 px page; the fall settled back to 844 |
| The same: one rotation with the keyboard up | iPhone 12 | **BLOCKED.** WDA answers `Unable To Rotate Device` for `LANDSCAPE` with the app in front (the bench cannot rotate it), so neither orientation was judged |
| The same: a fast focus then a blur, five times | iPhone 12 | **PARTIAL.** A W3C touch sequence (tap the composer, 120 ms, tap the thread) five times: each time the page ended full height with the composer on the bottom edge and no blank band, but NO `keyboard rise` or `fall` line appeared in the syslog or the app log, so the keyboard never began to rise and the shell's hand-off was not exercised. A reading with a real finger is owed for it |
| #4304: a quick reply from a notification over a backgrounded app | iPhone 12 | **FAIL, and the cause is upstream of the feature.** After the re-admission (below) a DM from a web seat reached the device 15 s after the leave: SpringBoard `Received remote notification`, then the extension logged `[CanariNSE] didReceive type=message` and, about 40 ms later, `memorystatus: CanariNotifications exceeded mem limit: ActiveHard 65 MB (fatal)` and `killed by jetsam reason per-process-limit`. **Twice** (00:51:58 and 00:54:14, the second with no other line after `didReceive`). The banner is the generic `Canari Test Gamma` / `New message`, a long press on it opens no action, so there is no Reply to tap: steps 4 to 6 could not be taken and neither `route NATIVE` nor `drainOutboxBackground` can appear. The `[CanariNSE]` line is present (`didReceive`), the decrypt and the category never are. Open question for the owner of the extension: what takes 65 MB in the first 40 ms on this account's store (the first run also logged the donations erase and a keychain read just before the kill) |
| The share sheet entry (sign-out, [entry](backlog.d/p2-the-share-sheet-still-offers-the-previous-account-s-sender-after-a-sign-out.md)) | iPhone 12 | **PARTIAL.** Step 1 (a first push to the device): the line seen at the first push was `[CanariNSE] the donations of an account no longer signed in are erased`, NOT `the donations made before the ledger are erased, once` (which this ledger had already run on an earlier push of this install), and the extension was then killed by jetsam (row above). The sign-out, the second push and the share extension's `no account is signed in` line were NOT taken: signing the bench account out re-opens the device-slot and re-admission cycle this sitting just paid for, and the push path dies before the extension finishes, so a step-2 reading would prove nothing about the ledger |
| Play Console video for the mail watch's foreground service (`specialUse`) | Mi 9T | **DONE.** Filmed on `alpha.8` with `screenrecord`, uploaded by the owner; the `specialUse` foreground-service declaration was saved in the Play Console on 2026-12-01. The video's address is kept out of this public repository |
| The mail heads-up (#4319): the channel move, the banner, the flicker, the watch notice, a lowered channel | Mi 9T | **Taken by the coordinator on 2026-12-01, 00:58 to 01:03, on `alpha.8`; items 1, 2, 3, 4 and 7 PASS, item 5 BLOCKED.** Item 1: `dumpsys` lists `canari_mail_v2` at importance 4, the old `canari_mail` with `mDeleted=true`, the watch channel `canari_mail_watch` at importance 2. Item 2: one mail at 00:59, record `channel=canari_mail_v2 importance=4`, SystemUI `onHeadsUpPinnedModeChanged` at 00:59:41; tapping it from the shade opened the mail in Canari. Item 3: two mails about 10 s apart, the heads-up pinned and unpinned once per mail (01:02:55 / 01:03:00 and 01:03:04 / 01:03:10); 75 `dumpsys` samples at 2 s show the summary `canari_mail_group` and both per-mail records present continuously, no gap. Item 4: "Reception des mails" is a title only. Item 7 (long dash): the shade record reads `Canari - Mail - maintenant`, then the sender as the title and the subject below; no long dash is drawn. **Item 5 BLOCKED:** installing `alpha.7` over `alpha.8` is refused with `INSTALL_FAILED_VERSION_DOWNGRADE` (100800407 < 100800408) and the only other route, an uninstall, would destroy the device's MLS state. **Unblocker:** read it on the next device that upgrades from a build before the move (`1.8.3` or older) to a `1.8.4+` build with the mail watch on |

**What the sitting changed on the phones, and what it left.**
- The Mi 9T's "Notifications de nouveaux mails" switch was turned OFF for the killed-app reading and ON again afterwards: the log carries `[MAIL-WATCH] new-mail notifications switched on` and logcat `NativeMailWatcher: signing in from the sealed copy` then `baseline taken ... nothing notified`. The native watcher runs again on the remembered password.
- The harness's kill helper opened Android's Settings app once to push Canari to the cached state (nothing of it was read or shown).
- The Mi 9T is on `alpha.8`, signed in, on the Home screen. Three DMs ("r8 ..." text) were sent to test conversations from web seats and one to the Mi 9T's own DM peer; all test accounts.
- **The iPhone 12's bench account held 15 devices on dev, and 5 were revoked on 2026-12-01 through the app's own panel** (Settings, Security, "Gerer", from the owner test account's web seat; no database write). The five oldest stale entries went (connected 16, 18, 24, 25 and 26 November: three Android installs, one Safari - Windows, one other); the web seat itself, the iPhone, the `1.8.4-alpha.2` Android entry and two recent Windows entries were kept. The count went 15 to 10; five rows were not examined (the panel list is longer than what the page exposes). After a relaunch of the iPhone, Welcomes were processed (`joined from another own device (revived)`), no `DeviceLimitReachedError` appeared, and both the Gamma DM and the owner's own notes conversation open with a composer and no "Waiting to be added" notice: the device is re-admitted through the normal flow. The readings that needed it are in the table above (#4304 FAIL by an extension jetsam, share sheet PARTIAL).
- The WDA daemon on the workstation (started 11/27) had stopped answering after the TestFlight update (port 8100 held by a dead forwarder); it was killed and restarted with `tools/ios-device/wda-daemon.py`, and its session ids changed.

## The readings of 2026-11-30 (`1.8.4-alpha.6`, dev, desktop browser): usage page, forms summary, form blocks, preview test send, tab leader, jump outline

Web lane, a platform-admin test account (the third) and the fourth as the other party, Chrome through the rig; nothing on production. Entries closed by this sitting are deleted; the others carry their row in their own file.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| `/admin/usage` line charts and headline figures ([usage dashboard](usage-dashboard.md#the-page-adminusage)) | **PASS** (the gap case is not producible) | 1280 px and 390 px: the three tiles read 7 / 7 / 7 against the server's own figures, "Hier : 5", "Semaine derniere : 7", "Mois dernier : non compte", the mean line (4 over 7 days, 1 over 30). Both line charts drew a line per device type and per version, the dashed total, and a readout under the pointer (27 nov.: web 6, Android 1, iPhone 1, total 6); the 7, 30 and 90 day buttons moved bars and charts together. Every day of the window had a server row (zero-filled before the dashboard existed), so a gap could not be seen; it is pinned by the component test |
| Forms "Resume" tab as a manager ([forms](frontend/modules/forms.md#the-per-question-results-summary-g-results-owner-2026-11-21)) | **PASS** | A form with a choice, a multiple choice, a scale, a survey grid, a priced grid and a long text, one answer: each card equalled the answer read from the submissions route (counts, mean 4,0, grid cells, 3 pieces); a multiple choice read 100 % twice. A non-manager account got 403 on `/results`. An anonymous form with its only answer held showed no tab at all (the API withheld every question, `suppressed`) |
| Text and image blocks, the editor's arrows | **PASS** | The block moved one row down with "Descendre la question", the change was published, and the public page drew question 1, the block (no number), question 2 |

## The Mi 9T readings of 2026-11-30, afternoon (`1.8.4-alpha.6`, build `100800406`): photos, replies, jumps, links, the sync notice

The Mi 9T (adb, Android 16, `versionCode` `100800406`) ran on dev with the owner's account and no mail screen opened, in the DM with the Zeta test account and, for a link reading, on a test post of the "Club d'Echecs Fictif" space. The app log was read over CDP from the page's console buffer (`Runtime.consoleAPICalled`; this build's console is NOT in logcat). The peer was the Zeta web seat W9, used only to send DM messages and one reply comment (the comment and its reply were deleted afterwards). The theme was switched to Sombre in Settings for the dark pass and was left there.

| Item | Surface | Verdict |
| --- | --- | --- |
| A voice note is recorded, not called (rows 1 and 2), two notes of about 6 s | Mi 9T | PASS (`capture as recording (call phase none)`, `echo=false noise=false agc=false ch=1 rec=as-granted`, mode `MODE_NORMAL`) |
| A chat camera photo: the HD switch is offered, both sends re-encode to WebP (19.6 KB off, 43.6 KB on, `hd=true`) | Mi 9T, in-app camera | PARTIAL (the camera captures 718x1278, so the 1600 px and 2560 px ceilings, the HEIC refusal and the GIF were not exercised) |
| A photo sent as a reply: no frame, quote attached with the thumbnail; a reply to a captioned photo draws its thumbnail beside the caption | Mi 9T, light and dark | PASS (the cold start is NOT read) |
| The jump outline hugs the bubble: a photo alone, a captioned photo, an own text bubble; the quote chip is not outlined | Mi 9T, light; the text bubble also dark | PASS for those three cases (poll, middle bubble, a captioned photo that arrived live NOT read) |
| A comment push tapped from the shade opens the post at its top with the reply outlined in the middle of the comments sheet; the notification leaves the shade | Mi 9T, dark | PASS |
| A plain post link opened over a scrolled feed starts at the top of the page; five tab swipes open every tab at offset 0 | Mi 9T, dark | PASS |
| A long post's page shows its whole text, no "Voir plus" | Mi 9T, dark | PASS |
| A grid viewer shows Download, saving the right file name; the swipe-to-next case and the "+N" cell | Mi 9T | PARTIAL (first cell only) |
| "Synchronisation en attente" absent with the app in the background, after a tap from the shade, and with the app open for two minutes | Mi 9T | PASS (the refused frame was not produced) |
| The tutorial path: node 2 clear of Le Pic; the dark theme of the path and the Games page | Mi 9T | PASS |
| Campus trend, biometric sheet, shade reply to a deleted conversation, unnamed group push | Mi 9T | NOT taken (they need a killed app or a trend run; see below) |
| Admin queue badges, the Alumni duplicate notice | Mi 9T | NOT taken (the phone's account is not an admin: `mayOpenAdmin:false`) |
| Post audio, the reel overlay's remaining rows, the dismissed biometric sheet | Mi 9T | NOT taken |

**WHAT HAPPENED AT THE END, AND WHAT IT OWES.** At 16:04 the grid viewer's Download opened the system save dialog (`PickActivity`, "Download", the name `rdg1.jpg`, bench files only). The app stayed behind it for about a minute; at 16:05:27 the system killed the process: `am_kill ... fr.emse.canari ... one-time permission revoked`. A microphone or camera permission granted "only this time" (the 2026-11-24 permission-prompt reading re-granted one that way) is revoked when the app leaves the foreground, and Android ends the process with it. So a one-time grant makes any trip to a system dialog a process kill, whatever the lane does, which is worth knowing for the save dialog itself (a user who saved a picture from the viewer would lose the app). The lane did not relaunch the app: on `1.8.4-alpha.6` the next start is a cold start that erases the owner's remembered mail password's sealed copy, so the phone was left on the save dialog for the lead to decide (install `alpha.7` first, then start it). The theme stays on Sombre; set it back to Automatique in Settings > Preferences.

**A fixture touched by accident.** Dev's Campus feed now carries the trend fixture ("RD trend P2 (controle)", "RD trend P4 (lien)"). While scrolling to a five-picture post the lane passed over P4's lower card and P2's whole card for about ten seconds; the native seen-record did not grow (`mirrored 1 post(s), 1 held` before and after), but the control of the trend reading should be re-checked ([entry](backlog.d/reading-owed-a-campus-trend-for-a-displayed-post-shows-nothing.md)).

**The shade carries the owner's real notifications** (messengers of a real group, a photo-memory app): the lane only tapped its own test notifications and read nothing else; none of that content is written here.

## The readings of 2026-11-30 (`1.8.4-alpha.6`, the Mi 9T and the iPhone 12): the arrow, the catch-up writes, an open at the end

The Mi 9T ran `1.8.4-alpha.6` (`versionCode` `100800406`, light theme, dev, the lead's own account, a fresh device after the PIN reset: no history, a DM with the harness seat of the fifth test account as the only peer, driven from a rig browser profile on CDP). The iPhone 12 was updated from `100800404` to the TestFlight build `100800406` (`apps list` read it back about 45 s after "Update"); nothing else was read on it. The in-app log was read from its IndexedDB ring over CDP after a Home press. Verdicts only; the screenshots, the recording and the logs stay outside the repository. **Side effect to know:** two cold starts of the bench Mi 9T on `alpha.6` (a force-stop, then a launch) each logged `[MAIL-WATCH] the native watcher is told to forget`, i.e. they erased the sealed copy of the remembered mail password - the known alpha.6 cold-start defect fixed by #4290 (`alpha.7`). Bench sittings on `alpha.6` must not force-stop a phone that holds a remembered mail password.

| Item | Surface | Verdict |
| --- | --- | --- |
| The scroll-to-bottom arrow counts a catch-up into a scrolled-up thread (entry deleted) | Mi 9T | **PASS** | A DM scrolled to its top, Home pressed, 65 messages sent by the peer, the app reopened: the pane stayed where it was, the arrow carried **65**; a tap on it went to the end and the badge left; scrolled up again with nothing new, the arrow drew **no number** (the next departure counts from zero). The 65 arrived as one `[QUEUE] Drain complete: 65 frame(s) in 1607 ms` |
| A catch-up writes its reactions and read marks once per conversation (entry deleted) | Mi 9T | **PASS** | Eight reactions on seven messages and the peer's read mark landed while the app was force-stopped; the cold start logged ONE `[CATCHUP_WRITES] close: 12 reaction(s) and 1 conversation save(s) to write`, ONE `12 reaction(s) on 10 message(s) ... written in one merge (10 row(s) changed)` and `[QUEUE] Drain complete: 13 frame(s) in 280 ms`; no `[CATCHUP_WRITES]` error. After a second force-stop and relaunch every reaction and the peer's read tick (the double check beside the peer's avatar) were still drawn |
| A DM opens at its end in one render (entry deleted; the iPhone 12 half was read on `1.8.2-alpha.1` and `alpha.7`) | Mi 9T | **PASS** | Three opens from the conversation list, the screen recorded (frames sampled at 6 per second): the thread is at its end from its first frame, the image bubble that ends it grows into place without moving the thread, no frame shows it above its end, no down-arrow, no second day pill. The log holds one `entry settled: pinned=true isNearBottom=true newestVisible=true ... fromBottom=0` per open and no `left the bottom with no finger on the pane`. The last screen held an image, not a voice note (the rig browser has no microphone here) |
| An Android pause whose page stays visible pauses the socket (item 1) | Mi 9T | **PASS** | Two Home presses 8 and 4 seconds long: `[LIFECYCLE] App in background - connection paused` at once, one `App in foreground ... resume prepared` on each return, no `POST /api/presence` between, no `pings without server response` |
| The same, item 6: no ungated ratchet | Mi 9T | **PASS** | Across the whole sitting (nine leaves) no `Resume reload SKIPPED` line; each leave wrote `state handed off` then `state taken back` |
| The same, item 3: two Home presses within half a second of a return | Mi 9T | **PARTIAL** | Four leaves inside 0.2 to 1.5 s of a return: `Gateway connection abandoned - paused; the next resume opens it` twice and no reconnect off screen, but the `[RESUME] Stopped after the <step> step` line was NOT produced (the resume steps took 140-180 ms, so the leave landed after them). Items 2, 4 and 5 (a permission dialog from a call or the camera, a first login, a read before a dialog) were not taken |
| CanaReels record lock, the four items (entry kept for the iPhone 12) | Mi 9T | **PASS** | See the entry: hold-lift, slide onto the padlock and lift (recording goes on, stop shown, timer counts), slide on and off (not locked), short tap (photo) |
| `@tous` in a group at "Mentions" and "Aucune" (items 1 and 4; entry kept) | Mi 9T, three test accounts | **PASS** | Picked: rings on the mentions channel, body `@tous ...`; typed by hand and plain: nothing; at "Aucune": nothing. The app was backgrounded by Home, never killed |
| The post search filters' icon fix (entry kept) | Mi 9T | **PASS** | Icons stay on the field's centre line with the association picker open |
| The pause, item 2: a camera permission dialog | Mi 9T | **PASS** | Paused when the dialog opened, resumed after the answer, capture went on |
| A phone with notifications off: row 4, an old build leaves the column NULL | dev database, read-only | **PASS** | `notificationState` is NULL for every `key_package` row of a build before `1.7.3` (the migration) and `on` for the Mi 9T's recent ones. Row 3 (the daily `[PUSH_COVERAGE]` line counting a phone under `[PUSH_PERMISSION_OFF]`) is still owed: the line is written once a day (11:28 UTC), its last read counted 0 and its WARN named no `web-` device |

## The readings of 2026-11-30 (`1.8.4-alpha.4`, build `100800404`): Minesweeper, the mail sign-in, MiConnect

The Mi 9T took the `1.8.4-alpha.4` APK (adb, `versionCode` `100800404`, light theme); the iPhone 12 took the TestFlight build `100800404` (`1.8.4`; read with `apps list`) in English, light theme. The Mi 9T's PIN gate refused the PIN of the harness file on dev (the dev copy had been re-registered since), so the lead took the product's own reset path (`PIN oublie`) and wrote the same PIN back: the account's old encrypted messages on that device are gone, which no reading here needed. A web sign-in on dev was driven from the W3 scratch profile (wiped first) with a recorder polling the tab titles every 30 ms.

| Item | Surface | Verdict |
| --- | --- | --- |
| Minesweeper path: two tabs with counts, zigzag fits 436 px, no horizontal scroll (item 1) | Mi 9T | PASS |
| A tile far ahead (tile 5 with 1 of 5 done) opens its lesson; nothing locked (item 2) | Mi 9T; iPhone 12 (tile 4 over tile 2) | PASS |
| A lesson: the bubble holds the longest text (the mines counter, 8 lines) without overflow; the 5x4 board, marks and legend are above the lamp bar after one scroll; Recommencer, the lamp and Passer are thumb-sized (item 4) | Mi 9T | PASS |
| The same with the longest iPhone bubble (Chording, 3x3): the third row sits under the bar until ONE scroll, then grid, legend and bar all clear | iPhone 12 | PASS (one scroll; see the note) |
| Solved: Le Pic with the flag, "Leçon réussie", family progress 2/5, the grid kept on screen (#4276); the done tile green with a check on return; the progress survives a force-stop and relaunch (item 6) | Mi 9T | PASS (this build offers "Jouer une partie" and a back arrow; "Motif suivant" and "Retour au parcours" are not drawn in the basics family) |
| Solved on the iPhone: "Lesson done!", the grid kept, "Next lesson - The mines counter" and the back arrow | iPhone 12 | PASS |
| The lamp: drawn, a lit glow around it while a hint is shown; the unranked game's lamp lit at its small size and answering ("Ce chiffre suffit pour trouver un coup sur"); the halo drawn on the iPhone | Mi 9T, iPhone 12 | PASS |
| The lamp's pulse until first used, and no pulse under reduced motion | | NOT READ (a still frame cannot tell a pulse; the system setting was not switched) |
| The mode modal: opens by itself on arrival, centred, two cards, levels, "Jouer"; Back (Android) closes it and stays in the game; the cross closes it and stays in the game; "Libre" appears nowhere | Mi 9T (Back); iPhone 12 (cross) | PASS |
| The modal from the Games page's "Jouer" on the stored mode, and the bottom pastille opening it again | Mi 9T | NOT READ (the pastille greys out once a game is running; the first-time open was read) |
| Le Pic crisp at 56, 96 and 160 px; the four moods and the flag pose told apart | Mi 9T, iPhone 12 | PARTIAL (the 96 px lesson size, the flag pose and a worried mood were seen; 56 and 160 were not isolated) |
| Dark theme | | NOT READ |
| Mail sign-in (#4279): two fields only (address, password), the remember box, no third control; address EMPTY because no school address is known for the account | Mi 9T (French), iPhone 12 (English) | PASS |
| Mail sign-in: no MiConnect link before any refusal | Mi 9T | PASS |
| Mail sign-in: a made-up address and password submitted | Mi 9T, dev | FAIL (Android): the native mail socket write is refused. Logcat 07:08:57 reads `[MAIL-SOCKET] 0: a write whose body is not raw bytes - refused`: Tauri 2.12.4 on Android never sends a raw invoke body, so every native write is refused and the app shows the shared "Le serveur mail ne repond pas. Verifie ta connexion." whose real code is `closed`. The Tauri app never uses the relay. Cause found; fix in branch `fix/android-mail-socket-write-base64`, re-read on alpha.5. The invalid-password message and the MiConnect link after a 4005 stay unread until then |
| "Ecrire" opens full screen on the phone, not as a near-full modal | | NOT READ (the composer is behind a signed-in mailbox, and no real mailbox is signed in) |
| MiConnect sign-in (#4280), read on `miconnect.emse.fr`, the ONE identity provider dev and production share, through the `password-login` flow | W3 on dev | FAIL as a reading of the fix, expected: the blueprints and the cache settings reach MiConnect only at a stable. The recorder saw "Conditions d&#39;utilisation de MiConnect - MiConnect" as a tab title for about 0.7 s between the password step and the redirect, with the mojibake (`&#39;` for the apostrophe). That is the BEFORE state the fix names; the reading is re-taken on the stable ([entry](backlog.d/reading-owed-miconnect-no-terms-flash-after-the-stable.md)) |

**The grid under the bar (iPhone).** On a long lesson the first screen hides the last row of a 3x3 grid behind the bottom bar until the page is scrolled once; the solved state reveals it cut at the bar's top edge. The earlier sitting accepted "after one scroll"; nothing in the page tells the reader to scroll. Not opened as a defect (it matches the entry's wording "above the bottom bar" only after a scroll); a reader's call.

**The hint text stays after a solve.** On both phones the bubble shows the last hint ("Indice 3 / 3", "Hint 2 / 2") on the solved screen although the lamp was never touched by the lead during that lesson: it appears to be the solve's own last step. Recorded, not judged.

## The readings of 2026-11-28 (`1.8.3-alpha.2` on the web, `1.8.3-alpha.3` on both phones): replies, the grant, the replay, the voice note, the preferences

Dev's floor was set to `1.8.3-alpha.1` (the history button needs it) and `/api/version` read it back. The web was read on dev at `1.8.3-alpha.2` with test accounts alpha, beta, gamma and delta (a private group, a 360 px viewport for the layout items); the Mi 9T was read on the `app-universal-release.apk` of the `1.8.3-alpha.3` release (version code `100800303`, sideloaded over the existing install, data kept). The iPhone 12 took the TestFlight build `100800303` (`1.8.3-alpha.3`, listed about 25 minutes after the release run's iOS job ended; the Update button needed a tap by label, a tap by id did nothing). Evidence (screenshots) stays outside the repository.

| Item | Surface | Verdict |
| --- | --- | --- |
| A photo sent as a reply: no yellow edge, quote above it, thumbnail in the quote | web (sender, and the receiver after a reload), Mi 9T, light | PASS |
| An emoji, a link and a GIF sent as a reply: no bubble outline (#4210) | web, Mi 9T, light | PASS |
| The quote survives a cold start (kill and relaunch with a NEW reply photo) | phones | NOT READ (the web reload held it; the cold start is a phone reading, owed with the dark pass) |
| The Alumni card | web, Mi 9T | PASS |
| The tutorial path: two tabs, the zigzag fits 360 px (web) and 436 px (Mi) with no horizontal scroll | web, Mi 9T | PASS |
| A lesson (reveal one cell): the bubble does not overflow, the 5x4 grid is whole above the lamp bar after one scroll, the bar clears the tab bar, the lamp "Indice" is drawn | Mi 9T | PASS (the solved state, the pulse, reduced motion, the mode modal and the unranked game's lamp are NOT READ) |
| The replay grid (18x30, 271 moves) fits the width, the controls clear the home bar | web at 360 px, Mi 9T | PASS |
| Send history, steps 1 to 3 (default holds, the button shows for the adder only, the grant arrives with its notice and "En savoir plus") | web, two contexts | PASS |
| Send history, step 4 (a date) and step 5 (a Remove still holds), step 6 (the phone as newcomer) | | NOT READ |
| The Alumni card (English UI) | iPhone 12 | PASS |
| The tutorial path, and lesson 1 (bubble, 5x4 grid whole above the bar, the bar clear of the home bar, the lamp drawn and glowing) | iPhone 12, light | PASS (digging the green cell was not driven: the hold gesture did nothing, so the solved state is NOT READ) |
| The replay grid (271 moves) fits, controls clear the home bar | iPhone 12 | PASS |
| Replies, the voice note, notification preferences, send history, the trend | iPhone 12 | NOT READ (the build landed late in the sitting; a sender seat for the phone was not arranged) |
| A voice note: a reaction while it plays does not restart it (#4214) | web, Mi 9T | PASS |
| The waveform seeks by tap, by drag (right and left) and by arrow keys (about 0:05 reached) | web (tap, arrows), Mi 9T (tap, drag) | PASS |
| Notification preferences (#4207): a conversation at "Aucune" stays silent, a control at "Tous" rings | Mi 9T, push | PASS |
| A campus trend for a displayed post | | NOT READ: it still needs a dev trend fixture (a post over the threshold, followed likers, a reader under the caps, a control post) |

## Readings closed on 2026-11-23 - no hand can take them

Owner, 2026-11-23 ([decisions](decisions/owner-decisions-of-2026-11-23.md)): a reading the bench cannot take is closed with its reason and never queued for the owner.

- The owner adding and removing himself as a Lydia Vendeur in production: it needs his own Lydia account on a real Business, and production payments are touched by nobody but him ([payments](frontend/modules/payments.md)). The removal path itself was measured on Lydia homologation (2026-10-30).
- The owner handing the Lydia Responsable over in production, then taking it back: the same real Business and real account; the homologation run stays in the plan.
- The feed on an iPhone below iOS 26 (the classic tab bar): the bench iPhone 12 runs iOS 26, so the bar never draws on it. The measure taken in desktop Chrome with the classic bar simulated stands ([design-reference](frontend/design-reference.md)).

## Readings closed on 2026-11-24 - the bench has no SIM

Owner, 2026-11-24 ([decisions](decisions/owner-decisions-of-2026-11-24.md), item 3): two Android call readings need a cellular call, and the bench Mi 9T has no SIM. Both are CLOSED, never queued: a Canari call started during a cellular call (the peer sees the microphone cut), and the microphone coming back by itself when the cellular call ends. The hold and its release are covered by `CallFocusHoldTest` and `CallAudioSlotTest` ([calls](frontend/modules/calls.md)).

## The iPhone 12 readings of 2026-11-26, evening (`1.8.2`, build `100800209`): five iPhone entries, and a read withheld until the first touch

iPhone 12 (iOS 27.2.1) on dev, `CFBundleVersion` `100800209` read back with `apps list`, account `gamma`. Peers: the harness web seats of `alpha` and `delta`. Native lines from `pymobiledevice3 syslog live`, page lines from `applog.mjs`; the screenshots and logs stay outside the repository. Reduce Motion read OFF in Settings before the image rows.

| Row | Verdict | Evidence |
| --- | --- | --- |
| Re-announce after a cold start: a killed-app DM, then a cold launch from the icon (entry deleted) | **PASS** | Notification Center held ONE row; after the launch and 70 s it still held one, its time unchanged ("1 minute ago"). The extension logged `[ANNOUNCED] shown first by the extension`, the page `[NOTIF] Not raised for ... - every message of it was announced already (by the extension: 1, by this app: 0)`; no `absent-conversation` in the log |
| the same, a group message in the background and a warm resume | **PASS** | One row before and after the resume; the page logged the same `Not raised` line |
| a tap on the banner from a killed state, and from the background | **PASS** | Both opened the DM; no second banner of the tapped message in either case |
| a foreground group message is titled by the group | **PASS** | The page's banner read `Canari Test Alpha and Canari Test Delta` as its title and `Canari Test Alpha: <text>` as its body |
| a group's rows all go with it | **PASS (by its twin trigger)** | Three rows of one group, one of them the PAGE's banner: opening the group logged `cancelConversationNotification ... removed=3` and the centre held none. That is `read_here`; `conversation_ended` reaches the same removal by thread and was read on `1.8.0-alpha.3`. On `1.7.3-alpha.6` the page's banner carried no thread and stayed |
| An image arrival at a pinned DM, three images, Reduce Motion OFF (entry deleted) | **PASS, 3 of 3** | Three 900x1600 images sent to the open DM: three `[ADD_MSG] ... selected=true` lines and no `left the bottom` line, no `the fall came inside a glide` trace; the pane ended on the last image (no arrow; a still, not a stream) |
| A second reaction: another seat's reaction to the same message keeps its own entry (entry deleted) | **PASS** | App killed, `alpha` reacted heart then `delta` laugh to one of `gamma`'s group messages: the Canari stack counted 2, the top one `delta`'s "reacted (laugh) to your message". The one-reactor half was read on `1.7.3-alpha.5` |
| [The share sheet after a sign-out](backlog.d/p2-the-share-sheet-still-offers-the-previous-account-s-sender-after-a-sign-out.md) | **FAIL, with the erase proven** | Signed out from the dashboard at 21:54:24: the app logged `[ShareTargets] cleared 5 (signed out)` and `[ShareTargets] conversation shortcuts erased, 0 counted (signed out)`, the native side `[ShareSuggestions] clear: 5 suggestion(s) deleted` and `clearMessageNotifications: the donation group and every other donation are deleted`. A FRESH share sheet from Photos, 2 min and 3.5 min later: the app's five suggestions were gone (`alpha` and two groups) but `Canari Test Delta` and `Canari Test Beta` stayed, Canari-badged, with no face. Both deletes answered success, so the leftover is not a skipped erase (hypothesis 1 of the entry is refuted) |
| [The keyboard inset](backlog.d/p2-the-iphone-page-reads-a-doubled-keyboard-inset-and-stops-painting.md), a field focused in a sheet still sliding in | **NOT TAKEN** | Unreachable by the driver (`1.8.1-alpha.3`), unchanged |
| **Found: a conversation opened without a touch is not read** | **FAIL, fixed by `fix/ios-read-before-first-touch`** | In one app process, from its cold launch by a banner tap: the DM landed and showed the messages, yet no `cancelConversationNotification` line came (its four earlier banners stayed) and the sender's seat kept the "sent" receipt; a warm tap and a plain resume on the same DM did nothing either. The first touch in the page (the back button, then the DM opened from the list) logged `removed=4` and the sender's seat turned to "read by". After that touch a warm banner tap on the same DM handed over at once. The receipt effect asked `document.hasFocus()`, which the iPhone's WebView answers false until a touch ([backlog](backlog.d/p2-a-conversation-landed-from-a-banner-tap-is-not-read-until-a-touch-on-the-iphone.md)) |

**Left on the bench:** `gamma` signed in again (password sign-in), on the home feed. Dev writes: DMs and three images from `alpha` to `gamma`, group messages from `alpha` and one from `gamma` in an existing three-member group, two reactions (`alpha`, `delta`), one sign-out and sign-in of `gamma`.

## The smoke reading of 2026-11-26 (`1.8.2-alpha.9`, the 1.8.2 stable candidate): both bench phones

Code identical to `alpha.8` (read in full the same day on both phones); only the store notes and docs differ. Dev served `alpha.9` (`/api/version` build `dev.9b0f7c1`). **Builds read:** the Mi 9T's versionCode `100800209` (the release's `app-universal-release.apk`, `adb install -r`, data kept), the iPhone 12's `CFBundleVersion` `100800209` (TestFlight offered it as an update, read back with `apps list`). Mi 9T as `alpha`, iPhone as `gamma`, both with the harness web seat of `beta` as the peer; evidence stays outside the repository.

| Check | Mi 9T | iPhone 12 |
| --- | --- | --- |
| Version installed | **PASS** (`1.8.2-alpha.9` in the WS handshake, versionCode `100800209`) | **PASS** (`100800209`) |
| Cold start: no migration, no error line, no sweep beyond what is owed | **PASS** (no migration line, no error; `[HISTORY_RECONCILE] no sweep - away 0 d ... every group already audited`; `[RESTORE] 43 conversation row(s) seeded`) | **PASS** (no migration line, no error; `reconciliation pass complete - 0/1 group(s) asked`; `retention sweep dropped 0 seed(s)`) |
| No banner, no locked composer | **PASS** (only the Alumni link banner of the account, not a sync banner) | **PASS** |
| A DM opens with its history intact, a text sent and delivered to the peer seat | **PASS** (earlier attachments, video and file still drawn; the text reached the `beta` seat, unread count and preview) | **PASS** (earlier texts, read mark and voice notes drawn; `[OUTBOX] ... sent`; reached the `beta` seat) |
| A small file picked in-app and sent | **PASS** (system picker, 530 KB text; reached the `beta` seat) | **PASS** (Files picker, 19 KB text; `upload ended`, `sent`; reached the `beta` seat) |
| Background then foreground once: no false "Synchronisation en attente" | **PASS** (a 20 s Home; the process kept; `no sweep` again; no such text in the page) | **PASS** (a 25 s Home; no such text in the tree; the last minutes of the log had not flushed, so the line evidence is the screen) |

**Seen on the way, not new:** the Mi's console printed the pdf.js `Cannot load system font: Helvetica` warning when the DM with a PDF opened; the iPhone logged the known `[LOUDNESS] ... a stream on WebKit is not routed` pair at launch (the feed's video, as in the `alpha.7` sitting). The Mi's own text kept a single check while the `beta` seat already showed it (the seat held another conversation open); the double check was not read and its cause was not chased.

## The readings of 2026-11-26 (`1.8.2-alpha.8`, Mi 9T): the v22 store upgraded, a picked file sent, the person filter, `@tous` in a salon

Mi 9T on dev, account `alpha`, the release APK of each tag sideloaded (no installer). **The v22 store
came from `v1.8.0-alpha.10`, not from the `v1.8.0` stable**: a stable APK is a production build (it
carries no `VITE_DEPLOY_ENVIRONMENT`, [features](../../frontend/src/lib/features.ts)) and would have
signed the bench account in on production. `v1.8.0-alpha.10` is the last build before #4070 (`git
merge-base --is-ancestor` says neither it nor `v1.8.0` holds it), points at dev, and is signed with the
same certificate as `v1.8.2-alpha.8` (`apksigner` digests equal), so `adb install -r` keeps its data.
The app was uninstalled, `v1.8.0-alpha.10` installed and signed in, and history arrived from the
account's web seat and the peers. The store was read through the WebView's devtools
(`plugin:sql|select`), the in-app log from its IndexedDB ring. Verdicts only; ids and logs stay in the
private notes.

| Row | Verdict | What was read |
| --- | --- | --- |
| A v22 store upgraded keeps every row (P1) | **PASS** | Before: `user_version` 22, 2768 rows, 2768 distinct ids, 42 conversations. `install -r` of `alpha.8`, then the first open logged once `Migration v22->v23: keying 2768 message row(s)`, `2768 message row(s) now keyed by (conversation, id)`, `the copy of messages is released: 2768 row(s) set aside, all held (2768 now)`; no `second schema run`, no `REFUSED`, no error line. After: `user_version` 23, 2768 rows, every conversation with the same count, `store_meta` present, no `retained__messages`. The DMs and groups drew their history. A force-stop and a relaunch: no migration line, `[DB] Using SQLite storage` alone |
| The first connection after the upgrade | **PASS** | `[HISTORY_RECONCILE] sweeping every group - the local message store is not the one the last connection saw` once (the record predates the incarnation, as designed); 75 `[HISTORY_*]` lines in that pass for 26 groups; every later connection (reload, cold start, each return from a picker) `no sweep - away 0 d, inside what the server keeps; every group already audited`. No "Synchronisation en attente" notification (none from the app in `dumpsys notification`), no locked composer |
| A log export sent in-app (#4154) | **PASS** | Settings > A propos > "Enregistrer le journal" into "Telechargements": `write_staged_document ... 543076 bytes written, the provider records 543076`. Attached through "Tous les fichiers": `PickedFiles: pick 0 copied: text/plain, 543076 bytes`, `[OUTBOX] ... payload read in 19 ms (543076 file bytes)`, sent; the bubble reads 530,3 Ko |
| An old export listed "0 octet(s)" | **PASS** | `canari-log-1.2.7-alpha.2-...`: `PickedFiles` ERROR `pick 0 copied: text/plain, 269916 bytes, but its provider states 0`, `payload read ... (269916 file bytes)`, sent; the bubble reads 263,6 Ko |
| A gallery photo, a video, a PDF picked in-app | **PASS** | Photo through "Phototheque", Send 30 s after the pick: `pick 0 copied: image/png, 519226 bytes`, `(519226 file bytes)`, sent. Video (a bench test pattern): `copied: video/mp4, 3211865 bytes`, `video prepared: 3.1 Mo -> 2.9 Mo`, `(3079943 file bytes)`, sent, plays. PDF through "Tous les fichiers": `copied: application/pdf, 398 bytes`, sent. No `holds no bytes`, no `transient failure`, no `empty-attachment` for any of the five |
| A cloud item picked in-app | **NOT TAKEN** | The cloud items the phone's picker offers are personal; none was sent |
| The post search's person filter | **PASS** | Person `alpha` alone: every result is a personal post of `alpha` (none of the association posts `alpha` wrote as "Club Photo Fictif"). With the word "poll": the two polls. Person and association together: "Aucun post ne correspond a ces filtres". Removing the person chip lists the association's posts; removing the association chip gives the feed back. The P3 icon misplacement is still there, and in the association field the magnifier now sits over the typed text |
| `@tous` offered in a salon by role (composer half) | **PASS in part** | In a community `alpha` administers, `@to` offered "@tous - Notifie tous les membres"; in a community `alpha` only belongs to (no "Ajouter un canal" there; the role was not read from the server), no row. Nothing was sent: the ring of a salon `@tous` and "Aucune" need a second phone at "Mentions" and are not read |
| The sync notice's sweep path with an MLS-refused frame | **NOT TAKEN** | No frame the MLS layer refuses was produced |

**What this sitting left on dev:** five attachments in the `alpha`-`beta` DM (two log exports, a
screenshot, a test video, a test PDF) and a new device for `alpha` (the uninstall cost the old one).
The phone keeps `alpha.8` with its upgraded store.

## The readings of 2026-11-26 (`1.8.2-alpha.8`, iPhone 12): the first open of the store fix, `@tous` in French, a picked photo and file

iPhone 12 (iOS 27.2.1) on dev, TestFlight build `100800208` (`1.8.2-alpha.8`, the candidate for the `1.8.2` stable), account `gamma`, over `alpha.7` (build `100800207`, a v23 store). TestFlight offered the build at the first poll (17:45 local) and `pymobiledevice3 apps list` read `100800208` / `1.8.2` back 17 s after "Update". Driven over WebDriverAgent (`tools/ios-device`), the in-app log pulled with `applog.mjs` (`syslog live` carries NO page console of this app: only the native lines, so the in-app ring is the source). Nothing was touched on the Mi 9T or any other phone. Verdicts only; the screenshots and the logs stay outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| Update offered and installed | **PASS** | Offered at the first poll; installed build read back |
| The store opens with no rebuild (already v23) | **PASS** | First open 17:46:02: `[DB] Using SQLite storage (Tauri)`, then `Local database initialised` 0.7 s later. No `[SQLite] Migration`, no `keying N message row(s)`, no `ABSENT from a file that is not new`, no `refused`, no `second schema run`, no `[SQLite]` line at all, and no error line in the whole sitting from the store or the history code |
| The incarnation is minted | **PASS in part** | The mint is SILENT by design (`INSERT OR IGNORE` of the value, no log line), so it is not read directly. What the log shows is its effect: on `alpha.7` (before the update) the last connection said `no sweep - away 0 d ... every group already audited`; on the first connection of `alpha.8` the history pass ran |
| The generation-2 audit and its sweep run once | **PASS in part** | First connection of `alpha.8`: a pass over the 20 conversation groups (the 36 key-distribution groups are not conversations), `19/56 group(s) asked in 1604 ms`, one group answered `no member online ... will ask when one returns`. **The decision line that names the cause (`sweeping every group - <reason>`, which the code writes right before the pass) is NOT in the pulled ring**: the ring is written in batches and a seam sits at 17:46:07.639-.734, exactly where it belongs, so the cause (generation 2 or the incarnation) is inferred from the before/after, not read. Say so when closing the entry |
| A second connection does not sweep again | **PASS** | Three more connections (home 25 s then launch, home 45 s then launch, and one the app made by itself): each logs `no sweep - away 0 d, inside what the server keeps; auditing 1 group(s) that never have been`, then `0/1 group(s) asked`. That one group is the one whose holders were offline in the first pass, kept owed as the wiki says ([local-store-rebuild](frontend/local-store-rebuild.md)); the other 19 were not asked again |
| No "synchronisation" banner, no locked composer | **PASS** | Screens at the first open, the feed, the chat list and an open DM and group: no banner, the composer takes text, "Send" and the voice button answer, a message and a photo and a file were sent afterwards |
| History unchanged | **PASS** | The DM with a peer: the accessibility tree before the update and after the first open is IDENTICAL line for line (eight keyed rows, the T2 probes, the two voice notes). The chat list kept the same ten rows in the same order with the same previews. The group read before had one more line after, `<peer> added a device` (a system line from a peer's own device, not a loss) |
| `@tous` in French, the PICKED mention | **PASS** (composer and bubble); the banner is not read | Canari's own language switch (Settings, Preferences, Language) set to Francais, the phone's OS language untouched. In a group, "@" lists "@Canari Test Alpha", "@Canari Test Beta" and **`@tous - Notifie tous les membres`**; picked, the composer draws the chip **`@tous`**; sent, the bubble reads `@tous <text>` (the tree names it `@tous T8frb`). On `alpha.7` in English the chip and banner read `@everyone`, as the entry expects in English. **Not read:** the notification BANNER of a received picked mention in French (it needs a second device sending; the sender and the banner text are the NSE's and the server's), and the received chip's look (the own bubble draws it plainly on yellow). **A slip, recorded:** the first send replaced the field with `type`, which dropped the chip, so a plain `T8fr rdv 18h` went to the group; it is the plain control, not a defect |
| iOS: a picked photo and a picked file are sent | **PASS** | The composer's "+": "Photothèque" opened the native Photos picker (seen over WebDriverAgent), one image picked and "Add": the composer staged it ("1 fichier en attente" with its preview), Send: the image bubble drew with "Message envoye". "Tous les fichiers" opened the Files browser (On My iPhone), a 22-23 KB text export picked and "Open": staged with its name, Send: the file bubble drew `<name>.txt 22 Ko`, "Message envoye". The size on the bubble is the file's real size: the zero-byte read of the Android defect (#4154) does not touch iOS's native picker |

**One line of noise worth a name, not yet an entry.** After the language switch's reload, `[TAURI] Couldn't find callback id ...` was logged at warn seven times over ninety seconds (17:53:51 to 17:55:22), one id five times at 15 s intervals from 17:53:51 to 17:54:51: a Rust async operation that outlives the reload keeps answering a page that is gone. It stopped on its own. The switch to French was the only reload of the sitting that the pulled ring covers (the switch back to English came after the last pull, so it is not read). Filed in [the mention entry](backlog.d/reading-mention-everyone-on-both-phones.md) for the lead to decide (a reload is an explicit user action, but the line is the visible end of something upstream).

**Left on the bench:** `gamma` on `1.8.2-alpha.8`, Canari's language back on English (the state it was found in), signed in and unlocked, in the settings. Dev writes are in the harness's written-ids file.

## The readings of 2026-11-26 (`1.8.2-alpha.7`, iPhone 12): `@tous`, the read tone, the seat hold, a group from respondents, a DM's open

iPhone 12 (iOS 27.2.1) on dev, TestFlight build `100800207` (`1.8.2-alpha.7`; `apps list` read it back; the phone had just finished an OS update, so the developer image was mounted again and Setup Assistant left with no passcode set), account `gamma`. Peers: the harness web seats `alpha` and `beta`, each in a tab of its own so that the other sitting's tab was never driven. `alpha.8` was cut while this sitting ran; it was not read. Verdicts only; the accounts and the logs stay in the private notes.

| Row | Verdict | What was read |
| --- | --- | --- |
| `@tous` picked rings, typed by hand does not (group, the phone at "Mentions", backgrounded) | **PASS** | `beta` PICKED the `@tous` row and sent: Notification Center read `Mentioned you - <group>, @everyone rdv 18h T1pick, TIME SENSITIVE`; the in-app bubble drew it as a coloured chip. `merci @tous` TYPED by hand and a plain control message both left an identical passive row with no "Mentioned you" and no time-sensitive mark (the passive alert of the server, as the wiki says for an undecidable or non-mentioning frame). **Seen on the way:** the banner and the chip read `@everyone`, where the entry says `@tous`; the label of the chip is the one to decide. The salon, "Aucune" and the Mi 9T halves are not read here |
| Read tone: none outside the open conversation (#4142) | **PASS** | Read through the WebKit syslog: the tone is a Web Audio oscillator. In the open conversation the read mark (`[READ] <peer> has read up to ...` at 16:37:01.516) was followed at once by an oscillator start at 16:37:01.517. With the phone on the feed the next read mark (`[READ] ... 16:39:23.805`) started nothing, and a third read taken while on the feed (`Message read by Canari Test Beta` on the bubble afterwards) none either. The send tone (one oscillator at the instant of each send) is the other sound a probe must not mistake for it |
| Voice note loudness law (`-16 LUFS`, `+12 dB`) | **BLOCKED** | Two notes were recorded through the lock gesture (a silent room, then the workstation's fake-microphone file played beside the phone) and played back: the audio session went `ambient -> playback` for each and back, and no `[LOUDNESS]` warning or fallback line appeared for a voice note (the only one in the log was a feed video's, the known WebKit no-route notice). The loudness lines are debug level and absent from the in-app log, and nothing here can hear the loudspeaker: "audible without a hand on the volume, the whisper is not noise" stays a human's |
| MiGallery album card, wide cover (#4151) | **BLOCKED** | No album id of the MiGallery host is held by the rig (the album routes answer 401 without a key): a post linking an unlisted album needs one from the owner |
| A post linking another association's event (#4152) | **PASS in part** | In the new-post composer as `BDE Fictif`, an event of the association was picked, then the author switched to `Club d'Echecs Fictif`: the selection was cleared to "No event", and that association's picker listed only its own two events, none of BDE's. The refusal SENTENCE itself is not reachable from the page (the stale selection never reaches the server) and stays with `publishFailure.test.ts` |
| Event seat hold (migration 186), the whole entry | **PASS** | A published named form capped at 2, then 4 seats. `gamma` pressed "Reserve my spot": the countdown ran from 9:58. `beta` took a second hold; `alpha`, opening the form with both holds live, read "Complet - Ce formulaire n'accepte plus de nouvelles réponses". The first hold lapsed on a page left open: "Your reservation has expired: the spot may have been taken", with "Reserve again"; pressed, a fresh countdown from 9:57; the answer sent, the responses read "3 / 4 seats taken" (`alpha`, `beta`, `gamma`): the hold became the answer and the seat stayed taken. (The "0 / 1" under the title is the count of QUESTIONS answered, not seats) |
| "Creer un groupe" from a form's respondents | **PASS in part** | On the named, internal form above, the responses screen carried "Create a group"; it opened the new-discussion panel with the two other respondents already chosen, the group was named and created, the system line read "`gamma` added `alpha`, `beta` to the group", and both web seats listed it. An anonymous form's responses screen has no such button (no response is listed there yet: groups of five). **Not read:** a public form |
| A DM opens at its end in one render | **PARTIAL** | Three opens of a DM whose last screen holds two voice notes: three `[CHAT_VIEW] ... entry settled: pinned=true isNearBottom=true newestVisible=true`, no `left the bottom with no finger on the pane`, one day pill ("Today"), no down-arrow in the tree. "No frame shows the thread above its end" needs the screen stream and was not taken |

**What this sitting left on dev:** the form `T3 seats alpha7` (answered by `alpha`, `beta`, `gamma`), the anonymous form `T3 anon alpha7` (answered once), the group `T3 from respondents`, a few messages in the shared group and the `gamma` DM with `beta`, and two voice notes in that DM. The `gamma` notification level of the shared group was put back to "All".

## The readings of 2026-11-25 (`1.8.1-alpha.3` and `1.8.1-alpha.4`): the reel publish, the session, the dates, the feed tabs

Mi 9T and iPhone 12 on dev, the `1.8.1` alphas the stable shipped. Verdicts only; the accounts and the logs stay in the private notes.

| Row | Verdict | What was read |
| --- | --- | --- |
| A CanaReel publish survives the screen sleeping and the app being left, rows (1) to (3) (entry deleted) | **PASS** | (1) The screen stayed on while the banner said "Envoi" and went to sleep once nothing was sent, on both phones (`screen held on` / `released`). (2) A leave within 1 s of "Publier" published ONCE on both phones; on the iPhone the encoder is torn down as the app resigns active, and the post is kept (`the encoder stopped while the app was out of view: interrupted, not failed`) and prepared again on return, 4 of 4 with a 24.6 s clip; on the Mi the encoder survives the leave, so that path is the iPhone's. (3) Mi 9T, `1.8.1-alpha.4`, the feed-and-chats path ("Envoyer a..." with "Publier" and a conversation ticked, Home 1.5 s after "Publier", back after about 70 s): the upload stalled while hidden (`UploadStalledError`, kept), ONE upload session resumed on return, `[OUTBOX] take ... waits for its publish step's upload`, then `adopts the published file` (a literal log line), ONE `[PUBLISH-QUEUE] ... published (1 media)`, ONE feed card and ONE bubble that plays. The send-only path ("Envoyer a..." with no "Publier") also survives a leave ([reels](frontend/modules/reels.md#publishing-r3-on-c2-and-c3), [posts](frontend/modules/posts.md#the-background-publish-queue)) |
| The session survives cold starts (#4087) | **PASS** | Both phones, `alpha.3` and `alpha.4`, three cold starts each (force-stop or terminate): each one `refresh -> ... (no token in memory)`, then `refresh OK`, the feed reached, no sign-in screen, no 401 or 403 line |
| Minesweeper record dates as DD/MM/YY (#4090) | **PASS** | Both phones, `alpha.4`: the leaderboard's date reads `DD/MM/YY`, fully visible, the time and the row's icons unharmed. The Stats tab was not read (no ranked win on the account) |
| The feed tabs at `font_scale` 2.0 (#4089) | **PASS** | Mi 9T, `alpha.3`: the three tabs sit wholly inside the pill and the screen, the labels wrap or hyphenate inside their own tab, none clipped. `font_scale` restored |
| A field focused in an `.app-layout` sheet while it slides in (the iPhone keyboard-inset entry) | **NOT REACHED** | iPhone 12, `alpha.3`: six attempts with the driver; a driver tap costs about 780 ms, the sheet has settled by then, and a compound touch sequence landed behind the sheet. The entry stays open ([backlog](backlog.d/p2-the-iphone-page-reads-a-doubled-keyboard-inset-and-stops-painting.md)) |

## The readings triage of 2026-11-14 - what is kept, what each needs, and the sittings

**The rule (owner, 2026-11-14):** the readings owed reach ZERO before a release; each is READ with evidence or
DELETED with a measured reason; a reading of code not shipped in a STABLE is deleted outright. The latest stable is
`v1.6.12` (it ships the `alpha.2` commit; everything merged after `#3500`, from the group calls `#3489`-`#3502`
onward, is NOT in it). The triage kept 55 of the 77 entries (21 files removed, 1 turned into a defect entry), each
below naming a reading this bench can do. Every entry carries its own "Triage 2026-11-14" paragraph in
[plan](plan.md#readings-owed). **Deleted, with the reason in the entry's changelog line:** the GIF relay (every half
read), the iOS launch logo (no outcome changes anything), the desktop screen broadcast and the three group-call
entries (unshipped, `#3508` and `#3489`-`#3502`; the group-call readings are carried in
[the group-call decision](decisions/group-calls-p2p-mesh-up-to-4-audio-3-video-decided-2026-10-31.md)), the
institution event reach (all nine read, row 3's staff half pinned by an integration spec). **Merged:** the salon
banner readings, the shade and quick-reply readings, the killed-phone background joins, the two iPhone ring
readings, the two Android call-service readings, the two sealed-at-rest readings, the two CanaReels camera
readings, the two chip-and-switch readings, the mention and speaker readings. **Deleted halves:** whatever needs an
ear, a hand turning a phone, a shaped link, an iOS 16 device, a screen picker, an older iOS build, or a state only
production holds.

**Needs a state the bench has: dev sends push to a KILLED phone since 2026-10-21** (the old "WAITS: no Firebase
sender" lines were wrong), the iPhone's banners are read and tapped with `ios.mjs nc`, `hold`, `tap`, and a web seat
plays any peer.

| Sitting | What it holds | Minutes |
| --- | --- | --- |
| Web and rig, no phone | pseudos 30, script policy (web) 10, waiting-seat ring 20, LEAF-REFRESH rows 10, NOTIF-17b 5, staging the institution reel and post 20, live titles on a web seat 10 | 105 |
| Bench build | F1 on the iPhone (`ios.yml` with `local_url`) 40, seeds mirrored before the label (old APK, Mi 9T) 30, sealed caches upgrade (v1.4.0 APK, Mi 9T) 30 | 100 |
| Both phones together | noise suppression routes 30, the call that survives the app leaving the screen and the audio focus 50, the deploy drill 40, campus trends 30, new-device notices 30 | 180 |
| Mi 9T alone | see the list below | 735 |
| iPhone 12 alone | see the list below | 520 |

**Mi 9T alone (735 min), one push sitting then one UI sitting.** Push sitting (dev push, web seat as the peer):
resume reload (2) 15, shut phone catches up 15, post push with a dead session 15, NOTIF-10 15, killed-phone
background joins 30, history ask 20, mention and speaker 20, republish push 25, co-organiser push 25, comment and
reply opens at the comment 15, first message from nobody 25, notification face 5, ciphertext once 10, Rust push
sentences 10, row carries the group name 15, blind salon banner and Marquer comme lu 25, the shade (6b/6c/6d, K,
D2, D3) 40, F1 killed 10, openings WP-4 20, bell WP-3 15, checkpoint
durations 15. UI sitting: follow suggestions 25, routes sweep 10, CanaReels 30, in-session join 15, 13 MB 15, reply swipe 15, menus 10,
live chat of named readers 40, live titles 25, birthdays 15, institution and Entre etudiants 25, Voir plus 10,
camera volume keys 20, rotation (lock ON) 20, overlays 15, read receipts 10, microphone channel 10, script policy
10, sharing 30.

**iPhone 12 alone (520 min), the same two sittings.** Push sitting (`ios.mjs nc`/`hold`): mention unknown author 15,
republish push 15, co-organiser push 10, comment and mention replies 10, ciphertext once 10, Rust push sentences 10,
group name 15, the shade 20, killed-phone join foreground half 10, follow 25, openings 20, bell 15, native ring and
foreground ring 25, caches (b)(c)(d) and hardware key 20, checkpoint 15. UI sitting: routes by eye 25, emoji rows 10,
CanaReels 35, in-session join 15, 13 MB 20, reply swipe 15, menus 10, live titles 25, birthdays 15, institution and
Entre etudiants 25, Voir plus 10, camera volume buttons 15, rotation (lock ON) 20, overlays 15, microphone channel
10, tab swipe class A 10, sharing banner tap 10.

The total is about 1640 minutes, 27 hours.

## Where the pass stands

**2026-11-15, the web and rig sitting (dev answering `1.6.12-alpha.2`, build `dd9053e4e`; one gamma seat on the harness Chrome slot W4 in its own tab, one alpha seat in its own tab of slot W3; no phone; every group was created by the sitting and deleted at its end, the one block between the two accounts was lifted within 20 minutes).**

| Row | Verdict | What was seen |
| --- | --- | --- |
| W1. A waiting seat is not rung | **PASS** | Gamma made a one-member group and minted its link; alpha followed it and read "Demande envoyee" (`user-members`: alpha `awaitingAdmission: true`, with an `askId`). Gamma then rang the group (`POST /api/calls/initiate` then `/ring`, then `/ring-end`): the server wrote `[ring] call=... has no other member to ring` and `ring-end ... notified=1/1`, against `rang=1/1` and `notified=2/2` for a call of two admitted members in the same minute. The ask card ("X wants to join the conversation", Accept / Decline) was on gamma's seat. Alpha was then accepted: `[COMMIT] ... admits 11 device(s) at epoch 2`. The control "the same group rings alpha once admitted" was NOT taken (it would have rung the Mi 9T's account) |
| W2. "Modifier les pseudos" | **2 PASS (approval path), 4 PASS (group half), 7 PARTIAL, 1, 3, 4 (community), 5, 6, 8 LEFT** | (2) Gamma set a nickname on itself, then alpha was added by the approval of its link ask (the same `inviteMembersToGroup` as "Ajouter"; alpha's other devices held no leaf in this group): at once alpha's panel read "Canari Test Gamma - Defini avant votre arrivee" and `canari_nicknames:v1:<alpha>:<group>` held the entry (`verified: false`); the inviter logged `[JOIN_PUSH] ... join push -> <device>`, `Empty bundle sent` and `Full history sent: 1 of 3 message(s)`; 8 of its 11 devices answered `NOT DELIVERED` (offline or an older session, the known limit). (4) Gamma set a nickname for alpha, alpha saw it ("Defini par ..."), then alpha blocked gamma: alpha's row for itself read "Un pseudo que vous ne voyez pas est defini pour vous. Reinitialisez-le pour l'effacer pour tous." (7) alpha's reset of it cleared it on gamma's seat (row back to "Set a nickname"). **Not read:** a third device offline (1, 3: no third seat that is free), a community set answering `USER_BLOCKED` and its report in `/admin/moderation` (4, 6: no community with gamma as moderator and alpha a member was staged), an older build (5), the sign-out then another account (8: it would sign out a shared seat), and 7's "blocked setter's nickname" for a THIRD member (the setter's own nickname set before arrival still displayed for alpha after the block, because its setter is unverified there) |
| W3. Script policy, the gestures | **PASS (web)** | A `securitypolicyviolation` listener and the CDP console on gamma's seat, driven by real mouse input: a CanaReel played in the conversation viewer (`readyState 4`, 540 px wide), an image sent and opened in the viewer, a PDF sent and opened in the PDF viewer (page drawn, "1 page"), the GIF picker (relay media loaded), the association "Directory" (trombinoscope) export (a `blob:` download began). 0 violations and no policy line in the console but the edge's injected-script refusal that each document load writes (documented). The four `404` resource loads the export page wrote were not traced to a URL |
| W4. LEAF-REFRESH-1..4 | **LEFT** | The four rows are `pending - no runner` ([the table](cross-client-testing-archive-1-4-0.md)); the nearest runners (CC-4, KILL-1..2, DEV-2..3, NET-2) drive W1 and W2, which are ports 9224 and 9223, and 9223 was another sitting's. Nothing was run |

**Found on the way, filed:** a newcomer's thread read "Compte supprime a ajoute Compte supprime au groupe" for its own Add ([entry](protocols/history-reconciliation.md#the-acting-device-writes-its-own-notice)).

**2026-11-09, the bench readings of `v1.6.9-alpha.1` (dev answering `1.6.9-alpha.1`, build `100600901`): Mi 9T `canari-test-alpha` (the release `app-universal-release.apk` sideloaded with `adb install -r`: Play had not been asked, the install carries no installer), iPhone 12 `canari-test-gamma` (TestFlight offered `1.6.9 (100600901)`, taken from the TestFlight app), the harness Chrome slots as beta, gamma and delta (W5 started for delta).** Screenshots are kept out of the repo.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1a. iOS share suggestions donation (#3167) | **PASS** | After the unlock, `pymobiledevice3 syslog live` carried `[ShareSuggestions] publish: 5 of 5 donated`, no refusal code (1901) anywhere in the capture. The share sheet itself was not opened to look at the suggestions |
| 1b. Tab title of an association page after in-app navigation (#3167) | **PASS** | iPhone, feed then the association link: the page's accessibility title read `Club d'Echecs Fictif - Canari`; the same route on the `alpha.3` build read the slug `echecs-fictif - Canari`. A second hidden label of the screen read `Association - Canari` (a route-announcer text, probably; not investigated) |
| 2. Chat long-press (#3168) | **PASS** | iPhone and Mi 9T, arriving in a conversation then a 900 ms press on a bubble: no selected word, no handles; the reaction bar plus ONE row of icons (seven on the iPhone for an own message: reply, forward, copy, share, pin, edit, delete; five on the Mi 9T for another's message) |
| 3. Emoji picker paints at once (#3170) | **PASS** | iPhone, app terminated and relaunched, FIRST picker open of the session (reaction "+"): the screenshot taken straight after the tap, while the sheet was still sliding in, already held the tab bar with its nine icons and the first screen of cells at full size, none blank, none growing. A warm open the same |
| 4. "Mes formulaires" actions on one row (#3169) | **PASS** | iPhone (a draft with 5 actions and two forms with 7) and Mi 9T (7): every action of a card on one line, each 44 px tall (rects `y=427` for all five of the draft, `y=581` for all seven of a form); the card description shows plain text, no markdown markers |
| 5. Two-tab follower header, selection across promotion (#3173) | **PASS, live End NOT TAKEN** | One browser profile, tab A (communities) and tab B (chat, new, PIN unlocked): tab B read `Connecte` (the pill, not `Hors-ligne`), a conversation opened in B stayed open and `Connecte` held after tab A was closed. That B was the follower at the time was inferred from the order, not proved (`navigator.locks` lists the `canari-tab-leader` lock without its holder). A live was not started (no camera) |
| 6. Drag and drop into the post composer, Chrome (#3171) | **PASS** | Real `Input.dispatchDragEvent` with a file path (enter, over, drop) at three places of the open sheet: on the media strip area and the text area (a PNG each: `1/10`, `2/10`) and on the toolbar row (a text file: `3/10`, drawn as a file tile); the sheet was closed unpublished. An image dragged from another web page (URL, no file) was NOT tried |
| 7. Engagement WP-2, Suivre (#3176) | **PASS** | Mi 9T: the chip on an association post header followed at ONCE and disappeared (and from every other header of that association); the chip on a personal post header (icon-only on the phone) became `Demande envoyee - retirer la demande de suivi ...` on all six headers of that person at once; the person accepted from the web bell (`Demandes d'abonnement en attente: 1`, `Accepter`) and `follow-status` answered `accepted`. Web: the chip on six association cards (beta) and on three directory rows (never on itself). No chip on an association post of a club the account is a member of |
| 8. Community role names (#3175) | **PASS** | Delta (administrator) of the bench community: the `Roles` tab holds a `Noms des roles` editor; renaming the member role made the member badges of the open member list of another account read the new name at once without a reload; a blank save restored the default (checked after a reload). A non-admin (gamma): no `Roles` tab and no editor |
| 9. Nicknames, the 8 readings | **1 PASS, 2 FAIL, 3 PASS, 4-8 NOT TAKEN** | See [the entry](plan.md#readings-owed); **FAIL 2**: a member added after a nickname never showed it - fixed by #3185 (first stable `v1.6.9`), re-read as item 2 of that row |
| 10. Birthdays | **5 PARTIAL, 6 PASS, 1-4 and 7 NOT TAKEN (need the day)** | See [birthdays](birthdays.md); what is left is an entry of [the readings owed](plan.md#readings-owed). The date was set on the iPhone account for TOMORROW and the Mi 9T account follows it, so the morning notice and the ring can be read on 2026-11-10 |
| 11. Community open on the Mi 9T (#3174) | **MEASURED** | See [community-open-budget](frontend/community-open-budget.md#per-bubble-and-per-day-work-cut-2026-11-08): cold and warm, five runs each, 1x |

**What this pass left on dev, for the next reading to know:** the account of the iPhone has tomorrow's birthday saved (visibility followers) and the Mi 9T account follows it; the Mi 9T account follows "Liste Fictive 2026" and the web account `beta` is a fourth member of the bench group "nse banc groupe" (it has no remove path run). Nicknames, the role name, the post and every attachment of the drag-and-drop were removed.

**2026-11-04, the bench readings of `v1.6.4-alpha.2` (dev answering `1.6.4-alpha.2`): Mi 9T `canari-test-alpha` (the release APK sideloaded, versionCode `100600402`), iPhone 12 `canari-test-gamma`, the harness Chrome as gamma and delta.** TestFlight offered only `1.6.4 (100600401)` (`alpha.1`) on the iPhone; `alpha.2` changed only the deploy scripts (#3003), so the iPhone read the same client code.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| SC. Cancelling the iOS sign-in sheet (#2995) | **PASS** | The system sheet cancelled three times in a row: each time the button read "Se connecter" again at once and the next tap reopened the sheet; never the stuck "Redirection..." |
| T. The native tab bar under the tour (#2997) | **PASS** | Tour replayed from Settings: taps on the four tab icons and the bar's band at steps 1, 3 and the last left the tour on its step and the route on the feed; after "Terminer" the chat tab worked; after a terminate and relaunch mid-tour the bar worked at once |
| Guided help, batch 2 (#2996) | **PASS** | Both phones: the feed-tabs hint (1/3 to 3/3), then CanaReels alone at the next visit, then the chats hint; one help per visit. Mi 9T: "Revoir les aides" lists the four hints and replays one; a hint left at 2/3 by navigating away came back at 1/3 |
| Named readers' comment switch (#2998), the procedure of its backlog entry (entry deleted 2026-11-15) | **PASS** | Through the app's routes on dev, a throwaway association, post, comment, reaction and named poll: switch OFF - post 200 with `canSeeComments:false` and no comments, reactions as delta's own plus `otherReactionCounts`, the poll as tallies, `GET`/`POST /comments` 404, `POST /reactions` 201; switch ON - the comment and the names back, `GET /comments` 200, `POST` 201; the journal shows the grant and the switch. Every fixture removed |
| The moderation tombstone (#2999) | **PASS** | delta (a non-admin BDE moderator) deleted a student's comment under the BDE's post that carried an institution's reply: 200 with one tombstone; the list shows "Commentaire retiré par la modération" with the institution's reply kept under it and the badge counting 1; a reply and a heart to the tombstone answer 409 `COMMENT_REMOVED_BY_MODERATION`; delta's delete of the institution's reply answers 403 `MODERATION_RESERVED_TO_PLATFORM_ADMIN` on both delete routes. Every fixture removed |

**The dev bench accounts (owner, 2026-11-04).** Their rights live in DEV's own database, never in the
identity provider, which production shares and which is not touched:

- **`canari-test-gamma` is the bench's dev global admin** (`users.admin`); after a dev reset it is
  restored by the one statement of [dev-environment](infrastructure/dev-environment.md#3-the-data-a-fictional-seed-and-nothing-from-production-owner-2026-10-16).
- **`canari-test-delta` is the bench's non-admin BDE moderator on dev**: a permanent membership of
  the fixture "BDE Fictif" with the `MODERATE` permission, added through
  `POST /api/associations/:id/members` as gamma. It must NOT become an admin: a platform admin
  moderates everything, so only a non-admin moderator shows a tombstone. A dev reset removes it; it is
  re-added the same way, and that call is the owner's to approve (an agent's permission layer refuses
  a permission grant). **Since 2026-11-04 it is also a NON-STUDENT (empty cursus)**: see [the 1.6.4 fixtures](#dev-bench-fixtures-for-the-164-readings-2026-11-04).
- `canari-test-alpha` and `-beta` are ordinary students, **until the fixtures below turn them into
  an officer and a non-student**: read [the 1.6.4 fixtures](#dev-bench-fixtures-for-the-164-readings-2026-11-04).
- **Driving dev without typing a password:** from a signed-in dev page, `POST /api/auth/refresh`
  (cookie) returns an access token for `fetch` with `Authorization: Bearer`. Fixtures are created
  through the app's routes (`POST /api/associations/admin`, `POST /api/posts` with `associationId`,
  `.../comments` with `parentId` and `associationId` for a reply in an entity's name) and removed with
  `DELETE /api/posts/:id` and `DELETE /api/associations/:id`. A comment's id is NOT in its create
  answer: read it from `GET /api/posts/:id/comments` before replying with `parentId`.

### Dev bench fixtures for the 1.6.4 readings (2026-11-04)

Prepared on dev for the readings `1.6.4-alpha.3` could not take. Everything went through the app's
own routes as a signed-in bench account (the refresh-cookie token above); **the only SQL writes are
the ones listed under "SQL writes"**. Every association is a seeded fictional one. A dev reset
removes ALL of it (the reels' rows, the memberships, the grants, the product, the cursus change):
recreate it with the recipes below, in this order.

| Reading | What exists on dev | Who reads it |
| --- | --- | --- |
| **(a) 10 video reels** (slow-network CanaReels, #3015) | 10 `kind=reel` posts, 5 by `canari-test-alpha` and 5 by `canari-test-gamma`, captions "Banc reel 1".."Banc reel 10": 540x960, 8 s, H.264 baseline plus AAC, about 2.9 MB each (3 segments of the `segmented-v1` container), declared `durationMs` 8000. The round trip was checked (download, decrypt, `ftyp` header, size equal to the declared size) | any signed-in student account of ICM Saint-Etienne |
| **(b) a shop with a product** (`hint-asso-shop`, guided help batch 3) | "Club Photo Fictif" (`photo-fictif`): one ACTIVE product "Sticker Canari (banc)", 2.00 EUR, type `other`. Payments cannot be taken on it (see "SQL writes"), so it is for the hint's anchor only, never a checkout | any signed-in account opening `/associations/photo-fictif` |
| **(c) an association officer who is not an admin** (students-only switch, edit form, #3010) | `canari-test-alpha` is a member of "Club Photo Fictif" AND "Club d'Echecs Fictif" with role "Bureau (banc)" and permissions `4355` = `POST_AS_ASSO` + `PROPOSE_EVENT` + `MANAGE_PRODUCTS` + `EDIT_PROFILE` (not `MANAGE_MEMBERS`, not an admin). Posts published as the association: Photo "Annonce du Club Photo (banc): sortie photo samedi" and "Club Photo (banc): exposition de fin de semestre"; Echecs "Echecs (banc): tournoi du jeudi, ouvert a tous". All three have the switch OFF. Alpha edits them (`PATCH /api/posts/:id` answered 200 and was put back) | Mi 9T (alpha) |
| **(d1) a non-student recipient of a repost proposal** (bell row, #3019) | `canari-test-delta` AND `canari-test-beta`, both with an EMPTY cursus (campus Saint-Etienne, no space), each a member with `POST_AS_ASSO` of a receiving association (delta: "Club Robotique Fictif", beta: "Fanfare Fictive") that holds a PENDING repost proposal from "Club Photo Fictif", one proposal per Photo post above (switch OFF at proposal time; turn it ON as alpha to read the blanked text). **BLOCKED by a defect: their bell answers 500 until the fix of #3019 (its own pull request) is deployed** | delta on the harness Chrome slot W5, beta on W4 (both signed in) |
| **(d2) a named reader with a grant-only door** (live chat, #3014) | `canari-test-beta`: a read grant on "saint-etienne, whole campus", "voit les commentaires" OFF (the default), NO membership of the association watched, no cursus. Read through the API on an Echecs post: 200, `canSeeComments: false`; a "students only" post 404 | beta (W4) |

**Added 2026-11-05 (booking hints, batch 4):** the booking space "Banc 165 (2 colonnes)", owned by "BDE Fictif", with 2 resources, created through the app's routes as gamma.

**Why beta, not delta, is the named reader.** delta is also the BDE moderator: a `MODERATE` holder
opens an Echecs post by id (200, comments visible, even a "students only" one), so a live read
through delta would be a moderation read, not a grant-only one (the unasserted case of
[profiles-and-access](profiles-and-access.md#nominative-read-grants-as-built-wp-c-2026-10-08)).
beta holds nothing else.

**Broadcasting an association's live on dev** (lives are on: `GET /api/version` says
`lives.mode: on`). Proven by API as alpha: `POST /api/lives` with `{ key: <64 hex>, associationId:
<Photo or Echecs> }` answered 201 and `POST /api/lives/:id/end` 200 (the first-live rules were
already accepted). The `/api/lives` routes answer 404 to a request WITHOUT the header
`X-Canari-Client-Version` (at least the lives floor), which looks exactly like "lives off". A live
needs real video, so it cannot be left standing as a fixture; to take the reading, either:

1. **Mi 9T as alpha** (the app, the real path): feed composer, "Go live", pick the identity
   "Club d'Echecs Fictif", then watch from beta's Chrome (W4); or
2. **a scripted broadcaster** through `tools/live-bench/bench.js` evaluated in alpha's page
   (`inject.mjs`, its README): its `POST /api/lives` body has no `associationId`, so a copy of
   `bench.js` with `associationId` added to that one body is needed; it needs a camera, so Chrome
   must be launched with the fake-device flags (`--use-fake-device-for-media-stream
   --use-fake-ui-for-media-stream`), which the launcher does not set.

Then write a line in the live's chat from a native viewer (a student account) and read beta's view
against the entry's procedure (entry deleted 2026-11-15).

**Recipes** (token = `POST /api/auth/refresh` from the account's signed-in dev page, field
`access_token`; every call carries `Authorization: Bearer` and, for `/api/lives`,
`X-Canari-Client-Version`):

- **(a)** `ffmpeg -f lavfi -i testsrc2=size=540x960:rate=24:duration=8,hue=h=N*36 -f lavfi -i
  sine=frequency=...:duration=8 -c:v libx264 -profile:v baseline -pix_fmt yuv420p -b:v 3M -c:a aac
  -movflags frag_keyframe+empty_moov+default_base_moof -shortest reelN.mp4`; then, per file: encrypt
  with `encryptSegmentedMedia` (`frontend/src/lib/mediaSegmented.ts`, WebCrypto only, runs under
  `bun` once its `$lib/` imports are made relative), `POST /api/media/upload` (multipart `file` plus
  `retentionClass=reel-pending`, under the 10 MiB request budget), then `POST /api/posts` with
  `{ kind: 'reel', durationMs: 8000, markdown, media: [{ type: 'video', mediaId, key, iv, mimeType:
  'video/mp4', size, fileName, width: 540, height: 960, encoding: 'segmented-v1' }] }`. Same path as
  `publishReel.ts`, minus the re-encode (the file is already one fragmented MP4).
- **(b)** as gamma: `POST /api/associations/:id/products` `{ name, amountCents: 200, type: 'other' }`
  (created INACTIVE: the platform withholds it while the association's payment onboarding is not
  done, and `PATCH ... { isActive: true }` answers 400), then SQL write 2.
- **(c)** as gamma: `POST /api/associations/:id/members` `{ userId, role, permissions: 4355 }`;
  then as alpha `POST /api/posts` `{ markdown, associationId }`.
- **(d1)** as gamma: `POST /api/associations/:id/members` `{ userId, role, permissions: 1 }` on the
  receiving association; as alpha `POST /api/posts/:postId/republication-proposals`
  `{ associationId: <receiving> }`; then clear the cursus (SQL write 1).
- **(d2)** as gamma: `PUT /api/associations/read-grants` `{ userId, campus: 'saint-etienne',
  formation: null, granted: true }` (the "voit les commentaires" switch stays OFF).

**SQL writes on dev, each one** (the owner allows the campaign to write to dev's database,
[dev-environment](infrastructure/dev-environment.md#3-the-data-a-fictional-seed-and-nothing-from-production-owner-2026-10-16)):

1. **A non-student account** has no route: a cursus is the identity provider's attribute and
   `findOrCreateFromOidc` REPLACES it at every OIDC sign-in. So, AFTER the sign-in:
   `UPDATE users SET cursus = '[]'::jsonb, promo = NULL, formation = NULL WHERE id = '<id>'`. Done
   for delta and beta. **The next sign-in as that account restores the student cursus: run it again
   afterwards**, and read `GET /api/users/me` (`cursus: []`) before the reading. To give an account
   its student life back: `cursus` to `[{"promo": 2024, "formation": "ICM"}]`, `promo` 2024,
   `formation` 'ICM' (delta, alpha, gamma; beta's own were 2023 / ICM). A session already open keeps
   working.
2. **The product on sale**: `UPDATE association_products SET "isActive" = true,
   "activationWithheld" = false WHERE id = '<product id>'`, because dev's payment target is not
   ready (a reset puts payments back to `disabled`,
   [dev-environment](infrastructure/dev-environment.md#payments-on-dev-are-switched-on-by-hand-2026-10-21))
   and the API refuses to activate. A product listed this way answers 400 at checkout.
3. Read-only selects of `users`, `associations`, `association_audiences`, `association_products`,
   `posts` and `post_notifications` to pick the fixtures.

**Left as found.** `canari-test-gamma` joined a community "nse banc communaute" by accident during
the readings; it is still a member, because it disturbs none of these readings. The harness Chrome
slots W4 (beta) and W5 (delta) were started and signed in for this; W1, W2 and W3 were not touched.

**2026-11-04, the bench readings of `v1.6.3-alpha.10` (dev answering `1.6.3-alpha.10`, server fixes #2992 and #2990): Mi 9T `canari-test-alpha`, iPhone 12 `canari-test-gamma`, gamma also on the harness Chrome (W2 slot, port 9223).** Mi 9T: the release `app-universal-release.apk` sideloaded with `adb install -r` (versionCode `100600310`), Settings > A propos reads `1.6.3-alpha.10`. **iPhone: TestFlight still offered only `1.6.3 (100600309)` (`alpha.9`) about 40 min after the release run went green, so the iPhone ran the `alpha.9` client, not `alpha.10`.** Both fixes are server-side, so readings 1-3 hold for an `alpha.9` client on the iPhone (the web tab was reloaded and runs the `alpha.10` bundle); the iPhone was not re-read on `alpha.10`. After the update the iPhone asked for the PIN again; the typed text did not reach the web field (`ios.mjs type`), the numeric keypad did.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1. Read state Mi 9T -> iPhone (#2992) | **PASS** | alpha sent `a10_r1_0003` with gamma online (green dot), gamma's conversation list showed it, gamma opened it at 00:01:03: the Mi 9T showed the reader head and the double check at 00:01:07 (4 s), no reload. Before the open the bubble carried one check |
| 2. Reverse, iPhone -> Mi 9T (#2992) | **PASS** | alpha on the conversation list with "1" unread, gamma sent `a10 r2 gamma` from the iPhone; alpha opened it at 00:01:49: the iPhone showed the reader head and the double check on the bubble at 00:01:54 |
| 3. Own devices: iPhone reads, the web tab's badge clears (#2992) | **PASS** | alpha sent `a10_r3b_web` while gamma's iPhone sat on the list: the web tab (gamma) showed title `(2)` and the row's unread "1". gamma opened the conversation on the iPhone at 00:05:02: within 4 s the row's badge was gone and the title read `(1)` (the remaining unread is another conversation), no reload. The web console carried `[READ] <peer> has read up to ... (server clock)` lines and NO `[READ] REFUSED` line from the reload onwards |
| 4. CanaReels, an accepted follower from another campus (#2990) | **NOT-READ** | The bench has no pair that can say "another campus": alpha and gamma both read ICM / SAINT-ETIENNE on their profile page, and a campus is the identity provider's attribute (`users.campus`), not something a bench account can set; changing it would need a database write on dev. The union is proven on PostgreSQL by `reels-list.integration.spec.ts` (same-campus reader, other-campus accepted follower, pending follower), so what is owed is only the phone reading, once a dev account of another campus exists |

**Left on the bench:** both phones signed in and unlocked (the Mi 9T on Settings, the iPhone on the conversation with alpha), the harness Chrome back on `/chat` as gamma. Nothing blocks the `1.6.3` stable from these readings: the read-mark defect is closed (its backlog entry is deleted), and reading 4 is a verification owed, not a failure.


**2026-11-03, the bench readings of `v1.6.3-alpha.7` (build `100600307`): Mi 9T and iPhone 12, `dev.canari-emse.fr` answering `1.6.3-alpha.7`; accounts `canari-test-alpha` (Mi 9T) and `canari-test-gamma` (iPhone).** The iPhone took the build from TestFlight and Settings > About reads `1.6.3-alpha.7`. The Mi 9T was SIDELOADED (its install carries no installer, and Play offered nothing newer than `alpha.2`), so the release's `app-universal-release.apk` went over it with `adb install -r` (versionCode `100600307`): a reading of the same binary, not of the Play delivery. **Mid-pass the Mi 9T showed the system "Arret en cours..." screen and left adb at 21:11, right after a tap on "Nouveau formulaire" in `/forms`. Cause found afterwards: an EMPTY BATTERY (boot reason `shutdown,battery`), not the app; it clears the "Nouveau formulaire" suspicion. The phone was put back on its charger and the rows below were read in a second pass.** Screenshots are kept out of the repo.

| Reading | Phone | Verdict | What was seen |
| --- | --- | --- | --- |
| GIF over the comments sheet (#2981) | Mi 9T | **PASS** | "GIF" in the comments sheet of a feed post: the picker opens above the sheet, loads, a tap attaches the GIF, send posts it and the comment renders it |
| GIF over the comments sheet (#2981) | iPhone 12 | **PASS** | Same path with gamma: picker above the sheet, GIF picked and sent, rendered as the newest comment; alpha's GIF from the Mi 9T showed in the same sheet |
| Welcome tour (#2952): steps, "Passer", Back | Mi 9T | **PASS in part** | Six steps (alpha), "Passer" visible. System Back while the tour is up closed it and left the app on `/posts`. NOT read: the step-by-step Back, the Settings replay |
| Welcome tour (#2952): steps, Back | iPhone 12 | **PASS in part** | Three steps for gamma (welcome, camera, profile) with "Passer", "Precedent" (3/3, 2/3, 1/3 walked back and forth) and "Terminer" at 3/3. NOT read: the native bar's band on iOS 26 (gamma's tour has no tab step) and the Settings replay. **Observed: the native bar stays tappable under the tour's backdrop; a tap on the chat tab left the tour and opened `/chat`** - fixed since (the bar takes no touch while a tour's backdrop is up, [guided-help](frontend/guided-help.md)); the reading is owed in check T |
| One help per visit, then "Publier" (#2982) | Mi 9T | **PASS** | After the tour was closed by system Back: no hint on the same visit (two screenshots, 4 s apart). After a force-stop and relaunch: the "Publier un message" hint on the "+" with "Passer" and "Terminer" |
| One help per visit (#2982) | iPhone 12 | **PASS** | Tour left through the tab bar, `/posts` opened afterwards: no hint on that visit. After a terminate and relaunch the "Publier" hint showed on the next visit |
| `/calendar` hint (#2982) | iPhone 12 | **PASS** | gamma may deposit: the hint anchors on "Deposer un evenement". On the Mi 9T alpha cannot deposit, so no hint there, as designed (a precondition, not a failure) |
| `/forms/create` hint, 3 steps (#2982) | Mi 9T | **PASS** | Three steps with "Passer" and "Terminer". The iPhone was not read |
| Pins (#2984) | both | **PASS in part** | gamma pinned a post on the iPhone (a governing BDE); alpha on the Mi 9T saw it first in the feed with the pinned badge. The 4th pin of a space was refused with "Cet espace affiche deja 3 posts epingles : desepingle-en un d'abord.". NOT read: a reader of another space |
| iPhone A -> B -> A (#2919) | iPhone 12 | **NOT-READ** | Started, not finished: gamma was signed out, then the login page stayed on "Redirection..." (the web-auth consent sheet of the identity provider, then an empty accessibility tree) and B was never signed in. Procedure [AS](#as-two-accounts-on-one-iphone-install-a---b---a---b---owed-on-the-iphone-12-before-the-stable) also needs a third device to write to A and to B and read the notification content on the locked phone, plus the device log. **gamma is left signed OUT on this iPhone** |
| iOS sign-in after a sign-out (the stall above) | iPhone 12 | **PASS, and one pre-existing defect** | Re-read at 22:18 with the device log: the app was still on "Redirection..." with NO sheet on screen (the first attempt's sheet had been closed). After a relaunch, "Connexion externe (service-account)", "Continuer" on the consent alert, then the identity provider's two stages inside the sheet (its form reaches the accessibility tree only once the page has drawn - the "empty tree" of the first pass), and the callback signed gamma in within 4 s; the PIN gate unlocked through "Saisie manuelle". Not a regression: a sheet closed without signing in leaves the button busy for good (fixed in the plugin since, the reading owed: check SC below). **gamma is signed IN again on the iPhone** |
| Mi 9T F4 reload | Mi 9T | **PASS** | Cold relaunch in airplane mode: the salon "general" drew its stored last page, up to the last message sent before going offline |
| iOS read state across devices | both | **FAIL - a server defect, not iOS** | alpha sent a DM from the Mi 9T, gamma's iPhone listed "1 message non lu" and opened the conversation; the Mi 9T kept ONE check (no head, no double check) for over 2 min and after reopening the thread. Reproduced at 22:28 (`1.6.3-alpha.8` on dev), and the same with gamma reading on a web tab (22:31). That web tab's console names the cause: `[READ] REFUSED a read mark from <gamma> ...: the frame carries no server time to bound it` - the iPhone's own mark, refused on gamma's other device too. The gateway drops `createdAt` from every live frame. (A release build prints no console line to logcat, so "no read-mark line" there proved nothing.) Cause and fix: [chat](frontend/modules/chat.md#conversations-are-ordered-by-the-servers-clock-decided-by-the-owner-2026-10-31); fixed by #2992, read PASS on `1.6.3-alpha.10` (entry above) |
| `event_pending_coorganiser` native strings | both | **NOT-READ** | No dev scenario triggered it in this pass |
| Wry wake (WMP, #2974) | Mi 9T | **NOT-READ** | No abort, no ANR, process alive, but the trigger was not reached: with `always_finish_activities 1` this MIUI build kept the activity alive, so no `[WRY_MAIN_PIPE] no WebView for activity` line appeared. The setting was reset to 0 |
| Cold avatars (AV) | Mi 9T | **NOT-READ** | The bench accounts show initials, not photos: no signed avatar request to time and the server `[AVATAR]` count is not reachable from the bench. Cold start to the communities tab took about 3 s |

**2026-10-22, the background Welcome read on the Mi 9T (debug build, frontend `2547870a7`, from `dabc36813` plus an uncommitted manifest whitespace change; local estate with chat-delivery from `4f31a81ad` and the frontend of `5fa025d87`).** The phone was killed (no process), one `mls_group_info` row was deleted, and a new web device of another member asked for a Welcome. Phone: `Welcome created ... baseEpoch=1`, `HTTP 201`, `Welcome sent`, no `sendWelcomeAndCommit failed`. Server: `[BG_WELCOME] START ... baseEpoch=1`, then `REJECT commit epoch_mismatch (server epoch: 3, sent base: 1)`, so there is no `commit accepted`. The commit-caller checks did not refuse. The stale base and the 201 are in [backlog](#one-background-welcome-on-the-mi-9t-the-procedure-2026-10-22). Not read: the newcomer afterwards.

**2026-10-13, the bench pass of the owed rows: Mi 9T on `v1.2.6-alpha.1`, iPhone 12 on `1.2.3-alpha.5` (the newest pre-release TestFlight serves it).** `PASS`: check V, check W on the Mi 9T, the "Rester connecte" cold path and its landing preview, #1603 both halves, #1605 on Android, #1548 and the send path on the iPhone. `FAIL`: Android at 200 % text (two P3 in the agenda) and, met in three-button mode, ONE system Back closing both the message action sheet and the conversation (P2). Answered in part: #1604. Detail: [the bench readings of 2026-10-13](#the-bench-readings-of-2026-10-13---the-owed-rows-a-bench-phone-can-settle).

**2026-10-11, `v1.2.3-alpha.5` on the iPhone 12 (iOS 27.0.1, TestFlight build 100200305, `dev.canari-emse.fr`, account `canari-test-gamma`).** `PASS`: the login page's "Ouvrir dans l'application" opens the app (#1605, iPhone half), the conversation's glass chrome (alignment, "+" > Photos opens ONE picker, the four accessible names), the camera opening full-bleed on the front lens 15 of 15 times with a home-and-return (#1370, front half), the emoji pictures in the composer and the bubble (rows 3 and 12, in part), the profile hub's breadcrumb, a 5 s video sent, the associations list scroll. **`FAIL` in a new shape: check W on the iPhone** (3 of 3 rises). Every reading, what is blocked and what waits for the next pre-release: [the inventory below](#the-iphone-12-owed-readings-inventory-2026-10-11).

**2026-10-07, `v1.0.4-alpha.5` on the iPhone 12 (iOS 27.0.1, TestFlight build 100000405, `dev.canari-emse.fr`).** Read and `PASS`: the signed calendar subscription for the reader's own campus and formation, copied and opened in Calendar (#1541, #1551), the reel camera opening on the FRONT lens (#1552), the post composer draft per account (#1549), the glass tab bar, the profile page, the tab swipe and the reel review controls. **Not read: the reaction toast, the send path and the reply context (#1548)** - `canari-test-gamma` is the service account and cannot discover or be discovered by a non-admin peer. Detail and owed causes: [backlog](backlog.md).

**2026-10-06, `v1.0.4-alpha.4` on the iPhone 12 (iOS 27.0.1, the TestFlight build, `dev.canari-emse.fr`).** Read and `PASS`: the profile page and header (#1513), the glass tab bar, the tab swipe showing its destination and a drift staying put (#1515), the reel review letterbox with its controls, Next to publish and the confirmed discard (#1539, #1505, #1506), Noto emoji, the feed scroll. `FAIL`: the signed calendar subscription refuses the reader's own campus (#1541). Not reached: the reaction toast, the send path and the scheduled-post time (no second account on dev). Detail and owed causes: [backlog](backlog.md).

**2026-10-06, `v1.0.4-alpha.3` on the Mi 9T (a debug build of the same tree on the LOCAL estate - the harness accounts exist nowhere else; the release APK is signed with another key and cannot replace the debug app without an uninstall that costs the device).** Read and `PASS`: the tab swipe with no leftover shift (#1515), the profile header (#1513), conversation order across both accounts (#1510), the top-placed reaction-failure toast (#1509), the reel editor end to end (#1504-#1506), the own-message reply swipe icon, #1287, #1288, D1 and D4. **FAIL or owed, with the evidence on [device-readings-2026-10](device-readings-2026-10.md)**: no haptic on Android (the manifest lacks `VIBRATE`), NOTIF-10, GRP-3..10 ([cross-client-testing](cross-client-testing.md)), D2, D3 and #1520 (not reachable from the phone account).

**2026-10-06 (second pass), `v1.0.4-alpha.4` on the Mi 9T, same method.** Read and `PASS`: VIBRATE granted (#1535, no haptic can be felt on this phone's silent ringer), the salon reaction failure toast and rolled-back pill (#1536), the review pencil ring and the camera close (#1539), a scheduled post listed then published (#1520), the profile page (#1531), the signed calendar subscription (#1541), the tab swipe, the resume reload (`reloaded`). **Still `FAIL`: NOTIF-10** - one batched real banner and three refused pushes leave one nameless line ([backlog](device-readings-2026-10.md)).

**2026-10-07 (third pass), `v1.0.4-alpha.5` on the Mi 9T (debug APK built from tag `1be223001`, identical to `10115526c` apart from the version bump, versionCode 100000405, installed over the previous one; LOCAL estate rebuilt from the same tree).** Read and `PASS`: the reply context is per conversation (#1548: armed in the DM, absent in the salon, back in the DM), the reel camera opens on the FRONT lens and the flip control swaps front and back both ways (#1552, log `[camera] opened user: camera 1, facing front`, then `environment: camera 0, facing back`), the signed calendar subscription (sign 201, feed 200 signed, 403 unsigned), the post composer draft is keyed by an owner hash (#1549; only ONE account is enrolled on the phone, so the cross-account isolation itself is not observable here), the profile page, the four-tab bar, the tab swipe, a scheduled post listed then published on the minute. The JNI call of #1550 (`ZJI`, `covers`) ran with no `UnsatisfiedLinkError` or `NoSuchMethodError`. **Still `FAIL`: NOTIF-10** - the batching works only when one banner stands for several messages; a run where each message got its own real banner long before its push arrived still leaves one nameless line ([backlog](device-readings-2026-10.md)).

**Android is done except B-bis, H, K, L, M and R.** The full ladder was run on **v0.11.7** on 2026-07-31 (log
archived on the user's desktop) after partial runs on v0.11.5 and v0.11.6. Two defects came out of
it, both tracked as WP-NOTIF-1 and both re-checked by **check K**. **Check H was recorded PASS and
was not one**: the user reported on 2026-08-01 that a tapped notification still does not open the
conversation. That is the lesson this file exists for - a check whose verdict is "it looked right"
is not a check, so H now names the log lines that decide it.

**iOS WAS UNRUNNABLE UNTIL 2026-08-27** - there was no iPhone, and every iOS cell was BLOCKED rather
than pending (the user, 2026-08-18). An iPhone (iOS 18.7) has run against production since, so iOS
cells are now OWED and schedulable; check S is the only one that has actually run. **There is still
no iPad, and on 2026-08-30 that stopped being an academic gap**: App Review ran one, and the login
defect it found had been in every build the store ever had - check T, and the paragraph there saying
why an iPhone settles that particular check for both.

**iPad: switching into Canari from another app does not rotate the window (reported 2026-08-28)** - needs an iPad. Android phone rotation is decided: portrait under 600 dp, free on a tablet (`canari_lock_portrait`, [mobile](frontend/mobile.md#the-window-layout-the-keyboard-and-the-orientation-lock)). **iOS lifecycle classes (suspension and resume, the WebView evicted under memory pressure, a socket that does not come back; named by the user 2026-08-27) are closed by lettered checks here, one at a time, never by a fix written against a lifecycle bug nobody has seen** - three of three iOS defects so far were invisible to every gate.

Two consequences to carry deliberately rather than rediscover:

- **The iOS half of the app ships on compilation alone**, and compilation proves nothing about
  running. Every iOS-specific claim in this wiki is a claim about source, not behaviour.
- **v0.14.0's App Store publication was never verified, and `minClientVersion` is 0.14.0** - so any
  iOS user the store has not reached is locked out, with nothing here able to detect it. The user
  decided on 2026-08-18 to leave it as is. It is recorded because the state is real, not because
  something is owed.

Before 2026-08-27 not one check had ever run on iOS hardware, and only check S has since. The iOS half of WP-SEC-1 and WP-IOS-1 has only ever been
compiled, and a green CI run is not
proof a given file compiled - the pbxproj is hand-maintained, so grep the log for
`SwiftCompile ...<file>.swift` / `CompileC ...<file>.o` before believing any of it. That caveat is
iOS-only: Tauri runs Gradle quietly, so there is no Kotlin task line to look for, and Gradle
compiles by source set, so no Kotlin file can be silently skipped.

**The build to test both platforms on** is the 2026-08-01 compile run of `2b5ba1b0` (v0.11.8), both
workflows green - iOS [`30704254549`](https://github.com/emse-students/canari/actions/runs/30704254549),
Android [`30704255667`](https://github.com/emse-students/canari/actions/runs/30704255667). A
`workflow_dispatch` publishes nothing (Release, TestFlight and Play upload are each gated on
`workflow_run`), so take the **artifact**: the Android APK carries WP-DEEPLINK-1, WP-NOTIF-1 and the
WP-XP-7 removal at once, which means H, I, K and the dev-panel check all ride a single install.

| Check | Closes | Android | iOS |
|---|---|---|---|
| B | WP-VERIF-0 (background decrypt), WP-VERIF-2 | PASS v0.11.7 | owed |
| B-bis | `G2` - a dismissed notification not coming back at launch, and a new one still arriving | **owed** | n/a (the record is Android's) |
| B-reel | WP-RC-7 - a CanaReel sent in a DM, a group and a salon reads as one on the lock screen of a killed app, in French and English | **PASS, French, DM + group, `1.6.3-alpha.2`, 2026-11-02**; English, salon (RC-8) and caption (no writer) owed | **PASS, French, DM + group, `1.6.3-alpha.2`, 2026-11-02** (and one finding, below); English, salon and caption owed |
| D, E | WP-VERIF-0 (PIN change, fresh install) | PASS v0.11.7 | owed |
| F | WP-VERIF-1 | PASS v0.11.7 | owed |
| G | WP-VERIF-3 | PASS v0.11.6 | owed |
| H | WP-DEEPLINK-1 residual | **RE-OPENED** (the v0.11.7 pass missed the DM half) | owed |
| I | WP-UI-1 residual | PASS v0.11.7 | owed |
| J | WP-VERIF-4 | PASS v0.11.7 | owed |
| K | WP-NOTIF-1 | **steps 1-4 PASS on A1 0.14.12, 2026-08-30** (every line named below, observed end to end). Step 5 (self avatar) not observed; **K2 still owed** | owed |
| L | WP-DEV-PANEL-1 | owed | owed |
| M | WP-POST-DOC-2 | **PASS** on A1 0.13.0, 2026-08-06 (chat half) | `docs/wiki/cross-client-testing.md` |
| N | Offline unlock + promotion | owed | owed |
| O | WP-STORE-1 (install source + version gate) | owed | n/a |
| P | Cookie durability across a kill (the iOS half of WP-ANDROID-SESS-1) | n/a (fixed + verified) | owed |
| R | The shrunk release APK still having what it needs | owed | n/a |
| S | An iPhone obtaining a push token AT ALL (the P1 of 2026-08-27) | n/a (49 rows, healthy) | **RUN 2026-08-28 on 0.14.8: report PASSES, token FAILS.** Cause found and fixed the same day - **RE-RUN OWED on the build carrying it** |
| AV | Signed avatar URLs: the community open with COLD avatars ([backlog](backlog.d/p2-avatar-urls-refuse-unsigned-requests.md#the-cold-avatar-cost---owed-before-the-phase-1-stable)) - the [community-open budget](frontend/community-open-budget.md) rows on the Mi 9T, first open of the day after a sign-in (no warm blob, no browser-cache entry for the new URLs), against the same rows on the build before | **owed BEFORE the phase-1 stable**, on its pre-release | n/a |
| T | The welcome tour ([guided-help](frontend/guided-help.md)): starts after the PIN on `/posts` of a fresh account, six steps light the real bottom-bar tabs and the avatar, Back closes it, it does not return after a reinstall (the account's `help_seen`), Settings replays it | **PASS in part, `1.6.3-alpha.7`, 2026-11-03** (six steps, Passer, system Back; the replay owed) | **PASS in part, `1.6.3-alpha.7`, 2026-11-03** (three steps, Passer, Precedent; the replay owed) - and the native bar's band on iOS 26 (the halo is the bar's whole band, the bubble's icon names the tab), and **the bar takes NO touch under the tour** (owed on the first pre-release carrying `set_tab_bar_interactive`): with the tour up, a tap on each tab and on the bar's band does nothing but what the backdrop does (the tour stays on its step, the route does not change, the device log carries `setTabBarInteractive interactive=no`); after "Passer" or "Terminer" (`interactive=yes`) a tab tap navigates again; a first-time HINT (not modal, e.g. "Publier" on `/posts`) leaves the bar tappable |
| SC | A cancelled iOS sign-in sheet hands the login button back ([mobile](frontend/mobile.md#oidc-login-opens-a-dedicated-in-app-browser-session-wp-oidc-tab-1-android-shipped-and-verified-2026-08-08-ios-verified-on-hardware-2026-08-27)): on `/login`, tap "Se connecter", then (1) "Annuler" on the consent alert, (2) again, "Continuer" then the sheet's close button, (3) again, a full sign-in. Each of (1) and (2) must give the button back (no "Redirection...") at once, with `[CustomTabsPlugin] session cancelled by the user` in the device log and no relaunch; (3) must sign in as before (`session completed`, `/auth/callback` runs). Also: sign out from Settings and close the end-session sheet - the app is on `/login` and its button works | n/a (Android answers `handedOff`; its tab's end is the foreground edge, unchanged) | **`PASS`**, `1.6.4-alpha.2`, 2026-11-04 ([where the pass stands](#where-the-pass-stands)) |

**The `ios-release` artifact CANNOT be installed on a device, and this paragraph said to install it
until 2026-09-07.** The export is `method: app-store-connect` signed *Apple Distribution*
(`.github/workflows/ios.yml`, the `ExportOptions.plist` heredoc): that profile names no device UDID
and carries no `get-task-allow`, so `installd` refuses the `.ipa` outright - App Store Connect is the
only thing that accepts it. A dispatch does not upload to TestFlight either, so TestFlight stays on
the previous build and check K would be meaningless on it. **A `workflow_dispatch` therefore puts an
iOS build on no hardware at all** - an iOS pass costs a PRE-RELEASE, whose TestFlight upload is the
only thing that reaches a phone.

**What lifts it is a second export from the same archive**, `method: development` against a profile
naming the test device's UDID. It also buys `get-task-allow`, which is what makes the WKWebView
inspectable - so the one change that makes an artifact installable is the same change that makes the
webview readable. Owed, not done.

## Readings of v1.6.5-alpha.1 (2026-11-05)

Dev answering `1.6.5-alpha.1`. Web on the harness Chrome (gamma, delta, beta), Android on the Mi 9T
`canari-test-alpha`, iOS on the iPhone 12 `canari-test-gamma`.

**Web: PASS on every row.** Guided help batch 3; batch 4 on `/bookings`, including the multi-column
week hint (desktop and 375 px); the "Entre étudiants" form, the non-student 404 and the empty bell
text; the republisher label wrapping at 375 px; grant-only live chat withheld then unwithheld (read
through the API); a tab re-tap going back to the top.

**Web console, two kinds of lines, judged by the owner as NOT blocking.**

- Cloudflare JS detections (14 per session): injected on the dev zone only and blocked by the CSP.
  The owner is to switch JS detections off in the Cloudflare dashboard, because the API token lacks
  the permission. Production is not behind Cloudflare.
- The old documented `[MLS] key package worker state DISCARDED` guard
  ([key-package-pool](protocols/key-package-pool.md)).

**Mi 9T: PASS on every row.**

| Reading | Verdict | What was seen |
| --- | --- | --- |
| M1. The resume fix (#3030) | **PASS** | 3 runs, every message readable, no "Quelqu'un" |
| M2. No false "arrived twice" at launch | **PASS** | One `pull:queued` crossing line seen; it is benign |
| M3. Salon banners and push-blind counters | **PASS** | 16 salon banners, all showing text; 0 `[PUSH_BLIND]` and 0 `SEALED_BEFORE_ADMISSION` on dev since the deploy |
| M4. The reel spinner on a slow link | **PASS** | The spinner shows, and the sound stays uncut |
| M5. The 1.6.4 rows | **PASS** | All read |

Noise lines N1-N4 were fixed or filed: #3042, #3041, #3043, #3044.

**iPhone 12.**

| Reading | Verdict | What was seen |
| --- | --- | --- |
| The update | **PASS** | |
| The status-bar tap | **PASS** | Its log line is now readable, so #3037 is proven |
| Guided help, batch 4 | **PASS** | |
| A 1:1 push after a foreground kill | **FAIL** | The banner showed the generic "Nouveau message de ...". The cause was found and fixed in #3040; it is owed its reading on `alpha.2` |

Also measured: the extension's Swift `NSLog` lines are `<private>` on TestFlight.

**The owner's two gestures** (the silent switch, the pinch zoom) were read on `1.6.4-alpha.4`. They
carry over because #3018's and #3008's files are unchanged (owner, 2026-11-05).

**Sideloaded bench APK.** It is signed by the upload key, so dev refuses its restore key (see
[account-restore](account-restore.md)).

## IOS-3075. The iOS follow-ups of #3075 - owed on the iPhone 12

Built and merged by #3075 (2026-11-06); **the first build carrying them is `1.6.6-alpha.2`**, and the
stable `1.6.6` ships them. Compiled only: the Rust half is tested on the host (`cargo test --lib --
nse_outcomes push`), the Swift and Objective-C halves have never compiled here, only in the release
workflow. Read on the iPhone 12 (`canari-test-gamma`, then a second bench account for R2) with
`python -m pymobiledevice3 syslog live` running, on any TestFlight build `>= 1.6.6-alpha.2`. Each
row closes its [backlog.d](backlog.d/README.md) entry, linked in the row.

| Row | Do | PASS when | FAIL when |
| --- | --- | --- | --- |
| R1a. Swift lines in clear, the extension ([entry](#the-iphone-12-batch-6-readings-of-2026-11-14)) | Kill the app (`bun tools/ios-device/ios.mjs terminate`), send gamma a DM from the harness Chrome | The syslog shows `[CanariNSE] outcome=decrypted cause=... stage=... peakMB=...` with every value readable | The `[CanariNSE]` line reads `<private>` |
| R1b. Swift lines in clear, a plugin ([entry](#the-iphone-12-batch-6-readings-of-2026-11-14)) | Sign out, tap "Se connecter" | The syslog shows `[CustomTabsPlugin] openCustomTab: presenting a session`, then `session completed - re-dispatching the callback to the app scheme`, subsystem `fr.emse.canari`, category `customtabs` | Either line is `<private>`, or the plugin line is under `Canari{Foundation}` (an `NSLog` left) |
| R2. `push_context.json` follows an account switch ([entry](frontend/mobile.md#the-extensions-copy-of-the-state-follows-every-write-2026-11-05)) | Signed in as A with the app in the FOREGROUND, switch to account B, stay in the foreground, then `ios.mjs terminate` (no swipe, no background first); send B a DM | B's banner carries the message text, and the extension's line reads `outcome=decrypted` | The banner is the generic "Nouveau message de ..." or the line is `outcome=fallback` with a cause naming the context or the device - the extension still read A's context |
| R3a. No more sandbox refusal ([entry](frontend/mobile.md#what-the-extension-did-in-the-apps-log-2026-11-01)) | Any push to the killed app (R1a's is enough) | No `kern.bootsessionuuid unreadable` line in the syslog | The line is there: the build does not carry #3075 |
| R3b. A marker from before a reboot ([entry](frontend/mobile.md#what-the-extension-did-in-the-apps-log-2026-11-01)) | Kill the app, send a DM, and power the phone off while the banner is still being made (a large photo makes the window longer); power on, unlock, open the app | The app's log has an `[NSE_OUTCOME] {...}` line with `"outcome":"killed"` for that run: the marker's `up` was ahead of the new uptime | Neither `killed` nor any line for that run AND no later drain counts it: the marker waits (stamped below the new uptime and `kill(pid, 0)` answered `EPERM`, logged `[NSE_OUTCOME] pid liveness not provable`) - which says the one-sided proof is not enough, and a new entry is owed |

R3b is a race the bench cannot force: a run that FINISHED before the power-off leaves no marker
(its line reads `decrypted` or `fallback` at the next drain), which is no verdict - repeat until a
drain reports either a `killed` line or the `pid liveness not provable` warning.

## The production read-only readings of 2026-11-15

**What this is.** The halves of the [readings owed](plan.md#readings-owed) whose evidence is the
production population rather than a phone: the server-side rule of a notice, measured over every
account it ran on, by `GROUP BY` and by the social-service log's own lines. Granted by the owner on
2026-11-15 (*"La prod t'es completement accessible en lecture"*): every statement ran in a session
whose `SHOW default_transaction_read_only` printed `on` first; logs were read with `docker logs
--since 30h` of the production social-service container (started 2026-11-14 09:12 UTC, the `v1.6.12`
deploy). Only aggregates are written here: no id, no name, no text. Paris days are
`(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Paris')::date` (the database runs in UTC and
`post_notifications."createdAt"` is a UTC timestamp without zone). **No phone half is read here; every
entry keeps its device halves.**

### Campus trends and the daily cap (WP-8, WP-10, the quieter batch) - the server half PASSES on production

[Entry](backlog.d/reading-owed-campus-trends-and-the-daily-cap-wp-8-wp-10-and-the-quieter-batch.md),
[engagement](engagement.md#the-owners-decisions-of-2026-11-10---quieter-1610).

- **One trend a day per reader.** `post_notifications` of type `campus_trend`, grouped by reader and
  Paris day: 2026-11-10 (the `1.6.9` backlog, before the quieter batch, [as recorded](engagement.md#the-deploy-of-2026-11-10-and-what-it-changed))
  4,459 rows to 499 readers, up to 9 each; **from 2026-11-11 on, 1,001 rows and no reader-day above
  one** (11-11: 499 rows / 499 readers; 11-12: 499 / 499; 11-14: 1 / 1; 11-15: 2 / 2). No reader holds
  two rows for one post (`GROUP BY recipient, post HAVING count(*) > 1`: 0).
- **Two a week.** Per reader and Paris week, the rows written since 2026-11-11: 500 readers at 2, 1 at
  1, none above; `campus_trend_weeks` agrees row for row (joined on reader and week: 501 equal, 0
  above the ledger, 0 below, 0 without a ledger row). The log shows the bound biting: the two trends
  since the deploy each logged `took off: k to tell of ~500 eligible (498 already told of a trend
  today, twice this week, or concurrently)` and `told k: 1 push group(s), 0 failed`.
- **The told-once ledger and a deleted post.** 498 of the 2026-11-12 rows have no
  `post_engagement_notices` row: their post was deleted, and the ledger's rows cascade with their post
  while the bell rows (`postId` a string, no foreign key) stay - the documented shape, not a reader
  told twice.
- **The daily cap of three.** `engagement_push_days`: 2026-11-10, 497 readers at 5 (the old cap of
  `1.6.9`); **from 2026-11-11 the counter never exceeds 3** (max 3, 0 rows above). **The fourth counted
  push reaches the bell only:** reader-days with MORE than three counted bell rows (the `PUSH_BUDGET`
  counted types of `v1.6.12`) from 2026-11-12 on: 42 reader-days with the counter at exactly 3 (11-12:
  18, 11-13: 14, 11-14: 9, 11-15: 1) and 3 with no counter row (pushes withheld by category or device)
  - the bell rows were written, the push stopped at 3. The log's withheld lines since the deploy:
  `event_open` 72 of 72, `reaction` 30 of 30, `comment` 4 of 4, `campus_trend` 3 of 3; that build's
  line names the three causes together (the per-cause line of the 2026-11-14 decision is not in
  `v1.6.12`), so the cause of each is not separable from the log.
- **"Aimee par ..." cannot be read on production.** One account shares its activity, and none of the
  1,001 trend rows since 2026-11-11 had a followed reactor sharing it (upper bound: any reaction,
  0 rows), so `named=0` in every `[TREND]` line is the expected value; the naming stays a dev reading.
  The trend PUSH itself is not observable either (the suggestion push is off by default; the three
  told readers since the deploy were all withheld).
- **Verdict:** the server's "once a day, twice a week, three counted pushes a day, the rest to the
  bell" holds over the whole production population since `1.6.10`. **Left:** the phone halves (the
  pushed texts, "Aimee par ..." with a followed liker, the Recents order).

### Birthdays - the morning notice's claim PASSES on production, restart included

[Entry](backlog.d/reading-owed-birthdays-on-profiles-3180-first-stable-v1-6-9-birthdays.md),
[birthdays](birthdays.md#the-morning-notice).

Dates and counts that would point at one member (which day is whose birthday, their followers,
their visibility) are deliberately left out of this public page; the reading only needs the shape.

- `profile_birthdays` grouped by `lastAnnouncedOn`: exactly one announcement in the window read, on
  the day of the `v1.6.12` deploy.
- **Its bell rows:** type `birthday`, written at the FIRST morning tick (08:13 Paris), only to
  accepted followers; max rows per (recipient, celebrant): 1.
- **None again after a restart:** the social-service was restarted about two hours later the same
  day (the `v1.6.12` deploy) and ticked every hour to the end of the day; no second row, and
  `lastAnnouncedOn` did not move. The ring read the claim: every `[BIRTHDAY] today` line after the
  restart counted the celebrant, and the next day's ticks before 08:00 Paris each logged `before the
  morning, nothing to do`; a tick with no due celebrant logs nothing, by design.
- **Not readable here:** the push of that notice (it was sent by the container the deploy replaced,
  whose log is gone), and every phone half.
- **Verdict:** one bell row per follower allowed the date, and none again after a social-service
  restart: READ on production, population of one. **Left:** the phone halves (the ring on initials,
  the morning notice's push texts and tap on both phones, `Anniversaires` off).

### Openings for followers (WP-4) - "one notice, never two" PASSES on production

Entry closed 2026-11-16,
[engagement](engagement.md#wp-4---openings-for-followers-built).

- `post_notifications` of the opening types, max rows per (type, recipient, target): `event_open`
  130 rows, 15 events, 37 followers, max 1; `form_reminder` 25 rows, 5 forms, 16 followers, max 1.
  No booking-space opening has happened on production yet (no `booking` kind in `opening_reminders`).
- `opening_reminders` (unique on kind, target, user; 0 duplicates): every opened row is
  `notifiedOnOpen` (event 130, form 25), and their counts equal the bell rows one for one; the 15
  form rows not yet open are waiting. Every row is `origin = followed`.
- **Verdict:** a follower is told of an opening once, never twice, over every event and form opened
  on production. **Left:** the iPhone halves (the booking space, the validated event, the bell at
  "Rien") and the card's bell after #3576.

### What was looked for and is not a production reading

The other entries of the list were read for a production half and have none: their evidence is a
phone (a push drawn, a tap, a console), a staged dev fixture, or a client-only log line (the seed
mirror's `[GRAINE_MIRROR]` count lives on the device and never reaches a server).

## The Mi 9T sitting 5 readings of 2026-11-15 - the verdicts of the entries it closed

`1.6.12-alpha.2` (build 100601202, built for dev, tag on `fa1bc2655`; `v1.6.12` is the bump commit `0b6947d20`
directly over it, so the code read is the stable's), dev estate, the `alpha` account on the Mi 9T, the `beta` and
`delta` web seats, the iPhone 12 on TestFlight with `gamma`. These rows are what is left of the backlog entries
closed that day; the entries themselves are deleted. Evidence is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| A salon carries read receipts, Mi 9T | **`PASS`** (sitting 7, entry deleted) | Read in [the seventh sitting](#the-mi-9t-readings-of-2026-11-15-seventh-sitting): `alpha`, a plain member, sent in a community salon, `gamma` opened it on the web seat, and the sent bubble drew the reader's face with "Message lu par Canari Test Gamma". The rig half (`READ-6`, twice, 2026-11-14) passed before |
| A live and a reel ask the microphone for one channel, Mi 9T | **`PASS`** (entry deleted, both halves read) | The page console over CDP (the release-style bench build prints nothing to logcat): `[LIVE-CAM] audio layout: mono (ch=1, rate=48000Hz)` for a live preview and `[camera] audio layout: mono (ch=1, rate=48000Hz)` for the in-app post camera, the reels' capture path; read again in [the seventh sitting](#the-mi-9t-readings-of-2026-11-15-seventh-sitting). No `stereo`, so no decode is owed |
| A live and a reel ask the microphone for one channel, iPhone 12 | **`PASS`** (by the audio server) | The `audio layout:` line is a `console.info` the syslog does not carry, and a TestFlight WebView is not inspectable; one layer down, a reel and then a live of about 20 s each opened ONE microphone input for the app's WebKit GPU process, and `audiomxd` logged `Got input layout ... numberDescs=1, descs=[Mono]` for both, while the hardware and the capture daemon stayed `[L, R]`: the mono request was honoured |
| `event_pending_coorganiser` push, iPhone 12, app killed, English then French | **`PASS`** | A partner accepted to co-organise a validated event (`[COORG] ... was validated: back to pending, a partner ... joined it`); gamma, a validator, got "Event needs approval again" / "“<event>” needs approval again: an association accepted to co-organise", then in French "Événement à revalider" / "« <event> » doit être revalidé : une association a accepté de co-organiser" |
| `event_pending_coorganiser` push, Mi 9T, app sent home, English then French | **`PASS`** | The proposal `accepted` and the event back to `pending`; in about 8 s one `canari_social` notification (`CanariFCM: onMessageReceived type=social action=pending`, `showSimpleNotification`, deep link `fr.emse.canari://calendar`) with the same English and French sentences; the earlier invitation read "Club randonnée propose de co-organiser un événement". Staging note: a BDE validator sees "Confirm" in the pending list of the associations the BDE governs, and an association whose space no BDE governs refuses the verdict (`no BDE governing its association`); the partner's page is `/associations/<slug>/edit/republications` |
| A salon mention, Mi 9T, known author, killed then backgrounded | **`PASS`** | Killed: `notification posted showsMessage=true ... mentionsMe=true`; the COLLAPSED shade showed only the author line under the salon title, expanded the speaker's name with the face and the text, in French; backgrounded: the same notification (`android.title` "<salon> : <author>", `conversationTitle` the salon) |
| The push sentence from Rust in the app language, Mi 9T, voice note, app killed | **`PASS`** | "Message vocal" with the microphone glyph in French, "Voice message" after switching the app to English; language restored |
| A mention or salon banner from an UNKNOWN author ("Quelqu'un", "?"), both phones | **`DELETED`** (measured limit) | The bench holds four accounts and each phone names all four; a fifth account that SENDS needs an identity-provider sign-in (dev users are created by `findOrCreateFromOidc`, both login paths go through it, a fixture `users` row cannot sign in). `ChannelBannerAuthorTest` guards the rule meanwhile; the reading comes back the day such an account exists |
| The initials of a named author with no photo, Mi 9T | **`NOT-REACHABLE`** | All four rig accounts render a photo (measured on the beta web seat); removing one would write to an account other sittings read |
| "Marquer comme lu" from a salon notification, Mi 9T | **`PASS`** | `postChannelRead: HTTP 201`, the row removed; server `[CHANNEL_READ] advanced` and `[CHANNEL_READ_PUSH] ... moved=true` |
| A BLIND salon banner (no author, no mention, one sound on the redraw; no "Marquer comme lu" while blind) | **`NOT-STAGED`, entry closed** | The bench phone runs a release build, so `run-as` cannot remove the seed mirror, and the channel push carries its own seed frame (`[CHANNEL_PUSH] ... seedFrame=...`); the owner declined a debuggable APK (2026-11-15). The iPhone half was deleted earlier: a sound cannot be observed from the bench, and iOS never redraws |
| CanaReels "Voir plus", Mi 9T (entry closed 2026-11-16, reopened for what is left) | **`PASS`** (part) | Gesture navigation, `--safe-area-inset-bottom` 24 px: one line, no toggle; a long caption's "Voir plus" at `top` 800 / `bottom` 814 CSS px, the seek slider at 828 / 860, no overlap collapsed or expanded; a seek tap moved the slider expanded. Not read: the just-overflowing caption and a phone with no bottom inset |

## The desktop screen-share reading of 2026-11-16 (`1.7.0-alpha.5`)

The bench took the owner's reading of screen share in a desktop live (entry deleted 2026-11-17)
on `dev.canari-emse.fr` (`1.7.0-alpha.5`), by the owner's 2026-11-16 decision: the bench first, the owner only for the hand rows.
**Broadcaster**: web seat W6 (`alpha`), desktop Chrome 157, relaunched with the scene flags; **viewer**: web seat W7 (`beta`),
the feed card then the live viewer. Evidence (screenshots of what the viewer saw, the broadcaster's console) is outside the
repository. Lives written to dev are in `WRITTEN-IDS.txt`; every one was ended through the product and its `lives` and
`live_segments` rows read back 0 (read-only).

**How the share was driven, and what that is not.** The rig's browsers run `--use-fake-device-for-media-stream`, which also
makes `getDisplayMedia` a synthetic picture, so that pass proves the scenes and not a real capture. The real pass therefore ran
the broadcaster WITHOUT the fake-device flags: the camera and microphone came from a script shim of `getUserMedia` (a canvas with
a moving disc and a test tone, so no real webcam and no private room), and the screen from a **browser tab** of the bench's own
page, chosen by `--auto-select-tab-capture-source-by-title`. A WINDOW could not be targeted (Chrome ignored the title flags, and
`--use-fake-ui-for-media-stream` picks a screen), and one attempt shared the ENTIRE screen for about a minute before it was
noticed: it was stopped at once, the live ended and deleted, the screenshots deleted, and the entire screen is never shared again.

| Step | Verdict | What was seen |
| --- | --- | --- |
| 1. Scenes camera, screen, screen + camera, side by side (since removed), "Je reviens", back: no gap, no restart | **`PASS`** (bench; the bell and push half not taken) | Every click changed what the viewer saw within one buffer (a screenshot per scene: the shared tab, the tab with the round camera overlay, the two side by side, the "Je reviens tout de suite" card, then the tab again). The viewer's player stayed `playing` on ONE live, its `currentTime` advancing as the wall clock, the video `1280x720` throughout. The studio logged each switch (`scene screen -> screen-camera: switch`). A dismissed picker was not tried (the flag skips the picker) |
| 2. Overlay: four corners, three sizes, round and rectangle, the keys | **`PASS`** | Dragged to each corner, it snapped on release (`snapped to top-left`, `top-right`, `bottom-left`, `bottom-right`); the three sizes and the two shapes each logged and showed on the viewer; ArrowLeft and ArrowUp moved it a corner each, and Enter twice cycled clockwise. Each CDP mouse drag took about 70 s of rig time (not explained, not measured against the app) |
| 3. Microphone muted then back, camera off then back | **`PASS`** (the camera light is the owner's) | `microphone muted` / `microphone on`, `camera off` / `camera on` logged; with the camera off the viewer saw the "Caméra coupée" disc in the overlay's place, and the camera came back. The tone was not listened to (the viewer was muted) and the camera light cannot be read on a synthetic camera |
| 4. The shared window resized twice | **`PASS`** (a tab; a real window not taken) | The window was resized to 1200x700 then 760x950 with the shared tab in front: the viewer's picture re-letterboxed to the new aspect each time (the tab's own text read `1184x549` then `744x799`), no streaks, the video stayed `1280x720`. A window not in front does not report its new size until it is brought forward, so the resize was read with the shared tab in front |
| 5. The tab hidden more than five minutes | **`PASS`** (the owner's machine's cost is not this one's) | The live tab `hidden` for 5 min 48 s while the shared tab was in front: the viewer's `currentTime` advanced 58 s per 58 s of wall time and the picture moved. The console printed `[LIVE-STUDIO] drew 900 frames, X ms each on average` every 30 s, twelve lines in the window, X between 0.94 and 1.27 ms (this workstation, screen + camera scene) |
| 6. Stop sharing | **`PASS`** (the bar's button is the owner's) | The shared tab closed (the `ended` event the bar's button fires): the studio logged `the screen share ended outside the app - scene screen-camera -> pause`, the broadcaster showed "Le partage d'écran s'est arrêté : le live montre « Je reviens »...", the viewer saw "Je reviens tout de suite", the live did not end and the camera was not shown. A new tab and a click on "Ecran" asked again and the viewer saw the fresh capture |

No defect was found. **Left to the owner** (the entry): the real picker and a real window, a real window resized, the bar's own
"Arreter le partage", the camera light, how a drag feels, and one live in the bell with one push on a phone.

## 1.7.0-alpha.2

**2026-11-15 (the sitting ran past midnight), the bench readings of `v1.7.0-alpha.2` (build `100700002`, dev answering it): Mi 9T `canari-test-alpha`, iPhone 12 `canari-test-gamma`, the `delta` web seat (CDP 9227) as the sender.** Evidence is kept out of the repo, in `sitting-1700a2/` of the harness directory.

**How each build got there.** iPhone: TestFlight offered `1.7.0 (100700002)` about 100 min after the release run, taken with "Update". **Mi 9T: SIDELOADED, not the Play delivery.** The install carries no installer (`installerPackageName=null`, as since `1.6.3`), so Play offers it nothing; the release `app-universal-release.apk` went over alpha.1 with `adb install -r` (`firstInstallTime` unchanged, so the same device; `versionCode` `100700002`). It is a reading of the same binary, not of the Play path. The iPhone store build's WebView is not inspectable, so every iPhone reading is a WDA screenshot or touch, never a console line.

| # | Reading | Mi 9T | iPhone 12 |
| --- | --- | --- | --- |
| 1 | App icon (#3643), home screen next to the neighbours, against `icon-study-1115/` | **READ.** The bird fills about two thirds of the disc and sits fully inside the round mask: no clipping at the wings or the tail (`mi-drawer.png`) | **READ.** The bird is visibly larger than in the study crop and well inside the tile (`iphone-page2.png`) |
| 2a | A tap on the inline chat video opens the viewer, never toggles the sound | **READ**, centre tap (`mi-viewer.png`); the viewer opened with its sound icon on. Only the centre was tapped | **READ**, a tap near the top-right of the tile opened the viewer (`ip-viewer.png`), so "anywhere" holds there; sound icon on in the viewer. "Did not toggle the inline sound" is read from the viewer icon, not from a media element (no console) |
| 2b | The seek line follows a finger | **READ** with synthetic CDP touch events (not a finger): down near the left end, dragged to 69 % of the width, `currentTime` 4.8 s then 24.1 s of 35 s | **READ** with a WDA drag (40 to 250 pt): the progress bar ended at about 64-68 % (`ip-seek.png`) |
| 2c | One glyph at a time around a pause; glass at a transport glyph | **READ** on a 14 s `screenrecord` at 20 fps over the pause (`mi-pause.mp4`, `mi-pausezoom.png`): the pause glyph fades in and out, one empty frame, then the play glyph fades in; never two in one frame. The glyph is translucent with a soft halo | **READ** at about 6.5 fps (14 WDA screenshots, `ip-pause-sheet.png`): the same order, one glyph per frame, the pause bars blurred behind the glass. A screenshot cadence: an overlap shorter than 150 ms could hide between frames |
| 2d | Compared with posts and CanaReels | **NOT TAKEN** side by side; the post video shows its own mute control at rest (`mi-feed2.png`) | **NOT TAKEN** |
| 3a | Back arrow, feed to association chip, then the arrow (#3648) | **NOT TAKEN as written**: the alpha feed holds no association post, so there was no chip. The mechanism was read from a profile instead: profile, tap an association, the arrow (labelled "Retour : Associations") landed on the PROFILE, the Android hardware Back did the same, and the next Back reached the feed. **The restored feed offset was 1726 css px against 1500 left, about 226 px lower** ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)) | **READ.** Organisations tab, scrolled a third of a screen, tap the chip of a post, then the header arrow: it landed on the feed at the SAME post, at the same height (`ip-after-arrow.png`) |
| 3b | Controls: a cold open of an association then the arrow; a notification's association then the arrow | **NOT TAKEN** | **NOT TAKEN** |
| 4 | Push registration (#3649) | **READ.** One `[PUSH_REGISTER]` `platform=android` at the unlock after the update, no `[PUSH_MISSING]` seen; a DM from the delta seat with the screen off posted a notification 0.23 s after the send (`dumpsys notification`, `when` against the send stamp); gateway line `FCM sent batch pushed=1` | **READ.** One `[PUSH_REGISTER]` `platform=ios` (`voip=set`); a DM sent with the app on the home screen put the badge "1" on the Canari icon (`ip-push.png`); gateway line `FCM sent batch pushed=1`. The banner itself was missed (the tree was read 5 s after the send), so the reading is the badge and the server line |

The same dev window also logs `No push token for` several other devices and one `[PUSH_COVERAGE]` warning for `1.6.12-alpha.2` Android builds with no registration: other bench installs, counted not named, and neither is this phone.

**Not re-read on alpha.2:** the reply swipe (#3605) and the turn frame hold (#3626), both read on alpha.1.

**Two things seen on the way, not filed as defects.** (1) On the iPhone the post of a paysage reel showed "Cette video ne peut pas etre lue sur cet appareil" after the app came back from the chat viewer, where the same post had played minutes earlier (`ip-org.png`); one screenshot, not reproduced. (2) A bare `adb input swipe` that STARTS at x = 80 px on the Mi is the system's edge gesture: it left the app and raised the identity provider's "signed out" page in a custom tab, yet the session was alive when the app was reopened (PIN gate only). The seek drag was redone with touch events inside the page.

**Does anything block the 1.7.0 stable?** Nothing found here blocks it. Still unread: the Android feed-to-association route, the two arrow controls, and the side-by-side look with posts and CanaReels. The scroll offset after a Back is filed as a P3.

## The Mi 9T readings of 2026-11-16, the owed rows (`1.7.0-alpha.2`)

`1.7.0-alpha.2` on the Mi 9T (release APK sideloaded earlier, `versionCode` `100700002`), dev estate, the `alpha` account, CDP on
the phone and `adb logcat`. Peers: the `beta` web seat (W2) for the deploy drill and the `alpha` web device W3 (minted by
`newdevice.mjs`, so a SECOND device of the same account) for the new-device and background-Welcome rows. Evidence (screenshots,
logcat, the drill logs) is outside the repository, in `sitting-mi-all/` of the harness directory. Fixtures written to dev are in
`WRITTEN-IDS.txt`. **Two limits met all through the sitting:** the lens of the phone is covered (both cameras draw black), and a
bare `adb input swipe` was refused by the session's policy, so nothing that needs a held press (the video shutter) was taken.
**Camera permission:** the app's `CAMERA` permission was found NOT granted at the start (the camera log said
`cannot open camera "1" without camera permission`, so the live sheet's Start was greyed for that reason, not for a suspension);
it was granted with `pm grant` and the app restarted before the live readings below.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Pre-live screen says a suspension (entry deleted 2026-11-16, every half read) | **`PASS`** (French; the `/admin/moderation` cuts still owed) | Control, good standing, camera granted: "Passer en direct" with "Demarrer le live" ENABLED. Two `live_cuts` fixture rows (strikes 1 and 2, the second dated the day before, as the web reading did): the sheet reads "Vous ne pouvez plus lancer de live jusqu'au 15 decembre." with "Reessayer" beside it and Start greyed; rows deleted, the next open shows no line and Start enabled again. NOT read: English on the phone (the web seat read it), the two cuts through `/admin/moderation`, and the `[LIVE] standing` / no `[LIVE] start` console lines (a release build prints no console to logcat) |
| Stricter script policy, Mi console half (entry deleted 2026-11-16, every half read) | **`PASS`** (Mi half) | A `securitypolicyviolation` listener on the page, then ten routes by SPA navigation (feed, communities, notifications, calendar, forms, bookings, shop, dashboard, settings, chat), a chat video opened in the viewer and the GIF picker opened and loaded: 0 violations, nothing in logcat. The embedded app is served from `tauri.localhost`, so the edge's injected script (the one violation the web seat saw) never reaches it. Not driven: the PDF viewer, a trombinoscope export, and a document RELOAD under the listener |
| A new-device alert is posted once ([entry](backlog.d/reading-owed-the-new-device-alert-posted-once-on-the-mi-9t.md)) | **`PASS`** (first half) | App killed (no process), `newdevice.mjs --device W3` added a device to the account: `CanariFCM: decryptProto: 1 new device(s) on this account - local notification`, the shade row "Nouvel appareil / Un nouvel appareil a ete ajoute a votre compte...", ONE posting line in the whole window, no `[DEVICE_NOTICE] marker ... not written`; the app opened afterwards raised no second one. NOT read: the heal commit naming an OLD device right after an update and before the first open (the update is past) |
| PK2, a group created by the account's other device while the app is dead (entry deleted 2026-11-17)) | **`PASS`** (Mi half, partly) | Google's push connection checked up first (`MCS_HEARTBEAT`, `connected=`), the app dead, W3 created a group and wrote into it: `isWelcome=true ... background join`, `processReceivedWelcomeBackground: group joined`, `markMembershipActive: HTTP 201`, then the message from the other device was silent (`FCM silent from self`). Cold start: the group is in the list with its first message, no restart needed. logcat holds no `LOST frame` and no `Message for absent conversation` (the JavaScript console lines are not in a release build's logcat, so that absence is weak). Checks (a), (b) and (c) of the entry were NOT taken |
| Follow suggestions, the Mi rows left (entry deleted 2026-11-16, every half read) | **`PASS`** (every Mi row) | Staged on dev: three of `alpha`'s association follows removed (restored after), a post of `gamma` (a person `alpha` does not follow) with three reactions written as fixture rows (deleted after). **The banner:** with 4 follows Pour toi opens on "Suivez des comptes pour remplir votre fil" with a card row. **A "Suggestion" post:** Pour toi shows the fixture post with the meta line "A l'instant - Suggestion - Suivre". **A request from a person's post header:** "Suivre" there toasted "Demande de suivi envoyee a Canari Test Gamma" and a `user_follows` row `pending` exists (deleted after). **Campus:** the same post is listed there with NO "Suggestion" mark |
| Overlays by open order, Mi rows (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **`PASS`** (part) | From a CanaReel viewer the comments sheet sits above it, and the GIF picker opened from that sheet is above both (screenshot); Escape closes the picker first and leaves the sheet and the viewer as they were, then the sheet, then the viewer. In the composer dialog the event picker ("Lier a un evenement valide") is a sheet above it. Not read: the comment REPORT dialog (no comment of another account on a reel), the message-actions sheet and an emoji picker over a reel, a confirmation raised from a modal (closing a composer with a draft asks nothing: it keeps a draft), the guided help over a quiet app, the toast over the stack |
| Sharing into Canari, the Mi leftovers ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **`PASS`** (part) | A SEND intent with a `file://` stream is refused (`scheme 'file' is not content://`) and a `content://` stream without a read grant is refused (`SecurityException`): the share is dropped and reported. With a granted `content://` stream a PDF ("mi-all-doc.pdf") and then a video are copied, the picker "Envoyer a..." lists the conversations most recent first, and the pick stages the file in the composer ("1 fichier en attente"; two shares in a row, "2 fichiers"). **A second share while the first waits:** a video share then a PDF share before any pick: the picker held the PDF, and only the PDF was staged. **S5:** with `android.intent.extra.shortcut.ID` the share is logged `suggestion=true` and the picker opens with that conversation first and selected (nothing sent). **The toggle:** `dumpsys shortcut` lists 5 `c:<id>` share targets; Settings > Preferences > "Suggestions dans le partage" OFF removes all 5 (`ShareTargets: clear: 5 target(s) removed`), ON puts 5 back; the `chat_<id>` conversation shortcut stays. Not read: a sign-out, a second account (neither can be driven without an identity-provider sign-in), the first share's copies leaving the disk (a release build refuses `run-as`) |
| Alpha.2 rows, the feed-to-association chip and the two arrows | **`PASS`** | A post published AS an association is in the feed. Feed scrolled to 500 css px, a tap on an association name in a card header, then the header arrow ("Retour : Associations"): back on `/posts` at 474 px (26 px above where it was left, not the 226 of the profile route filed earlier). The Android hardware Back (`KEYCODE_BACK`) did the same. A COLD open of the association (full navigation, no history): the arrow goes to the associations list. Not taken: an association opened from a notification |
| Alpha.2, flat versus glass look | **NOT TAKEN side by side** | The chat viewer's paused play glyph is white with a soft halo (crop kept), the post's mute glyph and the CanaReels rail glyphs are flat white with no disc. The CanaReels viewer's own pause glyph was not caught on a frame |
| `Back` at the root goes to the background (#3544) | **`PASS`** | Four warm relaunches then Back at the root: `MainActivity: Back at the root with no history on API 36 - moving the task to the background`, the process kept (same pid), the launcher in focus, no `onDestroy`; 0 `FORTIFY` lines. The `FORTIFY` line itself cannot be provoked from Back any more, and no other exit path could be taken from here |
| A deploy's `502`/`503`/`504` is "not now" ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)) | **PARTIAL** | `serve-dev.yml` is a `workflow_call` library and cannot be run by `gh workflow run`; the drill was a rolling restart of dev's `chat-delivery-service` and `chat-gateway` containers (4 s), then a 38 s stop of `chat-delivery-service`, with the Mi sending a DM text to `beta` every 2-8 s (22 then 14 texts). All 36 arrived on the `beta` seat exactly once, none missing, and no "Echec", "Non confirme" or "En attente du serveur" was on the Mi's screen afterwards. **The edge showed no 502/503/504 line in those windows** (the grep was empty; the edge may not log them), so the status path itself was not shown, only that a stop did not surface as a failure. Salon texts and the production deploy were not taken |
| Birthdays, the ring ([entry](backlog.d/reading-owed-birthdays-on-profiles-3180-first-stable-v1-6-9-birthdays.md)) | **PARTIAL** | `beta` given today's birthday (visibility `followers`, `dateSetAt` two days back, because a date counts from the next Paris day): after a reload the Mi shows the gradient ring on `beta`'s avatar in the conversation list and on the profile, with "16 novembre" and "C'est son anniversaire aujourd'hui" for `alpha`, who follows `beta`. **The non-follower case:** the follow removed (restored after), the same profile draws the ring and "C'est son anniversaire aujourd'hui" with NO date line, and the button is "Suivre". NOT read: the ring on initials, the morning notice (below), "gone the next day" |

**What needs a time the bench cannot wait for.** The morning notice runs at minute 13 of every hour and does nothing before 08:00 Paris:
the read is **08:13 Paris today or later**. `beta`'s row is left staged for it (`lastAnnouncedOn` null, `alpha` following), so a sitting at
08:15 Paris reads the shade row, the bell row and, with `Anniversaires` off, no push. Delete the row afterwards.

**Not staged, and exactly why:** the CanaReels composer on real content (lens covered; the shutter's video needs a held press the
session refused), "Voir plus" with a just-overflowing caption (needs a reel uploaded with one) and with no bottom inset (the
navigation mode did not change through `settings`, MIUI keeps the gesture bar), the seeds-mirror reading (needs a `>= 1.6.6`
build from before 2026-11-07 installed after an uninstall, two accounts enrolled on the install and a sign-in at the identity provider),
the history ask (needs a web seat joining a community after its history), nicknames and the institution phone half (an institution
reel and a fourth account), the first-contact reading (no account pair without a conversation), and the sealed-caches legacy pass.

## The Mi 9T readings of 2026-11-16, readings-ready sitting on `1.7.0-alpha.5`

Mi 9T, `1.7.0-alpha.5` (`versionCode` `100700005`), dev, `alpha` (the `beta` web seat on CDP port 9301 as the peer); the console was read from the in-app log ring (`CanariDBLog` over CDP, after a home press that flushes it) and `adb logcat`. `POST_NOTIFICATIONS` was found NOT granted at the start (the app asked "Activez les notifications") and was granted with `pm grant`. Evidence is outside the repository, in `sitting-mi-ready/` of the harness directory; fixtures written to dev are in `WRITTEN-IDS.txt`.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| A history ask answered "I hold nothing" (entry kept) | **`PARTIAL`** | Joining HOLD1116 from `beta`'s invitation logged no history ask (a join hands the phone the current session, and the ask is made only while no seed is held), so no ask-answer-record was produced on it. Three cold starts (one with Wi-Fi and data off, two online) asked nothing again; the ring's 15:23 launch holds one ask per answerer for another community, each answered "holds nothing", ending `final at distribution epoch 8`. HOLD1116 deleted by `beta` through the product |
| A FIRST message from someone with no conversation, the INVITATION variant (entry deleted 2026-11-16, every half read) | **`PASS`** | `alpha` left HOLD1116 (Quitter la communaute), the phone's process was killed (`am kill`, proven dead), and `beta` invited `alpha` from the community's member panel. 8 s later the shade held "Canari Test Beta - vous a invite a rejoindre << HOLD1116 >>" (`decryptProto: success type=system chars=38`, `showMessageNotification ... shortcut=true`); the community's key group was joined in the background (`isWelcome=true`, `processReceivedWelcomeBackground: group joined`, `markMembershipActive: HTTP 201`). A tap on the row (Android-MCP selector click) opened the app on `/chat`; after the PIN gate the DM with `beta` was open and the invitation card ("Rejoindre la communaute") was already in it, with no restart. `builtBy` not read. A first attempt was lost to a failed `uiautomator` dump (the row was consumed with no landing read) and repeated |
| Stricter script policy, the trombinoscope export on the Mi (entry deleted 2026-11-16, every half read) | **`PASS`** | A `securitypolicyviolation` listener on the page, then the association list's "Trombinoscope" on a list's members page: "Generation..." then the system save dialog for "Liste Fictive 2026.pdf"; saved (a 179 546-byte file, deleted from `Download` afterwards): 0 violations |
| Guided help over a quiet app (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **`PASS`** | "Revoir la visite" in Settings > Preferences drew "Bienvenue sur Canari 1/6" over the feed, wrapper `z-index` 200, the bubble the topmost element at its centre; "Passer" closed it |
| The toast over the stack | **NOT read** | "Texte copie" drew at `z-index` 310 and was topmost, but the message-actions sheet had closed before it appeared |
| Seeds mirrored before the writer label, step 5 | **NOT TAKEN** | Needs a throwaway account deleted from Settings; none exists and `alpha` is not to be deleted. The push-writer steps are deleted under decision (20) |
| "Modifier les pseudos" item 5 (older build) | **NOT TAKEN** | Needs an uninstall and a fresh sign-in; not reached |
| Sharing into Canari (sign-out, second account) | **NOT TAKEN** | Not reached; the copies-leaving-disk half is deleted under decision (20) |
| PK2 (a), (c) | (a) deleted under (20); (c) **NOT read** | See the entry |
| CanaReels edited PHOTO take [entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning) | **`PASS`** (emoji overlay) | Composer camera, short shutter tap, "Modifier la photo ou la video", an emoji, "Suivant": a 718x1278 attachment with the emoji burned in; text typed but not confirmed; not published |
| Sealed caches, "file opened on the other phone" and the new-backup notice | **NOT TAKEN** | Not reached; the Mi legacy pass is deleted under (20) |

**Upgraded to `1.7.0-alpha.6` (`versionCode` `100700006`, `adb install -r`, Play Protect answered "Ne pas envoyer", the account and enrolment kept, PIN gate then unlocked).** The alpha.6 rows read on the Mi in this sitting:

| Reading | Verdict | What was seen |
| --- | --- | --- |
| "Server already unreachable" once per spell | **`PARTIAL`** | Wi-Fi and data off, six rounds of in-app navigation over about 2.5 min, then back on: the ring holds ONE `[CONNECTIVITY] server unreachable (transport failure)` (17:03:26), then `browser reports online`, `server reachable again`, `probe answered (online event, attempt 1)` (17:06:13), and NO `(server already unreachable)` line at all. A repeat is one only a stalled request raises; the navigation made none, so the "once, not once per request" half is NOT shown |
| A salon message before its seed raises its badge (5 trials, gap under 300 ms); the salon invitation notice live and after reload; the live viewer top bar (longest name); the on-air top row screenshot; the in-session join's private-salon badge | **NOT TAKEN** | Each needs a second seat acting inside a sub-second window or a live with the longest bench name, not reached in this sitting |

**Traps met.** `leave.mjs`-style helpers built on `openCommunity` do not work on the Mi's mobile layout (the community bar has no picker): tap `[aria-label="<name>"]` and `[aria-label="Parametres de la communaute"]`. A full navigation re-arms the PIN gate (`pin.mjs --device A1`). `phone.mjs tapNotification` died on `uiautomator dump` ("Killed") and the shade was then tapped with `mcp__android-mcp__ClickBySelector` on the row's text. The notification-permission prompt covers the community bar until "Plus tard" is tapped.

Dev data written: community HOLD1116 joined by `alpha` (invited by `beta`), left and re-invited once, then deleted by `beta`; no other write.

## The Mi 9T readings of 2026-11-16, second sitting (`1.7.0-alpha.2`)

Same phone, build and account as the sitting above (Mi 9T, `1.7.0-alpha.2`, dev, `alpha`), CDP on the phone, `adb logcat` and `adb screencap`.
Peers: the `delta` web seat (the liker, the commenter and the receiver of the drill's texts). Evidence is outside the repository, in
`sitting-mi-next/` of the harness directory; the fixtures written to dev are in `WRITTEN-IDS.txt` and all are removed again except the
posts other sittings use. **Two corrections to the sitting above.** (1) A held press IS possible: `holdAndSlide` in `cdp.mjs` presses the shutter
as a touch through the WebView (3.5 s hold = a 3 s video; the lens is covered, so the take is black); only a bare `adb input swipe` was refused.
(2) To read an institution's publish step the `alpha` account was made a member of the institution "Ecole Fictive" by one
`association_members` row (deleted afterwards); the account then offers the institution under "Publier en tant que".

| Reading | Verdict | What was seen |
| --- | --- | --- |
| CanaReels "Voir plus", the just-overflowing caption (entry closed 2026-11-16) | **`PASS`** | Gesture navigation (`--safe-area-inset-bottom` 24 px). A 125-character caption fits two lines whole on this phone (no toggle); a 153- and a 160-character caption overflow: collapsed it ends "texte..." with "Voir plus" at `top` 801 / `bottom` 815 CSS px over the seek slider (`top` 829 / `bottom` 861), a 14 px gap; a tap on it reads "Voir moins" at the same place, the caption growing UPWARD to three lines clear of the author row (`adb screencap`), a second tap restores it, `scrollTop` of the viewer stays 0. **The seek line still seeks, with the caption expanded:** taps at 11, 65, 88 and 97 percent of the width of a 3.05 s reel moved it to 0.41, 1.98, 2.70 and 3.01 s (targets 0.34, 1.98, 2.68, 2.96): the far-right tap that read no jump on 2026-11-15 works. NOT read: a phone whose bottom inset is really 0 (this one reads 24 px, 49 px with three buttons) |
| The institution reel publish step ([entry](backlog.d/reading-owed-an-institution-chooses-each-post-s-spaces-and-public.md)) | **`PASS`** | A reel taken in the composer ("Ouvrir la camera", shutter held), "Suivant", then "Publier en tant que" lists "Institutions: Ecole Fictive". Picked: the "Rayon d'action" box with Espaces vises (two campuses, their formations, "Toute une formation") and Public (Tous / Etudiants / Personnel), nothing pre-selected, the hint "Choisissez au moins un espace et un public pour publier." and "Publier" greyed (`reel-publish-picker-empty-dark.png`). With the Saint-Etienne campus and "Etudiants" ticked the hint reads "Seuls les etudiants des espaces coches et les membres de Ecole Fictive le verront." and "Publier" is enabled; published, the post row carries `reachPublic = students` and five Saint-Etienne spaces |
| The edit form with its chips ([entry](backlog.d/reading-owed-an-institution-chooses-each-post-s-spaces-and-public.md)) | **`PASS` drawn, `FAIL` saved** | "Modifier le post" on that reel opens the form with the saved chips ticked (five spaces, "Etudiants") and the hint, dark and light (`edit-form-light.png`). **Saving a changed caption answers `PATCH` -> 400 and the form shows "Impossible de modifier le post"**: the form sends the reel's own video as `media` and the server refuses it. Filed as a P2, fixed in #3670 and read `PASS` on `1.7.0-alpha.5` (entry deleted) |
| The chip on a card and in the CanaReels viewer, light and dark | **`PASS`** | "Etudiants - 5 espaces" beside the age in the reel's viewer footer (gamma's staged institution reel and the sitting's own), and on the post card in dark and in light, legible in both |
| Overlays: the comment report dialog over a post's comments sheet (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **`PASS`** | A comment by `delta` on `alpha`'s post, "Commenter" opens the sheet (wrapper `z-index` 200), "Signaler ce commentaire" opens the dialog (202) drawn whole above it with Spam / Harcelement / Contenu inapproprie / Autre; "Annuler" closed the dialog only |
| Overlays: the message-actions sheet | **`PASS`** | A held press (900 ms) on a text in a DM: the reaction row and the actions row (reply, forward, copy, share, pin) draw above the thread, the composer and the header, the page dimmed behind. Not readable: over a reel (CanaReels in chats are not flipped) |
| Flat versus glass look, side by side | **`PARTIAL`** | In the chat video viewer, one frame while a finger drags the seek line: the resting speaker is a bare white glyph with no disc, and the time bubble "0:27" is a dark pill with a rim (the transient glass), seek line and thumb in brand yellow (`fg-drag-bubble.png`). The play/pause pop (600 ms) was not caught on a frame and the staged video is black, so the glass's blur over moving pixels is not judged |
| A first message from someone with no conversation yet (entry deleted 2026-11-16, every half read) | **NOT TAKEN** | The rig signs in four accounts; `alpha` has a DM with each of the other three, so no pair is without a conversation, and the fifth dev account has no rig credentials. Nothing was deleted to make one |
| A deploy's `502`/`503`/`504` is "not now", Mi DM half ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)) | **`PASS`** | Dev's `chat-delivery-service` container stopped 41 s (01:39:40Z to 01:40:21Z) while the Mi sent a text to `delta` every 6 s (7 sends). **The status path was exercised: the edge's access log holds, for the phone's own requests (`tauri-plugin-http`), four `POST /api/mls/send` -> 502, ten `GET .../user-members` -> 502 and five `POST /api/presence` -> 503** (the page's own `fetch` saw only the presence 503: the send runs in the native HTTP client). The screen read "En attente du serveur..." during the stop and never "Echec" or "Non confirme" (scanned after every send and 20 s after the end). After the restart the held sends went out in a burst (five `201` at 01:40:34-35Z), and the `delta` seat reads texts 1, 3, 5, 7, 9, 11, 13 exactly once each, its list showing 7 unread. NOT read: the salon half and the iPhone |
| Campus trends: the crossing push, "Aimee par" and the day cap ([entry](backlog.d/reading-owed-campus-trends-and-the-daily-cap-wp-8-wp-10-and-the-quieter-batch.md)) | **`PASS`** (Mi rows) | `delta` (not among the nine fixture reactors, `alpha` follows it, "Partager mon activite" set on for the sitting) liked "Trend probe A" on a web seat: the post crossed `TREND_THRESHOLD` 10 and `alpha` was in the ledger (17 readers, the four bench accounts among them, each with one `campus_trend` bell row). **The account that rings on the Mi is `alpha`**: the app backgrounded, the push "Suggestion : Trend probe A 1700" with the body "Aimee par Canari Test Delta" (`CanariFCM showSimpleNotification type=social channel=canari_social`, one line, `trend-shade.png`), and the bell row "Suggestion : Trend probe A 1700 - aimee par Canari Test Delta" (meta `likedBy` the id of `delta`, `others` 0). The push setting "Notifications push de suggestions" is opt-in and had to be turned on from the Mi first (and was turned back off). **The second crossing the same day pushes nothing:** `delta` then liked "Trend probe B": the post was stamped (`trendAnnouncedAt` set, 10 engaged) and the ledger holds 0 rows for it, no push on the phone. NOT read: the fourth counted push reaching the bell only, the Recents order |
| The CanaReels composer on real content (lenses uncovered) | **`PASS`** | "Ouvrir la camera" shows a live rear-camera viewfinder (cables and a desk, `composer-lens.png`); a 3.5 s hold of the shutter (`holdAndSlide`) records a 3.04 s, 718x1278 take that previews with the real picture and "Suivant" (`composer-lens-after-hold.png`). Discarded with "Supprimer et refilmer" then "Abandonner", nothing published. NOT read: the front camera, publishing real content |
| Real deploys under a sending phone, `1.7.0-alpha.3` and `1.7.0-alpha.4` (same entry as the stop drill) | **`PASS`** | The Mi (still on the alpha.2 APK) sent a text to `delta` every 6.6 s across each redeploy of dev: 80 sends during alpha.3 (02:2xZ to 02:37Z) and 90 during alpha.4 (to 04:33Z), none labelled failed or unconfirmed on screen. The old nginx's access log followed live during alpha.4 holds 27 sends, all `201`, and no 5xx reached the phone. The edge itself did see the swap: its error log holds `connect() failed` to the old upstream, and four access lines carry `ust=502, 201` (the first upstream refused, the retry to the other answered 201), so the window was real and the edge hid it (`drill-real-deploy*.log`, `edge-follow-alpha4.log`). **Builds:** the server side of each reading was dev at the moment of the reading (alpha.2 until the alpha.3 cut, alpha.3 and alpha.4 after); only these two rows were timed to a specific deploy. The phone was the alpha.2 APK throughout |
| The morning birthday notice ([entry](backlog.d/reading-owed-birthdays-on-profiles-3180-first-stable-v1-6-9-birthdays.md)) | **`PASS`** | `beta`'s birthday set to today on dev, `alpha` following it. At 07:16Z (08:16 Paris, app backgrounded) `dumpsys notification` holds one `fr.emse.canari` notification on channel `canari_social` titled "C'est l'anniversaire de Canari Test Beta" with the text "Souhaitez-lui un bon anniversaire"; `lastAnnouncedOn` of the row reads the day's date (`birthday-shade.png`, `birthday-lockscreen.png`). The fixture row was deleted afterwards. NOT read: the in-app tap-through, the opt-out |

**Harness traps met.** `cdp.mjs click "text=..."` scrolls the element into view; inside the reel viewer (a fixed `overflow-hidden`
container holding two reels) that moved the viewer's `scrollTop` to 335 px and read as a displaced reel and an overlapping caption that the app does not
have: a coordinate tap (`clickAtPoint`) does not, and measured `scrollTop` 0 throughout. `Page.captureScreenshot` drew the expanded caption's block clipped
where `adb screencap` showed it whole: judge a layout on `screencap`. `fill` on a contenteditable composer appends to its content.
A click whose target moved because the keyboard rose answers "click missed its target": send it again.


## The iPhone 12 batch 6 readings of 2026-11-14

TestFlight `1.6.12-alpha.2` (About reads "Canari version 1.6.12-alpha.2"), dev estate, bench accounts
gamma and delta, driven over WDA (`tools/ios-device`), native lines from `pymobiledevice3 syslog live`
(processes `Canari` and `CanariNotifications`), the sender a harness Chrome. Evidence is outside the
repository. The bench iPhone has no passcode and no SIM; Wi-Fi was turned off for one row and back on.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Status bar and home indicator under the glass chrome | **`PASS`** | The clock, signal and battery stay legible over the feed, a DM and a salon; the glass tab pill ends at 823 pt and the composer at 810 pt, above the indicator (about 833 pt on the lock screen; `safe area ... bottom 34 pt` is published) |
| PIN gate at the largest standard text size | **`PASS`** | At XXXL (`DYNAMIC_TYPE` 0.545, held through `pymobiledevice3 developer accessibility settings set`, which reverts when the process ends) "Saisie manuelle" and "PIN oublie ?" sit under the sticky Unlock at first; one scroll of 126 pt brings them clear of it with the four dots still on screen |
| Left-edge swipe over a sheet and over a gate | **`PASS`** | Over the Nicknames bottom sheet one swipe closed the sheet and left "Conversation info" open; over the PIN gate nothing moved. Observation: the "Conversation info" panel itself (a side panel, not a `Modal`) does not close on an edge swipe |
| Rear lens preview | **`PASS`, dark scene** | Front and rear show the same rounded card (225-2305 px high, edge to edge) over the blurred backdrop, and the rear scene reaches the card edges. The phone lay flat, so the rear image is dim |
| DM ending in a tall card, keyboard up (3 rounds) | **`PASS` geometry** | "+" and "Envoyer" both at y=487 pt, header at y=55 pt. The log line and the salon are not read (entry deleted, below) |
| Sign in as a different account on a live process | **`PASS`** | gamma signed out and delta signed in without a relaunch: the PIN gate is shown, the previous key is not reused |
| One MLS state per account, A -> B -> A -> B | **`PASS`, lines not read** | gamma, delta, gamma, delta: each sign-in meets its own PIN, then opens its own conversations and decrypts them. The `[MLS_ACCOUNT]` lines are app-log lines, not in the syslog, and a TestFlight WebView is not inspectable |
| R1a. Extension lines in clear | **`PASS`** | `[CanariNSE] didReceive type=message`, `message shape isGroup=false`, `applyBadgeCount: badge=1`, `outcome=decrypted cause=- stage=attach peakMB=3`, every value readable, 4 of 4 pushes to the killed app |
| R1b. Plugin lines in clear | **`PASS`** | `[CustomTabsPlugin] openCustomTab: presenting a session`, `session completed - re-dispatching the callback to the app scheme`, `callback re-dispatched`, in `Canari{Canari}`, none `<private>` |
| R2. `push_context.json` follows an account switch | **`PASS`** | gamma -> delta in the foreground, `terminate`, DMs to delta: the lock-screen banner reads the sender and the text, and the line is `outcome=decrypted` (3 of 3) |
| R3a. No sandbox refusal | **`PASS`** | No `kern.bootsessionuuid unreadable` from Canari in 4 runs |
| R3b. A marker from before a reboot | **deleted, cannot be provoked** | One run lasts about 250 ms (`peakMB=3`); no power-off can be landed in it |
| iOS no longer aborts on an accessibility-tree read | **`PASS`** | `[CanariPush] APNs token received (32 bytes) -> FIRMessaging` after `registerForRemoteNotifications`, and `became active: app delegate is the kept-alive one`, with the tree read hundreds of times in the same sitting |
| Silent frames: hook and banner clear | **`PASS`** | `[CanariPush] remote notification hook installed on AppDelegate (chained=0)`; a DM raised a lock-screen banner while the app was backgrounded, and reading the message on the same account's web client removed the banner within 15 s with the app still in the background |
| Reaction-failure toast | **deleted, cannot be provoked on this bench** | Wi-Fi off: the pill stays and no toast, in a DM and a salon (the reaction is held offline) |
| Waiting share locked with the device (steps 1, 3, 4, and a cold start with the PIN gate) | **`PASS`** | Read with a temporary device passcode on the bench iPhone. Cold launch: `[CanariShare] launch sweep: 0 orphan share(s)`, no `deferred`. A Safari share to Canari waited while Canari was killed and the phone locked for over 10 s with two pushes arriving (notification cells on the lock screen, one banner with sender and text after unlocking); the next launch logged `share imported (launch)` and `a share waits (launch) before the WebView`, no `dropped`, no `unreadable`, no `513`; after the PIN gate the `Send to...` picker was offered at once. Steps 2, 5, 6, 7 are not readable on a store build or cannot be provoked (the copy-protection line is a web `[SHARE]` line, a store build exposes none; a large iCloud video mid-capture; deleted with that reason, owner directive 2026-11-14). The bench passcode could NOT be removed by the agent: turning it off asks for the Apple ID password, so the owner removes it |
| Share in, Safari URL | **partial `PASS`** | Card, banner, tap opens the picker warm; the suggestions row lists four conversations ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) |
| Emoji pictures, rows 1-3 on the iPhone | **`PASS`** | Seven emoji kinds all drawn as pictures, flag and family one picture each |
| Salon banner for a session started while the phone was shut (NOTIF-20 NSE half) | **`PASS`** | iPhone 12 killed and locked, a second account sent one text in a salon the phone had never seen: the NSE logged `openSeedFrame: stored 1 seed(s)` then `handleChannelMessage: seed source=frame`; the lock screen showed one banner titled with the community and salon, the sender and the text; chat-delivery's `[PUSH_BLIND]` count over the preceding 90 minutes was 0 on dev (the dev server clock reads one hour behind local time) |
| Trills | **`DELETED`** | Delivery proved (6 of 6 pushes arrive with the requested sound); the sound itself is not judged (owner, 2026-11-14) |

**Entries deleted with their reason (owner directive of 2026-11-14).** R3b (cannot be provoked, above); the
reaction-failure toast (offline the reaction is held, an API refused while the phone believes itself online
needs a proxy the iPhone bench has not got; the web code is the one the Mi 9T read on 2026-10-06); the tall-card
DM (geometry read 3 of 3; the `compensating a document scroll` line is an app-log line that a store build does
not expose, and the salon shares the DM's `ChatArea` piece); the Firebase-slot row (the sender works for a
TestFlight build, the O4, TAB-1 and HEAL-NEW-5 rows live on the cross-client iOS board, not here).

**Delivery to a TestFlight build works on dev.** Pushes sent from dev reached the killed iPhone (banner
and `decrypted`) 6 of 6, so the backlog row that blames a missing development-slot APNs key concerns
the dev-signed bench build only.

**Bench notes.** An edge swipe started beyond the screen's height leaves the app for the previous app;
a WDA session left on another app answers "not running" until it is deleted; a tap on a CanaReel card
in a DM opens the viewer.

## The iPhone 12 batch 8 readings of 2026-11-14

TestFlight `1.6.12-alpha.2`, dev estate, `canari-test-gamma`; the peer is the `delta` web seat (CDP 9227);
notifications read and tapped with `tools/ios-device/ios.mjs` `nc`, `hold` and `tap` (see the notes at the end of
batch 7). Evidence is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| A comment push, app killed | **`PASS`** | NC row, `hold`, tap the card: PIN gate, then the post with the comments sheet open and the comment ringed; a banner tap did the same |
| The bell row of a comment | **`PASS`** | The post opens with the sheet open and the comment ringed |
| A comment push, app backgrounded | **`PASS`, explained 2026-11-15** | Comments 3 to 7 raised no banner because they were the daily cap (read in social-service `[NOTIFY] ... withheld`); a backgrounded reply then opened the post at the comment: [entry](engagement.md) |
| A salon mention, app killed, known author (entry closed 2026-11-15, read on the Mi 9T) | **`PASS`** | Title "nse banc communaute - #general", subtitle "Canari Test Delta vous a mentionne", body "@vous reading M mention", `TIME SENSITIVE`, the author's face |

Not staged this batch: the readings of Android-only code (the Mi 9T half of each entry stays), the F1 iPhone runs
(they need an `ios.yml` bench build with `local_url`, not a store build), the new-device notice (a gamma web seat
was not available: seat w2 is another account and seat w3 is a signed-in profile of an unknown account at a PIN gate,
neither touched), the republish request push and the co-organiser push (each needs a staged event or consent flow).

## The iPhone 12 batch 7 readings of 2026-11-14

TestFlight `1.6.12-alpha.2`, dev estate, `canari-test-gamma` (no passcode), driven over WDA
(`tools/ios-device`), traffic from `python -m pymobiledevice3 pcap`, the second seat a harness Chrome.
Evidence is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Emoji pictures, rows 6 (French), 8, 9 (entry deleted 2026-11-15, every row read) | **`PASS`** | App language French then restored; peer reaction round trip and the distinct-reaction limit; the lock-screen banner. The evidence lines were not kept as text |
| Emoji pictures, row 10 (exports) | **`DELETED`** | The agenda's PNG export draws only the selected campus and formation, so the new event was absent from it (the export's scope, not a defect) |
| Emoji pictures, row 11 (cold start offline) | **`PASS`** | Wi-Fi off, cold launch: the PIN gate, no crash; unlocking refused with "Impossible de contacter le serveur. Verifiez votre connexion puis reessayez." |
| Share in from Photos, Notes, Files ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **`PASS`** | Card, banner, and the "Envoyer a..." picker carrying the item. Notes defaults to an iCloud collaboration link: choose "Envoyer une copie" |
| A share, then a sign-out | **`PASS`** | Nothing offered after signing back in |
| Share sheet suggestion row | **not reproduced** | A pick opens the card and banner, and Canari opened by hand shows the picker with the suggested conversation highlighted. A finger tap on the banner is not read (a Notification Center banner tap does not open the app over WDA) |
| GIF relay, iPhone (entry deleted 2026-11-14, every half read) | **`PASS`** | Picker thumbnails and a sent GIF drew; an 11 MB packet capture holds zero `klipy` and 46 `dev.canari-emse.fr`; two `cloudflare-ech.com` names are the stated caveat |
| Institution post chip and composer, light and dark ([entry](backlog.d/reading-owed-an-institution-chooses-each-post-s-spaces-and-public.md)) | **`PASS`** | Picker, hint, disabled "Publier", chip "Etudiants - 5 espaces" with the spaces in its title, both themes |
| Institution event chip, reading 7 ([as built](profiles-and-access.md#an-institutions-reach-per-calendar-event-as-built-owner-2026-11-13)) | **`PASS`** | "Tous - 5 espaces" on the event detail, both themes |

**Bench notes.** Changing the iPhone language restarts SpringBoard and kills the WDA runner, and the old
`wda-daemon.py` keeps port 8100: kill it before starting a new one. The app's own theme (Settings >
Preferences > Theme) is independent of the phone's appearance. In the feed, a card's actions menu is
longer than the screen: scroll inside it to reach "Supprimer le post". `ios.mjs swipe` takes four
separate numbers (`x1 y1 x2 y2`), `long` takes `x y ms`.

**Notifications over WDA (read 2026-11-14, `tools/ios-device/ios.mjs`).** A BANNER opens the app with a plain
`tap x,y` within about 4 s of its arrival. A ROW in Notification Center or on the lock screen does not answer a
plain tap (a stack expands, a lone row slides to an "Open" button that does nothing): `ios.mjs hold <label>`
(an XCUI element touch-and-hold, 1 s) expands it into its card, and a tap on that card opens the app, while
"Repondre" and "Marquer comme lu" are plain taps. `ios.mjs nc` opens Notification Center (a W3C pull from
y=1; `swipe` does not start the gesture). A coordinate `long` press on a banner falls through to the home
screen and starts the icons' jiggle mode (`button home` ends it). The display sleeps 8-10 s after a push
wakes it and a `tree` costs about 1 s, so do wake, find and tap in ONE process, a couple of seconds after the
send. `tools/ios-device` has no README: the usage lives in the header of `ios.mjs`.

## The iPhone 12 readings of 2026-11-22 (`1.7.3-alpha.6`): the cold-start re-announce, the banners, the outage drill, the replay bar

TestFlight offered `1.7.3 (100700306)`; "Update" installed it and Settings > About read `1.7.3-alpha.6`. `gamma` on dev (English UI), `delta` on a harness web seat as sender, driven over WDA (`tools/ios-device`), syslog from `pymobiledevice3 syslog live`, the app log from `applog.mjs`. The phone arrived in landscape and was set to portrait through WDA. Evidence is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| The re-announce after a cold start (entry deleted 2026-11-26, read on `1.8.2`) | **FAIL (not fixed)** | App killed, one DM: the extension showed ONE banner; a cold launch left TWO rows for the same message. A warm resume raised two more local banners for a group message the extension had shown (three rows). The entry's ledger was never merged; #3938 and #3951 do not touch it |
| #3951 on iOS, banners go with their conversation (entry, read in full on 1.8.0-alpha.3: [readings](#the-readings-of-2026-11-23-180-alpha3-iphone-12-the-resume-from-settings-the-pushes-name-and-logo-the-banners-the-share-logos-the-ios-27-launch)) | **PARTIAL** | 1 PASS: a cold launch and a warm resume cleared nothing. 2 PASS: opening the DM in the app removed its banners, the other conversation's stayed. 3 **FAIL**: a group deleted by its peer while the app ran logged `conversation ... ended - taking its notifications down` and `cancelConversationNotification removed=1` of five delivered, but the banners the APP had raised for that group stayed in Notification Center (they carry no thread the removal matches). 4, 5 and the icon badge: unread |
| #3964, salon texts across an outage | **PASS** | `social-service` stopped about 100 s; three texts typed during it (two more were refused by the WDA keyboard guard and never sent), two after: `WAITS ITS TURN`, settled in written order, pane order T1 T3 T5 T6 T7 T8, once each, no failure mark. Alpha.5 stored them out of order |
| #3963, a backward drag in a replay | **PASS** | Slider 1:14 to 0:20 on a 2:33 replay and it kept playing; two quick drags 0:41 to 0:13, then playing on |
| #3957, the no-glass fallback | **UNREAD** | The fallback is for iOS below 26; this phone runs 27 with Liquid Glass. On the glass path the first tab is whole and there is no band |
| #3938, communication notifications (rows 3, 4) | **PASS by eye** | Sender face with the app badge; a group banner names the sender, then the group. Focus rows 1-2 and sign-out rows 6-7 not run |
| Rotation (video, live, camera), the landscape close circle, the live viewer's sound at open, the landscape reactions | **PASS (owner decision 2026-11-22)** | Not read by the bench |

## The Mi 9T readings of 2026-11-22 (`1.7.3-alpha.6`): the verdicts the closed entries rest on

Release APK installed over the alpha, dev build confirmed over the page console; a web seat as the peer; the app's network denied per app (`cmd connectivity`) where an outage was needed. Two sittings. Evidence is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| The 1.7.1 log defects, row 4 (the unread-pill warning) | **PASS** | 30 messages arrived in a busy thread while the phone scrolled up twelve times: zero `unread-pill anchor` lines in the in-app log (no unit test: the warning rests on a DOM measurement of the chat pane) |
| The same, row 5 (a declined private salon is said once) | **PASS** | A private salon the account may list but did not join logged ONE `not entered` line, then three background-and-front resumes added none; also pinned by `distributionGroup.test.ts` (`says a declined salon ONCE`) |
| The same, row 2, first half (batched form summaries) | **PASS** | Twelve forms on twelve feed posts made seven `/api/forms/summaries` requests of one or two ids, no `/api/forms/:id`, no `/check` |
| Inline reply, rows 1-3 (app in front) | **PASS** | The banner stayed with the app in front; the reply was handed to the page, settled by its queue and acknowledged; no `non envoye`; the peer read it once |
| Inline reply, row 4 (control, app in the background) | **PASS** | The native route queued and sent it; the peer read it once |
| Warm page, rows 1, 2, 3, 5 | **PASS** | A shade reply stayed queued while offline; a warm resume adopted it and flushed it; both messages left once each; no `page write NOT done`, no `OUTBOX_LOCK not taken` |
| Minesweeper replay, full screen and scrubber | **PASS** | On an existing ranked win opened as a global admin: the dialog fills the screen, the whole 18 x 32 grid is inside the viewport, playback runs to the last move at 8x, the scrubber goes both ways under a real swipe |
| Share sheet direct row (share shortcuts, step 3) | **PASS** | The real chooser lists three conversations as round pictures with the app badge; bench accounts have no photo, so only initials discs were seen |
| Voice row 1 and 2 (Android) | **PASS** | `capture as recording`, echo, noise and gain off, one channel; the audio mode stayed normal and the record client was never the voice-communication source; the file read Opus, 48 kHz, one channel |

Rows the bench could not take are pinned by tests instead (see the wiki page of each mechanism): the retention sweep's two log lines, the keyless ask of a pre-1.7.0 client, a stalled form summary, a dead page holding a reply, an unsendable adoption, the late share-shortcut picture, the dig's computed transition, a banned winner's replay, the voice constraints.

## The layout pass of 2026-09-09, and the sixth check that ran later the same day

Six fixes shipped in `v0.16.6-alpha.5`'s ancestors on the strength of a browser emulated at 393px.
**The Mi 9T reports 436 CSS px**, not 393, which is the first reason to run them on glass: every
breakpoint claim was made against the wrong number, and it happened to survive. Built from a tree
carrying all six (`bun a1apk.mjs`, code 1600605) and driven over CDP, element by element.

**Five measured, all PASS.** Each line is the number that decides it, not an impression:

| What was reported | What the phone answers |
| --- | --- |
| the reaction picker ran off the right edge | the row is 363px inside a 436px viewport, `scrollWidth - clientWidth = 0`, all eight reactions between x=42 and x=395. Nothing behind a scroll |
| the associations header overlapped its own buttons | the block is `flex-direction: column` under `sm`, so the title owns the whole row at **404px** where it had 99.6, `scrollWidth - clientWidth = 0`, and the two controls sit on their own line below. No pair of boxes intersects |
| the agenda was a seven-column grid on a phone | **no element in the tree has seven grid columns**, and every day number shares one `left` (33) - a single gutter, which is what makes it a schedule. Today carries `rgb(255, 212, 93)` and no other day does. Day 13 is absent between 12 and 14, so an empty day draws nothing |
| the conversation header painted over the message panel | the sheet is now **a direct child of `<body>`, `position: fixed`, `z-index: 160`** - one entry in its whole ancestry, so it is in the ROOT stacking context. `elementFromPoint` at the header's centre returns the sheet's scrim, and the header is `z-index: 20`. Verified on an OWN message, which is the case the report named: Modifier and Supprimer are both in the panel |
| the voice note was three taps | all FIVE outcomes of one gesture, on glass: hold-and-release keeps it, sliding left past 96px discards it, sliding right past 72px locks it **while the finger is still down**, and the locked bar's two buttons keep or discard. A locked recording ran 0:23 -> 0:31 with nothing touching the screen |

**The sixth ran once its precondition was arranged, and BOTH halves pass.** A proposed event is
supposed to notify an association's calendar managers ([#465]), and the phone's account held no
calendar-validator grant on any association - the precondition is not ambient, and it is more
specific than it first looked: the recipient query is `a.isBDE = true AND (permissions &
VALIDATE_EVENTS)`, so the grant must be on **the BDE**, while the proposer needs `PROPOSE_EVENT` on
a NON-BDE association. **That last clause stopped being true on 2026-09-14** - no creation path
validates any more, whoever asks, so a proposal is now the only outcome and the precondition it
described is gone ([social-service](services/social-service.md#nothing-is-validated-by-the-act-of-creating-it)).
It is left here because the 2026-09-09 run was arranged around it.
Both grants name their account by its OIDC SUBJECT (`subjectFor` in the harness's `accounts.mjs`),
because the display name that was used for this on the morning of the same day granted the wrong
user and produced a P1 ([testing-methodology](testing-methodology.md)).

| half | measured on the Mi 9T, 2026-09-09 |
| --- | --- |
| the shade | **2 271 ms** from the proposal, app in the background. Channel `canari_social`, `BigTextStyle`, `AUTO_CANCEL`, `timeout=PT72H`, a `contentIntent` that starts the activity. Title `Evenement a valider`, body `Canari Test Beta propose << Proposition agenda 496596 >>` - composed by the PHONE from its own `values/strings.xml`, which is the whole point of the key-not-a-sentence seam |
| the in-app row | `Canari Test Beta propose un evenement` + the title, marked `Nouveau`, with a relative time. It renders from Paraglide's `notif_event_proposed_text`, NOT from the native table |
| the fan-out | two `event_proposed` rows written, to both `VALIDATE_EVENTS` holders on the BDE - the phone's account and one other. The event stayed `status=pending` |

**A ROUTE CHANGE IS NOT A REFETCH, and the first reading of the in-app half was a false negative.**
Pushing `/notifications` through `history.pushState` rendered the page and found nothing; the same
page after a reload showed the row. Anything asking whether a LIST contains something must make the
list fetch, or it is reading the one it already had.

**Two defects came out of reading the notification rather than counting it.** The agenda's five
resource pairs had shipped **with their accents stripped** - `Evenement a valider`, `Evenement
valide` - while every neighbour in the same file carries them, and the loss changes the word:
`valide` is an adjective, `valide` with its acute a participle. In the same file the two FORM pairs
were still ENGLISH on the legacy side while the resource beside them had been French for weeks, so
the oldest clients got the one language the app does not speak. Both are fixed, and both are now
held by a test that compares the server's `legacyTitle`/`legacyBody` against the Android resource
for every key - two copies of one sentence that nothing had ever compared. **The in-app row was
correct throughout**, which is exactly why neither was noticed: the two halves read from two
different string tables, and only the native one was written without accents.

**The estate is left as it was found**: both grants, the proposed event and the two notification
rows were deleted by an allowlist on the marker role and the marker title, and both accounts read
zero memberships afterwards - an undeclared membership reattributes whatever the next run measures.

**One thing the pass found that no report had asked about**, filed rather than fixed here: the
composer's pending-attachment chip painted its filename TWICE - a `span.line-clamp-2` inside the tile
and a `div.truncate` under it, overlapping by 7 px in a 62 px column and disagreeing about how to
shorten the name. **Closed the same day by #470**, which left one name and the guard that keeps it
that way (`ChatComposer.attachments.svelte.test.ts`, *"writes a plain file name exactly once, where
it used to write it twice"*). The story is in `CHANGELOG.md`; the backlog entry is gone, because the
backlog is only what is left to do.

**And one instrument came out of it.** `cdp.mjs` could click and it could drag to another element;
it could not HOLD. `holdAndSlide` slides a distance rather than to a node - a threshold has no node
to name - and `release: false` leaves the pointer down, without which `holding` and `locked` cannot
be observed at all: both are gone by the time a release lands.

## Putting the phone at a chosen CSS width - the four densities, measured

**The Mi 9T is 436 CSS px at its own settings, and every phone breakpoint in this repo is written
for 390, 375 or 360.** So a layout check on glass has to move the device to the width it is about
to make a claim about, rather than make the claim at 436 and hope. The screen is 1080 physical
px wide and Android's CSS scale is `density / 160`, so the width is `172800 / density` - and the
four values that matter were **measured on the device**, not computed and trusted (2026-09-14,
`window.innerWidth` read over CDP, app 0.16.6):

| `adb shell wm density <n>` | `window.innerWidth` | what it is for |
| --- | --- | --- |
| 443 | **390** | the phone width every sweep in this repo uses |
| 461 | **375** | the reference width the truncation budgets are derived at ([design-reference](frontend/design-reference.md)) |
| 480 | **360** | the narrow end - where a string that merely fits at 390 is cut |
| **396** | **436** | **A1's baseline. Restore it when you are done.** |

`wm density` with no argument prints both the physical and the override, which is how you check you
put it back. Two traps: the change **restarts the app**, so a devtools forward made before it points
at a dead process - re-read `pidof fr.emse.canari` and forward again; and the socket is
`localabstract:webview_devtools_remote_<pid>`, **not** `chrome_devtools_remote`, which answers
nothing and looks like a dead WebView rather than a wrong name.

## Before you start

- **KNOW WHAT THE DEVICE IS RUNNING, before anything else.** Not `versionName` - that is a constant
  edited at release time and it read `0.13.1` for both a current build and a stale one on 2026-08-11.
  Two readings that cannot be faked:

  ```
  adb shell dumpsys package fr.emse.canari | grep -E "pkgFlags|signatures|lastUpdateTime"
  ```

  `pkgFlags=[ DEBUGGABLE ]` means a debug APK, which is **~10x slower than release on the same
  fixture** (WP-ANR-1's own measurement) - every behavioural check still holds, every timing verdict
  is void. And a debug-keystore install cannot be replaced by a release-signed APK
  (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`): crossing that line needs an **uninstall, which wipes
  `mls.bin`** and re-enrols the device, so it is a decision to take before the setup, never at the
  install step. **That refusal is SYMMETRIC and names neither side** - it fires just as well when
  the phone carries the release build and the APK is the debug one, which is the case in which the
  uninstall has ALREADY happened; `pkgFlags` answers which is which. **And afterwards nothing says
  it happened**: the replacement package reads the right version and launches, so the only witness
  is that `install -r` preserves `firstInstallTime` and a fresh install does not. **`firstInstallTime
  == lastUpdateTime` means a NEW device** - no enrolment, no MLS store, and `POST_NOTIFICATIONS`
  back to denied, which a push check needs granted. `a1apk.mjs` prints all of it after every
  install. **A1 lost its device this way on 2026-09-24**: a release APK built to verify the WebView
  devtools fix was installed over the rig's debug build, and the uninstall that allowed it took the
  enrolment with it - the phone now carries a device created 2026-09-24 03:11 and joined to nothing.
  Then date the CODE from a string the running app logs - `git log -S "<that line>"` -
  because a log string is version-stamped evidence the process hands you for free. See rule 17 in
  [testing-methodology](testing-methodology.md).
- **KNOW WHICH ESTATE THE BUILD POINTS AT, because it decides what EMPTINESS means.** Read it from
  the client's own request origins, never from the build's name. The test population - the accounts
  the harness drives, their conversations, their history - lives on the **LOCAL** estate; a phone
  pointed at `dev.canari-emse.fr` has neither those accounts nor any MLS state of its own, so
  `/chat` reading "Aucune discussion" there is the expected reading of a new device on an empty
  estate, not a defect. The same holds for a directory search that returns nothing. Measured on A1
  on 2026-09-14, where it cost a session's worth of readings before it was noticed.
- **A PHONE CANNOT BE PUT IN LANDSCAPE, AND A MANIFEST GREP ANSWERS THAT QUESTION WITH SILENCE.**
  The lock is in Kotlin, not the manifest: `MainActivity.kt:47-53` sets
  `SCREEN_ORIENTATION_PORTRAIT` when the resource boolean `R.bool.canari_lock_portrait` is true and
  leaves `SCREEN_ORIENTATION_UNSPECIFIED` otherwise, so a tablet keeps its rotation.
  `android:screenOrientation` takes one literal value and cannot serve both, which is why a resource
  qualifier carries it.
- **A second account.** Every push check needs a peer to send from. A second phone, or the web app
  in another browser profile, both work.
- **A log capture.** iOS: Console.app or the Xcode device console, filtered on the app and on
  `fr.emse.canari.push` for the notification extension. Android (check K only):
  **[`tools/android/verify-on-device.py`](../../tools/android/verify-on-device.py)** - a tkinter GUI
  that builds, installs, and tails per-device logcat with this runbook's tags already whitelisted.
- **Screen genuinely locked, app genuinely killed** for B. A backgrounded app is a different code
  path and passing it proves nothing about the one under test.

---

## MAIL-N. A new school mail is notified once, and the switch's battery cost is measured - owed on BOTH phones (mail lot 4)

**Proves** what no gate here reaches for D11 ([mail-client-transport](mail-client-transport.md#as-built---lot-4)): the foreground service on Android, and the background refresh on iOS. Partage's answer to a real change was measured on 2026-11-28 (two wakes per mail sent, the fake now speaks that shape); the tests still prove the watcher against a fake Zimbra only.

**Precondition:** a build carrying lot 4. `mail_mode` must be `on` on the estate the phone points at. A test account must have an eligible school mailbox signed in with "remember" ticked. Turn "Notifications de nouveaux mails" on in Settings > Notifications.

1. **Android (Mi 9T).**
   1. Turn the switch on. The persistent "Réception des mails" notification appears, silent, while the app is still open: with "remember" ticked the NATIVE watcher owns the watch from the arm on (`the watch is handed to the native watcher`, then `Resume in OFF` and `native run N started`), and the page runs no loop of its own (1.8.4-alpha.6: a backgrounded page hung on its delta).
   2. Put the app in the background.
   3. From another mailbox, send one mail to the account.
   4. **Pass:** one notification. Its title is the sender, its body the subject. The lock screen shows "Nouveau mail" only. A tap opens the conversation in the Mail tab.
   5. Kill and reopen the app. The same mail is not notified again.
   6. Read the mail in the webmail, then send nothing: no notification.
   7. Turn the switch off: the persistent notification goes.
   8. **The native watcher (lot 4b).** Switch on, "remember" ticked. Close the app from Recents: the persistent notification stays (`PageGone in NATIVE ... Ignore`). Send a mail: one notification. Reopen the app: the native run is NOT stopped (no `stopping the native run`), no page watcher starts, and the same mail is not notified again. With the Mail tab on screen, a new mail is not notified (`the Mail tab is on screen, nothing posted`).
   8a. **Nobody watching is repaired on screen.** With the watch native, `adb shell am force-stop fr.emse.canari`, then open the app: `back on screen with a copy sealed and nobody watching - the native watch resumes` before the page arms; a mail sent then is notified once.
   8b. **"Remember" unticked.** Sign in without ticking it: the switch's hint says alerts come only while Canari is open; no persistent notification; the page watches on screen (`claim`, `watching for new mail`) and stops when the app leaves the screen (`stop: a fact turned false`).
   9. **Boot.** Reboot, unlock once, send a mail: one notification without opening Canari (`CanariBoot` then `resume (android.intent.action.BOOT_COMPLETED)`).
   10. **Process killed.** With the native watcher running, `adb shell am kill fr.emse.canari` (or let the system kill it): read whether the service restarts (`Resume in OFF`) or the foreground start is refused on this Android version - write which in [mail-client-transport](mail-client-transport.md#as-built---lot-4b-the-native-android-watcher).
   10b. **Process killed with the app open.** Open the app ("remember" ticked: the native watcher runs), then `adb shell am kill fr.emse.canari` with the app in the background. **Pass:** the service restarts with a null intent (`Resume in OFF`), the native watcher signs in from the copy, and a mail sent then is notified once (review of #4213, P2: the service is sticky whenever a persistent watch is armed).
   11. **Forget paths.** Sign out of the mailbox: `MailWatchService` leaves, and `mail_watch/vault_<id>.bin` is gone (`adb shell run-as fr.emse.canari ls files/../mail_watch` - read the real data dir in the log). Same for the switch off.
   12. **A mail sent during the empty-answer pause.** With "remember" unticked (the page watches) and the app open on another tab, wait for the page's `empty waits in a row` debug line (the waits answer empty, so each is followed by a pause of up to 30 s, [the rate bound](mail-client-transport.md#an-empty-answer-is-a-rate-bound)). Send a mail inside a pause. **Pass:** the next wait, sent from the stored `seq`, answers AT ONCE with the change (`the mailbox changed - reading the delta` within a second of the pause ending), and one notification follows. A wait that blocks again for its full 60 s before seeing the mail is a FAIL of the rate bound's premise: write it in the wiki section.
2. **Battery (Mi 9T).** Follow the procedure in [mail-client-transport](mail-client-transport.md#battery-measurement-owed): 1 h switch off, then 1 h switch on, `dumpsys batterystats`. Write both numbers there.
3. **iOS (iPhone 12).**
   1. Turn the switch on and background the app.
   2. Send a mail, then wait for a background refresh. In Xcode you can force one with `e -l objc -- (void)[[BGTaskScheduler sharedScheduler] _simulateLaunchForTaskWithIdentifier:@"fr.emse.canari.mailRefresh"]`.
   3. **Pass:** one notification with the sender and subject; `[CanariMail] refresh ended: done success=1` in the log.
   4. **Cold launch (unverified until read here):** kill the app, send a mail, force a refresh. Read whether the page loads and answers within the task's budget (`refresh ended` before the expiration line). A FAIL means an iPhone notifies only when the app was still in memory; write it in [mail-client-transport](mail-client-transport.md#as-built---lot-4).
   5. **What a background cold launch reports as on screen.** In the same cold launch by the system, read what `isAppOnScreen()` and `document.visibilityState` report when the page boots: the line `[MAIL-WATCH] iOS start: on screen <bool>, visibilityState <state>`. **Pass:** off screen (`hidden`), so `loopAllowed` is false and only the one check runs. A page that reports `visible` while the system launched it in the background would start the waiting loop from a frozen app - write the reading in [mail-client-transport](mail-client-transport.md#as-built---lot-4).

**Where to look:**
- Android: `adb logcat -s MailWatchService MailWatchBridge` and the page's `[MAIL-WATCH]` lines (`the mailbox changed - reading the delta`).
- iOS: `python -m pymobiledevice3 syslog live`, filtered on `CanariMail`.

## B. Decrypted push, app killed, screen locked

**Proves** the whole background chain: FCM wakes the extension, the keychain hands back the device
key, the MLS state loads read-only, and the ciphertext decrypts. On iOS this is the first ever
proof that background decrypt works at all.

1. Kill the app. Lock the screen.
2. From the peer account, send a DM with recognisable text.
3. Read the notification on the lock screen **without unlocking**.

**Pass** = the notification shows the actual message text. A generic "Nouveau message" is a FAIL -
it is the fallback for a decrypt that did not happen.

**Where to look:** Console.app, filtered on the `fr.emse.canari.push` extension process. The Rust
`[MLS]` lines are the same code as Android's, so `[MLS] Keystore key failed to decrypt blob - key
deleted.` means the same thing here. iOS keychain service is `fr.emse.canari`, accounts
`mls_key_<alias>` and `mls_bg_key_<alias>`. The Android equivalents, for comparison, are tags
`CanariFCM` and `MlsDeviceKeyStore`, ending in `decryptProto: success type=... -> "..."`.

**Known limit, not a bug:** background decrypt is read-only and applies no commits, so a message
sent in a *newer epoch* than the persisted state cannot be decrypted and correctly falls back to
the generic text. `decryptProtoWithCommits: success after catch-up` is the in-memory catch-up path
succeeding. If a check fails, confirm which of the two you are looking at before filing anything.

## B-bis. A DISMISSED notification does not come back at the next launch - owed on Android

**Proves** the one thing no gate here can see: that the builder's durable record of what it has
announced (`canari_alerted_messages`) actually survives the process and is consulted. The vitest
suite `dismissedNotificationReplay.test.ts` reads the Kotlin source and proves the code is WRITTEN;
only a phone proves the shade stays empty.

1. Kill the app. From the peer account, send a DM with recognisable text.
2. Wait for the notification, then **swipe it away** without opening the app.
3. Launch the app and let the startup catch-up finish.

**Pass** = nothing reappears in the shade, and the message is in the conversation. A notification for
that same message is a FAIL: the push was redelivered over the socket (it was never ACKed) and the
record did not recognise it.

**Then, in the same run, the case that must NOT be silenced:** with the app killed again, have the
peer send a SECOND message and do not dismiss it. Open the app. Dismiss nothing. Have the peer send a
THIRD. **Pass** = the third notifies. A silent third means the record is behaving like a watermark
rather than a set, which is the failure mode its shape exists to avoid.

**Where to look:** `adb logcat -s CanariFCM`. `showMessageNotification: already announced and
dismissed -> nothing posted` is the suppression firing; `already in the shade -> refreshed without
alerting` is the OTHER guard (the notification was still visible) and does not test this one.

**Known limit, not a bug:** a SALON message is not covered. Its push payload carries no timestamp, so
the builder can identify no message of its own and never guesses - see `docs/wiki/backlog.md`.

## B-reel. A CanaReel announces itself on the lock screen of a killed app - owed on BOTH platforms

**Proves** WP-RC-7 where no gate here reaches: the Rust scanner reads `MediaMsg.intent` and words
the line (`mobile/push_text.rs`, `PushText::Reel`), but only a phone proves that the line it returns
is the one the Android service and the iOS NSE post, through all three decrypt paths - MLS for a DM
and a group, Graine for a salon - and that no thumbnail is ever attempted
([reels-in-chat](frontend/modules/reels-in-chat.md#push-text)).

**Precondition, not ambient:** the SENDER must run a build with the reel writer (RC-4, behind its OFF
switch) turned on; nothing else can produce a reel message. The receiving phone runs any build
carrying RC-7.

1. On the receiving phone set the app language to **French** (Settings, inside Canari - not the
   phone's). Kill the app. Lock the screen.
2. From the peer, send a CanaReel with NO caption in a **DM**, then one in a **group**, then one in a
   **salon** of a shared community.
3. Read each notification on the lock screen **without unlocking**.
4. Send one more in the DM WITH a caption.
5. Open the app once (so the locale is mirrored), switch the app language to **English**, kill it,
   lock, and repeat 2-4.

**Pass** = French: the DM reads `🎬 CanaReel` under the sender's name, the group and the salon read
it under their own titles as any message does there, and the captioned one reads `🎬 CanaReel : <caption>`;
English: `🎬 CanaReel` and `🎬 CanaReel: <caption>`. **No picture** on any of them. **FAIL** =
`🎥 Vidéo` / `🎥 Video` (the receiving build does not carry RC-7, or the sender did not declare the
intent), a generic "Nouveau message" (the decrypt did not happen: that is check B's failure, not this
one's), or any thumbnail.

**Where to look:** Android `adb logcat -s CanariFCM`: `decryptProto: success type=media -> "🎬 CanaReel"`
(`decryptProtoWithCommits` after a catch-up; the salon's Graine path logs its own open). iOS:
Console.app on the `fr.emse.canari.push` process (`[CanariNSE]`). The Rust
`[MediaBG] ... reel=true - no thumbnail, key withheld` line is a `debug` line of a process the app's
logger may not run in - its absence proves nothing; the missing picture is the reading.

## WMP. The wry main pipe after an activity destroy - owed on Android

**Proves** the vendored wry fork ([mobile](frontend/mobile.md#wry-main-pipe-patch)) on a device: a
message for a destroyed activity no longer aborts the process (Play crash `e3697bc4...`).
Compiling it proved nothing about that. Mi 9T, a build carrying the fork, logcat filtered to the
three lines that decide it: `adb logcat | grep -E "WRY_MAIN_PIPE|SIGABRT|ANR in"`.

**The ANR (`f51255a5...`) is NOT what this row proves.** It is fixed by construction - an unbounded
channel's `send` cannot block, and the wake write is non-blocking - and no bench sequence fills an
eight-slot channel on demand, so a quiet bench would prove nothing about it. Its proof is the field
reading below.

1. `adb shell settings put global always_finish_activities 1` ("Don't keep activities": leaving the
   app now destroys its activity while the process lives, `isChangingConfigurations` false - the
   path that removes the activity's proxy).
2. Open the app, sign in, open a conversation, press Home. **Expect** the process still alive
   (`adb shell pidof fr.emse.canari`).
3. From a second device, send three messages to that conversation, and wait one minute. **Expect**
   `[WRY_MAIN_PIPE] no WebView for activity N: it was destroyed, so its queued messages are dropped`,
   exactly ONCE for that activity id. **That line is the proof the trigger was reached** - a message
   did arrive for a destroyed activity, which on `v1.6.2` was the abort. Without it the row proves
   nothing and says so; the chat socket lives in Rust (`tauri-plugin-websocket`) and is the expected
   sender. **And expect** no `SIGABRT` line and the process still alive.
4. Reopen the app from the launcher. **Expect** the conversation to load normally, no `ANR in
   fr.emse.canari`, and no other `[WRY_MAIN_PIPE]` line - `failed`, `left a Java exception
   pending`, `stopped waiting` each name a defect, with the Java stack just above for an
   exception; so do `the wake pipe reached end of file` and `the wake pipe read failed`, each followed
   by a SIGABRT (the deliberate abort of a dead wake pipe, owner decision 2026-11-03).
5. Repeat 2-4 five times (each destroyed activity logs its own one line), then
   `adb shell settings put global always_finish_activities 0`.

**And in the field - the ANR's only proof, and the crash's second**: once a release carrying the fork
has served a fortnight, run `bun tools/play-vitals/vitals.mjs`; neither `f51255a5...` nor
`e3697bc4...` may show a report at or above that release's versionCode. Then add both to
`tools/play-vitals/known-issues.json` (the merge commit, and that versionCode as
`fixedInVersionCode`), so any later report reads as a REGRESSION.

Play may cluster the deliberate dead-wake-pipe abort with `e3697bc4`, both being a SIGABRT from the
looper callback, so read the frames below `cb_handler`: an `onFirstActivityCreateWry` closure means
a dead pipe (the owner-decided abort); `get_webview` or `handle_message` means a real regression.

## CFP-W3. The step-1 wake still wakes after migration 046 - owed on the Mi 9T, on dev

_2026-11-20 (S15): read on the Mi 9T, steps 2 and 3 PASS; step 1 is MOOT, it can no longer be taken ([S15](#the-readings-of-2026-11-20-s15-171-alpha7-content-free-push-on-the-mi-9t-the-miconnect-terms-stage-the-admission-card-not-reached))._

**Proves** that moving the wake capability from `push_token.wakeCapable` to `wakeVersion` (content-free
push WP-W3, [design](protocols/content-free-push.md#8-rollout-and-old-clients)) left the step-1 MLS
wake working on a real phone, and that the envelope half is inert while no client declares version 2.
Nothing native changed; the server reads a different column, writes it from the same `wake: true`,
and the wake answer gained a `presentation` key the Android reader must ignore. Needs dev on a release
carrying 046, `push_mode = wake` on dev (WP-W1), and the Mi 9T on any build carrying the step-1 client.

1. BEFORE reopening the app after the deploy, send the Mi 9T a 1:1 text with the app killed.
   **Expect** a banner with content, and on the server `[PUSH_SEND] ... mode=full` for that device: its
   row reads `wakeVersion = 0` until the app starts (046 writes no backfill - the full push is the
   contract the binary registered under, never a lost notification).
2. Open the app once (a cold start registers), then kill it. **Expect** on the server
   `[PUSH_REGISTER] ... wake=1`, and no `[PUSH_ENVELOPE] register sweep FAILED` line.
3. Send three texts (1:1, group, salon) with the app killed - reading 1 of the
   [backlog entry](backlog.d/push-payloads-carry-nothing-for-google-and-apple.md#readings-owed-the-code-is-verified-only-by-compiling-and-ios-not-even-that-before-a-release).
   **Expect** the 1:1 and group banners with their text, `[PUSH_WAKE] fetched` in
   `adb logcat -s CanariFCM` before the decrypt (the extra `presentation` key read by nothing), and on
   the server `mode=wake` sends with one `[PUSH_WAKE] served queued=...` each. **Expect** the salon to
   arrive as a FULL push (`[SOCIAL_PUSH] sent ... mode=full`): the device declares version 1, so no
   `[PUSH_ENVELOPE]` line and no `mode=wake` on `[SOCIAL_PUSH]` anywhere.
4. On the dev database: `SELECT platform, "wakeVersion", count(*) FROM push_token GROUP BY 1, 2` and
   `SELECT count(*) FROM push_envelope`. **Expect** the Mi 9T's row at 1 and ZERO envelopes - an
   envelope before WP-W4 ships is a writer this row did not expect.

The envelope wake itself (a salon, a comment and a chat reaction, each drawn with content from its
envelope; a repeat fetch drawing ONE notification) is WP-W4's reading, owed once Android declares
version 2.

## The VoIP ring announces a video call as video - owed

**Proves** that the native ring carries the media kind (alpha.2 bench: a video call rang as audio).
Needs a dev build (`CALLS_VIDEO_ENABLED`, `calls_mode = audio_video` on the dev server), the iPhone 12
locked and the app killed, and a second device calling it with VIDEO.

1. Place a video call from the other device. **Expect** the CallKit screen to read as a video call
   (the video-call label and the video button on the lock screen), and the log
   `[CanariCallKit] voip push type=call_ring call=... video=1` then `ringing call=... video=1`.
2. Answer, unlock. **Expect** the camera on in the call (`pending accept hasVideo` true, the local
   preview visible) and the caller seeing video.
3. Repeat with an AUDIO call: `video=0`, audio screen, camera off.
4. With `calls_mode = audio`, a video ring attempt is refused by the server: no CallKit ring at all.

## The emoji picker paints at once - owed on the iPhone (2026-11-08)

Cause and fix: [emoji](frontend/emoji.md#the-picker-paints-at-once---2026-11-08). On a pre-release, killed app, a conversation with at least one message: open a conversation, wait for it to settle, tap a message's reaction "+" (then the composer's emoji button on a second run). Read: no cell of the first screen of "Smileys et emotions" is blank or grows, "Recents" has no empty tile, the tab bar shows nine icons and no stray glyph, on the FIRST open after a cold launch. Record the first-frame state with a screen capture. **Since the emoji setting (2026-11-09) this reading is of the "Canari" mode**: choose it in Settings > Preferences first.

## The emoji setting - owed on both phones (2026-11-09)

Mechanism: [emoji](frontend/emoji.md#the-setting---one-resolver-2026-11-09). On a pre-release, both phones, an install that had the app before the update. Read: **(1)** with nothing chosen, Settings > Preferences > "Emojis" shows "Systeme" selected, and a bubble, a reaction pill, the picker's cells and tab bar and the composer draw the platform's emoji (Apple's on the iPhone, the phone maker's on the Mi 9T), a skin-toned thumb in one glyph; **(2)** the picker's cells sit centred at the size of the pictures, nothing clipped; **(3)** switching to "Canari" redraws the open conversation in Noto's pictures without a restart, and a cold start opens straight in pictures with no system glyph on the first frame; **(4)** back to "Systeme", a cold start draws no picture first; **(5)** a jumbo emoji-only message is large in both modes; **(6)** under "Systeme", a poster export still shows Noto's pictures.

## The seed mirror labelled by account - owed (2026-11-07)

**Proves** that the Graine seed mirror's account labels are written on hardware by both writers (the
page and the push decrypt) and that one account's wipe removes its own seeds and leaves the other
account's ([auth](frontend/modules/auth.md#the-seed-mirror-labels-each-entry-with-its-writers-2026-11-07)).
Verified so far by host tests only, and no mobile target was compiled on the Windows box that wrote
it: the Kotlin absorber now reads `{stored, leftToApp}` from the JNI writer, and the Objective-C
activation mirror handed the seed file to Rust instead of copying it (since 2026-11-17 there is
no copy: iOS holds one mirror, the App Group's -
[channel-encryption section 27](protocols/channel-encryption.md#27-the-iphone-held-two-seed-mirrors-and-the-one-without-the-extensions-seeds-won---fixed-2026-11-17)). Needs a pre-release carrying the change, the iPhone 12 (`tools/ios-device`) - the
platform that held TWO copies of the mirror until 2026-11-17 - then the Mi 9T, and two test accounts A
and B that are both members of one community with two salons S and T, plus a second device for B. A
message is "under a session" until that salon rotates (a member joining rotates it): keep T quiet of
joins for the whole reading.

1. On the phone, sign in as A and let its community sync settle, then sign out and sign in as B -
   for the FIRST time on this phone. Opening a salon mirrors nothing: the page mirrors a seed when it
   RECEIVES one (B's first community sync replays the key-group frames that carry T's current
   session) or when it MINTS one. After B's first sync settles, T's current session is labelled A
   and B.
2. Still as B, app killed: have a member mint a new session in S (a member joining is enough), then
   send a message in S: **expect** a decrypted banner - the seed frame went through the push writer,
   whose entry is labelled B alone.
3. From B's other device, remove this phone from B's devices. **Expect** the per-account wipe (A
   still lives here), with the page's line `[REVOKED-LOCAL] ... mirrored Graine seeds: N seed
   entry(ies) removed from the app's copy (alone on the install: false)` and, from Rust, one line PER
   COPY: `[GRAINE_MIRROR] the account's seeds in the app's copy: N removed, M kept for another
   writer, 0 of unknown writer removed, K of unknown writer left, C channel(s) dropped`, and on iOS
   a second line `... in the App Group copy: ...` with its own counts (equal to the app's when the
   group copy was current). N counts the sessions only B wrote (step 2's at least), M the ones A also
   wrote (T's at least), K the ones mirrored before this build. `0 of unknown writer removed` is the
   point: another account lives here.
4. Sign in as A WITHOUT the community sync reaching T (airplane mode right after sign-in), kill the
   app, back online, send a message in T from another client: **expect** a decrypted banner - A's
   label kept the shared entry through B's wipe.
5. On the OTHER phone, holding ONE account only and updated over a pre-label build (so its mirror
   has entries of unknown writer), with a throwaway test account: delete that account from
   Settings. **Expect** `(alone on the install: true)` on the page's line and `K of unknown writer
   removed` with `0 of unknown writer left` on Rust's - the pre-label entries go with the install's
   last account. (A signed-out account keeps its parked MLS state, so it still counts as "on the
   install": steps 1-4's phone never reads `true`.)
6. Nothing in the log at ERROR `[GRAINE_PUSH] seed ... carries no writer account` at any step: that
   line means a push decrypt reached the writer without its stamp. On Android, a seed RELAYED for the
   app (no channel known to the push) logs at INFO `left to the app`, never at ERROR.

**Steps 2 and 4 (the push writer) and the push half of step 6 are deleted (deleted 2026-11-16 by the owner's decision (20): not stageable on the bench).** Step 5 is the one still owed (the entry's reading).

## The camera tab and Android Back - read on the Mi 9T, `1.6.3-alpha.2`, 2026-11-02

**Method.** The WebView's DevTools socket (`adb forward` to `webview_devtools_remote_<pid>`) read `location.pathname`, `<html>` classes and the console (`[reel-capture]`, `[historyOverlay]`) after each press; no personal data.

| Attempt (about 12 presses) | Result |
| --- | --- |
| Idle camera, Back (x4, then swipe back to the camera each time) | `/posts`, chrome back (`fullscreen-place-open` removed), camera reopens by swipe: **PASS** |
| Hold the shutter 3-4 s, release (review), Back | the "Abandonner cette capture ?" question; `[historyOverlay] Back closed 1 overlay(s), 0 left open` |
| Back DURING the recording | the camera returns idle on `/camera`, chrome as designed; one more Back goes to `/posts`: **PASS** |
| Review, Back (question up), Back again (x2, 100 % repeatable) | **the app leaves** (`Setting back callback null`, task closed, no `[historyOverlay]` line for that press) instead of the feed |

**The stuck `/camera` without chrome of alpha.2 did NOT reproduce.** Signature to watch for if it returns: `location.pathname` still `/camera` with `<html class="fullscreen-place-open">` and `[reel-capture] leaving (navigation) ... the camera stays closed` with NO `a navigation ended on this screen` / `did not happen` line after it. That is the same-URL popstate hypothesis (a drain by `beforeNavigate` that no `afterNavigate` follows), still untested.

**The double Back that left the app - cause found, fixed on the web side, the native half owed a build.** Review, Back (the question), Back again finished the activity: `finishing=true`, no `popstate`, no `[historyOverlay]` line. The chain, read on the phone: the question's overlay entry (`ConfirmDialog` -> `ModalOverlay` -> `bindHistoryOverlay`) IS on the stack and history (`history.length` 3, DevTools `Page.getNavigationHistory` shows it), but Wry's callback asks `WebView.canGoBack()` first and it answered false, so `MainActivity.onBackPressed` finished the app. What decides it: an entry pushed from a Back's own handler has no user activation behind it, and Chromium declines to step back from it until the page sees one - a TAP on the dialog text between the two Backs made the second Back close the question (3 of 3), the same question opened by the review's X (a tap) never failed, and `history.back()` from DevTools stepped it fine (a DevTools evaluation may itself count as a user gesture, so that line is weak evidence; the fresh-launch reading below is the real proof). Fix: the page PUBLISHES how many overlays a Back can still close (`window.canariBack.setOverlayDepth`, from the one place `historyOverlayStack` changes: the live overlays minus the Backs issued and not yet landed, as `settleArrival` will close them - a ghost between two live overlays still has one to close; zero on the router's own entry and where no entries are written), and `MainActivity.onBackPressed` reads that number SYNCHRONOUSLY: above zero it lowers it at once and calls `window.__canariBackFromNative()`, which steps the page's own history (the Back closes the question, "Keep"); zero leaves as before. Lowering the depth at the hand-over, not at `popstate`, is what makes two fast Backs close one overlay each. Pinned in `historyOverlayStack.test.ts` (two fast Backs; router entry, no-entry runtime and ghost promise nothing); the Kotlin compiles in CI ("Compile Android app") but HAS NEVER RUN. **Owed: a build with it, then on a fresh launch:**

1. Film a take, Back (the question), Back again: the second Back closes the question, not the app; a third asks again.
2. Two Backs pressed fast on a review: one overlay closes per press, the page below the camera is never reached.
3. Back on an incoming call's full-screen overlay: it is minimised, not hung up.
4. Back on a conversation opened from a notification: it closes to the list.
5. Back at a root screen (no overlay open): it still leaves the app.

**Untouched stages, read the same day.** The send sheet: Back closes the sheet and leaves the review; the next Back asks the question (a document that had taps: fine). The Android edge-swipe Back in a review asks the same question. The publish sheet was not reached.

**Reading of 2026-11-02 (`1.6.3-alpha.2`, both phones, French; [reels-in-chat section 20](frontend/modules/reels-in-chat.md#20-the-bench-reading-of-163-alpha2-2026-11-02)).**
The sender was the other bench phone with the dev writer on. No caption (the chat camera has no
caption field), no salon (RC-8), English not run.

| Phone | App state | Conversation | Lock screen | Verdict |
| --- | --- | --- | --- | --- |
| Mi 9T | killed (`HOME`, `am kill`, `pidof` empty), screen off | DM | title `<sender>`, text `🎬 CanaReel`; `decryptProto: success type=media chars=11`, `showNotification ... hasMedia=false` | **PASS** |
| Mi 9T | same | group | title `<group> : <sender>`, text `🎬 CanaReel`; `hasMedia=false` | **PASS** |
| iPhone 12 | backgrounded (Home), locked | group | `<group>, <sender>, 🎬 CanaReel` | **PASS** |
| iPhone 12 | backgrounded, locked | DM | `<sender>, 🎬 CanaReel` | **PASS** |
| iPhone 12 | killed (`ios.mjs terminate`), locked | DM | `<sender>, 🎬 CanaReel` | **PASS** |

No picture of the reel on either platform. The iPhone's notifications carry one attachment on every
message, text included (the sender's avatar, `Received replacement content ... attachments: 1`),
so its "Piece jointe" is not a thumbnail.

**One finding on the iPhone, not specific to reels (P1 iOS notifications):** in a DM created a few
minutes earlier, while the app was open, and the app then killed with `terminate`, BOTH a reel and
a control text read `Nouveau message de <sender>` - the generic line, so the extension did not
decrypt. The same DM read its content once the app had been opened again and left by Home, and a
DM killed afterwards read `🎬 CanaReel`. The group, older, read its content throughout. Read as:
the state the extension decrypts with did not yet hold the new DM when the process was killed. The
syslog shows the extension ran and delivered mutated content (`Service extension delivered mutated
content`, `Delivered user visible push notification`); its `[NSE_OUTCOME]` line is not readable on a
TestFlight build (its backlog entry was withdrawn by the owner on 2026-11-03). **Read again on
`1.6.5-alpha.1` (2026-11-05) and explained:** the App Group copy of the state was made only at an
activation or a resignation, and a process killed in the foreground never resigns; the copy now
follows every write of the state ([mobile](frontend/mobile.md#the-extensions-copy-of-the-state-follows-every-write-2026-11-05)).
Owed: this row again on a build carrying it.

## C. The row a push creates carries the GROUP's name - owed on BOTH platforms

**Proves** the half of the push cache no browser can reach. `consumeFcmCache` writes a placeholder
conversation row beside the message - it must, the message has a foreign key to `conversations(id)` -
and until 2026-09-15 it labelled that row with the SENDER. For a DM the two coincide; for a group it
was whoever spoke first, and the label was never corrected afterwards, so a two-person group sat in
the sidebar under the other member's name directly above the real DM with that same person.

The decision is pinned deterministically (`pushConversationLabel.test.ts`, and
`fcmCacheFields.test.ts` for the two native writers), so what is owed here is the one thing neither
can see: that the group name really is in `data["groupName"]` on a delivered push, and really does
reach the file.

1. From the peer account, create a group with a distinctive name, and add this device to it.
2. **Kill the app** - the cache path only runs when the app was not up to receive the frame.
3. From the peer account, send one message into that group.
4. Open the app and read the sidebar **before** the MLS sync finishes (the row is drawn from the
   cache first - that is the whole point of the pre-injection).

**Pass** = the row carries the GROUP's name. **FAIL** = it carries the sender's name, which is the
defect, or the group id / "Groupe", which means `groupName` arrived empty and the server half is
what to look at.

**Where to look:** `adb logcat -s CanariFCM` for the delivered `data` map, then the app's own
`[FCM_CACHE]` lines. A `[DISCOVERY] ... relabelled "<sender>" -> "<group>"` line afterwards is the
REPAIR firing, which is a pass for the repair and means step 4 was read too late to see the cache
label.

**THE "CHEAPER CASE" DOES NOT EXIST, AND THIS PARAGRAPH USED TO CLAIM IT DID.** Renaming the group
from the peer account while this device is away was offered here as a way to reach the repair without
a push. It cannot: `groupRenamed` is a DURABLE frame, so the device that was away receives it on
reconnect and applies the new name through route ONE. Discovery then finds the two names already
equal and correctly says nothing. Measured 2026-09-15 on a web client - 371 console lines, zero
relabel lines, the new name on screen in 1 ms. The seam is only reachable when the local label is
wrong and no frame is coming to fix it, which is what a push placeholder leaves behind and is
therefore the push case above. Reaching it deliberately means writing the wrong label straight into
the device's own store, with an observer attached before the reload - a rig procedure, not a
hardware check.

## D. PIN change, then repeat B

**Proves** that rewriting the device key under the same alias leaves the background reader working -
this is where a writer/reader format mismatch shows up.

1. Change the PIN in the app.
2. Repeat B.

**Verdict:** `[MLS][Tauri] Device key changed - state re-encrypted and persisted.` in the app log,
then a full pass of B. A pass on B *before* the change and a fail after is the signature of the
alias being written in a format its reader does not accept.

## E. Fresh install + login, then repeat B

**Proves** the same chain on a device with no migration history - the path every new user takes,
and the only install path still tested (the upgrade path was retired on 2026-07-31: staging it now
means deliberately downgrading to a pre-WP-SEC-1 build, and every install worth testing has long
since migrated).

1. Uninstall completely. Install from TestFlight. Log in.
2. Repeat B.

## F. Login end to end: init, save, KeyPackage

**Proves** WP-VERIF-1. On the login of check E, confirm in the app log:

- `[DB] Using SQLite storage (Tauri)` - and **never** the IndexedDB fallback. That fallback is a last
  resort, not a mode; seeing it means `SqliteStorage.init()` threw.
- `KeyPackage published.` - without this, no peer can invite this device.
- A relaunch restores the conversation list, which is the only proof the state was actually saved.

## G. Biometrics: enable, relaunch, disable, and the PIN modal

**Proves** WP-VERIF-3.

1. **Enable** biometric unlock from the profile screen. The prompt must show **two** app-supplied
   lines on iOS, not four: a title naming the action and a generic confirmation line. (Android
   stacks title+subtitle+description and adds its own hint - four fields, four lines. Same strings,
   different shape.) No string anywhere may name a sensor - there is no Face ID on Android and no
   fingerprint on a Face-ID-only iPhone.
2. **Relaunch** and unlock with the face/finger. The login must complete, *not* fall back to the PIN
   modal after a successful biometric.
   - `[BIOMETRIC] Biometric login attempt`
   - `[BIOMETRIC] Authenticating for userId=... via device keystore...`
   - `[BIOMETRIC] Skipping PIN verification - using device keystore...` &larr; the decisive one. Its
     absence with the two lines above present is exactly the v0.11.4 failure.
3. **No swallowed first tap.** `[LOGIN] Call ignored, a login already owns the flow` must appear
   **nowhere**: `isLoginInProgress` is one flag with two owners, and an entry point that does not
   release it before `loginImpl` makes every cold launch refuse its own automatic attempt -
   deterministic, not a race.
4. **The biometric session must persist its messages.** A biometric session used to run with an
   empty device key in the WebView, so nothing it received was written to SQLite and nothing already
   stored could be read. Expect zero `Failed to decrypt SQLite row`, one biometric prompt per login,
   and `MLS state loaded from mls.bin (native).` naming the right backend. The decisive line is
   `[HISTORY_BUNDLE] Full history sent: N message(s)` where N has **grown** by the messages received
   under biometrics: the bundle is built by reading the local store back with the device key, so a
   grown N proves the session both wrote and read. `[FCM_CACHE] Injection done: 1/1` confirms the
   same for the push cache.
5. **The PIN modal keeps its "use biometrics" button** when biometrics are enrolled. It derives that
   button from the same flag as the sheet, so if the sheet stops opening the button vanishes too.
6. **Disable** biometric unlock, relaunch, confirm the PIN is required and the keychain entry is
   really gone (the biometric sheet must not appear at all).

## H. Deep link from an OS notification tap - RE-OPENED on Android

**Proves** the WP-DEEPLINK-1 residual. The fix is verified on the web for the two link paths; the
notification tap could not be driven from a headless browser. It publishes to `notifNav` exactly like
the two verified paths.

**RUN IT TWICE - backgrounded, then from a KILLED app.** They are not the same code path and they
have never both worked: a running app receives the URL over the `onOpenUrl` *event*, a cold start has
to *ask* for it with `getCurrent()`, and only the second is gated by the Tauri capability file. The
grant was missing outright, so the cold start failed on every launch while the backgrounded case was
perfect - see
[`mobile.md`](frontend/mobile.md#how-a-deep-link-actually-reaches-the-app---two-paths-only-one-of-them-gated).
This is what the user reported on 2026-08-01 and what NOTIF-7 finally measured on 2026-08-07;
fixed in `916ed696`. **A pass on the backgrounded case alone proves nothing about the one users hit**,
which is a tap on a notification that woke them up.

1. Kill the app. Have the peer send a DM, then a channel message.
2. Tap each notification. Each must land in the right conversation, **not** merely the right tab.
3. Repeat with the app merely backgrounded (HOME, not killed).
4. **With the session dead** (sign in, delete the device's session server-side, kill the app), tap a
   POST push: the app must land on `/login?returnTo=%2Fpost%2F<id>` and, after signing in, on the post
   ([sessions](sessions.md#a-dead-session-sends-the-user-to-login-carrying-where-they-were-going-2026-10-09)).
   Read `[AUTH] Session expired - logging out and redirecting to /login?returnTo=...` in the log. A bare
   `/login` means the deep link never reached `goto` (then `[hooks] Processing URL` is absent too, and
   the fault is upstream of this fix: read `[hooks] launch URL read on attempt N`).

**Read the log, not just the screen.** This check was recorded PASS on v0.11.7 and the DM half was
broken the whole time: the tap does reach the right tab, and "right tab" is what a pass looks like
from across the room. Three lines, in order, and each one names the hop that failed if it is the
last one you see:

- `[notifNav] deep link received: fr.emse.canari://chat/<id> -> target <id>` - everything native
  worked (PendingIntent, `onNewIntent`, the deep-link plugin, `hooks.client.ts`). Absent: the
  failure is upstream of the product code, and none of the JS below ever ran. Split it further with
  `[hooks] Deep-link listener registered` (the WebView booted) and
  `[hooks] deep-link getCurrent() failed` (the cold-start path was refused - a capability gap, not a
  native one).
- `[notifNav] routing to /chat|/communities for pending conversation <id>` - only printed when a
  route change was actually needed.
- The thread on screen, with its history. A DM that lands and then empties is the landing being
  ended by its own selection - the group-id-vs-map-key bug fixed on 2026-08-01.

Remember `/c/<groupId>` and `/chat/<groupId>` are not routes: a conversation opens by publishing to
`notifNav`, and a channel target can only be opened on `/communities`.

## I. The enrolment sheet under a light theme

**Proves** the WP-UI-1 residual. The enrolment sheet reported DARK under a LIGHT theme. The `dark:`
variant is correct on web (verified by computed style in both themes), so the suspect is the native
runtime.

Set the phone to light mode, open the biometric enrolment sheet, and see whether it renders light.

## J. Outbox retry worker (short version)

**Proves** WP-VERIF-4 partially: that the worker wakes and drains. The three-failure branch (a
persistent flag plus a nudge notification) is deliberately **not** covered here - it needs the network
down long enough to exhaust the backoff.

1. Airplane mode on. Send a message. Close the app.
2. Airplane mode off. Wait ~1 minute.
3. The message must arrive without reopening the app.

**Verdict:** iOS schedules the work as `fr.emse.canari.outboxRetry` via `BGTaskScheduler`, which the
OS runs on its own schedule - so an **iOS failure here is inconclusive rather than a defect**. The
Android equivalent (tag `CanariOutboxRetry`) already passed and is not owed.

## K. The notification quick reply - owed on BOTH platforms

**Proves** WP-NOTIF-1 (a) and (b); K2 below proves (c). The reply always did send; what it left behind was nothing. It is
built natively and never becomes an outbox entry, and `reconcileOutboxSent` only ever DELETES, so
the sender's own conversation showed the reply nowhere. Both platforms now write the delivered reply
into `fcm_message_cache.ndjson` under OUR user id.

1. Kill the app. Have the peer send a DM.
2. Answer from the notification itself, **without opening the app**.
3. Confirm the peer receives it (`sendQueuedMessagePush: HTTP 201`, `1 sent, 0 remaining`).
4. **Reopen the app.** The reply must be in your own conversation - that is the half that was
   missing.
5. **Android only:** in the notification thread, your own avatar must be drawn, not a blank
   placeholder. (iOS has no self `Person`, so this half does not apply.)

**K2 - the UNDELIVERED reply, WP-NOTIF-1 (c).** This used to be listed here as out of scope; it is
fixed now, and it is the half most likely to still be wrong, because unlike (a) and (b) it has no
compile check worth the name - it is pure TS + Rust, so it built the moment it was written.

An undelivered reply lives only in `outbox_pending.ndjson`, and `store_outbox_mirror` rewrites that
file wholesale from the TS queue, which has never heard of it. `adoptOrphanedMirrorEntries` now runs
at login, before conversations load, and turns every unknown mirror line back into a real outbox
entry plus its local message.

1. Put the device in airplane mode, then have the peer send a DM (send it *before* going offline, or
   there is no notification to answer).
2. Answer from the notification. The drain must FAIL - the point is a reply that never left.
3. Reopen the app, still offline. The reply must be in your conversation, marked pending.
4. Restore the network. It must send on its own, without retyping it.

**Verdict lines:** `[OUTBOX_MIRROR]` adoption at login, then the ordinary `[OUTBOX]` flush. A silent
proto stays `control` and is sent verbatim with no push - that is intended, not a miss.

### Steps 1-4 MEASURED on A1 0.14.12, 2026-08-30 - the reported defect does NOT reproduce

**The report that the quick reply "does not work" is not true of this build.** The whole chain was
observed, and each of the three causes the [backlog](backlog.md) entry left open is eliminated by a
line rather than by an argument:

```
07:20:17  Start proc 17650:fr.emse.canari for broadcast {FirebaseInstanceIdReceiver}
07:25:46  CanariNotifAction: handleReply: queued id=45ae4d3c group=642f389a
07:25:46  CanariFCM: drainOutboxBackground: 1 message(s) queued, taking 1
07:25:50  CanariFCM: sendQueuedMessagePush: HTTP 201 group=642f389a msg=45ae4d3c
07:25:50  CanariFCM: drainOutboxBackground: 1 sent, 0 remaining
07:27:22  [OUTBOX_MIRROR] 1 entry/entries written
07:27:24  [OUTBOX_MIRROR] 1 background send(s) to reconcile
```

- **The app really was down.** The kill was `phone.killAndProveDead` (`deadInMs: 82`), and the only
  thing that restarted the process was the FCM broadcast itself - no `MainActivity`, no WebView, no
  WebSocket. That last part is what makes the rest mean anything.
- **The push decrypted in the background**: the shade carried the peer's display name and the
  message text, not one of `GENERIC_BODIES`, and `fcm_message_cache.ndjson` held the plaintext.
- **Step 4, the half that was missing, HOLDS.** Read on all three clients at once and without
  navigating any of them: the peer has the reply, and so does the phone's own conversation.
- **The native residue is clean afterwards**: `fcm_message_cache.ndjson` empty and no
  `outbox_pending.ndjson` at all, so the entry was adopted rather than stranded.

**PROVENANCE, BECAUSE IT DECIDES WHAT THIS IS WORTH.** The reply at 07:25:46 was typed by a PERSON on
the device, not by the harness - which is what this file's checks ask for, and why the row can be
taken at all. But it also means the run had no gate, no dirt classifier and no recorded ledger row:
**it is a MEASUREMENT, not a campaign verdict**, and NOTIF-6 on the board is not answered by it. Step
5 (the self avatar in the thread) was never looked at, and **K2 - the airplane-mode reply that must
NOT be delivered - is untouched and is still the half most likely to be wrong.**

### The BACKGROUNDED run that failed, and the defect it found

**A KILLED RUN IS THE BRANCH THAT HEALS THIS DEFECT, SO THE PASS ABOVE PROVED LESS THAN IT LOOKED.**
Re-run on 2026-08-30 with the app merely backgrounded - `am kill` never issued, process alive at
`proc=LAST`, `foregroundedAtSend: false` - the same reply on the same build, device and conversation
was refused:

```
07:55:57  CanariFCM: sendQueuedMessagePush: HTTP 201   <- app KILLED, fresh process
07:57     MainActivity resumed and unlocked -> /register mints a NEW secret,
          pending_push_secret.txt written (32 bytes, mtime 07:57)
07:59:30  CanariFCM: sendQueuedMessagePush: HTTP 403   <- app BACKGROUNDED, same process
```

The file was still sitting there unconsumed at 08:06, which per the code can only happen when the
Keystore answered first - with the previous process's secret, which `/register` had already
invalidated. Cause, fix and rules: [backlog](backlog.md), `CHANGELOG.md`,
[mobile](frontend/mobile.md), [durable-rules](durable-rules.md). Two further defects fell out of the
same branch: the `RemoteInput` spinner never ended (screenshot evidence: the action row was gone and
the reply text sat under a spinner eight minutes on), and no retry was ever scheduled.

**THE RE-MEASUREMENT IS OWED AND IS THE ONLY THING LEFT.** The fix is written, `assembleUniversalDebug`
is green and the APK is installed on A1 (`install -r`, data kept, 2026-08-30 08:16). It has never
been run. To re-arm the precondition - it is NOT ambient, and a run made without it proves nothing:

1. `adb shell input keyevent KEYCODE_HOME`, then `am kill fr.emse.canari`, and assert `pidof` is
   empty. **Never `force-stop`**, which puts the app in the STOPPED state and cancels every FCM
   broadcast.
2. `bun run.mjs --preflight A1` - it foregrounds, sends the app to `/chat` and unlocks the PIN.
   That unlock is what calls `/register` and writes the file.
3. **Assert the precondition is armed**: `run-as fr.emse.canari ls -l /data/data/fr.emse.canari/pending_push_secret.txt`
   must show 32 bytes. If the file is ABSENT the window is closed (a resume already migrated it) and
   the run measures nothing - go back to step 1. Use the PowerShell tool for this, never Bash, which
   rewrites the absolute device path.
4. `bun tools/cross-client-harness/archive/k.mjs`, then answer from the shade when it says to.
   **It is an atom now** - the `scratch/k-run.mjs` this line used to name never existed in the tree,
   which is the whole reason this re-measurement sat unmade for a week. It performs steps 1-3 itself
   and asserts each, so the only human part is the reply.

   **The backgrounded case CAN be answered since 2026-09-18**: the WebSocket trigger posts through the same Kotlin builder, so the shade carries `Repondre` there too ([mobile](frontend/mobile.md#notification-quick-actions-are-on-every-android-message-notification-whoever-posts-it-resolved-2026-09-18-audited-2026-10-10)). `k.mjs` still records `SKIPPED` rather than `FAIL` when no reply is made, so a run cannot be mistaken for a product verdict.
5. **Verdict lines:** `retrievePushSecret: newer secret adopted from pending_push_secret.txt -> Keystore`,
   then `sendQueuedMessagePush: HTTP 201`, then `1 sent, 0 remaining`. A `403` means the fix is
   wrong, not that the rig is.

One rig note, met twice: the adb daemon died mid-session and the preflight reported the PHONE
unreachable. `adb kill-server && adb start-server` fixes it, and it kills any background `logcat`
capture with it.

## L. A revoked device coming back - the dev panel

**Proves** WP-DEV-PANEL-1. The cause is known and fixed; only the recovery has never been seen run.
`registerDevice` never consulted the denylist, and `resolveDeviceId` restores the same id across
reinstalls on purpose - so a device deleted from the panel came back under its old id, got a 200,
and was then filtered out of `getUserDevices` and resolved to a null KeyPackage: enrolled, invisible,
never invitable, silent, forever. Registration now answers `403 DEVICE_REVOKED` and the client
re-enrols under a fresh identity.

1. On a second device, delete this device from the dev panel (or use one whose id was deleted
   earlier).
2. Relaunch the app on the deleted device and log in.

**Verdict:** `[MLS] Device <old> was revoked - re-enrolled as <new>`, then the panel lists the new
id and the device receives again. **It costs that device's local history, by design** - a new id IS
a new device, so do not run this on a device whose messages you want.

## M. A PDF preview, on Android

**Proves** WP-POST-DOC-2. Android is the platform that decides it: its WebView has no PDF engine,
which is the whole reason pdf.js was chosen over an `<iframe>`, and nothing in the compile or the
tests can tell you the canvas path works there.

The prod half of this is already fixed and **verified live on 2026-08-04**: nginx has no `.mjs` type,
so the worker was served as `application/octet-stream` and the module loader refused it. A `HEAD` on
`/_app/immutable/assets/pdf.worker.min.*.mjs` now answers `application/javascript`.

1. Open a post carrying a PDF: the first page must render full-width under the file row.
2. Open a chat message carrying a PDF: the same page must render in the 44 px icon square.

`ConversationMediaPanel` and `AssociationDocumentManager` show no preview on purpose - they list
files without fetching them - and a password-protected vault document cannot be decrypted without
its password at all. Neither is a failure.

**Step 2 PASSED on A1 0.13.0, 2026-08-06** (prod, PDF sent from W1). The rendered first page is an
`<img alt="Aperçu de la première page du document">` fed from a `blob:`, `naturalWidth` 116x116 in
a 44 px box - two of them, one per PDF sent. Logcat clean over the whole run.

Two traps this cost, both about ASSERTING the right thing rather than about the app. The preview is
an `<img>`, **not** a `<canvas>`: a check looking for a canvas reports FAIL on a surface that plainly
works, which only a screenshot caught. And a mounted `<img>` proves nothing on its own - a broken
picture keeps its `src` - so the assertion has to be `naturalWidth > 0`. Step 1 (a PDF in a POST) is
still owed.


## M-bis. Several documents in a post: compact rows, and the save that needs its own tap - owed on iPhone

**Proves** the compact document rows of [posts](frontend/modules/posts.md#several-documents-compact-rows-and-a-cap-of-ten-attachments-owner-2026-11-02).
A row fetches nothing until tapped, so a SAVE on an unfetched row is a download that finishes AFTER
the tap; the code therefore never saves from there - the row turns "Pret - touchez pour enregistrer"
and the save runs on a second tap, inside a gesture. Whether WKWebView (the iOS app) really accepts
that second tap, and whether a save started from the first one would have been refused, only the
iPhone 12 can say.

1. Post with three PDFs: three rows, no preview, no network request for the files (the log shows no
   `downloadAndDecrypt`).
2. Tap a row: a spinner, then the in-app reader opens. Tap another row while the first loads: ignored.
3. Tap a row's download button: spinner, then "Pret - touchez pour enregistrer"; tap it again: the
   share/save sheet appears and the file is the right one.
4. A post with one PDF still shows its first page and saves in one tap.
---

## N. Offline unlock and the promotion back - owed on BOTH platforms

**Proves** the offline-unlock work. Nothing in a compile or a unit test can answer it: the whole
feature is about what a real cold start does when `POST /api/auth/refresh` cannot leave the device,
and both the keystore read and the SQLite store behave differently on hardware than under jsdom.

Requires biometrics enrolled, or "rester connecté" on. **A PIN-only account is expected to FAIL to
unlock offline** - that is the designed behaviour, not a defect.

1. Sign in normally, exchange a few messages, then force-quit the app.
2. Enable flight mode. Launch the app.
3. The biometric prompt appears and the conversation list opens on the local history. Verdict line:
   `[LOGIN] Offline unlock (no token) - local session, will promote on reconnect.`
   The offline banner is visible. It must appear **fast** - the version gate is short-circuited
   offline, so if the launch hangs ~26 s before the prompt, that short-circuit is not working.
4. Send a message. It stays `pending`, and the log must NOT show flush attempts:
   `[OUTBOX] Flush skipped - offline; the queue is kept intact for the next reconnect.`
   Repeated `transient failure (attempt N)` lines here are a failure - the queue is burning its
   backoff against an absent network.
5. Disable flight mode. Expect, in order:
   `[PROMOTE] Access token acquired`, `[WS] Connected to Chat Gateway`, then the outbox draining.
   The message turns `sent`, the banner clears, and anything the peer sent meanwhile arrives.
6. **The session-death half**, which is the one worth being careful about: unlock offline as above,
   revoke that session from Réglages > Connexions actives on another device, then restore the
   network. Expect `[PROMOTE] Session expired while offline - signing out.` and a redirect to
   `/login` - then sign back in and confirm **the full local history is still there**. Losing it
   would mean the logout wiped the encrypted store, which it must not.

## O. The update target, and the blocking version gate - owed on Android

**Proves** WP-STORE-1. The optional nag modal is gone (the version now sits passively in
`/settings` > A propos), so `minClientVersion` is the only thing that can interrupt a user, and the
destination it offers is resolved at **run time** from `installer_package.txt` - a Kotlin writer,
then `get_installer_package`, then `appVersion.ts`. `buildUpdateTarget` and the cross-process
contract are unit-tested; three things are not, and cannot be.

1. **The Kotlin actually compiles.** A `workflow_dispatch` run of `android.yml` is the only
   real compile of `recordInstallerPackage`. Nothing local exercises it.
2. **The target follows the install source.** On a **Play-installed** build the blocking gate must
   offer the Play Store; on a **sideloaded CI APK** it must offer the APK. Capture the verdict line
   with `tools/android/verify-on-device.py`:
   `[appVersion] install source: ...`
   Both sides have to be seen - the two paths differ only in that one string.
3. **The gate itself.** In `/admin/platform`, raise `minClientVersion` above the running version,
   confirm the app blocks with a button leading to the right destination, and **reset it
   afterwards**.

**Do not raise `minClientVersion` on prod until a build is actually live on Play.** Raising it
before the rollout has reached devices locks everyone out behind a button that leads to the version
they already have.

## P. The refresh cookie surviving a kill - owed on iOS

**Proves** that the iOS half of WP-ANDROID-SESS-1 does not exist. On Android the WebView cookie jar
is written lazily, so a kill with no lifecycle callback restored a refresh token one rotation behind
the one already spent; presenting it is a replay, and the server correctly revoked the session. The
fix forces `CookieManager.flush()` at the moment of rotation.

**iOS has no equivalent, and that is not the same as not needing one.** `WKHTTPCookieStore` exposes
no flush API at all, so `flush_webview_cookies` is a no-op there - a fact about the API, not
evidence about the behaviour. A suspended app swiped out of the switcher is terminated without
`applicationWillTerminate`, which is precisely the shape that broke Android.

1. Sign in. Use the app long enough for at least one refresh (5 min at the current cadence), so the
   stored cookie is *not* the one issued at login.
2. Send the app to the background, wait for it to be suspended, then swipe it out of the switcher.
3. Relaunch. It must come back **signed in**, first try.
4. Repeat immediately: a session revoked by a replay looks fine for exactly one launch.

A failure here looks like the login screen, or the app appearing signed in with nothing in it - and
it is confirmed server-side by a `revokedReason` of replay on the session row. If it fails, the
remedy is not a flush call (there is none): it is to stop depending on the jar's durability, e.g.
mirroring the rotation into the keychain the way the device key already is.

## Q. The conversation list scrolls clear of the bottom nav - CLEARED 2026-08-26 (Pixel 6a)

Ran on a freshly built and installed universal debug APK (bundle `2a4297cb`, built 15:04:49Z), which
matters because a CSS reservation is exactly the kind of change a stale bundle hides. Kept because
**two of its four criteria did not follow from the mechanism and one of the four turned out to be a
dead instrument** - all three discovered by running it, and each would have returned a false verdict.

| # | Criterion | Result |
| --- | --- | --- |
| 1 | `scrollHeight > clientHeight` on the list | **796 > 744**, where it read `744 === 744` before |
| 2 | `paddingBottom` carries `4rem` + safe-area | **88px** = 64 + 24, so the reservation reached the bundle |
| 3 | Scrolled to the end, the last tile clears the nav | bottom **878 -> 826**, exactly the nav top; `elementFromPoint` returns the TILE |
| 4 | A real swipe moves the accessibility tree | **VOID - see below** |

Geometry checks out to the pixel: 698 px of tiles + 10 px top padding + 88 px reservation = 796.
`clientHeight` stayed 744, and the nav still sits topmost at the list's bottom edge - both as
predicted once the box model is read correctly, and both the reason the original criteria 1 and 3
were wrong (they asked for a shorter box and for the nav to stop being hit there; neither can happen).

**Criterion 4 is void, and this is the important finding.** A `Swipe-Tool` gesture demonstrably drives
the scroll - CDP read `scrollTop` 0 -> 52 -> 0 across a swipe up and a swipe back, the full range -
and the user confirmed it by hand. The accessibility tree reported **identical tile coordinates before
and after**, to the pixel. So the tree does not reflect an inner scroll container's offset in this
WebView, and the criterion cannot distinguish a working scroll from a broken one: it has now been
observed identical in BOTH states. **This retroactively voids the 2026-08-26 baseline inference that
"a device swipe moved the accessibility tree by zero pixels, confirming the defect"** - that was an
insensitive instrument, not evidence. The defect's real evidence was the geometry
(`scrollHeight === clientHeight`), which was sound. The witness to use instead is CDP-read
`scrollTop` across a real `Swipe-Tool` gesture, in both directions.

**The spinner half is half-established.** With the list at the top, a full pull-down raised **no
indicator at all** (a `MutationObserver` armed before the gesture saw zero insertions, so this does
not rest on CDP round-trip timing), which is what a live socket should produce. What was NOT
independently confirmed is that the socket was in fact up at that moment: the preflight had reported
A1 `OFFLINE` ten minutes earlier, right after the fresh install, and the UI showed no offline banner
by the time of the gesture. **A declined gesture is correct while connected and a DEFECT while
offline, so "no spinner" only means what the socket state says it means.** The offline direction -
spinner present, and persisting for the reconnect rather than a fixed 600 ms - is unrun. Worth one
pass with `net.mjs` the next time the phone is on the bench; it is not what the P1 was about.

## R. The shrunk release APK actually runs - owed on Android

**Proves** that enabling `isShrinkResources` and excluding `com.google.android.material` did not
remove something the app needs at run time. **Every Android gate in this repository misses both.**
The debug build type sets `isMinifyEnabled = false`, so a debug APK never runs R8 or the resource
shrinker at all; a green `assembleUniversalRelease` proves the shrinker did not crash, never that
what survived is enough; and `androidPlayRecommendations.test.ts` reads the two settings as text and
can say nothing about either outcome. Reasoning and the evidence behind each change are on
[mobile](frontend/mobile.md#the-release-builds-shape-and-what-google-plays-analysis-asked-of-it).

Test the **release** artifact from `android.yml`, not a local build: a locally re-signed
release cannot be installed over the existing app without an uninstall, and an uninstall costs a
re-enrolment. **IT DOES NOT COST A 2FA PROMPT, AND THE SENTENCE THAT SAID SO HELD THIS CHECK UP.**
The campaign's test accounts are Authentik service accounts reached through the "Se connecter avec
un mot de passe" link (labelled "Connexion externe (service-account)" before 2026-11-20), and they carry no second factor; 2FA is a PRODUCTION-account property
(user, 2026-09-23). A session declined to start this check on the strength of the old wording, which
is the cost of a precondition nobody re-measured. **TWO signed artifacts now exist and the RELEASE one is the target:**
v0.14.5 of 2026-08-26 carries both Android fixes and went to Google Play production, so its attached
`app-universal-release.apk` (36 MB, beside the 15 MB `.aab`) is the build users actually got - test
THAT, and note a release asset does not expire. The `workflow_dispatch` of 2026-08-27 (run
`33024610295`, signal given, green in 12m37s) is a second, LATER build off `main` with the bun
backend migration in it, and it is kept ONLY as the run artifact `android-release` (29 MB),
**which expires 2026-11-24** - so it is not a thing to plan a device pass around.

That run also PROVED the gating rather than asserting it: `Upload to Release` and `Publish to Google
Play (production)` both **skipped**, because each is `if: github.event_name == 'workflow_run'`. A
dispatch therefore attaches nothing to any release, cannot overwrite v0.14.5's assets, and ships
nothing to users. Use one only to re-check a fix made after the release was cut.

**RUN 2026-09-23 ON THE SHIPPED `v0.18.21` ARTIFACT - FIVE OF SIX PASS, AND STEP 2 IS BLOCKED ON A
FIXTURE THAT DOES NOT EXIST RATHER THAN ON A DEFECT.** Measured on the Mi 9T against
`app-universal-release.apk` taken from the release itself. **Download it BY ASSET ID**: `gh release
download` and `gh release view --json assets` both read a representation that reports zero assets
minutes after a release is cut, and a session treated that as a regression in the release it had
just shipped; `gh api repos/{owner}/{repo}/releases/{id}/assets` is the authoritative list. The
artifact talks to PRODUCTION - that is what makes it the shipped build, and why the rig's estate
guard correctly refuses to grade a campaign row on it (`pin.mjs` said so, and was right).

| Step | Verdict | The evidence, and not the impression |
| --- | --- | --- |
| 1. own background | **PASS** | The APK's own resource table declares `() #fff9fbff` / `(night) #ff070b12`, the two colours this check names, so the assertion is LOSSLESS and not a pixel judgement. A screen recording of the cold launch holds `#060a12` for the first 500 ms - `#070B12` with one LSB of h.264 chroma loss per channel - before anything else drew. No grey flash. |
| 2. a face in the shade | **OWED, no longer blocked** | The fixture exists and the path answered on the DEBUG build (`decodeSampled: 512x512 -> inSampleSize=2`, `largeIcon=true`), 2026-09-24. What is left is the same run on `bun a1apk.mjs --release`, whose install costs the device. See below. |
| 3. French channels | **PASS** | All six survive R8 WITH their descriptions: `canari_messages` "Messages Canari", `canari_mentions` "Mentions Canari", `canari_calls` "Appels Canari", `canari_social` "Activite sociale Canari", `canari_reactions` "Reactions a vos messages", `canari_forms` "Rappels de formulaires". A seventh, `default`, is named **"Default"** in English - it is `tauri-plugin-notification`'s own hardcoded literal, created on plugin load in BOTH build types, and nothing posts to it. Library blemish, not a shrinking regression ([backlog](backlog.md)). |
| 4. both system bars | **PASS** | `env(safe-area-inset-top)` = `34px`, `env(safe-area-inset-bottom)` = `24px`, left/right `0px`, with `viewport-fit=cover` intact. At `devicePixelRatio` 2.475 that is 84 and 59 physical pixels, matching the status bar and the gesture bar on screen. |
| 5. picker, dialog, biometric | **PASS, all three** | File picker: `com.android.documentsui/.picker.PickActivity` became the top resumed activity on a real touch. Dialog: a `role=dialog` rendered with its French copy and both actions. **Biometric - the one that broke before**: `ActivityTaskManager: Displayed fr.emse.canari/app.tauri.biometric.BiometricActivity for user 0: +84ms`, no `InflateException`, the system `BiometricPrompt` bound its credential view and animated in, and dismissing it rejected the promise and returned to `MainActivity` with no crash. |
| 6. refuses a device transfer | **PASS** | `aapt2` on the artifact reads `android:allowBackup=false` AND `android:dataExtractionRules=@0x7f120000`, which resolves in the resource table to `xml/data_extraction_rules -> res/4j.xml`. The shrinker RENAMED the file but kept it, which is why an `unzip | grep data_extraction` finds nothing and reads as absent. `dumpsys` on Android 16 does not print the attribute at all, so the artifact is the only witness. |

**THE FIXTURE NOW EXISTS, MEASURED ON DEBUG 2026-09-24 - WHAT IS LEFT IS THE INSTALL.** The
paragraph below said no notification the campaign can trigger carries a bitmap. That is no longer
true, and the route it named as second is the one that worked: **an association created on the LOCAL
estate, with a logo uploaded through the app's own cropper**, which writes `logoMediaId` and makes
`/api/media/public/<id>` serve real bytes (`200 image/webp`, measured). Publishing as that
association announces to the whole feed audience through `PostAnnounceScheduler`'s minute tick, and
the phone answered with the line the step requires:

```
CanariFCM: onMessageReceived: type=social ...
CanariFCM: showSimpleNotification: type=social channel=canari_social title=<the association> a publie
CanariFCM: fetchPublicMediaIcon: cached for <media id>
CanariFCM: decodeSampled: 512x512 -> inSampleSize=2, target=158
CanariFCM: showSimpleNotification: notifId=10001 channel=canari_social largeIcon=true
```

**THE RECIPE, BECAUSE A FIXTURE THAT SURVIVES ONLY IN A CHAT HISTORY IS NOT A FIXTURE.** It lives
in the estate's database and object store, so a rebuilt local estate loses it and it is rebuilt like
this, all of it through the app's own code paths:

1. `update users set admin = true where id = <the peer's>` on the local Postgres - association
   creation is global-admin or BDE `MANAGE_ASSO`, and no local account had either.
2. As that account, `/associations/new` - name and slug only; the slug derives from the name.
3. `/associations/<slug>/edit`, "Changer le logo", stage `fixtures/msg4-image.png` on the cropper's
   `input[type=file]` (`attachFiles`), then "Utiliser cette image". This is the ONLY step that
   cannot be an API call: the cropper exports a `Blob` the upload takes.
4. Check the estate, not the screen: `logoMediaId` is set, and
   `curl -o /dev/null -w '%{http_code} %{content_type}' /api/media/public/<id>` answers
   `200 image/webp`.
5. Publish as the association from that client's own page - `apiPost(cx, '/api/posts',
   { associationId, markdown })`. The announce tick is `* * * * *`, so the push follows within a
   minute; `[ANNOUNCE] post=... kind=association recipients=N` in social-service's log says it went.

**A `[NOTIFY] association <id> pushes the actor's face, not its logo` warning means the fixture is
broken, not the app** - that line separates a logo nobody uploaded from a column that cannot be
read, and neither of them measures step 2.

**That run was on the DEBUG build, so it is not check R** - `isMinifyEnabled` is false there and
nothing was shrunk. It settles the FIXTURE and nothing else: the path is reachable, the bytes are
real, and the evidence line fires. Re-running it against `bun a1apk.mjs --release` is the whole of
what step 2 has left, and that install is what costs the device.

**AND THE FIRST ROUTE NAMED BELOW IS NOT AVAILABLE AT ALL.** "Giving a test account an avatar
server-side" cannot be done on any estate here: `users` has no avatar column, and
`/api/mls/push/avatar/:id` proxies core-service's `users/:id/avatar`, which fetches from
**MiGallery** - another repository's estate, keyed by the school's own photo directory. An account
without a photo there returns `absent`, and writing one is not a change this repository can make.
The association-logo caller is the only feeder a fixture can reach.

**WHY STEP 2 COULD NOT BE MEASURED ON 2026-09-23, AND WHAT UNBLOCKED IT.** The step needs a notification
carrying a real bitmap, because `decodeSampled` is the line that separates "the avatar arrived" from
"the fallback looked fine". Its ONLY feeder is `cachedRemoteIcon`, which has exactly two callers: a
user avatar and an association logo. **No test identity on any estate has an avatar image** - the
app renders initials for them - and **the frontend exposes no user-avatar upload anywhere**: every
`input[type=file]` in it belongs to association documents, the association logo cropper, a calendar
event, the chat composer, the form builder, post create/edit, the settings backup or the community
admin panel. So no notification the campaign is able to trigger can carry a bitmap, and the log line
is unreachable by construction. The association-logo path is reachable only by posting AS an
association on production, which publishes to real students and is therefore not a test. **Unblocking
it means giving a test account an avatar server-side**, or setting a logo on a test association on
the LOCAL estate and running step 2 against a release-configured APK built for that estate - the
minification is identical, so it measures the same R8 output ([backlog](backlog.md)).

**THE P1 THIS RUN FOUND - AND THE READING THAT LOOKED LIKE ITS PROOF AND WAS NOT.** The shipped
`v0.18.21` library compiles `setWebContentsDebuggingEnabled`, because the `devtools` Cargo feature
sat in plain `[dependencies]` and wry gates that call as
`#[cfg(any(debug_assertions, feature = "devtools"))]`; `tauri.conf.json` supplies its argument as
`true`. On an ordinary phone that is an inspectable WebView, and with it the MLS state, decrypted
message content and the access token the repository's rule keeps in memory *precisely* because
memory is supposed to be unreachable. **`open_devtools()` at `src/lib.rs` is correctly
`#[cfg(debug_assertions)]`-gated, which is why auditing that call site clears a release that is not
clear** - nothing opens a panel, and that was never the security property. The feature is removed in
`0.18.22`.

**THE PROOF IS THE BINARY, AND THE PHONE IS DISQUALIFIED FROM GIVING ONE.** `strings | grep -c` on
`lib/arm64-v8a/libmines_app_lib.so`: **1 in the shipped `v0.18.21` artifact, 0 in the new build**,
same architecture, same release profile, and 0 in `classes.dex` too. The runtime probe cannot
corroborate either half, and the reason is a property of the test device rather than of the app:
**the Mi 9T reports `ro.build.type=userdebug`, a ROM that enables WebView debugging for every
application on it.** Measured, not assumed - the new APK, which provably contains no enabler
anywhere, still opened `@webview_devtools_remote_<pid>` for its own pid. So the 2026-09-23 reading
that first raised this was TRUE and EMPTY: it would have appeared whatever the artifact contained.
**What is owed is the same `/proc/net/unix` probe on a `user`-build device**, which is the only kind
that can tell an app's own setting from the ROM's.

1. **The app starts on its own background, not grey.** `windowBackground` is now
   `@color/app_background`, so the gap before SvelteKit hydrates is `#070B12` dark / `#F9FBFF` light
   - the colour the page settles on, where it used to be the parent theme's `colorBackground`.
2. **A notification with a face still shows the face.** This is the only path that decodes an image,
   so a stripped class or resource surfaces here as the initials disc. Require both: a face in the
   shade, and `decodeSampled: <W>x<H> -> inSampleSize=<n>, target=<t>` in logcat - the log line is
   what separates "the avatar arrived" from "the fallback looked fine".
3. **The notification channels are still named in French.** Strings are the resources most exposed
   to shrinking, and a stripped `values/strings.xml` entry is invisible until someone opens the
   app's notification settings.
4. **The two system bars still have their gap.** The theme parent changed, so re-read
   `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)` through CDP and require non-zero,
   as measured on 2026-08-07.
5. **A file picker, a dialog, AND THE BIOMETRIC PROMPT still open.** The claim under test is that
   nothing referenced the excluded library. **This step said "the only native UI this app has" and
   named two of three** - and the one it left out is the one that broke: `app.tauri.biometric`'s
   `auth_activity.xml` inflates an `androidx.coordinatorlayout` root that only
   `com.google.android.material` was carrying, so every biometric call died in the inflater. An
   enumeration of native UI is a claim about the whole app and must be derived from the LAYOUTS the
   dependencies ship, never from the Kotlin this repo wrote - a layout is a reference no source grep
   sees. Google Play reported the same crash from the field on versionCode 14005 on 2026-08-27,
   which is what [the vitals watch](../../tools/play-vitals/README.md) now reads.
6. **The installed package refuses a device transfer.** `adb shell dumpsys package fr.emse.canari`
   must show `dataExtractionRules` resolved, not just `allowBackup=false` - the attribute that does
   NOT cover device-to-device transfer on Android 12+. Asserting the merged manifest is what the
   build already proves; this asserts the artifact Play will actually ship.

**A debug pass covers none of this**, which is why this check is separate from Q - cleared on a
debug APK on 2026-08-26, on a build that by definition never ran R8.

## S. An iPhone obtaining a push token at all - RUN 2026-08-28, split verdict

**Proves** that the ordering fix of 2026-08-28 works, and it is the only thing that can: the call it
replaced compiled perfectly and could never succeed, so a green iOS build says nothing here.
Measured 2026-08-27, `push_token` held 49 `android` rows and had **never** held one `ios` row - no
alert, no mention and no CallKit ring had ever reached an iPhone. Mechanism on
[mobile](frontend/mobile.md#the-fcm-token-an-iphone-could-never-obtain-and-the-silence-that-hid-it-for-the-platforms-life).

**Steps.** Install the TestFlight build of 0.14.8 or later on the iPhone, sign in, and put the app in
the foreground once - `didBecomeActive` is the trigger, so a launch is enough. Then, from this
machine:

```
<ssh to the host> 'docker exec <prod postgres container> psql -U <db user> -d <db> -c "SELECT platform, count(*) FROM push_token GROUP BY platform"'
<ssh to the host> 'docker logs --since 30m <chat-delivery container> 2>&1 | grep PUSH_UNAVAILABLE'
```

**PASS** = an `ios` row exists. Then send the iPhone a message from another device with the app
killed, and confirm the alert arrives: the row proves registration, not delivery.

**A `[PUSH_UNAVAILABLE] ... platform=ios reason=no-token` line is NOT a pass, but it is not a
regression either** - it is the first time the platform has reported anything, and it says the
ordering was not the only broken link. The candidates left, and the device log that separates them,
are in [backlog](backlog.md) under the P1; `[CanariPush] APNs token not here yet` versus
`[CanariPush] FCM token synchronised` names the branch, and reading it needs `idevicesyslog` or a Mac.

**Neither answer arriving means the build did not reach the phone.** Check the version the device
runs before reading anything into the silence - TestFlight is the beta channel and an ordinary
install is not automatic.

### The run of 2026-08-28, 01:23 Paris - what it settled and what it did not

**Conditions, which matter because the first attempt was worthless.** A tester uninstalled and
reinstalled 0.14.8 from TestFlight (`REGISTER_DEVICE ... isNew=true` at 01:14:45, a device id never
seen before), in a window with no CD deploy running. An earlier attempt the same night was void:
five CD deploys landed between 00:40 and 00:52 and each restarts every container, so the logs that
would have carried a report were destroyed as they were written. **A hardware check and a push to
`main` are mutually exclusive, exactly as a campaign run is.**

**The half that PASSES.** At 01:23:39 the server printed, for the first time in the platform's life:

```
[PUSH_UNAVAILABLE] user=0acc3ab9... device=tauri-0acc3ab9...-mtc545la-ebnu platform=ios reason=no-token
```

The client classified its own failure, the server printed it unrewritten, and one `GROUP BY` now
answers a question that previously took a CORS incident to stumble into. The instrumentation is
verified on hardware, which is the only way it could be.

**The half that FAILS.** `reason=no-token` means `getFcmToken()` read nothing for four minutes:
the OS never handed this app an FCM token. **The ordering fix was necessary and is not sufficient** -
`push_token` still holds `android | 49` and no `ios` row.

**One inference made during the run and RETRACTED, recorded so it is not made again.** The device
reconnected its WebSocket 12 times in 15 minutes, each reconnection paired with a `REGISTER_DEVICE`,
and that was read as a full client re-initialisation which would reset the module-level
`pushAttempted` and prevent the four-minute ladder from ever completing. **It did complete**: the
ladder that reported started around 01:19:39 and ran straight through the events at 01:20:10,
01:21:36 and 01:22:36. So those events are socket and device-registration churn, not a teardown of
the JS context, and the module state survives them. Android shows the same churn (7 in 10 minutes).
Whether the churn itself is a defect is a separate question and is not evidence about push.

**What the next run must separate, and why it needed a build.** `reason=no-token` cannot say
WHETHER AN APNs TOKEN EVER ARRIVED, which is the fork the two candidates hung on. That fact is known
on the device and was written only to a console this machine cannot open.

#### The cause was then found without another run, and the re-run is what closes this

**Read the order, 2026-08-28.** `FIRMessaging.APNSToken` is set only by
`application:didRegisterForRemoteNotificationsWithDeviceToken:`, this app does not own its
`UIApplicationDelegate` (wry installs one inside `ffi::start_app()`), and Firebase's App Delegate
Proxy - the declared bridge - samples `sharedApplication.delegate` exactly once, at
`[FIRApp configure]`, which runs from `main()` before the application exists. It found nil and never
retried, so the APNs token had nowhere to land on every launch the platform has ever had. Full
account on
[mobile](frontend/mobile.md#the-apns-token-had-nowhere-to-land-because-the-proxy-meant-to-catch-it-installed-nothing).

**The re-run is therefore the proof, and it is worth stating what each outcome means** - everything
native here is verified by compiling, which proves nothing about running.

- An `ios` row in `push_token` closes the P1 outright.
- Another `[PUSH_UNAVAILABLE]` is no longer ambiguous: the reason now names which branch failed -
  `no-apns-token` (APNs still never answered, so look at entitlements, provisioning and the
  notification permission), `fcm-token-fetch-failed` (APNs answered and FCM refused),
  `apns-registration-refused` (the OS refused registration, a branch that previously had no observer
  at all) or `app-delegate-absent`. **None of the four is the cause just fixed**, so a repeat of
  `no-token` itself would mean the hook did not install and the log line
  `[CanariPush] APNs token hook installed on ...` is the thing to ask for.
- Run it in a QUIET WINDOW. The first attempt of 2026-08-28 was voided by five CD deploys in twelve
  minutes: a push to `main` restarts every container and destroys its logs, so a hardware check and a
  push are mutually exclusive, exactly as a campaign run is.

## T. The redirect URI an iOS build asks Authentik for - owed on iOS

**Proves** the fix for App Review's rejection of 2026-08-30 under guideline 2.1(a). **Precondition:**
a build carrying `tauri-plugin-os`; on anything older the check measures the defect, not the fix.

1. Fresh launch, then tap **Sign in**.
2. **The verdict is one log line**: `login returnTo=/chat uri=fr.emse.canari://callback`. Any `uri=`
   containing `tauri://localhost` is a FAIL and is exactly what App Review saw.
3. The login page must arrive in an `ASWebAuthenticationSession` sheet - it carries a Done button and
   names the `auth.canari-emse.fr` host above the page. The app's own view navigating to Authentik is
   the same FAIL wearing different clothes: it is the other half of the branch step 2 measures.
4. Finish the login. `/auth/callback` runs and the conversation list appears.

**Server-side, for a verdict that does not depend on reading the client's log:**
`<ssh to the host> 'docker logs <miconnect server container> --since 10m 2>&1 | grep -a authorize | tail -3'`
prints the request Authentik actually received - its `redirect_uri`, its `status` and the client's
`user_agent`.

**An iPhone settles this check for the iPad**, which is the one place in this file where hardware we
do not own is not owed a run of its own: `platform()` is a constant compiled into the iOS target, and
the iPad's only difference - its user agent - is no longer read by anything
([mobile](frontend/mobile.md#the-ipad-that-called-itself-a-macintosh-and-the-login-app-review-could-not-finish)).
It settles NOTHING about iPad layout, which nothing here has ever measured.

## U. The biometric cadence: every 12 h skips the sheet, every time keeps it - owed on BOTH platforms

**Proves** the cadence ([auth](frontend/modules/auth.md#how-often-the-sheet-comes-back---the-biometric-cadence-2026-09-28)).
**Precondition:** a build carrying `getKeyBytesUnattended`, biometrics enabled. Check G still holds
as written: enabling records no proof, so its first relaunch prompts under either cadence.

1. Default cadence (Settings > Security shows **Every 12 h** selected). Cold launch: the sheet
   appears, unlock. Expect `[BIOMETRIC] Prompt due (cadence=every_12h, lastPrompted=never)`.
2. Kill and relaunch within 12 h: **no sheet at all** - neither the OS prompt nor the in-app
   `BiometricBottomSheet` - and the conversation list appears. Expect `Prompt skipped` and, native
   side, `retrieve_device_key: unattended read (no biometric sheet)`. Check G's step 4 (messages
   persist) must hold on this session too: the key reached the frontend the same way.
3. Switch to **Every time**, kill, relaunch: the sheet is back on EVERY launch. On iOS this is the
   property the user most wanted kept - the read is `getKeyBytes`, the `.userPresence` item.
4. Back to **Every 12 h**, turn biometrics off then on: the cadence radio keeps **Every 12 h**, and
   the next launch prompts (forgetting dropped the proof).
5. From the PIN modal (cancel the sheet once), tap **use biometrics** while inside the window: the
   sheet MUST appear - that button never reads unattended.

**Android, Mi 9T, `c8e572070` against the local estate (2026-09-28): the cadence decisions all hold,
step 5 does not - and the defect behind it predates the cadence.** The phone has no enrolled finger,
so a PROMPTED read ends in `Authentication error: 11` and the PIN modal; the proof was seeded through
CDP (`canari_biometric_last_prompted_unlock_at`) rather than written by a real success, and the
Settings radio was not driven. Measured:

| Case | Log | Verdict |
| --- | --- | --- |
| no proof, every 12 h | `Prompt due (cadence=every_12h, lastPrompted=never)`, `getKeyBytes` | due, prompted |
| proof 1 min old | `Prompt skipped`, `unattended read (no biometric sheet)`, `getKeyBytesUnattended`, `MLS ready` | no sheet, list decrypted, 0 `Failed to decrypt SQLite` |
| message sent in that session, cold relaunch | same skipped path | the message is still there - the key wrote AND read the store |
| every time, proof 6 min old | `Prompt due (cadence=every_launch, ...)`, `getKeyBytes` | due, prompted |
| proof 13 h old | `Prompt due (... lastPrompted=780 min ago)` | due |
| proof 60 min in the FUTURE (clock set back) | `Prompt due (... lastPrompted=-60 min ago)` | due |
| step 5: the modal's button, fresh proof | `unattended=false`, then `[BIOMETRIC] Failed - no local user found.` | **FAILED**: never reached the keystore |
| step 5 again, on the fix (same day, uncommitted diff `112e8236036d` on `3d25f2d76`) | `unattended=false`, `getKeyBytes`, `keystore_empty` read off the typed code, 0 `Unrecognised state-load failure` | prompted - the sheet would appear |
| proof 1 min old, on the fix | same skipped path, `MLS ready` | no regression |

**Step 5 failed because a failed launch unlock forgot who the user is.** The catch of `loginImpl`
called `clearUserLocally()` on every failure, `keystore_empty` included, so the button that follows
found `currentUserId()` null and stopped before any read - with an English, non-Paraglide error.
Fixed the same day and shipped in `v0.18.28`: the catch forgets the identity on
`SessionExpiredError` only (a revoked device is already forgotten by `wipeRevokedDevice`), `mls-core`
throws a typed `KEYSTORE_KEY_UNAVAILABLE` instead of the sentence two call sites matched by regex,
and the English error became `auth_biometric_no_user`.
Still owed: a real finger (the proof written by a success), the Settings radio (step 4), and all of
iOS.

## V. The camera swipe on a fresh Feed after publishing - owed on Android

**Proves** [the modal that left the overlay stack](frontend/mobile.md#a-modal-closed-by-its-owners-state-left-the-overlay-stack-and-the-tab-swipe-stood-down-2026-10-09).
**Precondition:** a build carrying it, the Mi 9T, a signed-in account that may publish.

1. Open the Feed, publish a post from the composer (the modal closes by itself).
2. Immediately, with no other navigation, swipe right from the Feed: the camera must open, first time.
3. Repeat three times. The failure was 3 of 3 on the first load after publishing.

A refusal here means some OTHER overlay is still registered: read `historyOverlayStackDepth()` over CDP.

**`PASS` on the Mi 9T, `v1.2.6-alpha.1`, 2026-10-13, 4 of 4.** A post typed and published from the
header's "Publier" (the modal closed by itself 658-1099 ms after the click), then at once one
`adb input swipe 200 1200 1000 1200 180`: `/camera` every time. The swipe is injected, not a finger;
the same swipe opens the camera from a feed nobody published on. The bench posts were deleted
afterwards. Evidence: `<harness-dir>/a1-bench/r1013-owed/checkV*.json` and frames.

## iPad and rotation - owed on an iPad\n\nSwitching into Canari from another app does not rotate the window on an iPad (reported 2026-08-28); it needs an iPad. The Android phone rotation is decided and shipped: portrait under 600 dp, free on a tablet (`canari_lock_portrait`, [mobile](frontend/mobile.md#the-window-layout-the-keyboard-and-the-orientation-lock)).\n

## AS. Two accounts on one iPhone install: A -> B -> A -> B - owed on the iPhone 12 before the stable

**Proves** [one MLS state per account](frontend/modules/auth.md#one-mls-state-per-account-on-a-native-install-owner-decision-2026-11-02)
on the platform it was built for: every gate on it is a host test, and the switch, the App Group
copy the notification extension decrypts with and the activation mirror are native. **This is the
reading the per-account slot (#2919) owes before a stable carries it.** **Precondition:** a
pre-release carrying #2919 on the iPhone 12 bench phone, two bench accounts A and B where B has
never signed in on this install, a third device signed in as a third account with a DM to A and a
DM to B, and the device log (`tools/ios-device`) for the `[MLS_ACCOUNT]`, `[MLS]` and `[CanariPush]`
lines.

1. **A, then A -> B.** A signed in with a DM open. Sign out, sign in as B. Expect
   `slot selected for the signing-in account: Moved { parked_other: true, unparked: false }`,
   `slot state parked` and `the extension's copy of the previous account's state removed`.
   Background the app, then bring it back. Lock the phone; the third device writes to B - the
   notification shows the CONTENT. It writes to A - the notification shows no content, and nothing is
   written for A (no `[KG_PUSH_JOIN]` or state write naming A's account).
2. **B -> A.** Sign out, sign in as A. Expect `Moved { parked_other: true, unparked: true }`. A's
   history opens. The third device sends, A replies, the third device decrypts the reply. Lock the
   phone; a message for A shows its content.
3. **A -> B.** Sign out, sign in as B. B's DM continues where step 1 left it. Kill the app and
   relaunch it once: `[CanariPush] mirror to App Group done` appears, and no
   `[CanariPush] mirror mls.bin failed`.
4. **Reboot.** Unlock once, lock, the third device writes to B: the content shows.
4b. **B's "forgot PIN" leaves A intact.** With A having signed in last, sign in as B and take "forgot
   PIN" at B's PIN gate. Expect `[MLS_ACCOUNT] the PIN reset is staged` then `the PIN reset is
   committed`, and no `terminer_session_mls` with a sweep; A's state - parked under A's directory - has
   the same sha256 as before, and A then signs in with its history. With the network cut before the
   reset, expect `the PIN reset is rolled back` and B's old PIN still opening B's history.
4c. **An unproven state is never shown to a new account, and goes back to its owner.** On a SECOND
   install (or after steps 5-7 below are read: this step leaves A's state where steps 1-4 did not),
   install a build from before the owner record, sign A in, then install the pre-release over it (A's
   `mls.bin`, no `mls.owner`; at the first start expect `the account its push context names is marked
   as one a state opened for`, and NEVER `could not be seeded at start-up` nor `is created after
   start-up`). **Accepted residue, pre-1.3.0 installs only**: if the old build's last sign-in was B's
   (B used the phone after A and never wrote a state), the seed marks B, and B meets A's state once as
   the old-PIN refusal - A's state stays whole and A still opens it. Record which account the seed line
   names when the reading is taken. Sign in as B, who never signed in on this install, and MISTYPE B's PIN
   once before typing it right: expect `the slot's state of UNPROVEN owner set aside as
   unproven.residue-<n>` at B's sign-in, and B's PIN gate is B's
   ordinary one - "Créer mon PIN" when B has no PIN yet, "Déverrouiller" otherwise - which opens with
   B's own PIN on a fresh state. B never sees "Mon PIN a changé sur un autre appareil → Récupérer mes
   messages", nor any failure to open a saved state (round 6 offered B A's state, and B met it). Sign out,
   sign in as A: expect `a state of unproven owner set aside earlier is offered to the signing-in
   account`, A's history opens, and `mls.owner` names A.
4d. **B revoking the phone with A parked leaves A whole, and takes B's key.** With A parked and B signed
   in, note B's keystore alias (`<B's userId>_<B's deviceId>`, in `keystore_aliases.xml` on Android, the
   `[DEL-LOCAL]` lines on iOS). Remove this phone from B's device list on another device. Expect
   `another account's MLS state is on this install - only the revoked account is wiped` (or `other
   account(s) recorded`), never `wiping this device back to a fresh install`; then `[REVOKED-LOCAL] ...
   done` for B, and no `[DEL-LOCAL]` line about B (B was revoked, not deleted). Afterwards B's alias is ABSENT from the keystore (`BiometricService.isKeyPresent` false; on
   Android no `<B's alias>` entry), and the run holds ZERO `no keystore entry can be named` lines and
   ZERO `the revoked account's wipe did not finish` lines. A then signs in with its history, its PIN and
   its biometric unlock.
4e. **A reset cut by a reload, then an account switch** (rounds 9 to 11 of the review of #2919). At B's
   PIN gate take "forgot PIN", and kill the app the moment `the PIN reset is staged by document <n>`
   appears (before `committed`); relaunch online. Expect, before any unlock, `an unsettled PIN reset is
   adopted by document <m>` and then, from the server's answer, `the reset is committed` with the gate
   at once in "Créer mon PIN" (or `rolled back` when the server had not been reached, and B's old PIN
   opening B's history) - never a `.resetting` left behind, never B's old state unparked after a
   commit. Repeat with the phone OFFLINE at the relaunch: B's sign-in shows "La réinitialisation de
   votre PIN attend la réponse du serveur", logged `sign-in refused, as expected` at INFO; reconnect,
   retry, and the reset settles. Then sign out, sign in as A: A's history opens, its state's sha256
   unchanged; back to B: B's new PIN opens a fresh state. At every activation of this step note the
   `[MLS_ACCOUNT] activation mirror: waited N ms for the state lock, held it M ms` line - a reset holds
   the state lock, and a wait here is the one most likely to stall.
5. **The greps, over the whole run, each ZERO:** `TWO STATES`, `cut part-way`, `sign-in refused`,
   `superseded`, `not the push's account`, `a PIN reset was cut`, `committed PIN reset's removal was cut`, `no keystore entry can be named`,
   `wipe did not finish`, `[DEL-LOCAL]`, `after its erasure`. `residue` appears ONLY on step 4c's install (`UNPROVEN owner set aside as
   unproven.residue-<n>`), never on the install of steps 1-4.
6. **The files** (`xcrun devicectl device info files` on the app container and the App Group), on the
   install of steps 1-4, once step 4d ended with A signed in: NO 64-hex directory under
   `mls_accounts/` - A's state is in the slot again and B's went with its revoked wipe - and no
   `.parking`, `.unparking`, `.resetting`, `.committed` or `.residue-<n>` entry; `mls_accounts/unproven.declined`
   absent or empty (B's entry from 4b, if its reset committed, is pruned by the wipe of B);
   `mls.owner` in the slot names A; the App Group `mls.bin` has the same sha256 as the slot's.
7. **The mirror's cost:** between the two `didBecomeActive` mirror lines of one activation, under
   about 100 ms; and every `[MLS_ACCOUNT] activation mirror: waited N ms for the state lock, held it
   M ms` line of the run, both numbers noted - a wait in the hundreds of milliseconds is a main-thread
   stall behind a multi-megabyte write, and blocks the stable like step 5.

`sign-in refused` is expected ONLY as step 4e's offline `sign-in refused, as expected` (INFO).

**Any line of step 5, a missing content in steps 1-4, a key of B left in step 4d, or any directory or suffix in step 6 blocks the
stable.** The result goes into the [per-account backlog entry](plan.md#readings-owed).

## X. The scroll after an edge swipe - owed on the Mi 9T

**Proves or refutes** [the swallowed scroll](frontend/design-reference.md#41-the-system-back-gesture-takes-the-edge-touch-and-the-swipe-back-stayed-armed-mi-9t-2026-10-05):
adb-injected edge gestures may not behave as a finger, so this is a REAL-FINGER reading. **Precondition:**
a build carrying the `[swipeBack]` lines, gesture navigation on, a conversation with enough messages to scroll,
the page inspectable over CDP (console) or `logcat`.

1. Open the conversation, tap the text field, close the keyboard with the system back swipe from the
   left edge. Expect `[swipeBack] armed at x=<small>` then `[swipeBack] touch cancelled (tracking=true...)`
   and the conversation STILL open.
2. Immediately scroll the list from mid-screen with one finger. Does it move on the FIRST stroke?
3. Repeat the edge swipe, wait 3 s, then scroll. Then repeat with a scroll from the edge strip itself.
4. If the first stroke is swallowed with a `cancelled` line before it: it is the engine after a cancelled
   sequence, and the question moves to the WebView (record it, do not patch the page). If it is swallowed
   with NO `cancelled` line: the edge touch was not seen by the page at all.

## W. The composer stands still while the keyboard rises - owed on BOTH phones

**Proves** [the two stale numbers of a keyboard rise](frontend/modules/chat.md#every-keyboard-rise-moves-the-composer-for-a-moment-on-both-phones-measured-2026-10-02-fixed-2026-10-09-reading-owed).
Method of the original reading (#1345): over CDP, sample the composer's top
(`.chat-composer-footer`, `getBoundingClientRect().top`) every animation frame while tapping the
text field of an open conversation.

1. **Mi 9T**: the top goes from ~877 straight to ~532, with NO frame near 174 (it sat there 60-100 ms),
   and `visualViewport.height` never reads below `innerHeight` by a keyboard's worth.
2. **iPhone 12**: the top goes from 766 straight to ~487 pt, with NO ~400 ms plateau at 465, and the
   closed composer is where it always was (the pin is released on close).
3. Open and close the keyboard five times each: no frame outside the two resting positions.

**iPhone 12, `v1.2.3-alpha.5`, 2026-10-11: `FAIL` in a new shape, 3 of 3 rises.** The store build is
not inspectable, so the composer was read from WDA's MJPEG stream (~22 frames/s, a frame every 45 ms).
Step 2 holds: the composer goes from 766 to 487 pt with no plateau at 465, and a close goes back to
766 in one frame. Step 3 fails. The native "+" twin is at 487 in the first frame of the rise. The web
layer is not: for five or six frames (~250 ms) it is drawn about one keyboard height LOWER, then it
slides up. The web composer is hidden behind the rising keyboard, the "+" floats alone, and the dev
banner slides from y=333-353 pt up over the glass header. In points per frame: banner
333/282/204/117/72/60, composer 713/642/592/546/501/487. Frames:
`<harness-dir>/ios-bench/r1011/kbd2`, `kbd3`, and the contact sheets
`kbd2-contact*.png`.

**Mi 9T, `v1.2.6-alpha.1`, 2026-10-13: `PASS` with the system keyboard (AOSP LatinIME), 5 of 5
rises and 5 of 5 closes.** The composer's top goes from 869.5 straight to 524 CSS px in one frame
and back to 869.5 in one frame on close; no frame near 174 and no other resting position. The raw
double report is still there underneath: in 4 of 5 rises ONE frame reads `visualViewport.height`
230.3 against an `innerHeight` already at 588 (945 - 2 x 357), so step 1's second clause, read
literally, fails - and `computeSnapshot` absorbs it, which is the fix this check proves.
**A short keyboard escapes that guard.** The bench's ADB keyboard is 90 px tall, under the 160 px
`keyboardOpenThresholdPx`, so `layoutGaveUpKeyboard` is false and the double report is trusted: in
2 of 5 rises the composer spends one frame (~60 ms) at 702.1 before resting at 791.8, and in the
other 3 it spends 24 ms at 881.5. No real IME on this phone is that short; a floating or
one-row keyboard would be. Evidence: `<harness-dir>/a1-bench/r1013-owed/checkW-mi9t.json`
(the LatinIME run; the ADB-keyboard numbers above are the only record of that run).

**Two more steps, owed on the Mi 9T on the first build carrying the fix of 2026-10-29**
([the field that stays focused](frontend/modules/chat.md#a-field-that-stays-focused-with-the-keyboard-down-the-rise-that-covered-the-thread-and-the--that-raised-the-keyboard-2026-10-29)):

4. Open the keyboard in a long DM, put it away with Back, scroll up ~150-300 px, tap the text field:
   the thread goes to its last message above the composer (`[ChatArea] keyboard opened:
   follow-bottom`); on `1.5.1-alpha.7` it stayed put and the keyboard covered 345 px of it.
5. Open the keyboard, put it away with Back, tap "+": the menu, and NO keyboard. Then tap the field
   and "+" again: the menu over the keyboard, the keyboard still up.

## DT. A double tap likes a post - owed on BOTH phones

**Proves** [the double tap that likes](frontend/modules/posts.md#a-double-tap-likes-the-post-and-never-unlikes-it-2026-10-19)
on real fingers: every gate here dispatches synthetic `click`s, so whether WebKit and the Android
WebView deliver the two taps as two clicks with a `detail`, and nothing else, is read here only.
**Precondition:** a build carrying `doubleTapLike`, a bench account, a feed holding a text post, a
photo post, a poll post and a reel, none of them reacted to by the account; the console (CDP on the
Mi 9T, the in-app log on the iPhone) for the `[doubleTapLike] double tap` and
`[PostCard.doubleTap]` / `[reel-viewer] double tap` lines.

**When a double tap does NOT like, read what reached the page before suspecting anything** (DT-IOS,
2026-10-21: a native XCUITest double tap never liked on the iPhone, real W3C two-tap sequences did).
Each tap of the gesture logs `[doubleTapLike] press ended (touch)` and then `[doubleTapLike] click
(detail N, surface|opener|owned)`; a sequence under way that ended logs `sequence ended: <why>`.
Two `press ended` with no `click` after them is the engine's own double-tap recognizer swallowing
both clicks - the one case worth a detector change, and only once it is seen with a finger. No
`press ended` at all means the touches never reached the card (another layer took them).

1. **A reel, in the viewer**: open it, double tap the picture. Expect the heart at the finger, one
   `like` line, the controls ending as they started, the video still playing. Double tap again: the
   heart, an `already reacted, heart only` line, no request. Close: the card shows ❤️ as the reader's
   reaction. Single tap: the controls toggle AT ONCE (no wait).
2. **A reel card in the feed**: double tap it - liked, and the viewer does NOT open. Single tap it -
   the viewer opens after a beat (~250 ms) and, if sound was turned on in the app, plays WITH sound
   (the held tap is replayed from a timer: the user-activation question is the one thing reasoned
   rather than measured).
3. **A photo post**: double tap the picture - liked, no lightbox. Single tap - the lightbox opens.
4. **A text post**: double tap the text - liked, no word selected, the page did not zoom or slide
   to a neighbouring tab. A long press still selects the text.
5. **A poll option**: double tap an option - it votes / unvotes as two taps always did, and the post
   is NOT liked (no heart, no line).
6. **VoiceOver (iPhone) and TalkBack (Mi 9T) on**: the reaction button still likes ("Ajouter une
   réaction", then the heart in the picker); activating a photo opens the lightbox at once (no held tap); activating anything never
   likes the post. A two-finger or three-finger screen-reader gesture over a card likes nothing.
7. **Haptic**: the Mi 9T ticks on a like with vibrations on in the settings, and not with them off.
   The iPhone has no web vibration and is expected to stay still.

## Y. Watching a live - owed on BOTH phones (Mi 9T, iPhone 12)

**Proves** [the live viewer](frontend/modules/live.md#the-viewer-as-built-2026-10-19) in the app's
own WebViews, which no gate here runs: the tests drive fake MSE objects, and WP-L1 measured the
bench page, not this player. **Precondition:** a build carrying the viewer (`LIVE_ENABLED` is on
in every build since 2026-10-30; a dev pre-release until a stable carries it), a broadcaster sealing segments in [format v1](frontend/modules/live.md#the-segment-seal-format-v1)
(the app's own broadcaster on the other phone - run with [LIVE-B1](#live-b1-the-broadcaster-on-both-bench-phones---owed-on-both);
the WP-L1 bench's own `live-bench` seal reads "Live indisponible" here, by design), and the console over CDP or the WebKit bridge for the `[LIVE]` lines.

1. **Watch from the other phone.** Start a live on phone A; on phone B open the Feed: the LIVE card is
   at the top, naming A. Tap it: `[LIVE] viewer joined <id> at segment N`, then picture and sound
   (after one tap on the sound button), the LIVE badge and the time on air counting. Read
   glass-to-glass against WP-L1's 5.8-7.3 s p50 (clap in front of A's camera), expecting about 3 s
   more behind a Mi 9T that delivers in pairs. **The [buffer policy](frontend/modules/live.md#the-buffer-policy-l-f1-2026-10-27)
   (L-F1)**: watch two minutes with the Mi 9T as A; past the first delivery gap there is NO
   `stalled at` line and no run of `seek to the live edge (stall)`, and `waiting while seeking` lines
   are allowed (each is a seek's own wait). Record the `target buffer now N ms` the viewer settled on.
2. **Kill the network** on B for 20 s (airplane mode): "Reconnexion..." within a few polls, never
   "Live complet". Back online: `seek to the live edge (catch-up)` and the picture at the edge, not
   replaying the gap. Then kill A's network for 20 s: B says "Le live est interrompu, il devrait
   reprendre." and comes back by itself when A does.
3. **Rejoin**: close the viewer (X, then Android Back on a second try), reopen from the card. The
   server's seat count must not grow (`DELETE /api/lives/:id/seat` in the access log on close).
4. **The cap**: on dev, lower `LIVE_VIEWER_CAP` to 1 for the reading (an operator change on the dev
   estate, put back afterwards), watch from a browser, then open on B: "Live complet" with "Réessayer";
   close the browser viewer, tap "Réessayer" on B: it plays.
5. **Background and foreground** B for 10 s, then 40 s (past the 30 s seat lease): it comes back to
   the live edge, or to "Live complet" if the seat was taken meanwhile - never a frozen frame.
6. **The end**: end the live on A: B reads "Le live est terminé" within about a second, the video
   stops, and no further `[LIVE]` poll line follows.

Record per phone: the engine's MSE flavour (`MediaSource` on the Mi 9T, `ManagedMediaSource` on the
iPhone), any `append failed` or `did not open` line, and whether `endstreaming` from
`ManagedMediaSource` (ignored in v1) left the iPhone starved.

## VQ. Call video at 720p and its quality ladder - owed on BOTH phones (Mi 9T, iPhone 12)

**Proves** [the quality ladder](frontend/modules/calls.md#the-quality-ladder-2026-10-21---720p-and-an-automatic-drop)
where no gate here can: what a 720p VP8 encode COSTS a phone (CPU, heat, battery) and whether the
ladder drops on a real weak link and climbs back. The desktop rig measured only Chrome on a desktop
CPU, on loopback. **Precondition:** a dev pre-release carrying the ladder, a bench account on each
phone and a desktop profile (`bun tools/cross-client-harness/callpeer.mjs`), the phone screen kept on,
the phone at room temperature and above 50 % battery, unplugged during the heat runs (a charger heats it).
The procedure, the commands and the order are on the calls page, section "Measuring it on the
phones"; record each run's numbers in [device-readings-2026-10](device-readings-2026-10.md).

1. **The climb**: a video call from the desktop on a good Wi-Fi. Record the capture size the phone
   logs at the camera's opening (`[Call] camera captures WxH at F fps` - 720x1280 or 1280x720), that
   the ladder logged `starts on 480p30 (degradationPreference=unset)` and NOT
   `video quality ladder not started`. Within ~10 s the phone's log reads
   `video quality up 480p30 -> 720p30`, and `callpeer` prints the phone's picture at 1280x720 (or
   720x1280), ~30 fps, freezes 0. A call that goes through the TURN relay (the path line says
   `relay`) stays at `480p30` by design and is not a failed climb.
2. **The cost, 5 minutes per rung**: the CPU of the app's processes, the temperature and the battery
   drain at 720p, then at 480p (the calls page says how to hold a rung). The verdict is a number per
   rung, compared with an AUDIO call of the same length on the same phone.
3. **The drop**: throttle the phone's link (procedure on the calls page) during a call: a
   `video quality down` line within ~4 s of the throttle, naming its evidence; the screen shows "Votre
   vidéo est envoyée en qualité réduite" once the ladder is at 360p15 or below; the call never freezes
   for longer than the drop. Lift the throttle: the ladder climbs back one rung per ~8 s.
4. **The CPU drop**: on the iPhone, where VP8 is software only, read `limit=` on the
   `video ... send=` line through a 5-minute 720p call: a `video quality down ... limit=cpu ... enc=NN%`
   line is the iPhone saying 720p is too much (the ladder drops on `cpu` only with the encoder busy
   half the time), and the reading records it; after such a drop, the ladder must hold the lower rung
   rather than walk further down while `limit=cpu` lingers.

## CR. The composer's camera films a CanaReel - owed on BOTH phones

**Proves** [one camera, one behaviour](frontend/modules/reels.md#the-two-ways-into-the-camera-publish-the-same-thing-2026-10-19)
on real hardware: every gate here replaces the camera, the recorder and the server, so whether the
overlay, the publish step and the composer's modal hand over cleanly (history entries, the native
chrome on iOS, the keyboard) is read here only. **Precondition:** a pre-release carrying it, a bench
account, the console (CDP on the Mi 9T, the in-app log on the iPhone) for the `[reel-capture]`,
`[reel-publish]` and `[POST_COMPOSER]` lines.

1. **"+" -> new post**, type a line of text, "Ouvrir la caméra", HOLD the shutter ~3 s. Expect the
   review, then "Suivant" opens "Nouveau CanaReel" with the amber line "CanaReel : supprimé au bout
   de 30 jours..." ABOVE the identity, and the text as the caption.
2. **"Publier"**: the toast "CanaReel publié", the camera AND the composer gone, the feed under it
   showing the reel as a 9:16 card that opens the reel viewer. Reopen "+": the text is NOT offered
   again. The server row is `kind='reel'` with `durationMs` (the same as a reel filmed from the tab).
3. **Again, but "Garder comme post"**: back in the composer with the video attached and the text
   intact; "Publier" makes an ordinary post (the file's ratio, the media viewer).
4. **A TAP in the composer's camera** (a photo): "Ajouter" attaches it to the composer, no publish step.
5. **"Photo/vidéo" -> a gallery video**: attached to the composer, published as a post, never a reel.
6. **Edit an existing post -> its camera -> HOLD**: "Ajouter" attaches the video; no publish step.
7. **Back / the edge swipe** from the publish step returns to the take, a second one asks to discard
   it, a third closes the camera onto the composer (iPhone: the native tab bar and chrome stay hidden
   while the camera is up).
8. **Back DURING the upload** (a 60 s take on a throttled network, on the tab AND from "+"): nothing
   happens, the back arrow is greyed, `Back refused: the publish is past its upload` in the log, and
   ONE reel appears. The screen reader (VoiceOver / TalkBack) reads the 30-day notice first when the
   step opens from "+".
9. **A poll (or a schedule) switched on in the new post, then the camera, HOLD**: "Ajouter" attaches
   the video to that post; no publish step. "Garder comme post" after editing the caption and
   choosing "Anonyme" in the step: the composer shows the edited text and "Anonyme"; publishing it
   lands on the "Tout" feed.

## RV. Every vertical video of 90 s or less is a CanaReel, kept a year - owed on BOTH phones

**Proves** [the rule of 2026-11-09](frontend/modules/reels.md#the-rule-every-vertical-video-of-90-s-or-less-is-a-canareel-owner-2026-11-09)
on real hardware: the gates replace the decoder, so whether `videoWidth`/`videoHeight` honour a
phone video's rotation tag (an Android portrait clip is often stored 1920x1080 + 90 degrees) and
whether the prepared frame comes out vertical is read here only. **Supersedes CR steps 3, 5 and 9's
"Garder comme post"** (the button is gone). **Precondition:** a pre-release carrying it on an estate
serving `maxAspectRatio`, a bench account, the console for `[PUBLISH-QUEUE]`, `[reel-capture]`,
`[reel-publish]` and `[reel-rule]`.

1. **"+" -> new post -> "Photo/vidéo" -> a PORTRAIT gallery video under 90 s** (one filmed upright
   with the system camera), a caption, "Publier": the log says `one video 720x1280, N ms: a
   CanaReel`; the feed shows a reel card that opens the reel pager; `my-reels` lists it with an
   `expiresAt` a year out.
2. **The same with a LANDSCAPE video, then a 2-minute portrait video**: `a post` in the log, an
   ordinary post video.
3. **A portrait video PLUS a photo, or with a poll**: a post.
4. **The CanaReels tab -> gallery -> a landscape video**: the toast "Un CanaReel est une vidéo
   verticale...", no review. A portrait one reaches the review and publishes as a reel.
5. **The composer's camera, HOLD**: the step shows "Une vidéo verticale de 90 secondes au plus est
   un CanaReel : supprimé au bout de 1 an" and NO "Garder comme post"; the tab's step reads "Visible
   1 an...".

## RR. The CanaReels rail, the comments sheet and the photo pages - owed on BOTH phones

**Proves** [the rail, the sheet and the photo pages](frontend/modules/reels.md#the-rail-the-comments-sheet-and-the-photo-pages-user-2026-10-19-instagrams-reels)
on real fingers and a real keyboard: every gate here is jsdom, which has no layout, no keyboard
and no WebView. **Precondition:** a build carrying `ReelActionRail` against a social-service
carrying `multiMedia`, a bench account, at least two reels and one post of exactly one photo;
the console (CDP on the Mi 9T, the in-app log on the iPhone) for the `[reel-viewer]` and
`[reel-comments]` lines.

1. **The rail**: open CanaReels. Expect heart, comments and send bottom-right over every page, with
   their numbers, clear of the caption and of the player's bar, at 1x and at 200 % text.
2. **The heart**: tap it - filled, the count +1, one `heart ... like` line; tap again - empty, a
   `take back` line. A double tap on the rail likes nothing more (no burst at the finger). On a
   post the account reacted to with 😂 (from the card's picker), the rail shows 😂, not a heart.
   Two fast taps on a slow network send one request (`in flight, ignored` line).
   The comments number matches the card's on a post of more than twenty comments.
3. **The sheet**: tap comments - the sheet rises over the lower ~60 %, the reel keeps playing above.
   Type a comment: the keyboard does not cover the field. Send it; close the viewer - the card shows
   it. Close the sheet each way: drag the grabber down, Back (the viewer stays open), tap the reel
   above, the X. A swipe over the list scrolls it and does not close the sheet.
4. **Report a comment from the sheet**: the reason dialog is drawn ABOVE the viewer.
5. **Send**: a toast says the link is copied; the clipboard holds `/posts/<id>`.
6. **Photo pages**: the one-photo post appears among the reels as a page, its picture whole, no
   player bar, the caption lower, the same rail. A post of two photos never appears.
7. **VoiceOver / TalkBack**: the rail reads "J'aime, N réactions", "Commentaires, N commentaires",
   "Partager"; the sheet takes the focus on open and gives it back to the comments button on close.
8. **Desktop wheel** (a browser on a desktop, a mouse, then a trackpad): one wheel notch down is
   the next reel, up the previous; a hard spin of a free-spinning wheel and a trackpad flick each
   turn ONE page (`[reel-viewer] wheel` once per gesture); ctrl+wheel zooms the page and does not
   turn it; with the comments sheet open the wheel scrolls the list; over an unfolded caption it
   scrolls the caption.

## LA. Read state follows the iPhone leaving and coming back - owed on the iPhone 12 (step 7 on the Mi 9T)

**ANY FAILURE HERE BLOCKS THE STABLE** that carries the iOS read-lifecycle fix (the follow-up to
#2937). The fix is verified by compiling and by the source contract
(`utils/appForeground.contract.test.ts`) only. Whether iOS delivers the background/foreground pair
to the shell, and whether the page hears it, is read here and nowhere else
([chat](frontend/modules/chat.md#read-state-between-devices---the-census-2026-11-02)).
**Precondition:** a pre-release carrying it on TestFlight, a second device of the SAME account (a web
tab), and a peer account that writes to it. The in-app log must be open to read the `[FOREGROUND]` (page)
and `[CanariIOS]` (shell) lines.

1. **The page hears both edges.** Open a conversation, press Home, come back. Expect one
   `[FOREGROUND] app in the background` and one `... back in the foreground` per transition, and no
   `[CanariIOS] ERROR foreground=... not published` line.
2. **A system sheet is not leaving.** On the open conversation, pull down Control Centre, then trigger
   the Face ID sheet (lock the app if biometrics are on, or open a biometric-gated setting). Expect NO
   foreground edge. A message the peer sends while the sheet is up is marked read once it closes,
   with no change to how the mark leaves.
3. **A frame that lands while the app is in the background is NOT read.** Press Home, and have the peer send a message
   within 5 s. Expect the list badge to show 1 on the web tab of the same account, and no "Vu" on the
   peer. Come back to the conversation: the mark leaves (the badge falls to 0 on the web tab, "Vu" on
   the peer).
4. **The badge after a resume.** Leave the iPhone on another conversation, read the first one on the web tab,
   come back. The iPhone's badge for it is 0 without a reload.
5. **A notification for Y does not read X.** Open conversation X, press Home, and have the peer
   send a message in X and then one in Y. Tap Y's notification. Expect, in the device console, the
   app to show Y; on the web tab of the same account X keeps its badge and the peer shows no "Vu" in
   X; Y falls to 0. **THE ONE ORDERING RULE: the tap line (`[CanariIOS] notification tap during a
   resume (...)`) comes BEFORE `round trip answered: publishing the foreground edge (opening: yes)`.**
   Its `state` and `resumePending` values may be anything the shell accepted (a tap delivered after
   `didBecomeActive` logs `state=0`), and it may come before or after `didBecomeActive: awaiting the
   notification-center round trip`. A tap line AFTER `round trip answered`, or `opening: no` on that
   line, refutes the ordering argument the shell rests on - LIKELY, never proven, until this is read;
   step 8 applies the same rule to the page's own notification.
6. **A plain resume still reads X.** Repeat step 5, but open the app from its icon: X is marked
   read (the web tab drops X's badge, "Vu" in X on the peer).
7. **The same on the Mi 9T** (the Android half, #2937): steps 5 and 6 with the app on X, tapping Y's
   notification - X keeps its badge, Y is read; from the launcher X is read. The logcat shows
   `onResume: opens a link=true` for the tap.
8. **A notification the page raised itself (iPhone).** Open X and press Home FIRST; THEN, within the
   few seconds before iOS suspends the page, have the peer send a message in Y - the page, still
   running but off screen, raises its own notification for it (the push for the same message is then
   suppressed). Tap it. Expect `notification tap during a resume` and `notification tap on a page
   notification - handed to the plugin` BEFORE `round trip answered: publishing the foreground edge
   (opening: yes)` (step 5's one rule, any `state` or `resumePending`); Y opens, X keeps its badge.
9. **A tap on X's OWN notification, X a DM.** Open DM X, press Home, have the peer send a message in
   X, tap its notification: X is marked read AT ONCE (the web tab drops X's badge, "Vu" on the peer)
   - the hold must recognise its own conversation although the link names a group id and the
   selection a map key.
10. **A tap on a notification while the app is already in the foreground.** On X, with the app open,
   let a banner for Y appear and tap it: `notification tap on an active app - not a resume, nothing
   held`, Y opens and is read; X was read while it was on screen, as before.

## LF. A read reaches the other devices when the iPhone leaves the app - owed on the iPhone 12

**ANY FAILURE HERE BLOCKS THE STABLE** that carries the iOS read-lifecycle fix. **This reading
also decides the next step**: if the hold begins and then EXPIRES with no settle, the WebContent
process was suspended under the task, and the delivery moves native, as designed in
[chat](frontend/modules/chat.md#read-state-between-devices---the-census-2026-11-02). **Precondition:** as
for LA, plus the Xcode device console (or Console.app) filtered on `leave flush` (the `[CanariPush]` lines).

1. **Online.** Have the peer send a message. Open the conversation on the iPhone and press Home within
   ONE second, inside the 2 s debounce. Expect, in order: `[CanariPush] leave flush N begun`, the
   mark's send, then `leave flush N ended: done`, and NO `ERROR leave flush` line. The web tab of the same
   account shows the conversation as read and the peer shows "Vu" WITHOUT the iPhone being opened
   again. Repeat 5 times: all 5 must pass.
2. **Offline.** Switch on aeroplane mode, open a fresh unread conversation, and press Home within one second.
   Expect the begin, then either `ended: failed` or, if the send hangs until iOS's deadline, the
   expiration logged as an ERROR by the shell. That ERROR is expected here and nowhere else. Then switch
   aeroplane mode off and open the app: the owed mark leaves at once (the web tab drops the badge).
3. **Off iOS nothing changed.** On the Mi 9T, repeat step 1: there is no `leave flush` line, and the mark leaves
   as before.

## CKS. The checkpoint-skip switch on dev - owed on BOTH phones before the flip

**THE SWITCH STAYS `off` IN PRODUCTION UNTIL BOTH READINGS PASS ON BOTH PHONES** (the Mi 9T and the
iPhone 12). WP-CHECKPOINT-SKIP was built on 2026-11-07 behind `platform_config.checkpoint_skip_mode`
(core migration 020): with it `on`, a live drain that only received application frames leaves its
MLS checkpoint to the next send, commit, background edge or logout, until 100 receive generations are
unsaved. The decision, the measurement of 2026-10-22 and what it left uncovered are in
[open-questions](open-questions.md#decided-2026-11-07-lead-owners-delegation-build-with-k100-behind-checkpoint_skip_mode-off-flip-after-the-dev-readings-below).
What is read here is the two cases that measurement did not cover.

**Precondition - NOT ambient, assert each line:**

- A pre-release carrying the switch serves dev (`GET https://dev.canari-emse.fr/api/version` answers
  a `checkpointSkip` field) and is installed on the phone (Mi 9T: the release APK or the Play tester
  build; iPhone 12: TestFlight). A bench debug build is not needed.
- **The switch is `on` on dev**: as `canari-test-gamma` (dev's global admin) at `/admin/platform`,
  "Sauvegarde de l'état de chiffrement après réception" -> "Différée", saved; then
  `/api/version` answers `"checkpointSkip":{"mode":"on"}`.
- **The phone heard it**: a running session re-reads the mode only at its next version check,
  which focus, coming back online and visibility trigger (there is no periodic refresh), and only a
  LIVE answer counts, never the cached one. After a relaunch (or a return to the foreground), the
  in-app log carries
  `[MLS] Checkpoint skip ON: live receive-only drains defer their checkpoint while fewer than 100
  receive generations are unsaved`. Without that line the run is a control, not a reading.
- A DM between the phone's bench account and a peer driven from the harness Chrome, which sends
  NUMBERED messages (`live-1`, `dead-1`, ...) so a gap or a duplicate is read off the conversation.
- The phone's in-app log open afterwards (the summary and the reload lines go through it; the
  per-drain `checkpoint deferred ...` line is a debug line, read only in a debug build's console).

**CKS-1. A kill DURING a drain of more than K frames.**

1. Phone open on the feed (NOT the DM, so the drain is the only reader). The peer sends `live-1` ..
   `live-10`; the phone receives them and writes no checkpoint line for them (they are deferred).
2. Kill the app: Mi 9T `adb shell am force-stop fr.emse.canari`; iPhone, swipe it away in the app
   switcher.
3. The peer sends `dead-1` .. `dead-300` while the phone is dead.
4. Relaunch and unlock, and kill the app again while the catch-up drain runs - the first time right
   after the unlock, the second time a second or two later, the third time just after the in-app log
   shows `Encrypted state checkpoint persisted. Covers ...` (the drain reached K = 100 and
   checkpointed). Three kills, three relaunches.
5. Relaunch, unlock, wait for the list to settle, open the DM.

**Expect:** every one of the 310 messages exactly once, in order; in the log no `live-ahead`, no
`unreadable for good`, no duplicate row, and at least one `Covers N receive generations left by M
skipped drains` line. A message missing, doubled or unreadable is a FAIL.

**CKS-2. A phone away for HOURS with traffic** - two runs, because they take two different paths.

- **(a) Killed.** Phone open on the feed; the peer sends `live-1` .. `live-20` (deferred). Mi 9T:
  `adb shell input keyevent KEYCODE_HOME`, then `adb shell am kill fr.emse.canari` and assert
  `pidof` is empty - **never `force-stop` here**, which cancels every FCM broadcast and so takes the
  background engine out of the run; iPhone: swipe it away.
- **(b) Backgrounded, not killed** (the native resume reload, the path that can say `live-ahead`).
  Same start, then only Home - the process stays alive.

For each run, over AT LEAST THREE HOURS the peer sends one numbered message every ~15 minutes and,
once in the middle, a burst of 50. Write down every notification the phone shows. The background
engine decrypts each push READ-ONLY from `mls.bin`, which is behind by the deferred generations, and
never writes it (the one background write, a staged Welcome, is refused while the app runs:
`foreground-active` / `warm-process` in `prepare_welcome_background_with_key`,
`mobile/background.rs`). Then open the app, unlock, open the DM.

**Expect:** every message exactly once, in order; every notification shown matches a message in the
DM; no `unreadable for good`, no duplicate. What this targets: that a push decrypted from a file
behind by up to 99 generations still shows its text, and, in run (b), that the resume reload says
`live-ahead` (expected with deferred generations: the live state is persisted over the file,
`TauriMlsService.reloadStateFromDisk`, which discards nothing since the engine never wrote it) and
keeps every message. A missing message, or a notification that could not be read, is a FAIL.

**After the run:** the verdict, the build, the phone and the counts go into a row here and into
[the question](open-questions.md#the-readings-owed-before-the-flip). Any FAIL: the switch goes back
to `off` on dev at once and the question is reopened. Both readings passing on both phones: the lead
flips production at `/admin/platform` and says so.

## The iPhone 12 owed-readings inventory (2026-10-11)

Every reading the wiki, the backlog, `CLAUDE.md` and the pull requests of 2026-10-09 to 2026-10-11
owe the iPhone, classified against the build on the bench that day: TestFlight `1.2.3 (100200305)`,
which is `v1.2.3-alpha.5`, signed *TestFlight Beta Distribution* (aps `production`, no
`get-task-allow`, so NOT inspectable and no app log in the syslog), on `dev.canari-emse.fr`, signed
in through "Connexion externe (service-account)" as `canari-test-gamma`. Driven with
`tools/ios-device/ios.mjs` over WDA, timed from WDA's MJPEG stream on port 9100. Evidence:
`<harness-dir>/ios-bench/r1011/`. **Delete a row when its reading is taken on
the build it names.**

| Reading owed | Source | Status on 2026-10-11 |
| --- | --- | --- |
| #1370 camera letterbox: 20+ opens, both lenses, a home-and-return | backlog verification table | **`PASS` front lens, rear NOT READ.** 22 opens, 8 lens flips, 2 home-and-returns: every front-lens preview full-bleed (0 dark columns, 3 dark rows: the status band). The rear lens faced the table, so its frame was black, with the torch button drawn. Owed: the rear half with the phone held up |
| #1605 "Ouvrir dans l'application" on the login page | backlog | **`PASS` (iPhone half).** `canari.emse.fr/login` in Safari shows the link (dev correctly has none: `MOBILE_APP_LINK_HOSTS`), Safari asks "Ouvrir dans Canari ?", the app comes up on `/chat`. Android half still owed |
| Liquid glass chrome: alignment, keyboard, "+" > Photos, the four names | backlog, the Liquid Glass section | **alignment, picker and names `PASS`**: back, title pill and menu share one centre line, and the pill is centred at x=195. "+" opens Photothèque / Appareil photo / Tous les fichiers / Envoyer un GIF, and Photothèque opens ONE system picker. The AX names (the ones VoiceOver speaks): "Retour au menu", "Paramètres du groupe", "Plus d'actions", "Ajouter". **Keyboard: see W** |
| W, the composer during a keyboard rise | check W | **`FAIL`, new shape**: [W above](#w-the-composer-stands-still-while-the-keyboard-rises---owed-on-both-phones) |
| Emoji rows 1, 3, 12 (the iPhone, where the font never drew) | [emoji](frontend/emoji.md#what-a-future-campaign-owes---the-twelve-rows-moved-from-the-backlog-2026-10-08) | **`PASS` by eye, in part**: a flag, a ZWJ family and a skin-toned thumb are ONE picture each in the composer, with the caret after them. One Backspace removes the toned thumb whole. The sent bubble draws the flag and the family as pictures. `naturalWidth` (row 1) needs the DOM; a paste and an IME commit were not read |
| `/posts` and associations scroll (first iOS feedback) | backlog, "The first iOS feedback" | **`PASS` on the BENCH iPhone**: three flicks on the associations list, momentum in 41 of 113 frames, the list moves 0 to 12 members down. The reading owed is on the REPORTING iPhone, which this is not |
| Section navigation on the phone (profile hub, breadcrumb) | CLAUDE.md queue item 0 | **`PASS`**: Mon profil > Cotisations et achats shows the crumb and "Retour : Mon profil", and the crumb goes back. A synthetic edge swipe did NOT go back on that page (not a verdict: whether the edge swipe applies there is not written down) |
| An attachment over 1 MiB on dev (WP-S1 #1708, #1710 on iOS) | backlog Cloudflare P1, offline section | **sent**: a 5 s gallery video in a one-member group read "Message envoyé" in ~2 s. Its size was NOT measured, and the server log read was refused to the agent, so this does not close the 1 MiB question |
| #1604, no PIN prompt after a later sign-in | backlog | **BLOCKED** by the P3 "switching accounts on one iPhone install makes the local store unreadable", which this session met again (below) |
| #1536 / #1548 reaction toast, send path, reply context | backlog | **BLOCKED**: no peer that the dev service account may discover |
| NOTIF-18 (NSE on a silent frame), the iPhone salon banner, a push carrying its ciphertext once, the iOS reaction stack, mention names, check B/C/K on iOS | backlog, notification sections | **Not read that day**: dev could not send a push then (Firebase not initialised in `canari-dev-chat-delivery-service`; superseded 2026-11-14: it sends since 2026-10-21, and a TestFlight pre-release, which talks to dev, receives them) |
| Check U (biometric cadence, all of iOS) | check U | **BLOCKED**: needs an enrolled face |
| The iOS launch logo (#1289): delete, RESTART, reinstall | backlog | **not taken**: a restart kills the WDA runner the session depends on. Owed in a session that can re-arm `wda-daemon.py` |
| The window bars (status bar, home indicator) with the glass chrome | backlog, iOS window layout | **screenshots for the user's look** in `r1011/` (`17-group.png`, `19-plus.png`). Seen: the dev banner sits over the status bar on the camera screen (`09-cam.png`), dev builds only |
| The reel editor end to end (text, drawing, stickers, "Suivant"), real-content take, viewer swipe timing | backlog, CanaReels | **WAITS for the next pre-release**: #1739 and #1742 (the 9:16 frame, the editor full-bleed and keyboard-proof) merged after `v1.2.3-alpha.5` |
| #1742 reel frame parity | PR | **WAITS** (merged, in no release yet) |
| #1738 IndexedDB eviction: kill with a queued 13 MB file, relaunch | PR #1738 (open) | **WAITS**: the PR is not merged |
| #1744 feed reel fetch, playback start | PR #1744 (open) | **WAITS**: not merged |
| An account deletion empties the App Group copies: delete a throwaway account on a debug (inspectable) build, then list `group.fr.emse.canari` - no `push_context.json` or `fcm_message_cache.ndjson` left, `mls.bin` / `graine_seeds.json` / `push_secret.txt` kept; `[DEL-LOCAL] push files: N removed from the extension's container` in the log, no `no App Group container` | [auth](frontend/modules/auth.md#an-account-deletion-wipes-that-accounts-local-database-and-vault-slot-wp-del-local-2026-10-18), added 2026-10-19 | **WAITS for a pre-release carrying it**: the `#[cfg(target_os = "ios")]` branch is not even compiled before the release's iOS build |
| PDF viewer performance | branch `perf/pdf-viewer` | **WAITS**: no pull request yet |
| Session holds, check P | [parity](frontend/android-ios-parity.md) | **not re-read by rule**: proven, "must not be re-verified" |

**Met again: the account-switch P3, and how the bench got there.** TestFlight "Mises à jour
automatiques" was ON, and it had replaced the bench's `1.2.2-alpha.1` with the `1.2.3` STABLE, a
build that talks to PRODUCTION. Installing `100200305` from "Builds précédents" turns automatic
updates off for the app (TestFlight says so), which keeps it off. The next sign-in as gamma then
answered `auth_local_state_unopenable` on the right PIN, and the documented remedy cleared it:
uninstall, reinstall, sign in. "PIN oublié ?" was not used, because it would reset the ACCOUNT's
PIN. A fresh install then asks for notifications, the microphone and the camera, and, the first time
a URL is opened, for iOS 27's default browser, which must be answered (Safari) before `ios.mjs url`
or a Safari launch is allowed.

## The Mi 9T readings of v1.2.4-alpha.2 (2026-10-12)

Build `1.2.4 (100200402)`, the `v1.2.4-alpha.2` release APK, on `dev.canari-emse.fr`, signed in as
the `fourth` account (shown as "Canari Test Delta"). It was already installed when the readings
started, and nothing was reinstalled. The WebView is inspectable, so every number below comes from
CDP (console, heap, DOM geometry) and screenshots, and every timestamp is the phone's. Evidence:
`<harness-dir>/a1-bench/r1012-alpha2/` (frames, `send13.jsonl`, `slow.jsonl`,
`dom*.log`). Frames that showed a tester's face were not kept.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| A ~13 MB video, sent in a DM | **`PASS`** | The file was a 12.9 MB, 20 s, 1080x1920 test pattern picked from "Tous les fichiers". `[video-prep]` brought it down to 7.4 MB (720x1280) in 12.1 s, before the send. After the tap on send: the outbox row was durable at +1.4 s (`durable write took 218 ms`), the bubble read `Envoi 24 % - 1,8 Mo sur 7,4 Mo` at about +2.9 s (first byte in under 3 s), and `[OUTBOX] ... sent` came at +6.3 s, with the check mark. No bubble stuck on "Envoi". The JS heap stayed at 18-21 MB throughout. Logcat shows no OOM, no GC storm and no lmk kill. Two things worth noting: the transcode keeps the main thread busy (TaskDuration +7.6 s over 12 s), and the pending tile shows a generic file icon instead of a video thumbnail. The poster appears about 15 s after "sent" |
| Reel camera, 9:16 full-bleed | **`PASS` (geometry)** | Swiping right from `/posts` opens `/camera`. The preview is `436x775` CSS px at x=0 (full width), exactly 9:16, `object-fit: cover`, with a 12 px radius. The stream is 720x1280 from the FRONT lens by default. The room was dark at 02:00, so what the picture showed was not judged. The first time only, the swipe stopped half-way behind the microphone permission prompt |
| Reel editor: keyboard, tray, trash, caption against the bar | **`FAIL`, one defect** | The keyboard lifts the text field and the tray above the IME. Dragging an overlay brings up a central trash that turns red, and dropping onto it deletes the overlay (`PASS`). The caption wraps over two lines, and "Publier" sits above the keyboard (`PASS`). **Defect: an overlay is not kept inside the frame.** Dropped on the tool tray, it is drawn OVER the tray icons. Its visible part cannot be grabbed again: a grab from the screen edge fires Android's back gesture, which opens the "Abandonner vos modifications" dialog. It is then baked into the published reel, clipped at the frame edge ("Test reel al" in the thumbnail and in the feed) |
| Legacy reel in the viewer | **`PASS`** | A reel from before #1742 (588x1040, posted 15 h earlier) opens at `436x771` with `object-fit: contain`: no bars, rounded, on a blurred backdrop, with its controls inside the frame |
| Feed reel playback start | **`PASS`** | An IntersectionObserver records `play`/`playing` 51 ms after the video reaches 50 % visibility. It plays muted, by itself. It was already cached, so a COLD first fetch was not timed |
| The slow-link hint is a corner icon, not the "Connexion lente" banner | **`PASS`** | Provoked with no root by `settings put global ingress_rate_limit_bytes_per_second 18000` plus a Wi-Fi cycle. `[CONNECTIVITY] slow link` mounts `slow-link-indicator`: a 28x28 CSS px round badge at the top right (x=400, y=42), opacity 0.8, with the SignalLow glyph, and no strip. The label is in `aria-label`/`title` only. At 8 and 14 KB/s, two 20 s stalls turn it into the "Hors connexion" banner, which is the offline state and the right one for an unreachable server. On dev, the badge sits over the "Environnement de test" banner |
| Media cards in the dark theme | **`PASS` by eye** | The chat video bubble (dark placeholder, then the poster), the feed image card on its blurred dark backdrop, the link-preview card and the viewer all look right. The light theme was not read |

Also met: in the post composer, "Filmer" opens the SYSTEM camera (`org.lineageos.aperture`), not
the CanaReels camera. In the reel camera, a TAP on the shutter takes a photo. The capture here was
therefore a still, so the editor was read on an image and not on a video. Deleting a post from its
menu asks for no confirmation. The PDF viewer measurement was not taken in this pass.

## The Mi 9T readings of v1.2.4-alpha.3 (2026-10-12)

Build `1.2.4 (100200403)`, the `v1.2.4-alpha.3` release APK (`app-universal-release.apk` from the
GitHub release), installed with `adb install -r` over alpha.2. Play Protect's upload prompt was
declined. The enrolment survived the upgrade, so there was no new sign-in: same `fourth` account
("Canari Test Delta") on `dev.canari-emse.fr`. Every number comes from CDP on the inspectable
WebView, and every timestamp is the phone's. Evidence:
`<harness-dir>/a1-bench/r1012-alpha3/` (frames `a3_*.png`, `a3_pdfm.json`,
`a3-cold-*.json`, `tap-summary.ndjson`).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Reel editor: a text overlay dropped on the tool tray (#1755) | **`PASS`** | A photo was taken in `/camera` and a text "Canari bord TEST" was dragged from the middle to the bottom-right, onto the tray (`input swipe`, real touches). The box settled at x 424-1078 of a 1079 px screen, its centre above the tool row and clear of it, and no glyph was cut. It was grabbed again from its centre and moved to the middle with no back gesture. Dropped on the tray a second time, it landed in the same place. The export (718x1278) and the published feed card show the whole caption with about 20 px of margin |
| Restyle with the keyboard up | **`PASS`, one thing to know** | With the field open and the keyboard up, changing the font (serif) and then the background style left the centre exactly where it was (751, 1883). But the restyled box got WIDER than the space left (its right edge went to 1106, then 1150, past the 1079 px screen), so during the edit "TEST" was cut at the screen edge. It is pulled back inside only at "OK" (right edge 1077, centre moved 73 px to the left), and that is the state that publishes. A tap on a style also hid the ADB keyboard (the viewport went from 2116 back to 2339 px) |
| A tap on a stroke | **`PASS`** | A pencil stroke, then two taps on it: the stroke is selected (dashed box) and stays where it was, and the text overlay stays at 424/1818/1078/1949 |
| PDF reader in the app: `pic86.pdf` (81-page 14 MB scan, the owner's file, read with permission), sent in the BenchR1 DM from "Tous les fichiers" | **`PASS`, one defect** | Sent with its check mark. The first-page thumbnail on the card took ~25 s to replace the spinner. Times measured by CDP from a scripted click on "Ouvrir le document" (blob already decrypted by an earlier open): **first page painted at 663 ms, sharp at 852 ms**. **Seven real flings** (`input swipe`, 60 ms each): the landing pages (80-81) were sharp **1.08 s** after the last one, with 7 long tasks over the fling, 758 ms in total, the longest 221 ms. **Page 40**, reached by setting `scrollTop` (the reader has no page-jump control): drawn at **28 ms**, sharp at **609 ms**. **Text selection**: a long press on the OCR layer selects the word ("les", highlighted on the glyph) with the system menu (Copier / Partager / Tout sélectionner). Dragging a handle extends the selection across lines. The copied text joins two lines with no space ("les**autres** Grandes Ecoles"). **Defect, zoom loses the reading position:** zooming in from page 80 (x3, scripted) landed on pages 26-27. A REAL tap on "Agrandir" from page 40 (printed page 39) landed on page 27 (printed page 26). `scrollTop` stays the same while every page gets taller, so the reader ends up at page / zoom. The pinch anchors on its page ([posts](frontend/modules/posts.md#the-pinch-and-why-it-needs-a-focal-point)), but the buttons do not. Sharp after the last of three clicks: 1.49 s, longest task 404 ms |
| Notification tap to conversation, cold, behind the PIN (n=5) | **`PASS`** | Same method and instrument as [notification-to-conversation-latency](frontend/notification-to-conversation-latency.md) (the exact PendingIntent `am start`, then the PIN typed by the instrument). Medians [range], in ms after the tap: PIN gate 1665 [1627-1749], PIN submitted 1953 [1920-2130], `MLS ready` 2749 [2667-2905], route `/chat` 2965 [2870-3125], **pane + composer usable 3296 [3191-3449]**, first history row 3880 [3796-4107]. PBKDF2 106-136 ms, `mls-init` 28-48 ms. That is **0.53 s better than F2 (3825)** and **1.77 s better than the `main` baseline (5063)**. The gate matches F3 (1741). The feed's 20-card mount never ran under the landing. **Back from the conversation**: Back opens the conversation list. The feed tab then shows its posts (no stuck skeletons) |
| Quick regression: a text, then a ~14 MB video in BenchR1 | **`PASS`** | The text was `msg-status-sent` within 3 s. The video was a 14.5 MB, 9 s cut of the 12 Mbit/s test pattern from "Tous les fichiers". After "Préparation de la vidéo", the bubble showed a placeholder and then its poster, with the check mark, within 30 s of the tap. The staged tile still shows a generic file icon. **Slow-link badge: not provoked.** On fast Wi-Fi the `slow-link-indicator` never mounted and no banner appeared over the 180 s of polling. The corner-icon form was read on alpha.2 with the rate limit (above), and nothing between the two builds touches it |

Also met: swiping right on `/posts` (three `input swipe` attempts, on the media and on the post
header) did not open `/camera` in this pass. The camera was reached through a link click. In the
post composer, "Appareil photo" opens the system camera.

## The Mi 9T readings of v1.2.6-alpha.1 (2026-10-13)

Build `1.2.6 (100200601)`, the `v1.2.6-alpha.1` release APK (`app-universal-release.apk`, sha256
`43b5b2a8...`), on `dev.canari-emse.fr` (`dev.7b97c2a`). The phone carried a debug-keystore build,
so this was an **uninstall and a fresh install**: a NEW device, signed in again as the `fourth`
account ("Canari Test Delta"), with "Rester connecte" unticked, so every cold open asks for the PIN.
The peer is `canari-test-gamma` in the `chrome-w2` dev tab. Every number comes from CDP on the
inspectable WebView. Evidence: `<harness-dir>/a1-bench/r1013-a126/` (run JSONs,
`cycle-a126.ndjson`, the console captures `cons-*.ndjson`, frames). The salon items ran in a bench
community, `Bench126`, created by gamma for this pass (gamma administrator, delta member).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Killed notification tap to composer to the notified message, behind the PIN (n=6) | **`PASS`** | Same instrument and method as [the 1.2.5 reading](frontend/notification-to-conversation-latency.md#the-whole-cycle-tap-to-delivered-reply-2026-10-12). Medians [range], ms after the tap, `1.2.5-alpha.1` then this build: route `/chat` **3121 -> 1987** [1934-2092]; composer usable **3632 -> 3168** [3060-3536]; the notified message's row **4606 -> 3673** [3510-3995]; composer -> notified row **945 -> 455** [427-518]. `MLS ready` 2899 -> 2587. Warm (backgrounded 6 s, n=6): composer 1193 -> 935, notified row 1882 -> 1789. Send click -> outbox `sent`: killed 655 -> 638, warm 610 -> 514 |
| F1: nothing drawn before the PIN is accepted | **`PASS`** | The route is `/chat` at ~2.0 s while the PIN gate is up. With the gate on screen, the DOM holds **0** message rows and no message text (read over CDP), and the frame shows the opaque keypad only (`f1-gate-6s.png`). In all six runs `[LANDING_PREVIEW] ... drawn from the local store` comes 85-190 ms after the `pin-check` request has answered |
| PIN entry latency | **`PASS`** | PIN submitted -> `MLS ready`: median **436 ms** [397-1211] against **811 ms** [761-1099] on `1.2.5-alpha.1`. The salt is asked while the keypad is up (`[PIN] Salt asked while the keypad was up`, `pin-salt-fetch` 0-30 ms at submit). The one slow run is `mls-save-state` taking 535 ms, not the PIN path. The gate itself is unchanged: drawn at 1732 ms (1724 before) |
| A salon message is shown at once and settles | **`PASS`** | Three sends with real taps (`adb input`): the bubble is drawn **27-45 ms** after the click with "Envoi...", re-keyed to the server id at **232-759 ms** with "Message envoye", the status line gone at ~2.4-2.9 s. One row on each side (no duplicate), and the peer has it |
| Double tap likes WITHOUT opening the info panel; single tap opens it | **`PASS`** | Four double taps (two as CDP touch pairs 130 ms apart, one as two `adb input tap` in one shell, one in the logged session): one heart each, seen on gamma's tab, and **0 frames** with the info panel in the 1.5 s after. Single taps: the panel ("Envoye a ... Lu par ...") opens, 57-58 frames |
| Polls: manual close, shortcut jump, pinned bar alignment | **`PASS`** | The author (delta, phone) closed poll A: "Cloturer le sondage", system confirm, OK; both clients then read "Termine", `closable: false`, and the "1 sondage actif" pill disappears on both. Gamma (administrator) is offered the close on delta's poll B and closing it from the web ends it on the phone. With 25 messages below, the poll entry of the pill brings the poll into view (its title at y=414 of 945 CSS px), and the pinned entry brings the pinned message into view. The three pills (title, polls, pinned) share one centre line (x=461 of 923 in the frame) |
| The typing bubble stands clear of the composer | **`PASS`** | Gamma typing: the bubble's bottom is **16 CSS px** above the composer's top (wrapper 819.7-869.65, composer top 869.46, the wrapper's 16 px padding below the bubble) (`typing.png`) |
| "Seen by" heads do not flicker in a community | **`PASS`** | Heads sampled every 16 ms. Live exchange: every move is one step to the newest read row, never back. Three reloads of gamma's tab: delta's head is under `seen-c` from the first sample (~200 ms) and never moves in 12 s. Two cold starts of the phone into the salon: gamma's head is under `seenphone3` from its first sample and never moves in 15 s. `canari-dev-social-service-1` logged **0** `[CHANNEL_READ] mark past the newest message bounded` in the 40 min of the pass |
| Nothing fatal in the logs | **`PASS`** | 2326 console lines over the 12 timed runs plus two full captures (a cold start, a salon session; `Runtime.enable` replays from page load): **no** `error`/`warning` entry, **no** exception, **no** `[SELECT] selection dropped`. The only `[RESTORE]` line is the normal `N conversation row(s) seeded - history follows`. Logcat: no `FATAL`, no ANR; every process death is the instrument's own kill |

**Not measured, and why.** T1 (the notification shown) and a REAL notification tap: dev had no push that day
(`DEV_FIREBASE_SERVICE_ACCOUNT_JSON` absent; set since 2026-10-21), so the tap is the notification's exact `PendingIntent`
fired with `am start`, as in the 1.2.5 reading. The PIN is typed by the instrument (~130 ms); a
person adds 1.5-3 s. The landing preview under the vault path ("Rester connecte" ticked) was not
read, since this device is on the PIN path. The first ~100 ms after a salon opens are not covered
by the heads sampler (it is installed before the tap on the phone, after the open on the web).

**Met on the way, not asked about:**

- **The creator of a community is not offered "Epingler" until a reload** (FIXED 2026-10-13: the
  creation answer omitted `viewerCanModerate`, which also hid the close of another member's poll,
  [social-service](services/social-service.md)). Gamma created `Bench126`
  in the web tab; the message menu in its salon showed Transferer / Modifier / Supprimer and no
  Epingler, although the database gives gamma the Administrateur role (`channel.moderate`). After a
  reload the same menu has Epingler. One observation; whether "Cloturer le sondage" was also missing
  before the reload was not read.
- **The poll close confirmation is the system dialog with English buttons** ("CANCEL" / "OK") over a
  French sentence (`poll-close-1.png`). FIXED 2026-10-13: `ChannelPoll` asks through the app's
  `showConfirm`; no `window.confirm` is left in the frontend.
- **The sticky "AUJOURD'HUI" pill sits partly under the pinned pill** after the pinned jump
  (`pinned-jump.png`). **RE-READ 2026-10-13: the pill in that frame is NOT the sticky one** - its
  letters are spaced (`tracking-widest`) and its padding is wider, which is the IN-THREAD date
  separator (`ChatMessageGroups`), a content row scrolling under the floating glass chrome as every
  row does; the sticky pill is `letter-spacing: normal`. The sticky pill's own placement was
  measured in desktop Chrome at 390 px with the glass chrome forced on: `--chat-header-height`
  follows the pinned list closing (159 -> 113 -> 111 px within 100 ms) and the pill lands 13.6 px
  below the pinned bar. Nothing to fix on the sticky pill. Still unexplained: the jumped-to message
  in that frame was not centred, and the frame does not say which message was pinned - the next
  reading should name it.
- **The phone's long-press menu has no "Epingler" for a plain member**, which matches
  `mayPinMessage`.

## The bench readings of 2026-10-13 - the owed rows a bench phone can settle

Both bench phones, dev estate, bench accounts only. **Mi 9T**: the same `v1.2.6-alpha.1` release APK
as the section above, account `fourth` ("Canari Test Delta"), every number from CDP on the
inspectable WebView. **iPhone 12**: TestFlight `1.2.3 (100200305)` = `v1.2.3-alpha.5`, account
`canari-test-gamma`, driven over WDA (not inspectable). Evidence:
`<harness-dir>/a1-bench/r1013-owed/` and `.../ios-bench/r1013/`. Frames in which a
third-party app's heads-up notification showed a real person's message were deleted and re-taken
under Do Not Disturb.

**What the iPhone can run.** TestFlight offers this tester the `1.2.6 (100200699)` STABLE (a
production build: not bench) and, under "Builds precedents", nothing newer than the `1.2.3` group:
**no `1.2.4`, `1.2.5` or `1.2.6` pre-release build reaches the iPhone**, although every one of
those release runs built and uploaded its IPA (`v1.2.6-alpha.1`: "App Store / Build iOS IPA",
success). So every iPhone row below is on `1.2.3-alpha.5`, and every iPhone row whose fix is newer
stays owed until a pre-release build is distributed to the tester group.

| Reading | Phone | Verdict | What was seen |
| --- | --- | --- | --- |
| Android at 200 % text (lot 5) | Mi 9T | **`FAIL`, two P3 in the agenda; the rest `PASS`** | `font_scale 2.0` (root font 32 px). 15 routes walked through the client router plus a DM with the keyboard up: `scrollWidth - clientWidth = 0` everywhere, no text outside the viewport, the wordmark and the conversation name truncate, the composer fits over the keyboard, the PIN sheet scrolls to every option (at rest the `0` row is cut by the footer, reachable by a scroll). **`/calendar`**: (1) "S'abonner au calendrier" is wider than its card and spills 33 px out of the card's LEFT edge (button x=7, card x=41; `flex-wrap justify-end`, `calendar/+page.svelte:670`); (2) today's day number `13` is drawn at 40 px in a fixed 36 px circle and overruns it (`h-9 w-9 ... text-lg`, `CalendarScheduleList.svelte:226`) - the avatar-initials class of defect, not exempted by `.text-zoom-exempt`. Icons do not grow with the text (the WebView scales fonts, not lengths): not a defect by the 2026-09-30 decision. The dev banner takes two lines. Frames `t200-*.png`, audit `t200-audit.json` |
| Three-button navigation (lot 5) | Mi 9T | **layout `PASS`; ONE P2 `FAIL`** | Switched with `cmd overlay enable-exclusive --category com.android.internal.systemui.navbar.threebutton` (this phone runs LineageOS, where it works; restored to gestural afterwards). Insets read 34 px top, **49 px bottom**; the tab bar sits above the three buttons on all 15 routes, and the composer, the keyboard and the message action sheet clear them. **`FAIL`: with the message action sheet open (long press on a bubble), ONE system Back closes the sheet AND the conversation**, 3 of 3: `history.state` reads `{canariOverlay:1}` with the conversation open and stays at 1 with the sheet open - `MessageMobileActions.svelte` registers no history overlay, so Back pops the conversation's entry. Not specific to the three buttons: `KEYCODE_BACK` is the gesture's Back too. Frames `b3-*.png` |
| Check W, the composer during a keyboard rise | Mi 9T | **`PASS`** | [W above](#w-the-composer-stands-still-while-the-keyboard-rises---owed-on-both-phones): 869.5 -> 524 in one frame, 5 of 5; a 90 px keyboard escapes the double-report guard (P3) |
| Check V, the camera swipe after publishing | Mi 9T | **`PASS`** | [V above](#v-the-camera-swipe-on-a-fresh-feed-after-publishing---owed-on-android), 4 of 4 |
| "Rester connecte" path: cold open with no PIN, and the landing preview | Mi 9T | **`PASS`** | Unlocked once with the box ticked, then killed. A plain cold launch: no PIN gate in 40 samples over 11 s, `[PIN] Device key restored from PinVault - auto-login`, `Initialising MLS (vault device key path)`, `MLS ready` 0.53 s after the vault line. The notification's exact `PendingIntent` (`fr.emse.canari://chat/<id>`, `0x34000000`) on a killed app, n=4: no gate, `[LANDING_PREVIEW] ... drawn from the local store (60 message(s))` twice before and twice after the session is up, composer usable at 2.04-2.32 s of `performance.now()`, **0** error or warning lines. **The phone is LEFT on the vault path** (the box cannot be unticked without a sign-out): the next PIN-path reading must sign out and back in first |
| #1603 half 1: no `pauseSocket: native disconnect failed` on a background | Mi 9T | **`PASS`** | Three HOME-and-return cycles: `[WS] Paused - disconnect sent, socket released until the next foreground.` then `[WS] app back in the foreground with no socket - reconnecting`, each time; nothing in logcat for `pauseSocket` or `disconnect failed` |
| #1603 half 2: a scheduled post leaves the strip at its time | Mi 9T | **`PASS`** | The picker steps by 5 minutes, so the post was set for 11:20 at 11:15. "Publications programmees (1)" listed it until 11:19:31 at least; at 11:20 the strip was gone and the post was in "Tout", "A l'instant". The watcher's CDP call timed out once at the minute, so the second the strip left was not captured. Post deleted afterwards |
| Android fluidity (#1361-#1363), tap -> conversation pane | Mi 9T | **re-measured** | `pointerdown` on the DM tile -> the frame after `.chat-composer-footer` exists, warm: first open 412 ms, then 287-315 ms (median of 6: 310 ms), each with one long task of 257-349 ms. Against 662 ms on the first open before the three changes, on a debug build: the comparison is release against debug and is not a like-for-like attribution |
| #1605 "Ouvrir dans l'application", Android half | Mi 9T | **`PASS`** | `https://canari.emse.fr/login` in Chrome (not signed in) shows the link; the tap starts `act=VIEW cat=BROWSABLE dat=https://canari.emse.fr/... pkg=fr.emse.canari` from Chrome and Canari comes to the front |
| #1548 the reply context is per conversation | iPhone | **`PASS`** | "Repondre" armed on a DM message ("Repondre a Canari Test Delta"); the `Bench126` salon opened with no reply bar; back in the DM the bar and its quote were still there; cancelled afterwards |
| The send path on the iPhone (#1536 row) | iPhone | **`PASS`** | `ios1013send` in the DM: "Message envoye", the double check, and the Mi 9T's list shows it. **The reaction-failure toast was not read**: nothing here makes a reaction fail |
| #1604, no PIN prompt after a later sign-in | iPhone | **answered in part: NOT the "Rester connecte" vault** | The install sat on the login page; a sign-in as gamma landed on the feed and `/chat` with NO PIN, history decrypting and a send working. A cold relaunch ~9 minutes later DID ask for the PIN - which a vault would not have - and its sheet has no "Rester connecte" row (`showStaySignedIn = !biometricConfigured`). So the unlock was skipped on a key the live process still held. **Then the right PIN on that cold launch answered "Vos messages enregistres sur cet appareil n'ont pas pu etre ouverts"** - the [account-switch P3](plan.md#readings-owed) met again, here with no switch inside this session (which account the install held before it is unknown). Remedy taken: uninstall, reinstall `100200305` from TestFlight, sign in (the PIN asked this time), unlock |
| Dynamic Type at the largest standard size (lot 5) | iPhone | **no effect, warm or cold** | Reglages > Accessibilite > Affichage et taille du texte > Police plus grande, slider 50 % -> 100 %: a DM drew at exactly the size it had before, and so did the PIN sheet after a cold relaunch. The WebView ignores the setting, so Dynamic Type users get the default size. Whether that is accepted or wants `-apple-system-body` is a decision, not a reading. Restored to 50 % |

**What a bench phone cannot settle, and why.** Every push row (check H step 4, NOTIF-10, D2/D3 with
a shade reply typed by hand, the sender's face on a notification, NOTIF-6b, check K and C): dev sent
no push that day (`DEV_FIREBASE_SERVICE_ACCOUNT_JSON` absent; set since 2026-10-21) and the iPhone's development slot had no APNs
key (matters to a development-signed build only; not proven done, see the owed table). Check X needs a real finger. The iPhone rear-lens letterbox (#1370) needs the phone held up.
Check U and the iOS launch logo need a person (a face, a restart that kills WDA). The emoji
`naturalWidth`, the liquid glass re-read and every fix newer than `1.2.3-alpha.5` need an iPhone
build newer than the one TestFlight serves this tester.

## The Mi 9T readings of v1.2.7-alpha.1 (2026-10-13/14)

Build `1.2.7 (100200701)`, the `v1.2.7-alpha.1` release APK (`app-universal-release.apk` from the
GitHub release, sha256 `156ae21e...`), on `dev.canari-emse.fr`. The phone had no Canari, so this was
a **fresh install and a new device**, signed in through the service-account link as `fourth`
("Canari Test Delta"), "Rester connecte" unticked. The peer is `canari-test-gamma` in the
`chrome-w2` dev tab. Numbers come from CDP on the inspectable WebView and from logcat (the Rust
lines reach logcat, the WebView console does not). Dev still sent no push
(`DEV_FIREBASE_SERVICE_ACCOUNT_JSON` absent then; set 2026-10-21), so the notification is its exact intent fired with
`am start`. Evidence: `<harness-dir>/a1-bench/r1013-a127/` (frames, `cons-*.ndjson`,
`logcat-*.txt`, `inapp-log*.txt`, `notif-runs2.ndjson`).

**Another session drove this phone during the pass** (00:02-00:05: three force-stops from a shell,
`fr.emse.canari://post/0000...` and `://open/...` deep links, and wrong PINs typed on the gate). The
readings below were taken before it or after three quiet minutes.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Native checkpoint (#1826) | **`PASS`** | 60 `[MLS] checkpoint: manager lock held N ms (export), seal + write M ms off it` lines: **N = 0 ms 51 times, 1 ms 8 times, 2 ms once**; M median 2 ms, p95 5, max 9; state up to 304 KB. **0** `reload REFUSED`, `reload DROPS KEY MATERIAL`, `mls.bin write FAILED` or `ordering lock was poisoned`; no FATAL, no ANR |
| No stall on a salon open | **`PASS`** | Five real taps on a 56-row salon: one long task per open, **293-412 ms (median 335)**, the longest frame gap 425 ms, nothing over half a second. Same shape as the DM open of the 1.2.6 bench (257-349 ms) |
| In-app log (#1819): the save | **`PASS`** | Settings > A propos > "Enregistrer le journal" opens the system picker on Telechargements with `canari-log-1.2.7-alpha.1-<date>-<time>.txt`; "Enregistrer" writes it (68 KB, 748 lines) and the app says "Fichier enregistre." |
| In-app log: the redaction | **`FAIL`** | No name, e-mail, JWT, Bearer, full UUID, password, PIN or OIDC subject in either export. **But message text survives when it is one word or identifier-shaped**: `[SEND] handleSendChat: ... text="ok"`, `text="coucou"`, `text="refuse1-a127"`, while `text="Rendez-vous demain chez Paul a 18h"` became `"[34 chars]"`. `text` is in `PROSE_LAST_WORDS`, yet the quoted-value shape allowlist still keeps a value that looks like an identifier (`appLogRedact.ts`) |
| "Marquer tout comme lu" on a community icon (#1820) | **`PASS`** | A long press opens the menu with nothing selected (`getSelection()` empty). The tap clears the salon's `6` and the rail dot; the badge stays clear after a kill and relaunch. Gamma's tab, reloaded: delta's "Message lu par" head stays on `in-bg-mv6hmrir` (11:53), not on the six newer rows |
| Drag-reorder of the rail | **`PASS`** | With a second community (`Bench127`, created for this), a long press + drag moves it above `Bench126`; no menu is left open |
| Salon send before the salon is loaded (#1821) | **`PASS`** | Cold start from the salon's deep link, link throttled to 15 KB/s, sent at composer-usable: **"En attente..." for 1.9 s**, `[SEND] channel send ... HELD`, then `released: its salon is loaded`, "Envoi...", "Message envoye" at 4.6 s; one copy on gamma's side, no banner. Unthrottled, the same send never waits (the salon is loaded in time) |
| The refusal banner | **`PASS` (geometry)** | Provoked by cutting the Wi-Fi right after the unlock: "Rien n'a ete envoye : vos communautes n'ont pas pu etre chargees..." sits in the composer footer, opaque (alpha 1), the last row ending 24 CSS px above the footer, no overlap |
| A salon after an offline start, once back online | **`FAIL`, P1** | Back online, `[WORKSPACE-LOAD] online event` tried once and gave up as **non-retryable**: the Tauri HTTP error `error sending request for url (...)` is neither a `TypeError` nor a `DeliveryUnreachableError`, so `isRetryableLoadError` calls a transport failure fatal (`[CHANNEL] ... unclassified failure`). For 2.5 min, online with the socket up, the rail was EMPTY ("Selectionner ou creer une communaute") and every salon send and Retry was refused `listing-failed`. Only the next foreground's online event reloaded it |
| Reactors list on a long press | **`PASS`** | Long press on a heart chip (`aria-label` "(1 personne)"): the list ("Canari Test Delta") opens 5 CSS px under the chip, left edges aligned (chip 60-90 x 540-562, list 61-221 x 567-622); no message sheet |
| Typing bubble, three-button navigation | **`PASS`** | Bottom inset 49 px. Gamma typing: the bubble's wrapper ends at 844.8 CSS px, the composer footer starts at 844.5, the bubble itself 16 px above it |
| A salon row tap does not tap a message | **`PASS`** | Control: a tap on a bubble logs `[MESSAGE] bubble tap ... single, info panel`. Then six real taps on the salon row at a point that has a bubble under it once the salon is drawn: six opens, **0** `[MESSAGE] bubble tap` |
| Notification intent, killed, behind the PIN (n=5) | **`PASS`** | `performance.now()` of the new page, medians: PIN gate 1204 ms, route `/chat` 1736, composer usable with 56 rows 3421 (PIN submitted at 2511, the instrument waits 400 ms for a still keypad). Not comparable 1:1 with the 1.2.6 numbers, which count from the tap |
| Double tap / single tap | **`PASS`** | Double tap on gamma's bubble: `bubble tap ... double, heart`, `notify-reaction` 200, no panel in 1.5 s. Single tap: `single, info panel` |
| Polls | **`PASS`** | Created from the phone; gamma votes; "Cloturer le sondage" now asks through the app's dialog in French ("Annuler" / "Cloturer le sondage"); both clients read "Termine", the "1 sondage actif" pill gone on both |

**Met on the way:**

- **A configuration relaunch leaves the old WebView alive.** Switching the navigation mode (an
  overlay change, `Config changes=80000000`, which `configChanges` cannot absorb) relaunched the
  activity in the same process. CDP then listed TWO pages, the old one detached and unresponsive.
  It still held its `canari.salon-unsent.owner.*` Web Lock, so the three refused salon texts were
  never handed back to the composer: `[SALON-UNSENT] 3 entr(y/ies) kept: a live sibling tab owns
  them`. A System WebView update relaunches the same way.
- **Offline, the banner and the send disagree.** "Hors connexion ... les nouveaux messages
  partiront des le retour du reseau" is on screen while a salon send is refused at once
  (`listing-failed`, "Echec / Reessayer"). Offline, the salon's history is not drawn either
  (`[LANDING_PREVIEW] nothing drawn for channel_ (channel)`).
- **"Utilisateur inconnu"** names the DM peer for 60-125 ms after the landing is usable.
- **"Se deconnecter" on the PIN gate signs out with no confirmation**, one row under
  "Deverrouiller": the instrument's tap that raced the keypad animation signed the device out
  (re-signed in, same local state).

## Owed: the in-app camera in the composers (D-camera, 2026-10-11)

Built without hardware; the chain compiles and the vitest rows pass, which proves nothing about a
camera. **Owed one reading each on the Mi 9T and the iPhone 12:**

- **Chat, "+" then "Ouvrir la camera"**: the overlay covers the conversation, a tap takes a photo, a
  HOLD does NOT film, no microphone prompt appears (refuse the microphone: the photo still works), "Ajouter" STAGES the photo in the composer and the member then presses send (an ordinary image bubble), and the conversation (draft, scroll)
  is exactly where it was. Back (Android) and the edge swipe (iOS) end the review, then close the camera.
- **New post, "Ouvrir la camera"**: a tap gives a photo, a hold a video; "Ajouter" attaches it to the
  composer, the published post is a post (post retention), not a reel. No sound button in the review.
- **Android**: no system camera app is launched at any point (the `queries` and the capture
  `FileProvider` root are gone); the library picker still opens. **iPhone**: the camera permission
  prompt is the in-app one (`NSCameraUsageDescription` stays, `getUserMedia` needs it).
- The overlay over the keyboard and over a conversation with a pending draft; a camera refused
  (permission denied) shows the refusal screen with no native fallback.

## LIVE-B1. The broadcaster on both bench phones - owed on BOTH

The broadcaster of WP-L5 ([live](frontend/modules/live.md#the-broadcaster-as-built)), in every build
since the production flip of 2026-10-30 (`LIVE_ENABLED` in `features.ts`; both estates' servers open, `lives_mode` the runtime switch).
Every test of it runs on fakes: none of the readings below has been taken. Written 2026-10-19.

**Preconditions - each a reading:** both phones on a PRE-RELEASE build carrying the broadcaster
(Settings > A propos shows `X.Y.Z-alpha.N`, the store-serves-the-highest-build TRAP of CALL-L1
applies); two dev accounts sharing a space (a member's live is watched by readers sharing one); the
app's own viewer on the other phone - [check Y](#y-watching-a-live---owed-on-both-phones-mi-9t-iphone-12)
reads the same session from that side. Save the in-app log after each run
(Settings > A propos > "Enregistrer le journal"); the `[LIVE-PIPE] summary` and `[LIVE-BROADCAST]`
lines are what decide each row - no key, no segment byte is ever in them.

| Row | Mi 9T (app WebView) | iPhone 12 (app WKWebView) |
| --- | --- | --- |
| **1. Ten minutes on air**, the other phone watching: the composer's "En direct" chip, the rules screen with 60 min and 60 s from the server, Start, the red badge and its clock. Log: `[LIVE-BROADCAST] on air (recorder 1)`, a summary every 30 s with `not on keyframe 0`, `dropped 0`, and `two-fragment chunks` near 14 % of segments on Android (0 on iOS) | owed | owed |
| **2. Background and return**: home for ~20 s, back. The screen shows "Camera en pause" while away, then the badge again on the SAME live; the viewer sees a gap then catches up. Log: `recording paused: the app is in the background`, `re-acquiring`, `on air (recorder 2)`, and `generation 2 begins at +<ms>` | owed (the WebView ENDED the track in WP-L1: the release-on-hidden must make that moot) | owed (WP-L1 saw a MUTE in Safari; the app's WKWebView is unread) |
| **3. Background past the window**: home for 90 s, back. The end screen says the live stopped while the camera was paused; no camera opens. Log: `ended while the camera was away` | owed | owed |
| **4. Network cut and restored** (airplane mode ~20 s, on air): the quiet "Reconnexion..." badge with a growing backlog, which drains by itself when the network returns; nothing ends. Log: `reconnecting`, then summaries resuming with no `dropped` | owed | owed |
| **5. End**: End, "Continuer" keeps the live, End again and confirm. The viewer's live ends; the end screen says you ended it. Log: `ended (broadcaster)` | owed | owed |
| **6. Battery, UNPLUGGED, 30 min on air**: the level before and after, the phone's heat by hand. Also: under 60 % the rules screen shows the battery warning (Android only: WebKit has no Battery API) | owed (WP-L1: ~40 %/h PLUGGED) | owed (no warning expected) |
| **7. The screen stays on** for the whole of row 1 without a touch (the Screen Wake Lock); if the log says `no Screen Wake Lock API here`, that engine dims and it is a finding | owed | owed |
| **8. Does a NEW recorder's media time start at 0?** After row 2's return, read the first segment of `recorder 2` on the viewer side (or the rig's `readTimes`): its `tfdt` must be the `+<ms>` of `generation 2 begins`, NOT that plus the time the first recorder ran. `rebaseFragment` ASSUMES a fresh recorder restarts at zero - WP-L1 never measured it; an engine that keeps counting would put the second recorder's picture in the future for every viewer | owed | owed |
| **9. Network cut longer than the window** (airplane mode ~90 s, on air): the end screen says the connection was lost too long, the camera light goes off. Log: `segments waiting, over the <n> the reconnect window holds`, `ended (connection-lost)` | owed | owed |
| **10. End while offline**: airplane mode, End, confirm. The camera light goes off AT ONCE; the screen says the last seconds are being sent and offers "Quitter sans attendre", which closes it. Log: `camera given back; <n> segments to send` | owed | owed |

## CALL-L1. A 1:1 dev call between the two bench phones - owed on BOTH

Lot 1 of [calls](frontend/modules/calls.md#lot-1-2026-10-17---11-audio-peer-to-peer-dev-builds-only):
in-app 1:1 AUDIO, peer to peer, Cloudflare TURN as the last resort, on dev builds only
(`CALLS_ENABLED = CALLS_COMPILED || deployEnvironment() === 'development'`). Nothing in it was ever
run on a phone ([2026-10-18 bench](device-readings-calls-live-2026-10-18.md): `BLOCKED`, dev was on
`1.2.9-alpha.7`). Written 2026-10-19, when dev served `1.3.0-alpha.4` with the dev TURN pair.

**Preconditions - each one is a reading, never assumed:**

1. **Both phones run a PRE-RELEASE build**: Settings > A propos shows `X.Y.Z-alpha.N` and the app
   talks to `dev.canari-emse.fr`. A stable build has `CALLS_ENABLED = false` and no call button.
   **TRAP: a store serves the HIGHEST build number.** The stable `1.3.0` is `100300099` and outranks
   `1.3.0-alpha.4` (`100300004`), so once `1.3.0` is offered, Play updates the Mi 9T to a build that
   cannot call; on TestFlight, pick the alpha build by hand. When Play offers no alpha above the
   latest stable, the reading needs the next pre-release (`v1.3.1-alpha.1` = `100300101`).
2. **Two dev accounts, one per phone, sharing a DIRECT conversation**: calls are offered in direct
   conversations only. No block between them (a block refuses the call with `call_unavailable`).
3. **The call permission is not refused**: the conversation's panel, "Appels", reads "Autorises", or
   no choice was made and the level is not `none`.
4. **Both apps OPEN, in the foreground, screen on.** The ring is the MLS `call_invite` over the chat
   socket. A killed or backgrounded app is NOT rung (`CALLS_COMPILED = false`, no native ring; written before
   dev had a Firebase sender, which it has since 2026-10-21 - `[ring] Firebase Admin is not initialised` on dev is now a finding).
5. **The microphone prompt** appears on the first call on each phone: accept it.

**The log.** A store build is not inspectable: Settings > A propos > "Enregistrer le journal" saves
the in-app log after each call. **Never paste the `[Call] encryption key derived from MLS (fp=...)`
line of a build older than 2026-10-21 into this public repository** - it printed key bytes. From
then on the line reads `media keys derived from MLS (role= send_fp= recv_fp=, sha256)`, a hash of
each direction's key, safe to quote ([calls](frontend/modules/calls.md)).

**Steps:**

| # | Action | Expected on screen | Expected in the log |
| --- | --- | --- | --- |
| 0 | **FIRST, before any other row, on the build carrying #2148**: one p2p call on dev, connected, then left IDLE (nobody speaks, no network change, both apps in the foreground, screens on) for **more than 60 s** | the call goes on: no "Reconnexion...", no end | server (dev `call-service`): `[call] p2p paired ...` and **NO `held dead`, `keepalive-lost` or `not taken within` line** for either peer over the whole idle minute. It proves the keepalive's Pong crosses the PUBLIC path (Cloudflare tunnel + host nginx) - which no local test covers; a `held dead` line here means the path eats Pongs, and every other row would read the keepalive, not the network |
| 1 | Mi 9T opens the DM, taps "Appel audio" | the call screen; the iPhone rings IN-APP within seconds | caller: `[Call] fetching ICE servers for group=...`, `[Call] server ring sent - answer window open`, `[Call] signalling connected, joining p2p room...`, `[Call] p2p room ready (...)`; callee: `[Call] signal from <id> in <group> call=<id>` |
| 2 | iPhone answers | both show the call in progress; each hears the other, both ways, for at least 30 s | caller `[Call] peer ready - this side is initiator`, callee `... is polite`; `[Call] offer (...) -> peer` / `[Call] answer (...) -> peer`; `[Call] connectionState=connected`; `[Call] selected path pair=<local>/<proto>-><remote>/<proto> relayed=yes\|no`; `[Call] E2E encrypting audio` and `[Call] E2E decrypting audio`; `[Call] remote track unmuted kind=audio` |
| 3 | iPhone hangs up | both screens leave the call; the conversation shows the call line | no `[Call] terminal failure` |
| 4 | Steps 1-3 the other way: the iPhone calls the Mi 9T | the same | the same, roles swapped |
| 5 | Mi 9T calls, nobody answers | after 60 s the ring stops; a missed-call line on both | caller `[Call] ring window (60000 ms) closed unanswered - call=<id>` |
| 6 | The callee app KILLED, then called | **nothing rings - EXPECTED in lot 1**, not a `FAIL` | caller as step 5 |
| 7 | Callee sets "Appels" to "Non autorises", then is called; then back to "Autorises" | refused: no ring, a missed-call line at once; allowed again: it rings | callee: `[Call] invite <id> in <group> not rung - calls are not allowed in this conversation` |
| 8 | **CALL-WIFI** (owed on a build carrying the resume, both phones on it). In a connected call, Wi-Fi OFF on the Mi 9T for **6 s**, then on | the call does NOT end; both screens show "Reconnexion..." only on a build that also carries the call UI of #2138 (it reads `callService.reconnecting`); audio comes back both ways | Mi 9T: `[Call] signalling WebSocket closed code=1006 - resuming`, `[Call] signalling resume attempt N/15`, `[Call] signalling resumed on attempt N`, `[Call] peer ready - ... (resumed)`, `[Call] pair resumed: ... audio packets A -> B`; either `the media path carried audio across the outage - no ICE restart`, or on the INITIATOR `[Call] ICE restart 1/3 (...)` + `[Call] ICE restart offer (...) -> peer` then `[Call] media path restored after 1 ICE restart(s)`; NO `[Call] terminal failure`. Server: `[call] p2p seat away ...` then `[call] p2p paired ... resumed=true`. **`1.3.1-alpha.2`: `PASS`** (2026-10-19, [readings](device-readings-2026-10.md)) |
| 9 | **CALL-WIFI**, the same with a **14 s** outage; then once more as callee (the iPhone calls) | as step 8 | as step 8; record the attempt number that resumed (expected 5, at +15 s on the capped ladder). If the initiator's first restart offer was lost: `rolling back an unanswered offer - its answer can no longer come`. **`1.3.1-alpha.2`: `FAIL`** - resumed at attempt 5 (+32 s), the restart request was dropped as "already in flight", both phones stayed on "Reconnexion..." with no audio; cause and fix (explicit restart offer, rollback, per-pairing guard, capped ladder) on [calls](frontend/modules/calls.md#what-the-131-alpha2-bench-reading-found-2026-10-19-and-the-fix); **re-read owed on the build carrying it** |
| 10 | **CALL-WIFI**, Wi-Fi OFF on the Mi 9T for **90 s** (longer than the 60 s seat grace) | the call ENDS on both phones: the Mi 9T by its attempt budget (~+55 s), the iPhone at most ~90 s after the loss | iPhone `[Call] the other party lost its signalling connection` within ~30 s, then `[Call] the other party left the call room`; server `... held dead (half-open socket)` / `disposition=keepalive-lost`, then `p2p seat EXPIRED`; Mi 9T `[Call] signalling resume refused (call-over)` or `... not restored after 15 resume attempts`. **`1.3.1-alpha.2`: `FAIL`** - the Mi 9T ended at +30 s, the iPhone sat on "Reconnexion..." for 100+ s: the server never held the half-open socket dead, so no grace and no `PeerLeft`; fixed by the keepalive liveness proof; **re-read owed** |
| 11 | **CALL-WIFI keepalive, a SUSPENDED app** (owed on the build carrying #2148): in a connected call, lock the screen on ONE phone for **more than 30 s**, then unlock; again with the app sent to the background instead; each phone in turn | EITHER the call goes on (the app kept running: its process answered the keepalive) OR, if the OS suspended the app, the partner shows "Reconnexion..." about 20-30 s in, then the call ENDS on it ~60 s later; on unlock the suspended phone resumes if it is back before that end, else it is told the call is over. NEVER a partner stuck on "Reconnexion..." past ~90 s | server: no `held dead` line while the app runs; if suspended, `... answered none of 2 keepalive pings - held dead (half-open socket)`, `disposition=keepalive-lost`, then `p2p seat EXPIRED` or `paired ... resumed=true`. Record per phone and per gesture whether the app was suspended: the change of behaviour (a suspended app used to keep its seat "present" indefinitely) is the thing measured. Android's background microphone is CALL-LOCK-ANDROID, not this row |
| 12 | **WP-C-BG-I, the iPhone's microphone in the background** (owed on the first pre-release carrying it, in this order). (a) The iOS job's `UIBackgroundModes of the built app:` line lists `audio`. (b) In a connected call: lock the iPhone 60 s, then send it to the background 60 s. (c) Out of a call - **the mode is APP-WIDE**: play a reel with sound, then a voice message, and lock then background the iPhone during each. (d) In a call: an audio ROUTE change (AirPods connected then removed, a wired headset in and out) and a short interruption (an alarm or a Siri press of about 2 s). (e) A call ACCEPTED from the lock screen (the track can be handed over already muted). Record every `mute`/`unmute` pair with its duration BEFORE any debounce is written | (b) the Mi 9T keeps HEARING the iPhone through the lock and the background (its inbound audio packets keep rising - `getStats()` over CDP every 5 s) and the iPhone keeps playing the Mi 9T's voice. (c) RECORD whether playback continues while locked or in the background - it did not before this build, and now may: that is a behaviour change to accept or refuse, not a defect by itself. (d) a route change should NOT produce a `the system took the microphone` line; if it does, how often and for how long - a flicker would put false "Le telephone de ... a coupe son micro" notices on the partner's screen. (e) the call connects, and if the track starts muted the notice shows until it is given back | iPhone log: NO `the system took the microphone` in (b); in (d)/(e), each `WARN the system took the microphone (track muted, page visible\|hidden) - telling the other party` and `gave the microphone back after N s` with N; Mi 9T log: `the other party's system took its microphone` / `gave its microphone back` for each; server: one `p2p mic-suspended relayed` per transition. If (b) still mutes the capture, read the iPhone's syslog (`WebKit`, `mediaserverd`) before any native audio-session code ([calls](frontend/modules/calls.md#wp-c-bg-i---the-iphones-microphone-in-the-background-2026-10-20)) |
| 13 | **B0 of the audio-only plan - a hidden peer video is still under its transform** (owed on the first pre-release carrying #2171). A dev build WITH video calls a build with video FORCED OFF (`CALLS_VIDEO_ENABLED` false: a local build, or the first audio-only alpha), the video side turns its camera on; once with the iPhone as the audio-only side, once with the Mi 9T | the audio-only side shows NO video and the call goes on past 30 s with the camera on; the video side still hears and is heard | audio-only side: `[Call] the peer sends video - this build is audio only, it is received and not shown`, then `E2E path check ...: no media around the transform` with `received ... video=` rising; NEVER `media flowed AROUND the transform on receiver:video` nor a `CallE2eBypassedError` end. A false END here means the engine does not feed a receiver transform whose track has no sink - then the `inactive` route of B0 is owed ([calls](frontend/modules/calls.md#turning-calls-on-in-production---audio-11-only-owner-2026-10-21)) |

**Record per direction:** the verdict, the `relayed=` value (only `relayed=yes` is billed TURN), the
network (bench Wi-Fi; no SIM in either phone, so cellular stays owed), and the build on each phone.

**Failure signatures, and what each names:**

- `[Call] ICE servers HTTP 503`: the dev TURN pair is missing from dev's chat-delivery-service
  (`DEV_CLOUDFLARE_CALLS_API_TOKEN`, `DEV_CLOUDFLARE_TURN_KEY_ID`), or the monthly budget refused.
- `[Call] startCall refused - RTCRtpScriptTransform unavailable` (or `acceptCall refused ...`): that
  WebView has no E2E transform - a finding about the engine, P1 for lot 1, never a reason to degrade.
- `[Call] WARN remote audio still muted after 5s`, or `[Call] E2E decrypt failed`: media arrives
  but cannot be heard or decrypted; note both phones' MLS state.
- `[Call] ERROR E2E key mismatch` and the "ne peut pas être déchiffré" notice (builds carrying the 2026-10-21 port
  of #2013): no receiver decrypted anything after 100 failures - compare one phone's `send_fp` with
  the other's `recv_fp` (`media keys derived from MLS` line); unequal means the two devices derived
  different keys (different MLS epochs, or one build older than the v2 wire) ([calls](frontend/modules/calls.md)).
- `[Call] signalling refused: <reason>`: the relay refused the room (`room-full`, `group-mismatch`,
  `token-refused`; `call-over` on a resume means the seat expired or the other party hung up).
- `[Call] terminal failure: ... the relay gave no resume token`: the call-service on that estate
  predates the resume (CALL-WIFI) - a deploy gap, not a client defect.
- `[Call] connectionState=failed` with no `selected path`: no candidate pair, not even TURN - read
  `iceConnectionState` and the network.

**`[CALL_REPORT]` reaches a build with the first pre-release carrying the 2026-10-21 port of #2011**
(check the release notes; no build before it has the line). From then on each device logs one line per call every 10 s and once at the end
(`[CALL_REPORT] call=<roomId> phase=<tick|end> dur_ms= ring_ms= connect_ms= engine= ice= pair= relayed= ...
e2e=on enc_frames= dec_frames= dec_fail=`); record `connect_ms` (and `ring_ms` apart: a human; one `setup_ms` from the tap on a build before the split of 2026-10-31), `relayed`, `rtt_ms`, `loss_in_pct` and
`dec_fail` per direction, which is the plan's exit criterion
([calls-revival-plan](frontend/modules/calls-revival-plan.md)).

## The Mi 9T readings of v1.2.9-alpha.7 (2026-10-17)

Build `1.2.9 (100200907)`, the `v1.2.9-alpha.7` release APK (`app-universal-release.apk`, sha256
`b3a5129c...`, release run `39026972985` green), `adb install -r` over alpha.5 (`firstInstallTime`
unchanged: enrolment kept). Dev estate, account `fourth` ("Canari Test Delta", NOT an admin), vault
path, phone text size `0.85`. Console over CDP, real taps with `adb input`. Evidence:
`<harness-dir>/a1-bench/r1017-a129a7/` (`hubnav.ndjson`, `weaknet-runs.ndjson`, `wn1-3.txt`,
`signout.json`, `cons-all.ndjson`, `cons-fs.ndjson`, frames `s*.png`).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1. Comment sort row at 200 % text (#1980) | **`PASS`** | `font_scale 2.0` (root 32 px). "Recents / Anciens / Aimes" now sit on their own line UNDER "Afficher les 2 commentaires" (R 351 for a 436 px viewport). `.page-scroll-wrap` `scrollWidth 436 = clientWidth 436` (alpha.5: 553), `documentElement` 436; a `scrollIntoView` on "Anciens" and a real sideways drag both leave `scrollLeft` at 0 (`s10-fs2-sortrow.png`). The only boxes wider than the viewport are long author names, clipped inside their `truncate` parent |
| 2a. Dashboard hub rows (#1958) | **`PASS`** | `/dashboard` from the fourth tab: the identity row ("Voir mon profil"), **Explorer** (Agenda, Associations, Listes, Institutions, Boutique, Formulaires, Notifs), then **Compte** (Parametres, then "Se deconnecter" in the danger tone) - the order #1958 specifies; "Compte" is the LAST group, not the first. No admin or manager group for this account (`s01`, `s02`) |
| 2b. Each row navigates, Back returns | **`PASS`** | Real tap on each of the 9 link rows: `/profile`, `/calendar`, `/associations`, `/lists`, `/institutions`, `/shop`, `/forms`, `/notifications`, `/settings`, each with its own `h1`; ONE system Back returns to `/dashboard` 9 of 9 (`hubnav.ndjson`) |
| 2c. Dashboard at 200 % text | **`PASS`** | `scrollWidth 436`, 0 clipped rows, labels and summaries wrap on two lines (one summary ends in an ellipsis after two lines, by design); scrolled to the end the sign-out row (bottom 832) clears the tab bar (top 873) (`s11`, `s12`) |
| 2d. Sign-out busy state, double tap (#1958, #1966) | **`PASS`** for the button, **see the finding below** | Two `input tap` 191 ms apart: ONE `[A] signout requested by the user`; the row reads `disabled`, `aria-busy="true"` at the next sample, then `/login`. But TWO `POST /api/auth/logout` went out (200 each) - the second NOT from the second tap |
| 2e. Theme still reachable | **`PASS`** | Parametres > Preferences: "Automatique / Clair / Sombre"; Clair sets `data-theme="light"` (body `rgb(240, 242, 245)`), Automatique returns to dark |
| 3. Admin read-access redesign (#1957) | **`NOT-OBSERVED`** | `fourth` is not an admin (`canari_global_admin` false, no Administration group) |
| 4. Airplane mode during a refresh (#1966) | **`PASS`** (n=3 cold, n=1 warm) | Cold start, airplane ON 0.75 s after launch, held 35 s, then OFF. n=2 with the refresh in flight: `refresh->` then `refresh✗transport 111-112ms`, `refresh not sent: the browser reports no network ... held until the reconnect`, `[LOGIN] Offline unlock (no token)`; network back: one more transport failure, then `refresh✓`, `[PROMOTE] ... fully promoted` 46 s after the cut. Route `/posts` throughout, the login page never drawn. n=1 with the cut after `refresh✓`: same, no sign-out. Warm (feed open, airplane on, pull to refresh, 30 s): "Hors connexion.", back online `server reachable again`, no `[A]` line. **Airplane mode fails the request in ~110 ms: the 20 s `REFRESH_DEADLINE_MS` path (a stalled link) was NOT exercised** |
| 5. Avatar photo on the first frame (#1977) | **`NOT-OBSERVED`** | As on alpha.5: no conversation, community or member reachable from `fourth` has a photo avatar (0 `<img>` avatars on `/chat` and `/communities`) |
| 6. `[TAURI] Couldn't find callback id` after a text-size change | **`PASS`** | Text size 0.85 -> 2.0 (the WebView reloads: `Initialised in TAURI mode`): **0** such warnings in the 3 min after, 0 in 210 s, 0 in logcat, 0 across the three force-stop relaunches of reading 4 (alpha.5: 15 in 4 min). The console logger was proven alive by a probe line |

**Findings:**

- **P2 - a user sign-out sends `POST /api/auth/logout` TWICE and ends through the "session
  expired" path.** `signout.json`: `[A] signout requested by the user`, `[A] clear`, `[LOGOUT] MLS
  client retired`, the page re-initialises, and `[PIN] Device key restored from PinVault -
  auto-login...` runs AGAIN (17 ms after) - the vault surviving a sign-out, noted on 2026-10-14. That
  auto-login asks for a token: `refresh->` races the logout, comes back `refresh✗401`, and
  `[AUTH] Session expired - logging out and redirecting to /login?returnTo=%2Fdashboard` runs a
  second `clear` and a second logout POST. The reader lands on `/login?returnTo=/dashboard`.
- **Observed, documented:** `signout: MiConnect session NOT ended (no-id-token)` - this session
  predates the id_token kept by #1866, so its first sign-out is local-only, as
  [auth](frontend/modules/auth.md#signing-out-ends-the-miconnect-session-2026-10-14) says. The
  following sign-in asked for the password.
- **The 2026-10-14 P1 candidate did NOT reproduce:** sign-in again in the same process
  (service-account link, password) reached `handleOidcCallback resolved`, the vault restore, the
  device binding (`PUT .../sessions/current/device` 200), the feed and the DM list, no kill needed.
- **P3 noise:** while the refresh is held offline, `[A] token->refresh` is logged 43-44 times in the
  first 13 s of a cold start (one per caller). Offline `[WS] Gateway connection failed` at ERROR,
  unchanged.
- Logcat: no `FATAL EXCEPTION`, no ANR. The phone is left at text size `0.85`, airplane mode off,
  signed in as `fourth` on the vault path.

## The Mi 9T readings of v1.2.9-alpha.5 (2026-10-17)

Build `1.2.9 (100200905)`, the `v1.2.9-alpha.5` release APK (`app-universal-release.apk` by asset
id, sha256 `96b09481...`), `adb install -r` over alpha.4 (`firstInstallTime` unchanged: enrolment
kept; Play Protect's "send for a check" prompt answered "Ne pas envoyer"). Dev estate, account
`fourth` ("Canari Test Delta"), vault path, bench DM with gamma only. Console over CDP. Evidence:
`<harness-dir>/a1-bench/r1017-a129a5/` (`cons-all.ndjson`, `cons-2.ndjson`, frames).
#1977 (warm avatar cache) is NOT in this tag.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1. A gallery video in a chat opens 3 times and plays | **`PASS`** | A 9 s gallery video sent in the DM (prepared 13.8 MB -> 3.2 MB, segmented upload). Opened full screen 3 times in a row (tap off the centre "Lire" button), closed with Back each time: each open has a second `<video>` at 436 px, `readyState 4`, playing (`currentTime` 1.26-1.56 s at +1.5 s, 3.45-3.72 s at +3.5 s), no media error; Back returns to `/chat` with the viewer gone. A tap on the centre button plays inline instead (`InlineVideo: manual play`), by design |
| 2. ReelBackdrop on the camera paints, then repaints once exposure settles | **`PASS`** | `/camera` from the feed swipe: `[reel-backdrop] painted`, then `repainted once the exposure settled (4 reads, 32 frames)` 1.5 s later; after a lens switch `painted` then `(2 reads, 16 frames)` 0.6 s later. The backdrop canvas is 96x168 shown at 436x861, opacity 0.6. In the reel viewer it paints on open and again on the next reel |
| 3. Feed "Tout" at 200 % text | **`FAIL` (P3)** | `font_scale 2.0` (root 32 px). Tab row fine (a scroller; Tout and the CanaReels icon stay in view), names truncate, `documentElement` does not overflow. **But the comment sort row (Recents / Anciens / Aimes, beside "Afficher les N commentaires") does not wrap: `.page-scroll-wrap` gets `scrollWidth 553` for `clientWidth 436`** (`overflow-x: auto`), so the whole feed can be shifted 117 px sideways; a `scrollIntoView` on "Anciens" did exactly that (`t200-sort.png`). 17 px over already at 150 %, none at 100 % or 85 % |
| 4. Posts page tabs and the CanaReels entry | **`PASS`** | Associations / Suivis / Tout each set `?feed=` and draw their list (Suivis: the "Aucun post" empty state). The clap icon opens the viewer at the newest reel (`page of 4, 4 loaded`), playing, author and text over the scrim, a swipe goes to the next reel, the close returns to `/posts?feed=all` |
| 5. Avatars when switching chats | **`NOT-OBSERVED` for photos** | No conversation or member reachable from this account has a photo avatar (0 `<img>` avatars). Initials avatars sampled every frame across DM -> back -> community -> DM (986 frames): 0 frames with an empty avatar |

**Met on the way:**

- **A system text-size change reloads the WebView, and afterwards `[TAURI] Couldn't find callback id
  2851905282 ...` is logged as a warning every ~15 s** (15 times in 4 min, same id), an async Rust
  call still answering the page that went away. Noise by the project rule (P3).
- The video staged in the composer shows a generic file icon and the name `81.mp4`, not a preview
  or the gallery name; the sent bubble shows a grey video icon until tapped (P3, cosmetic).

## The Mi 9T readings of v1.2.9-alpha.4 (2026-10-16)

Build `1.2.9 (100200904)` (`dumpsys package`; "Version de Canari 1.2.9-alpha.4" in
`/settings/about`), the `v1.2.9-alpha.4` release APK (`app-universal-release.apk`, sha256
`b58e4aa7...`) from release run `38888170609`, installed with `adb install -r` over alpha.3
(accepted, account kept), dev estate, account `fourth` ("Canari Test Delta"), phone text size
`0.85` (its default). Same instruments as alpha.3 (`feed.mjs`, `reconnect.mjs`, `st.mjs`, console
over CDP, logcat), plus `reelperf.mjs` (in-page: `requestAnimationFrame` deltas over 5 s, then the
playing reel's `requestVideoFrameCallback` across two loops) and `cap.mjs` (the caption toggle, its
scroller, whether the reel plays). Two dev reels were published to have a long caption and a
landscape frame (a 6 s in-app take, and a 1280x720 test pattern from the gallery), both deleted at
the end (`DELETE /api/posts/...` 200 each); nothing was published on production. Evidence:
`<harness-dir>/a1-bench/r1016-a129a4/` (frames `s*.png`, `reelperf.ndjson`,
`feed-runs.ndjson`, `reconnect-runs.ndjson`, `cons-main.ndjson`, `applog.txt`, `logcat-main.txt`).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1a. One header row (#1942) | **`PASS`** | "Associations", "Suivis", "Tout", then the clap icon at the right ("Ouvrir les CanaReels"); no "Tous les posts" / "CanaReels" filter row; `[POSTS] dropped the retired CanaReels filter choice` once (`s01-feed.png`) |
| 1b. Clap opens the viewer | **`PASS`** | `[reels-entry] opening the viewer at the newest reel`, `[reel-viewer] opened on af19ba1b...`, `page of 3, 3 loaded`; full screen, the feed hidden under it (`s02-viewer.png`). Drag up: `next: 0 -> 1`. ONE system Back: `[reel-viewer] closed`, `/posts`, no dialog left, `history.length` unchanged |
| 1c. Empty state | **`NOT-OBSERVED`** | Every dev account sees the same reels (`feed=all`); reaching "Pas encore de CanaReels" needs deleting other members' reels, which was not done |
| 2a. Overlay, default text | **`PASS`** | Avatar + name + age small at the bottom-left over a scrim; a 9-line caption clamped to 2 lines with "Voir plus" (`s10-viewer-new-reel.png`). "Voir plus" unfolds in place (`caption expanded on f3bbee49...`), "Voir moins" and a tap on the video both fold; the reel plays throughout (`currentTime` advancing and looping, never paused) |
| 2b. Overlay at 200 % text | **`PASS`** | `font_scale 2.0`, root 32 px: unfolded, the caption is a scroller (473 of 1485 px) under the author row with "Voir moins" visible; a drag scrolled it (`scrollTop` 0 -> 377) without turning the reel, the reel playing (`s14`, `s15`). Restored to `0.85` |
| 2c. Landscape (letterboxed) reel | **`PASS`** | `[reel-review] take is 1280x720`, `ratio 1.778`: the frame sits mid-screen, the caption inside it, 2 lines + "Voir plus"; unfolded it scrolls inside the frame (112 of 210 px, `scrollTop` 0 -> 84), author row and toggle never clipped (`s19`, `s20`) |
| 3a. Backdrop | **`PASS`** | A 96x56 / 96x168 canvas, `object-fit: cover`, no CSS filter; `[reel-backdrop] painted` exactly once per source, no timer. Smooth gradient, no blocks (`s19-landscape-viewer.png`) |
| 3b. Frame timing while a reel plays | **`PASS`** | n=3 x 5 s: 302-304 frames, p50 16.6-16.7 ms, p95 16.8 ms, longest 17.0-33.6 ms, frames over 25 ms **0, 1, 0** (alpha.3 bench: 5 over 25 ms with the 250 ms re-sample) |
| 3c. Loop seam | **`PASS`** for a reel published by alpha.4, residual noted | Video frames every 33 ms. **Trimmed reels** (published now, `[video-prep] trimmed to the video: 0.055-6.063 s`): last frame -> first frame after the wrap **100-117 ms**, first frame held **67-83 ms** (n=4 wraps, portrait and landscape). **Old untrimmed reel** (`af19ba1b`, 3.52 s): 100-133 ms, then the first frame held **250-267 ms** (n=5; 383-417 ms on alpha.3) |
| 4a. Camera photo name | **`PASS`** | Edited photo: `handing back canari-photo-<n>.webp (44600 bytes)`, `camera take handed over (image/webp)`. Unedited: `canari-photo-<n>.jpg`. No `.bin` |
| 4b. Camera preview backdrop | **`FAIL`** | Post composer camera, n=3 opens: the backdrop canvas reads near black (mid/bottom rows RGB 2-6) while the preview shows a grey wall; the band under the preview is RGB 16,15,16 (`s22`, `s30`, `s31`). Painted 166 ms after `[camera] first frame`, from an under-exposed first frame. On `/camera` the same paint came out teal over the grey wall (`s06b`) |
| 5. Paid form price (#1938) | **`PASS`** | "Cotisation BDE 2026" by its id: before any answer, no "Combinaison indisponible", no price, no "Payer" (`s40`). After "ICM": "A partir de 60,00 EUR (3A, ICM)", "Paiement Canari" / "En especes", "Payer 60,00 EUR" (`s41`). Nothing paid |
| 6a. Feed after reconnect (#1938) | **`PASS`** | n=2 offline cold start, then airplane off: **20 cards offline and 20 after** (alpha.3: 10); the status line goes at +6.3-7.3 s, the reel decodes at +8.4 s |
| 6b. Reel stream once (#1938) | **`PASS`** | One `[media-seg] stream ... through MediaSource` per cold start (n=3 online, n=2 reconnect), no `play() refused` |
| 7a. Wrong PIN empties the field | **`NOT-OBSERVED`** | As on alpha.3: the vault restores the key on every launch, the gate is never drawn |
| 7b. Online cold first paint | **`PASS`** | n=3: first card **2558-3092 ms** after `am start` (alpha.3 2254-2385), 20 cards, 0 warnings |
| 7c. Offline cold start noise | **`PASS`**, unchanged | n=3: **10** warnings each, the same ten families |
| 7d. 200 % text | **`PASS`** | `/posts` `scrollWidth = innerWidth = 436`; the tabs scroll in their own row |

**Findings:**

- **P1 - a video picked from the gallery on `/camera` (Android) is dropped without a word.** The
  picker opens (`GET_CONTENT video/*`), the app goes to the background, the camera is released and
  `CameraScreen` drops its `controls` snippet with the `<input type="file">` in it. The file comes
  back to that DETACHED input (`isConnected: false`, `files[0] = 96.mp4, video/mp4`), and Svelte 5
  delegates `onchange` from the root, so `onPicked` never runs: no review, no toast, no log line
  (n=3). Handing the same file to the live input reached `ready -> review on picked`, which is how
  the landscape reel was made. Source: `frontend/src/lib/components/reels/ReelCapture.svelte`
  (the input inside `{#snippet controls()}`).
- **P3 - the camera backdrop is painted from the first frame, before exposure settles**: near black
  in the post camera (3 of 3), teal on `/camera`. The live preview is grey.
- **P3 - an old reel still holds its first frame 250-267 ms at the loop** (published before the
  trim); new reels 67-83 ms.
- Observations: at `font_scale 2.0` the selected "Tout" tab sits under the clap icon until the tab
  row is scrolled (`s12-fs2-feed.png`); a system text size change reloads the page (the open viewer
  closes). In-app log export: 24198 lines, 2147637 bytes, `[download] wrote ...`; its W/E lines of
  the session are all the offline runs' transport failures. Logcat: no `FATAL`, no ANR; 99 `Ignoring
  status update of camera`, 34 `Failed to query component interface for required system resources:
  6` (codec stack).

## The Mi 9T readings of v1.2.9-alpha.3 (2026-10-16)

Build `1.2.9 (100200903)` (`dumpsys package`), the `v1.2.9-alpha.3` release APK
(`app-universal-release.apk`, sha256 `935dabda...`, tag commit `a5066d8e2`), installed with
`adb install -r` over alpha.2 (accepted, account kept), dev estate (deployed by the same release
run), account `fourth` ("Canari Test Delta"), bench conversations only, vault path. The phone uses
gesture navigation (`navigation_mode 2`, system Back zones 0-74 px and 1006-1080 px). Same
instruments as alpha.2 (`feed.mjs`, `reconnect.mjs` with its media probe narrowed to `main img`
wider than 150 px and `main video`, console over CDP, logcat), plus `st.mjs` (route, open
conversation, open dialogs, live camera, `history.length`). To give the dev feed media, ONE image
post (in-app camera photo) and ONE CanaReel (a 9.6 s take from the `/camera` swipe place) were
published, then both deleted at the end (`DELETE /api/posts/...` 200 each). Evidence:
`<harness-dir>/a1-bench/r1016-a129a3/` (frames `s*.png`, `feed-runs.ndjson`,
`reconnect-runs.ndjson`, `cons-*.ndjson`, `logcat-main.txt`).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1a. CanaReels filter viewer (#1920) | **`PASS`** | Filter "CanaReels": the new reel first, then the two dev reels. A tap on the reel opens the viewer full screen ON that reel, playing (`[reel-viewer] paging the filtered feed "all" from <its publishedAt>`, `opened on 48e7a896...`, `page of 2, 3 loaded`). Drag up: `next: 0 -> 1` (the text-only dev reel); drag down: `prev: 1 -> 0`. ONE Back: `[reel-viewer] closed`, `0 left open`, the feed is still on "CanaReels" + "Tout" |
| 1b. Media after offline -> online (#1922) | **`PASS`** | n=2, offline cold start then airplane off at t=0: the status line goes and the refreshed page draws at **+6.2-6.3 s**; the photo is loaded (`complete`, `naturalWidth > 0`) at the same sample and the reel's video decodes (`readyState >= 2`) at **+8.2-8.3 s**. Offline, before the refresh, neither media is drawn: the cards show "Reessayer" (`[FEED-STORE] ... drawn, unconfirmed`) |
| 2a. Chat "+" menu / camera / review Back (#1925, Android unchanged by #1936) | **`PASS`** | One press per layer, `st.mjs` after each: "+" menu open -> Back 1 closes the menu, conversation kept. Camera (no take) -> Back 2 closes the camera. Photo review -> Back 3 shows "Abandonner cette capture ?" over the review; "La garder" keeps it; Back 4 the dialog again; "Abandonner" -> live camera; Back 5 closes the camera (`Back closes the camera (chat)`); Back 6 closes the conversation. Never two layers for one press |
| 2b. Salon row after Back | **`PASS`** | Bench community, "general": open, Back, n=3: the row's background stays `rgba(0, 0, 0, 0)`, not focused, no `aria-current` |
| 3. Editor edge gestures (#1936) | **`PASS`** | Reel editor (the `/camera` take) and the photo editor (post composer). Paint strokes starting at x = 120, 90 and 80 px draw and the editor stays. A stroke starting at x = 3 or 40 px is inside Android's own Back zone: it is a system Back (`[swipeBack] touch cancelled`, `Back with the editor open: the editor decides`) - with no edit the editor closes to the review, with an edit it asks "Abandonner vos modifications et revenir a la capture ?" and "Continuer a modifier" keeps them. A sticker dragged to the edge stops at x = 129 px; dragged back from there: reel editor 6 of 6 move, editor never left; photo editor 2 of 6 did not move (no log line, editor stayed), not reproduced afterwards |
| 4. PIN change, relaunch (#1935) | **`PASS`** | `Re-sealed under the new device key: messages=734 seeds=11 outbox=0; already new=0, unreadable=0, changed since read=0`, `2 stored feed page(s) dropped`, "PIN modifie" in 1.6 s. Kill and relaunch: `Device key restored from PinVault`, no keypad, the DM opens with 54 bubbles and 0 undecrypted, 0 warnings. Changed back: the same counts |
| 4b. Wrong PIN empties the field (#1935) | **`NOT-OBSERVED`** | The Android vault restores the key on every launch, so the PIN gate (`showPinGate`) is never drawn; reaching it needs a refused or missing vault, which was not destroyed for this |
| 5a. Online cold first paint | **`PASS`**, unchanged | n=3: first card **2254-2385 ms after `am start`** (page 1641-1693 ms; alpha.2 2397-2798). `[POSTS] stored first page drawn: 20 posts read in 345-372 ms`; the stored-copy line stays 0.39-0.57 s |
| 5b. Offline cold start noise | **`PASS`**, unchanged | n=3: **10** warnings each, the same ten families as alpha.2 |
| 6. Forms smoke (#1916/#1930) | **`PASS`** | The one paid form on dev ("Cotisation BDE 2026", private, opened by its id): `GET /api/forms/<id>`, `.../calendar-link`, `.../check` all 200, no crash, 0 warnings. Choosing "ICM" shows "Paiement Canari" / "En especes" and "Payer 60,00 EUR". Nothing paid |

**Findings:**

- **P3 - the paid form says "Combinaison indisponible" before any answer is chosen** (the banner,
  the footer and the button), with the price only after the first choice (`s51-paid-form.png`).
- **P3 - the feed mounts the reel's stream twice on a cold start**: two `[media-seg] stream ...
  through MediaSource` lines 133 ms apart, then `[video] playWhileVisible: play() refused` (once per
  cold start that draws the reel).
- **P3 - a camera photo is handed over as `canari-photo-<n>.bin`**: `[reel-capture] a take of an
  unknown type "image/webp" - named .bin`. The post published and showed the photo.
- **P3, still open from alpha.2 - back online, the refreshed feed shows 10 cards** where the stored
  page showed 20, and that page of 10 is now what the next offline start draws.
- **P3 - the URL does not carry the filter**: `location.search` is empty on "CanaReels", where
  [reels](frontend/modules/reels.md) decision 3 says a choice writes `kind=reel` into the URL. The
  filter still holds across the viewer and the cold starts.
- Observations: the dev banner covers the status bar on `/camera` (`s15-camera-tab.png`); a reel
  with no media shows a play button that plays nothing in the viewer; the bench salon logs `6
  message(s) of 87ac63f9 are unreadable - missing seed` (old bench history). Logcat: no `FATAL`, no
  ANR; 90 `Ignoring status update of camera` (Chromium camera stack).

## The Mi 9T readings of v1.2.9-alpha.2 (2026-10-15)

Build `1.2.9 (100200902)` (`dumpsys package`), the `v1.2.9-alpha.2` release APK
(`app-universal-release.apk`, sha256 `b3fcc8e2...`, tag commit `adf0b419d`), installed with
`adb install -r` over alpha.1 (accepted, account kept), dev estate, account `fourth` ("Canari Test
Delta"), bench conversations only, vault path. Offline means airplane mode (the phone has no mobile
data). Same instruments as alpha.1 (`feed.mjs`, console over CDP, logcat for the whole pass), plus
`reconnect.mjs` (offline cold start, 10 s, airplane mode off, 40 one-second samples) and `frames.mjs`
(the `mediaTime` of every presented frame of a take). Evidence:
`<harness-dir>/a1-bench/r1015-a129a2/` (frames `s*.png`, `feed-runs.ndjson`,
`reconnect-runs.ndjson`, `cons-camera.ndjson`, `frames-video1.json`, `logcat-main.txt`).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1a. Offline cold start noise (#1921) | **`PASS`** | n=3, same window as alpha.1: **10** warnings each (alpha.1: 68-70). One line per family: `[A] refresh✗transport` once, `[LAYOUT] Profile check did not answer` (twice, P3), revocation check, `push_context` write, `[DISPLAYNAME] profile lookups get no answer` once, `[FEED-STORE] ... drawn, unconfirmed`, `[History] batch ... got no answer`, `[HISTORY] no answer for group ...`, `[PENDING] ... UNDRAINED and stays queued`. No `getToken failed ... proceeding without auth`, no page-size halving, no `[GRAINE] asked <self>`. Feed drawn from the device (20 cards, 2432-2699 ms after `am start`), never "Impossible de charger" |
| 1b. Back online without a restart (#1922) | **`PASS`** (refresh); media `NOT-OBSERVED` | Airplane off at t=0: `[CONNECTIVITY] browser reports online` +4.2 s (the radio), `server reachable again` +5.7 s, `[POSTS] server reachable again - the first page is asked again`, `200 GET /api/posts` +6.2 s; the status line is gone at the +7.2 s sample. `[PROMOTE] Access token acquired` at the same moment. **No post on the dev feed carries an image or video** (40+ cards of "Tout" and both reels scanned: no media element; the reels' API rows have `images: []`), so "media show after reconnect" could not be seen |
| 1c. Online cold first paint (#1922) | **`PASS`** for the stored-copy hang; first card **not** under 1 s from launch | n=4: first card **2397-2798 ms after `am start`** (page 1779-2135 ms; alpha.1 2465-2973). The "Fil enregistre..., mise a jour..." line now stays **0.24-0.54 s** (alpha.1: 3.0-3.6 s), and in 1 run of 4 the server answer came first (`stored first page read after the server answered - not drawn`). `[POSTS] stored first page drawn: 20 posts read in 333 ms`; `<- 200 GET /api/posts` ~0.5 s after. The PR's 650-736 ms was a reload of a warm process; from a cold launch, the app's own boot dominates |
| 2. CanaReels filter (#1920) | **`PASS`** (filter, relaunch); viewer `NOT-OBSERVED` | "Tous les posts" / "CanaReels" row under the header; CanaReels -> `GET /api/posts?...kind=reel` (`[POSTS] feed filter: all -> reel`), 2 reels listed; relaunch keeps "CanaReels" selected (stored page of 2 drawn). The row holds at 200 % text. **The two dev reels have no video** (`kind: reel`, `durationMs: 2219`, `images: []`), so the cards draw text only and a tap opens nothing: open / swipe to the next / return could not be read. Restored to "Tous les posts" |
| 3a. Chat camera Back (#1925) | **`PASS`** | "+" > "Ouvrir la camera", photo. Back 1: "Abandonner cette capture ?" OVER the review; "La garder" keeps it (`discarding the review: kept`). Back 2: the dialog again; "Abandonner" returns to the live camera. Back 3 closes the camera (`Back closes the camera (chat)`), the conversation stays. Back 4 closes the conversation. Logs `historyOverlay ... Back landed on an entry no overlay above owns - closing the top one` twice (P3, below) |
| 3b. Post composer video (#1925) | **`PASS`** | 3.5 s hold: `recording video/webm;codecs=h264,opus`, `take: 967955 bytes, video/x-matroska;codecs=avc1,opus`, `canari-video-*.mkv`, `[capture-poster] ... 3128-byte thumbnail attached`; the composer tile shows the frame, not a grey tile. Back closes the composer; reopening shows "Brouillon restaure (texte, options et medias)" with the video. Draft cleared afterwards, nothing published |
| 3c. Refused camera, fresh permission (#1925) | **`PASS`** | `pm revoke` + flags cleared; chat camera: ONE system dialog, "Ne pas autoriser", no second dialog in the next 6 s (focus stays on Canari). `app away with an open in flight - its answer is awaited`, `refused (denied)`, `back on screen in error - nothing to reopen`. Text: "Canari n'a pas acces a la camera" / "Autorisez la camera pour Canari dans les reglages du telephone, puis reessayez." (no microphone). Permission granted back afterwards |
| 3d. First frames of a take | **`PASS`** | The 2.975 s take plays 63 frames; first presented `mediaTime`s 0.003, 0.033, 0.100, 0.227...; largest gap 127 ms, spread over the whole take (a dim, still scene at ~21 fps), no hold at the start |
| 4. PIN change then relaunch (#1898) | **`PASS`** | `Re-sealed under the new device key: messages=734 seeds=11 outbox=0; already new=0, unreadable=0, changed since read=0`, plus `3 stored feed page(s) dropped - the next feed answer rewrites them`, "PIN modifie" in 1.6 s. Kill and relaunch: `Device key restored from PinVault`, no PIN prompt, the DM history decrypted, 0 warnings. Changed back: the same counts |
| 5. 200 % text and noise | **`PASS`** | `font_scale 2.0`: root 32 px, `/posts`, `/communities`, `/chat`, `/settings/about`, `/dashboard` all `scrollWidth = innerWidth = 436`; the only element past the edge is a truncated author name inside its `overflow: hidden` card. Restored to `0.85`. The whole online pass (1465 console lines): 2 warnings, the refusal itself and one `[TAURI] Couldn't find callback id` after a relaunch. Logcat: no `FATAL`, no ANR |

**Findings:**

- **P3 - back online, the refreshed feed shows 10 cards where the stored page and every cold start
  show 20** (`reconnect-runs.ndjson`: 20 -> 10 at the refresh, still 10 at +37 s). More may load on
  scroll; whether the reconnect path asks a smaller first page was not read.
- **P3 - the dev estate cannot read media in the feed**: no post carries an image or video, and the
  two reels come back with `images: []`. The reel viewer (#1920) and media after reconnect (#1922)
  need a reel published on dev, or another bench.
- **P3 - `[LAYOUT] Profile check did not answer` is logged twice** within 14 ms on an offline start.
- **P3 - the overlay history stack heals itself on Back**: `Back landed on an entry no overlay above
  owns - closing the top one`, then `1 left open` after the camera closed and `0 left open` with the
  conversation. The user-visible order is right; the stack and the history disagree by one entry.
- Logcat, camera stack (Chromium's, unchanged): 117 `Ignoring status update of camera`, 12
  `BLUETOOTH_CONNECT permission is missing`, 3 `cr_VideoCapture` lines.


## The Mi 9T readings of v1.2.9-alpha.1 (2026-10-15)

Build `1.2.9 (100200901)` (`dumpsys package`), the `v1.2.9-alpha.1` release APK
(`app-universal-release.apk`, sha256 `651f740e...`), installed with `adb install -r` over `1.2.8`
(accepted, account kept), dev estate, account `fourth` ("Canari Test Delta"), bench conversations
only, vault path. Settings > A propos reads "Version de Canari 1.2.9-alpha.1". The app console was
streamed over CDP and logcat captured for the whole pass. Evidence:
`<harness-dir>/a1-bench/r1015-a129/` (frames `s*.png`, `cons-*.ndjson`,
`logcat-main.txt`, `co-banc1/`, `feed-runs.ndjson`, `heart-runs.ndjson`, `flicker.txt`).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1. In-app camera everywhere (#1859) | **`PASS`, two findings** | Chat "+" > "Ouvrir la camera" and the new-post composer's "Ouvrir la camera" both open the in-app layer (`[camera-overlay] open for chat` / `for post`); focus is only ever Canari or the system permission dialog, no capture intent in logcat; "Photo/video" still opens the system photo picker. Chat: `opening user (no microphone)`, no microphone prompt; a 2 s HOLD gives a photo, not a video; "Ajouter" stages `canari-photo-*.jpg` (122 KB) as "1 fichier en attente", send gives an image bubble with its check mark. Camera refused: "Canari n'a pas acces a la camera" with "Reessayer" / "Ouvrir les reglages", no native fallback. Post: the microphone is asked at open; refused, `live with no microphone (post): photos only`, not asked again; granted, a 3 s hold records `video/webm;codecs=h264,opus` (1.07 MB) and "Ajouter" attaches it; the review has no sound button. The post was not published |
| 2. Right-edge exclusion (#1883) | **`PASS`** | `right-edge gesture exclusion: span=(292, 2152) -> ExclusionBand(left=987, top=1657, right=1080, bottom=2152)`; `dumpsys window` shows the same rect. The band follows the list: (292, 1949) with the reply bar, (292, 1757) with the keyboard up. Swipes from x=1070-1078 inside the band: 5 of 5 keep the conversation open; on an own bubble, 3 of 4 arm "Repondre a Canari Test Delta" (the miss was a 200 ms swipe), including with the keyboard open. Above the band (y=900) the system back still closes the conversation |
| 3. Back closes the message sheet (#1817) | **`PASS`** | Long press opens the sheet (reactions + Repondre / Transferer / Copier / Modifier / Supprimer); `KEYCODE_BACK` (2 of 2) and a left-edge back swipe (1 of 1) close the sheet only, the salon stays with its 54 bubbles and `history.state` returns to the conversation's entry |
| 4. Avatars without a photo (#1840) | **`PASS`** | Launch + hub + a 62-bubble salon: **0** avatar image requests, **0** `404` (CDP `Network` and the `[API]` lines); 9 `GET /api/users/avatar-presence`, each answered 200, and `[AvatarPresence] N of N have no photo - not requested`. P3: 7 of the 9 asked about ONE face, so the per-turn batching merges less than the PR's 30-in-1 test suggests |
| 5. Feed local-first (#1896) | **`PASS` offline, two findings online** | Offline cold (Wi-Fi and data off, n=4): the first card is drawn **2454-2561 ms after `am start`** (page 1781-1855 ms) from the device, 20 cards, "Fil enregistre sur l'appareil : pas de reponse du serveur." with "Reessayer", never "Impossible de charger". Online cold (n=7): first card **2465-2973 ms** after `am start` (page 1777-2189), the stored copy drawn every time. Warm (Feed tab tap from Communautes, n=4): **230-289 ms** touchstart to first card, from the in-memory cache. Heart during the first load (2 of 2): tapped on the stored copy while "mise a jour..." showed, `201 POST .../reactions`, then `[PostCardLedger] post 6c736e01: kept reactions over a row read at ...`; the count stays 1 |
| 6. Communities first mount and tabs (#1897) | **`FAIL` against 200 ms, better than 1.2.8, no flicker** | `community-open.mjs --community BancOuverture-1 --runs 6 --start cold --net none --cpu 1`, medians (worst): nav 1139, **tap>rail = tap>salons 384 (406)** [1.2.8 base 415-456], tap>target salons 717, salon>pane 304, salon>msgs 1048, switch>salons 158, **reopen>msgs 919 (967)** [965-1020]. Flicker watch (`flicker.mjs`, every frame's bubble count from the touchstart, 6 reopens of the same salon from the hub): first bubbles **237-265 ms**, counts `0 -> 20 -> 60`, **0 blank frames after the first bubble**: the stored page is not followed by an empty frame, so the instrument's ~920 ms reopen is not a flicker |
| 7. PIN change then relaunch (#1898) | **`PASS`** (change path; recovery not exercised) | Bench PIN to a temporary PIN and back, both in Settings > Securite: `[DEVICEKEY_CHANGE] Re-sealed under the new device key: messages=733 seeds=11 outbox=0; already new=0, unreadable=0, changed since read=0`, then `MLS state re-sealed`, "PIN modifie" in 1.6 s. Kill and relaunch: vault path, no PIN or recovery prompt, salon 63 bubbles (the photo of reading 1 included), DM 54 bubbles, the same 8 `[GRAINE] ... no-seed-held` asks as before the change (no seed lost). The outbox was empty, so a queued row's re-seal was not read. The other devices of `fourth` (W3) must re-enter the PIN |
| 8. 200 % text (Android) | **`PASS`** | `font_scale 2.0`: root font 32 px; `/posts`, `/communities`, `/chat`, `/settings/about`, `/dashboard` all `scrollWidth = innerWidth = 436`; the only elements past the right edge are the feed's chip rows inside their own horizontal scroller. Restored to the phone's `0.85` |

**Findings:**

- **P2 - Back from a camera review closes the camera first, then asks.** In chat, Back on a taken
  photo logs `[camera-overlay] Back closes the camera (chat)` and `camera-session stop`; the
  "Abandonner cette capture ?" dialog then shows over the conversation, and "La garder" keeps
  nothing (`the discard question was answered after the camera closed`), 2 of 2. The overlay's own
  comment promises "Back ends a recording, then discards a review, then closes the camera". The X
  on the review asks with the review still behind it, as designed.
- **P2 - A refused camera is asked twice.** The first `getUserMedia` is answered "denied" by the
  system dialog, but the dialog itself backgrounds the WebView (`app hidden - releasing the
  camera`), and its close re-opens the camera (`app visible - reopening`), which raises the
  permission dialog a second time. The microphone path does not do this (`already refused ... not
  asked again`).
- **P2 - Online, the stored feed stays on screen ~3 s after the server answered.** 4 of 4 timed
  runs: `<- 200 GET /api/posts` lands 0.06-0.5 s before `stored first page drawn`, yet the
  "Fil enregistre sur l'appareil, mise a jour..." status (no rights, no vote) shows for 3.0-3.6 s
  and clears **3.1-3.5 s after that answer**. Nothing in the console names what the answer waits
  on.
- **P2 against the expectation (not claimed by #1896) - back online, the stored feed is not
  refreshed by itself.** After an offline start, `[CONNECTIVITY] server reachable again` and
  `[PROMOTE] ... session is online` at 20:44:06, and 40 s later the feed still says "pas de reponse
  du serveur"; "Reessayer" replaced it (`200 GET /api/posts`, status gone).
- **P3 - Back closes the new-post composer holding a camera video with no question**, and the
  video is not in the composer when it is reopened.
- **P3 - the take reaches the post composer as `canari-video-*.bin`** (`video/x-matroska`), and its
  composer thumbnail is a flat grey tile.
- **P3 - the refusal screen says "Autorisez la camera et le micro"** in the chat camera, which never
  asks for the microphone.

**Noise met on the way (every line is a finding):**

- **Offline cold start: 70 warnings in 6 s.** Each API call logs `[API] getToken failed ... -
  proceeding without auth (TypeError: Failed to fetch)` and goes out unauthenticated; `[A]
  refresh-transport ... TypeError` per attempt; `[PENDING] page did not arrive (TypeError: Failed
  to fetch) - retrying with limit=250`, then 125, 62, 31, 15, 7, 3, 1 (eight requests halving a
  page size against a transport failure); `[DISPLAYNAME] profile fetch failed - this user renders
  as "unknown" for the next 120s` 6 times; `[MLS] revocation check unreachable - treated as NOT
  revoked`. Several still carry a raw `TypeError: Failed to fetch` where #1843 made a transport
  failure ONE type.
- **Every launch asks this account's own devices for the history of 8 bench communities**
  (`[GRAINE] asked 43319a65... (every device) ... reason no-seed-held`), before and after the PIN
  change alike.
- Logcat, Canari pids: no `FATAL`, no ANR. Chromium's camera stack: `E/cr_VideoCapture:
  CameraDevice.StateCallback onOpened` at error level, 45 `W/CameraManagerGlobal: Ignoring status
  update of camera 0`, `W/MessageQueue ... sending message to a Handler on a dead thread` at a
  recording's end; `W/cr_media ... BLUETOOTH_CONNECT permission is missing` per camera open.
- The online cold start's console carried **0** warnings or errors at launch.

## The Mi 9T readings of v1.2.8-alpha.1 (2026-10-15)

Build `1.2.8` (`versionName` from `dumpsys package`), the `v1.2.8-alpha.1` release APK installed with
`adb install -r` over the `1.2.7-alpha.3` build (accepted, no signature or downgrade refusal, account
kept), dev estate, account `fourth` ("Canari Test Delta"), bench conversations only. The phone is on
the vault path ("Rester connecte"), so no PIN gate was drawn. Evidence:
`<harness-dir>/a1-bench/r1015-a128/` (`runs.ndjson`, summaries). Dev had no push then (it sends since 2026-10-21),
so reading 5 could not be taken.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1. Start, version, unlock | **`PASS`** | Settings > A propos reads "Version de Canari 1.2.8-alpha.1" and "Vous utilisez la derniere version"; the app opened straight onto the feed on the vault path (a PIN-path unlock was not exercised) |
| 2. Communities and a salon | **`PASS`** | `community-open.mjs --community Bench126 --runs 3 --start cold --net none --cpu 1`, medians ms: attach 552, nav 1099, **tap>rail 1134** (worst 1243), tap>salons 2244, tap>target salons 2512, **salon>pane 277**, salon>msgs 1833, switch>salons 143, switch salon>pane 202, reopen>msgs 773; long tasks 728, max gap 443 |
| 3. Notification level, private conversation | **`PASS`** | The phone holds no group, only the DM with gamma (a bench account). Its "Infos de la discussion" panel shows Notifications with Tous / Mentions / Aucune; "Mentions" highlights, then "Tous" restores it. Persistence across a restart not read |
| 4. Reply swipe near the right edge (#1880) | **`PASS`** | A swipe on an own bubble from x=985 of 1080 with a 70 px vertical drift arms "Repondre a Canari Test Delta" with the bubble's text in the composer. **From x=1040 the system back gesture wins** and the conversation closes: the gesture zone is the system's, not the app's |
| 5. Group notification shows the sender | **`NOT-OBSERVED`** | No group on the phone and no push on dev that day (it sends since 2026-10-21) |
| 6. In-app log export | **`PASS`** | "Enregistrer le journal" saves `canari-log-1.2.8-alpha.1-20261015-0130.txt` (1.8 MB, 20471 lines) to Telechargements. All **397** `[SEND] handleSendChat` lines carry `text="[N chars]"`; no quoted value outside that shape, no `eyJ` or `Bearer`. The one-word leak of the 1.2.7 reading (`text="ok"`) is not present |

**Met on the way:** a tap on the profile settings icon during the page transition hit the camera badge
and opened the photo picker; it was cancelled without choosing. Tap again once the page is drawn.

## The Mi 9T readings of v1.2.8-alpha.2 (2026-10-15)

Build `1.2.8` (`versionName`), the `v1.2.8-alpha.2` release APK (`app-universal-release.apk`, sha256
`2ac1560f...`) installed with `adb install -r` over the alpha.1 build (accepted, no signature or
downgrade refusal, account kept), dev estate, account `fourth` ("Canari Test Delta"), bench
conversations only, vault path (no PIN gate drawn). The only delta since alpha.1 is #1889: a salon
message over the socket honours the salon's notification level. Evidence:
`<harness-dir>/a1-bench/r1015-a128a2/` (`runs.ndjson`, summary, frames, `log.txt`).
Dev had no push then (it sends since 2026-10-21), so what #1889 changes (a notification suppressed or kept) could not be observed.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1. Start, version, unlock | **`PASS`** | Settings > A propos reads "Version de Canari 1.2.8-alpha.2" and "Vous utilisez la derniere version"; the app opened on the feed on the vault path (a PIN-path unlock was not exercised) |
| 2. Communities and a salon | **`PASS`** | `community-open.mjs --community Bench126 --runs 3 --start cold --net none --cpu 1`, medians ms (alpha.1 in brackets): attach 329 [552], nav 1092 [1099], **tap>rail 1072** [1134] (worst 1088), tap>salons 1899 [2244], tap>target salons 2276 [2512], **salon>pane 279** [277], salon>msgs 1834 [1833], switch>salons 174 [143], switch salon>pane 201 [202], reopen>msgs 676 [773]; api calls 65, long tasks 699, max gap 439. Same shape as alpha.1, within run-to-run noise |
| 3. Notification level of a bench salon | **`PASS` (the control), the effect `NOT-OBSERVED`** | Salon "general" of a bench community: Parametres du canal shows Notifications with Tous / Mentions / Aucune, Tous selected; "Mentions" highlights, then "Tous" restores it. No push on dev that day (it sends since 2026-10-21), so a message received over the socket under Mentions/Aucune was not produced |
| 4. In-app log export | **`PASS`** | `canari-log-1.2.8-alpha.2-20261015-0223.txt` (2.15 MB, 23773 lines): 0 `eyJ`, 0 `Bearer`; of 383 `handleSendChat` lines, the 192 carrying a text all read `text="[N chars]"`, the rest are "completed (message queued)"; no bench message text (`coucou`, `heldA*`, `iosA3*`, `Rendez`) found |

## The iPhone 12 readings of v1.2.8-alpha.1 (2026-10-15)

TestFlight build `1.2.8-alpha.1` (the phone had not taken alpha.2 yet: Settings > A propos itself
offers "Une version plus recente (1.2.8-alpha.2) est disponible"), account `canari-test-gamma`, dev
estate, driven over WDA (`tools/ios-device`). The app opened on the PIN gate (no vault); the bench
account's PIN was typed on the keypad with the user's authorisation of 2026-10-15, and the gate
opened onto the feed. Bench community "Bench126" only; nothing sent, no account switched.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1. Start, version | **`PASS`** | PIN gate, then the feed; Settings > A propos reads "Version de Canari 1.2.8-alpha.1" |
| 2. Communities and a salon | **`PASS`** | The Communautes tab lists Bench126 and its "general" salon; the salon opened with its history drawn within the 3 s the tap was followed by (no stopwatch run; a feel, not a measurement) |
| 3. Notification level of a bench salon | **`PASS`** | Parametres du canal shows Notifications with Tous / Mentions / Aucune, Tous selected; Mentions selected (Tous 0, Mentions 1), then Tous restored (1, 0, 0). Effect not observed (no push on dev) |
| 4. Reply swipe (#1880) and back gesture | **`PASS`** | A rightward drag on a peer bubble ("Canari Test Delta") stages "Repondre a Canari Test Delta" and the conversation stays open; a leftward drag from x=350 of 390 on an own bubble stages "Repondre a Canari Test Gamma"; both cancelled with "Annuler la reponse". A left-edge drag (x=2 to 260) from the salon returns to the community's salon list |
| 5. In-app log export | **`NOT-OBSERVED`** | "Enregistrer le journal" opens the system "Enregistrer sous" picker (canari-log-1.2.8-alpha.1...) over an empty "Sur mon iPhone"; dismissed without saving. The file cannot be read off the TestFlight container from the workstation, so the absence of message text was not checked on iOS (the Android export of the same build is `PASS`) |

## The iPhone 12 readings of v1.2.9-alpha.1 (2026-10-15)

TestFlight build `1.2.9` (100200901), About reads "Version de Canari 1.2.9-alpha.1"; account
`canari-test-gamma`, dev estate, driven over WDA (`tools/ios-device`), timings by
`tools/phone-bench`. Evidence (screens, AX trees, syslog, `commtabs.ndjson`) is outside the repo in
the rig's `ios-bench/r1015-a129a1/`. Bench community only; nothing sent.

**Delivery.** At 19:50 the phone still ran `1.2.8-alpha.1` with auto-update ON: it never took
alpha.2. By 20:09 auto-update had silently installed the `1.2.8` STABLE (100200899, a production
build), never launched. The alpha.1 IPA reached TestFlight at ~20:09 (release run 38780575538);
TestFlight offered "Mettre a jour" to 100200901 at 20:12 and one tap installed it. "Builds
precedents" still lists nothing newer than 1.2.3 ([backlog](backlog.md)). After the update the app
was SIGNED OUT and asked camera and microphone permission again.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1a. Dynamic Type at cold start (#1884) | **`PASS`** | PIN title 202x30 at default, 272x41 at the largest standard size (1.35x), 2x at the largest accessibility size; feed text and bubbles scale with it |
| 1b. Default size unchanged | **`PASS`** | PIN gate identical to `1.2.8-alpha.1` at default |
| 1c. Size changed while backgrounded | **`FAIL`** (P2) | 3 of 3: the "A propos" link kept its old size on return (64x22, 86x30, 128x42 stayed put); the new size applies only after a cold start |
| 1d. Layout at 2x | **findings** | P2: the PIN keypad is mostly below the fold - digits 7-0, "Saisie manuelle", "PIN oublie ?" and "Rester connecte" sit behind the sticky Deverrouiller button, and scrolling to them pushes the dots off screen (the links are already hidden at 1.35x). P3: the community rail's salon name does not scale while "Ajouter un canal" does. P3: feed titles break mid-word ("personnalisati/on") and the header wordmark is dropped. Settings rows and the glass title pill truncate with an ellipsis; the composer and tab bar (icons) are fine. Reel text overlay `NOT-READ` |
| 2. In-app camera (#1859) | **`PASS`** + P2 | Chat "+" > "Ouvrir la camera" and the post composer's "Ouvrir la camera" both open the in-app dialog ("Photo (toucher) ou video (maintenir)", "Changer de camera"). P2: in the chat, the conversation's glass chrome (back, title pill, menu, "+") paints ON TOP of the viewfinder; the post composer's camera is clean. The post camera asks for the microphone at open, the chat camera does not |
| 3. Feed local-first (#1896) | **`PASS`** + P2 | Offline in session, the feed draws under the offline banner (not separable from memory). A cold unlock right after Wi-Fi returned showed "Fil enregistre sur l'appareil : pas de reponse du serveur." with "Reessayer" - the device copy - and did NOT refresh by itself in 20 s (P2); "Reessayer" replaced it. A normal online cold unlock shows no status line. A "Voir plus" tap made right after unlock still held 4 s later. Cold start offline stops at the PIN gate ("Impossible de contacter le serveur", by design) |
| 4. Communities tab (#1897) | **`PASS`** (taps); timings `NOT-MEASURED` | Taps switch tabs. `bench.timed_action`: warm first 800-858 ms, settled 1237-1299 ms; cold first mount 804 / 1183 ms - no first-mount penalty. But the harness dispatch median is 1031 ms (522 ms on 2026-09-30), above the app's latency, so the absolutes are not a measurement |
| 5. PIN change, then relaunch (#1898) | **`FAIL`** (P1) | Settings > Securite & appareils > the key button (no AX label, P3) > "Changer mon PIN". The submit said "Le changement de PIN n'a pas abouti. Reessayez dans un instant." while the dev access log shows `POST /api/mls/security/pin-change` **201**; the retry got 403 ("Le PIN actuel est incorrect."). The server rotated, the local re-seal did not. On relaunch the old PIN is refused, the new one passes the server check and lands on "Vos messages enregistres sur cet appareil n'ont pas pu etre ouverts"; "Recuperer mes messages" (old -> new) fails twice with "La recuperation du PIN n'a pas abouti" after `pin-salt` and `pin-check` 201. The device's messages stay locked. No app-level error in the syslog or core-service log. P2 in both dialogs: with the keyboard up the sticky submit button covers the next field, so tapping it submits the form ("Veuillez remplir tous les champs") and the focused field is hidden while typing |
| 6. | skipped | by the brief |
| 7. Noise | **findings** | Native syslog only (the JS log cannot be read off a TestFlight build): "keyboard accessory bar NOT removed: no WKContent view" (7x per session), "remote notification hook: selector absent on AppDelegate", "push diagnostic: no-apns-token", "APNs token not here yet", UIKit "may only be set for UIKBDynamicRenderFactory" on keyboard show. P3: native lines in French ("FCM token synchronise", "secret plus recent adopte depuis pending_push_secret.txt", "FCM delegate installe") |

**State left behind.** `canari-test-gamma`'s dev PIN is now a scratch PIN held by the rig operator,
not the one in `test-accounts.json`, and the iPhone's local store is sealed under the old PIN and
cannot be opened. Either the account PIN goes back or the harness file follows.



## The iPhone 12 readings of v1.2.9-alpha.2 (2026-10-16)

TestFlight build `1.2.9` (100200902), About reads "Version de Canari 1.2.9-alpha.2"; account
`canari-test-gamma`, dev estate, driven over WDA (`tools/ios-device`). Evidence (screens, AX trees,
syslog, two in-app log exports) is outside the repo in the rig's `ios-bench/r1015-a129a2/`. Bench
community only; nothing sent. The phone has no device passcode.

**Delivery.** Release run 38809585188 finished at ~23:45. At 23:51 TestFlight offered
"Mettre a jour" to 100200902; auto-update had not taken it yet, and one tap installed it. This time
the app was NOT signed out.

**The in-app log CAN be read off a TestFlight build.** Settings > A propos > "Enregistrer le journal"
saves it to "Sur mon iPhone". The Files app's Quick Look shows it, and WDA's element text on its
`TextView` returns the whole file (172 KB). So the line in the alpha.1 reading saying "the JS log
cannot be read off a TestFlight build" was wrong: the log existed. The second export holds every
session since 2026-10-14, the alpha.1 ones included.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1a. PIN recovery from the alpha.1 left state (#1923) | **`PASS`** + P2 | The server PIN gives "Vos messages ... n'ont pas pu etre ouverts". "Recuperer mes messages" (old PIN -> server PIN) logs `[PIN_RECOVER] Complete - messages preserved` and lands on the feed; the salon's messages read. P2: a banner "Certaines conversations n'ont pas pu etre restaurees" appears, with `[INIT] Partial restore: 0/1 conversation(s) hold their MLS group (missing 3122333c)`. The external join for that same group then fails with `group 3122333c already present locally`, which contradicts "missing". The next cold start applied the queued commit and logged past-epoch frames from the peer as `LOST` |
| 1b. PIN change, relaunch, change back | **`PASS`** | Scratch -> new PIN: the dialog closes with no error. The syslog shows LocalAuthentication `-5 "Passcode not set"` and then only `SecItemAdd` with no failure. The relaunch unlocks on the new PIN and the salon reads. New -> the `test-accounts.json` PIN: same result. The alpha.1 P2 is fixed: the focused confirm field sits above the submit button with the keyboard up. The alpha.1 P3 is fixed: the key button is now labelled "Changer" |
| 2a. Text size changed while backgrounded (#1926) | **`PASS`** 4 of 4 | The new size applies on return, with no cold start. "A propos" goes 64x22 -> 86x30 (largest standard) -> 128x42 (largest accessibility), and back to 53 pt filter buttons at default. The PIN gate title is 272x41 on return at the largest standard size. The syslog logs `Dynamic Type body published to the page: 17.0 / 23.0 / 53.0 pt` at each return |
| 2b. Layout at the largest sizes | **`PASS`** + P2 | The rail salon name now scales ("general" 281x64). Headings hyphenate ("person-/nalisation"), at default too. The CanaReels filter row holds at 390 wide; at the largest size "Tous les posts" wraps onto two lines. Still P2 (from alpha.1): at the largest standard size "Saisie manuelle" and "PIN oublie ?" sit behind the sticky Deverrouiller button, and at the largest accessibility size the keypad's rows 7-0 do too. Still P3: the header wordmark is dropped at the largest size |
| 3a. Chat camera under the glass chrome (#1926) | **`PASS`** | "+" > "Ouvrir la camera" shows only the camera's own close and flip buttons over the viewfinder. The native back, title pill and menu are hidden |
| 3b. Back with the camera and the "+" menu (#1925) | **`FAIL`** (P2) | Over the photo review, the left-edge swipe does nothing (2 of 2), although [reels-in-chat](frontend/modules/reels-in-chat.md) says it discards a review and closes the camera. The review's X asks "Abandonner cette capture ?"; "La garder" returns to the review and "Ajouter" stages the photo. After that, ONE Back leaves the conversation, so no ghost entry is left. With the "+" menu open, ONE Back closes the menu AND leaves the conversation (2 of 2), where it should close only the menu. The staged photos survive leaving the conversation as a draft |
| 4a. Feed offline then online (#1922) | **`PASS`** | Offline in a session, the feed draws under the "Hors connexion." banner. Back online, `GET /api/posts` leaves 0.3 s after `browser reports online` and the banner goes. Sampled for 80 s: no offline/online flap, and no presence or `TransportFailure` line after the reconnect |
| 4b. CanaReels filter (#1920) | **`PASS`** | Taps switch to "Pas encore de CanaReels" with "Ouvrir la camera", then back |
| 5a. Native noise at cold start (#1926) | **`PASS`** + P3 | 5 launches: "keyboard accessory bar removed" once each, 0 "NOT removed"; the APNs line once; app lines in English. P3: Firebase's own `<ERROR> Error while reading embedded mobileprovision` once per cold start (no profile in a TestFlight build). "remote notification hook NOT installed" stays as a known item ([backlog](backlog.md)) |
| 5b. Offline cold start (#1921) | **`PASS`** + P3 | Airplane mode: 22 in-app lines up to the PIN gate, 3 `W`: `refresh✗transport` once, and `[LAYOUT] Profile check did not answer` TWICE, an identical pair (P3). The unlock says "Impossible de contacter le serveur" (by design) and `refresh not sent` is held. No storm. P3: the gate keeps the digits of the failed offline attempt and appends the next ones (12 dots), which costs one "PIN incorrect" |
| 5c. In-app log | **findings** (P2, P3) | P2: `stored: failed (Error: log write failed)` and `E [APPLOG] the in-app log is no longer written to disk` at 00:07:07, the return from Settings at the largest size. The 00:00 and 00:06 sessions are missing from a later export, which reads `stored: ok`. P3: offline in a session, the WS reconnect loop logs `E [WS] Gateway connection failed` on every attempt (6 in 61 s) while the browser reports offline |

**State left behind.** `canari-test-gamma`'s dev PIN matches `test-accounts.json` again. The
iPhone's local store opens under it. Text size is at the default, airplane mode is off and the
composer draft is empty. Two exported logs remain in "Sur mon iPhone".

## The iPhone 12 readings of v1.2.9-alpha.3 (2026-10-16)

TestFlight build `1.2.9` (100200903), About reads "Version de Canari 1.2.9-alpha.3"; account
`canari-test-gamma`, dev estate, driven over WDA (`tools/ios-device`). Evidence (screens, AX trees,
the app's own syslog lines, in-app log exports) is outside the repo in the rig's
`ios-bench/r1016-a129a3/`, with `marks.txt` timing every step. Bench community and the bench DM
only; nothing sent, nothing paid.

**Delivery.** Release run 38825712616 finished at ~02:05. TestFlight offered "Mettre a jour" to
100200903 at 02:17; one tap installed it, and the app was NOT signed out.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1a. Edge swipe with the "+" menu open (#1936) | **`FAIL`** (P2) | 3 of 3 (DM twice, salon once): ONE left-edge swipe closes the menu AND leaves the conversation, as on alpha.2. A plain tap at the left edge with the menu open closes only the menu. The cause is not read: the `[historyOverlay]` lines are debug, and the in-app log does not record them. First thing to check: whether the menu is already closed (and off the stack) by the gesture's start, so that the swipe's end finds the conversation on top |
| 1b. Edge swipe with nothing open | **`PASS`** | It leaves the conversation (DM and salon), and the salon row "general" is NOT left highlighted |
| 1c. Edge swipe over the camera's photo review (#1936) | **`PASS`** | The swipe asks "Abandonner cette capture ?". "La garder" keeps the review, and the next swipe asks again. "Abandonner" leaves the live camera open; the next swipe closes the camera and stays in the conversation |
| 1d. Paint stroke from the left edge in the editor | **`PASS`** | A stroke dragged from x=2 draws a line from the edge; the editor stays and nothing asks to leave. A sticker dragged from the edge `NOT-READ` |
| 1e. Edge swipe while filming | `NOT-READ` | WDA did not hold the shutter as a video take: a 3.5 s press and a two-finger press-and-swipe both produced a PHOTO review |
| 1f. Legal document page back | `NOT-READ` | Signed in, no screen links to `/legal/*` (only the login page does); not worth a sign-out |
| 2a. PIN change, relaunch, change back (#1935) | **`PASS`** | Account -> scratch: "PIN modifie" in under 1 s. Relaunch, scratch PIN; scratch -> the `test-accounts.json` PIN; relaunch, unlock: the feed, the salon and the DM read, and no "Certaines conversations n'ont pas pu etre restaurees" banner. The log of the second unlock after it (the first one's lines went with 3e) has no `Partial restore` and no `already present locally`, and reads `[MLS][Tauri] group caches rebuilt from the native manager - 2 group(s)`. The interrupted state was NOT reproduced: a kill 300 ms and 650 ms after the submit left the server PIN unchanged both times |
| 2b. Refused PIN empties the field (#1935) | **`PASS`** | Online: a wrong PIN gives "PIN incorrect ..." and the dots go back to the empty placeholder. Offline: "Impossible de contacter le serveur", and the field is empty too |
| 2c. Largest accessibility size on the PIN gate (#1935) | **`PASS`** + P3 | Rows 7-0, "Saisie manuelle" and "PIN oublie ?" scroll into view on a drag up, and the keypad unlocks from there. P3: the "Rester connecte sur cet appareil" row stays half under the sticky Deverrouiller button at the end of the scroll |
| 3a. Text size changed while backgrounded | **`PASS`** | "A propos" 64x22 -> 86x30 (largest standard) -> 126x42 (largest accessibility), no cold start; back to 53 pt filter buttons at the default |
| 3b. Feed offline then online | **`PASS`** | The feed tab opened offline shows "Impossible de charger les posts" under "Hors connexion."; back online the posts draw by themselves within 8 s and the banner goes |
| 3c. Native noise | **`PASS`** | 8 launches: "keyboard accessory bar removed" 8, "NOT removed" 0; Firebase's mobileprovision `<ERROR>` once per launch and "remote notification hook NOT installed", both known from alpha.2 |
| 3d. Offline cold start | **`PASS`** | Airplane mode, cold start (twice): the gate draws and stays; the offline unlock says "Impossible de contacter le serveur" (by design). Back online, the unlock goes through |
| 3e. In-app log | **findings** (P2) | The alpha.2 P2 again, with the same trigger: `E [APPLOG] the in-app log is no longer written to disk (failed): Error: log write failed` at 03:21:39, leaving for Settings at the largest accessibility size. The export after it reads `stored: failed` and holds ONLY the session begun at 03:20 (19 KB, against 191 KB an hour earlier). The next export, after a cold start, is back to `stored: ok` and 216 KB |
| 4. Paid form on dev (#1916, #1930) | **`PASS`** (observation) | `fr.emse.canari://form/<id>` opens "Cotisation BDE 2026" with no crash (this account's answers hit "Combinaison indisponible"). `fr.emse.canari://payment/success?submission_id=<unknown>` shows "Paiement introuvable" with "Retour aux formulaires", right for an id that does not exist; the waiting state needs a real pending submission and was not read. P3: that page's title is still "Paiement reussi - Canari" over "Paiement introuvable" |

**The rig.** `phone-ios.mjs`'s `setAirplaneMode` failed on iOS 27 in French: Control Center's
toggles answer "Oui" / "Non", and a status-bar image labelled "Wi-Fi" sits above the Wi-Fi toggle.
Both are fixed in this PR (`switchState` reads "Oui" / "Non"; `setSwitch` takes the labelled element
that answers as a switch). Airplane on and off then read back right four times.

**State left behind.** `canari-test-gamma`'s dev PIN matches `test-accounts.json`, and the
iPhone's local store opens under it. Text size is at the default, airplane mode is off and both
composer drafts are empty. Five exported logs remain in "Sur mon iPhone".

## The iPhone 12 readings of v1.2.9-alpha.4 (2026-10-16)

TestFlight build `1.2.9 (100200904)`, Settings > A propos reads "Version de Canari 1.2.9-alpha.4",
account `canari-test-gamma`, dev estate, driven over WDA (`tools/ios-device`). Evidence (screenshots,
the three in-app log exports read in Files Quick Look, a syslog capture) is under
`canari-harness/ios-bench/r1017-a129a4/` on the bench workstation. Nothing sent, nothing paid.

**Delivery.** Release run 38888170609 finished green at about 12:53; at 13:02 TestFlight offered the
build with "Mettre a jour" (auto-update had not taken it yet), installed by 13:04. The app came back
on the PIN gate, not signed out.

**Instrument note.** `ios.mjs swipe` is an XCUI press-and-drag: it draws no paint stroke and its
second swipe on the photo review did nothing 3 of 3. A W3C `gesture` touch sequence (x=2 to 260)
does both, so 1c and 1d are read with it; 1a was read with both and they agree.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1a. "+" menu open, ONE edge swipe (DM x3, salon x3) | **`FAIL` (P2)** | 12 of 12 (6 XCUI, 6 W3C): the swipe closes the menu AND leaves the conversation. The in-app log has one `I [historyOverlay] gesture Back closes overlay N, 0 left open` per swipe (13:07:20.438, 13:07:51.685, 13:08:07.118, ...) and 0 `gesture Back spent`: the menu was on top at the commit and was closed by the overlay owner, and a SECOND Back path then left the conversation, one the in-app log does not name (candidates, not proven: the WKWebView back-forward swipe, or the conversation's own swipe owner also committing) |
| 1b. Edge swipe with nothing open | **`PASS`** | Leaves the conversation, in the DM and in the salon |
| 1c. Photo review "Abandonner ?" | **`PASS`** | The swipe asks "Abandonner cette capture ?"; "La garder" keeps the review and a second swipe asks again; the review's X asks, "Abandonner" returns to the live camera, the next swipe closes the camera and stays in the conversation |
| 1d. Paint stroke from the left edge | **`PASS`** | A stroke from x=2 draws and the editor stays; its back arrow asks "Abandonner vos modifications et revenir a la capture ?" |
| 2. In-app log across Settings at the largest text size | **`PASS`** | Export at 13:32 after the trip: header `# stored: ok`, 2974 lines, 241 KB, sessions back to 2026-10-14 kept. The 14:21 export (262 KB) carries `13:32:15.602 I [APPLOG] a write was cut short as the app left the screen (Error: log write failed) - 23 lines kept, for the return`, then a clean resume |
| 3. PIN gate at the largest text size | **`PASS`** | At the end of the scroll "Rester connecte sur cet appareil" is fully visible above Deverrouiller, with "Saisie manuelle" and "PIN oublie ?"; rows 7-0 reachable and the unlock from the scrolled keypad works. P3: before scrolling, Deverrouiller (y 665-742 pt) overlaps rows 7-9 (654-732) |
| 4. `payment/success?submission_id=<unknown>` | **`PASS`** | Deep link with a nil UUID: WebView title "Paiement introuvable - Canari", heading "Paiement introuvable", link "Retour aux formulaires". P3: the hidden route announcer still reads "Verification du paiement... - Canari" |
| 5a. Feed header | **`PASS`** | One row: Associations / Suivis / Tout and the "Ouvrir les CanaReels" icon at the right, 44x44 pt; at the largest size the tabs scroll and the icon stays |
| 5b. Reel viewer | **`PASS`** | The clap opens the full-screen viewer at the newest reel; avatar and name bottom-left over a scrim; the backdrop is PAINTED on the first reel (mean RGB top 85,83,75, bottom 55,57,50, not black); it loops, a 16-frame burst shows no still longer than 0.6 s; the left-edge swipe returns to the feed |
| 5c. Swipe to the next reel | **`FAIL` (P2)** | The swipe moves, but reels 2 and 3 (another author's, 9 and 8 Oct.) show only the yellow play button on a dark gradient: no "Lecteur video" in the AX tree, a tap on play does nothing; reel 1 plays again when swiped back. Cause NOT read: a Quick Look search of the export found no line at the minute of the swipe. P3: the author link's AX rect is 16,-196 242x869 |
| 5d. "Voir plus", caption scroll, tap folds | **`NOT-OBSERVABLE`** | No reel on dev has a caption past 2 lines, and posting one is outside this reading |
| 6a. PIN change + relaunch | **`PASS`** | "PIN modifie..."; after terminate + launch the old PIN is refused and the new one opens the feed with no restore banner, the DM reads; changed back. P2 still present: with the keyboard up the confirm field sits behind the sticky "Changer mon PIN" button and is reachable only after blurring |
| 6b. Refused PIN empties the field | **`PASS`** | "PIN incorrect : ce PIN ne correspond pas..." and the field returns to its placeholder |
| 6c. Text size on return | **`PASS`** | Back from Settings at the largest size, the "A propos" link measures 126x42 pt, no cold start |
| 6d. Offline cold start | **`PASS`** | Airplane mode, terminate + launch: a calm PIN gate; an unlock reads "Impossible de contacter le serveur. Verifiez votre connexion puis reessayez.", the field empties, stable after 20 s; airplane off, the unlock reaches the feed |

**State left behind.** Canari unlocked in front on dev (Settings > A propos), default text size,
airplane mode off, the bench account's PIN as in the harness file, composer drafts empty. Three log
exports remain in Files > Sur mon iPhone.

## The bench readings of v1.2.7-alpha.2 (2026-10-14)

**Mi 9T**: build `1.2.7 (100200702)`, the release's `app-universal-release.apk` (sha256
`99379a80...`), installed with `adb install -r` over alpha.1: same signature, the enrolment of
`fourth` ("Canari Test Delta") survived, PIN gate first. Numbers from CDP on the inspectable WebView,
logcat and the in-app log export. **iPhone 12**: TestFlight `1.2.7 (100200702)`, account
`canari-test-gamma`, driven over WDA; the native lines read from the device syslog
(`pymobiledevice3 syslog live -pn Canari`). Dev still sent no push then (it sends since 2026-10-21). Evidence:
`<harness-dir>/a1-bench/r1014-a127a2/` (frames, `cons-*.ndjson`, `logcat-*.txt`,
`inapp-log.txt`) and `.../ios-bench/r1014-a127a2/` (frames, `syslog-canari.txt`).

**How the iPhone got the build.** TestFlight's app page offered `1.2.7 (100200702)` with "Mettre a
jour"; the phone was on `1.2.3 (100200305)` with "Mises a jour automatiques" OFF (turned off by the
2026-10-11 install from "Builds precedents"). One tap updated it, the enrolment survived (PIN gate),
and automatic updates are now ON. **Watch it**: with them on, a later STABLE build (which talks to
production) replaces the bench pre-release by itself, as on 2026-10-11.

| Reading | Phone | Verdict | What was seen |
| --- | --- | --- | --- |
| #1843 offline banner text | Mi 9T, iPhone | **`PASS`** | "Hors connexion. Vous pouvez lire vos conversations. Les messages de vos conversations privees partiront des le retour du reseau ; dans un salon, attendez la connexion pour ecrire." on both (`14-off-cold.png`, iPhone `26-offbanner.png`) |
| #1843 offline cold start: the community list | Mi 9T | **`FAIL` against the expectation, not a regression** | On the vault path (a PIN-only cold start cannot unlock offline, by design, check N), the rail is EMPTY offline: "Selectionner ou creer une communaute" (`15-off-comm.png`). Nothing in alpha.2 claims a cached rail; recorded so nobody reads the banner as a promise of one |
| #1843 a salon send whose community is not loaded | Mi 9T | **`PASS`** | Deep link to the salon offline, send: "En attente..." and `[SEND] channel send 8a11887e... HELD: salon a4b30b40 is not loaded on this device yet`, no error (`20-off-sent-15s.png`) |
| #1843 network back | Mi 9T | **`PASS`** | `[WORKSPACE-LOAD] reconnect - listing the communities again (the last one gave up)`, a first attempt that raced the radio (`attempt 1/4 failed: TransportFailureError`, retryable), `[CONNECTIVITY] server reachable again`, `reconnect during a reconnect's own listing - nothing owed`, `released: its salon is loaded`, `communities/channels loaded (attempt 2)`: the rail and the held send settle **3.3 s** after the online event; the message left ONCE (`settled as d9513a22`; gamma's iPhone shows it once). **No** `non-retryable`, **no** `[WORKSPACE-LOAD]` line in the 75 s after |
| #1843 failure lines in the exported log | Mi 9T | **`PASS`** | `TransportFailureError: request got no answer: error sending request for url (https://dev.canari-emse.fr/api/presence?[query]` - the query string is redacted |
| #1842 orphan WebView on a navigation-mode switch | Mi 9T | **`PASS`, one P3** | Six switches (`cmd overlay enable-exclusive` threebutton/gestural): CDP lists **ONE** page, attached, after each. A salon text refused offline before the first switch ("Non confirme") came back: `[SEND] unanswered salon message 05b01dbd... of a past session restored to the composer` (`31-switch1.png`). **P3**: the composer is not kept across a relaunch, so that restored text (and any typed draft, `sheet-38-39.png`) is LOST at the next relaunch |
| #1842 kill/relaunch, background x3, notification intent warm and killed | Mi 9T | **`PASS`** | One page each time, the salon opens from the intent. Logcat: no `FATAL`, no ANR, no destroyed-WebView warning. Four `[TAURI] Couldn't find callback id 1269519213` warnings (the SAME id) after the relaunches: a Rust callback of the first page still fires into the new one (P3 noise) |
| #1839 redaction of the exported log | Mi 9T | **`FAIL`, P2** | The alpha.2 lines are clean: `contact="[17 chars]" text="[9 chars]"`, 0 one-word text, 0 name. **But the export still carries the alpha.1 lines** of the ring, written before the upgrade with the old redaction: 10 lines with `text="coucou"`, `text="ok"`, `text="refuse1-a127"`. Redaction runs at WRITE (`appLog.ts`), never at export, so an upgraded device keeps exporting what the older build let through until the ring rolls over |
| #1835 blind salon banner offers no "Lu par" | Mi 9T | **NOT READ** | Dev sent no push then (it sends since 2026-10-21), so no salon banner could be produced |
| #1841 a join is acknowledged after its checkpoint | Mi 9T | **`PASS`** | Fresh state (`pm clear`), sign-in, PIN: each of the 3 `externalJoin succeeded` lines comes right after an `Encrypted state checkpoint persisted` |
| #1844 the empty store opens with its digest; checkpoints per rejoined group | Mi 9T + iPhone | **`PASS`** | No member was online at the rejoin (`no member online for 3122333c - will ask when one returns`). Unlocking gamma's iPhone woke it: `[HISTORY_RECONCILE] a peer came back online`, then `[HISTORY_DIGEST] Sent for 3122333c - ids mode, 0 id(s)` as the FIRST leg (no state key), and 466 messages back in three bundles. **Checkpoints (native `manager lock held` lines): 9 for the 3 joins (3.0 per group), then 3 for the one exchange (1 + 2 drains)**; 15 in the 11 min after the sign-in, against 247 in 432 s on alpha.1. Lock held 0 ms 13 times of 15 |
| Salon tap, community rail, long-press menu | Mi 9T | **`PASS` in part** | A salon tap opens it; the rail fills. "Marquer tout comme lu" and the typing bubble were not read (no peer driving the salon) |
| Sign out, then sign in again, in the same process | Mi 9T | **`FAIL`, P1 candidate (2 of 2)** | Below |
| Nothing fatal | Mi 9T | **`PASS`** | Four logcat captures: no `FATAL`, no ANR, no crash |
| #1836 cold-start link | iPhone | **`PASS`** | App terminated, `fr.emse.canari://chat/channel_a4b30b40...`: syslog `[CanariDeepLink] scene connected with 1 launch url(s) and 0 web activit(ies)`, PIN, then the salon "general" (`t11.png`). Same for `fr.emse.canari://open?url=https://canari.emse.fr/notifications` cold (`t13.png`) and warm (`t12.png`) |
| "Ouvrir dans l'application" from Safari, app killed | iPhone | **`PASS`** | `canari.emse.fr/login` shows the link, Safari asks "Ouvrir dans << Canari >> ?", the line above is logged, and after the PIN the app is on `/chat` (`t16.png`) |
| Sanity: open, send, no crash | iPhone | **`PASS`** | `iosA2send` in the DM: check mark, decrypted on the Mi 9T |
| Redaction on iOS | iPhone | **NOT READ** | The exported file cannot be pulled off the TestFlight app's container; the redaction is the same JS module as Android |

**The P1 candidate: a sign-out then a sign-in in the same process never unlocks.** On the vault path
("Rester connecte" ticked earlier), Tableau de bord > Deconnexion, then "Connexion externe
(service-account)": the OIDC callback completes (`handleOidcCallback resolved`, `goto -> /posts`)
but NO PIN gate and NO vault restore follow; Communautes and Discussions sit on "Connexion en
cours..." for 4 min (`52-longpress.png`, `56-signin2-60s.png`), no avatar in the header. Twice, same
sequence (`cons-signin.ndjson`, `cons-signin2.ndjson`). In both, the resume of the app coming back
from the browser races the callback: `[A] refresh-latched (cookie already proven dead)` then
`[AUTH] Session expired - redirecting to /login.` and `[A] session->F`, 1-2 s BEFORE the callback's
`got access_token`. A kill and relaunch then opens with NO PIN: `[PIN] Device key restored from
PinVault - auto-login`, so **the "Rester connecte" vault survives the sign-out** (P2 on its own: a
signed-out device reopens without its PIN). A fresh state (`pm clear`) signs in correctly to the PIN
gate. Whether the PIN path (no vault) shows the same hang was not read.

**Also met:** on the Mi 9T, while offline, `Failed to fetch presence` is logged at ERROR level every
10 s and `[API] getToken failed ... proceeding without auth` at WARN for every request (24 times
for the workspace listing alone), and `[PENDING] page did not arrive ... retrying with limit=N`
halves the page from 250 to 1 on a transport failure: ~300 warning lines for 4 offline minutes (P3,
noise). On the iPhone, the feed read "Impossible de charger les posts" after an unlock just after the
network came back and did not retry by itself until "Reessayer" (P3). The tab bar keeps the last
tab highlighted on `/notifications` (P3, cosmetic). The Mi 9T is LEFT on a fresh device of `fourth`
(PIN path, "Rester connecte" unticked).

## The bench readings of v1.2.7-alpha.3 (2026-10-14)

**Mi 9T**: build `1.2.7 (100200703)`, the release's `app-universal-release.apk` (sha256
`96903cde...`), installed with `adb install -r` over alpha.2: same signature, the enrolment of
`fourth` survived, PIN gate first. **iPhone 12**: TestFlight offered `1.2.7 (100200703)` with
"Mettre a jour" although automatic updates were ON (the build was ~30 min old); one tap updated it
and the enrolment of `canari-test-gamma` survived (PIN gate). Evidence:
`<harness-dir>/a1-bench/r1014-a127a3/` (`export1-3.txt`, `export-*.json`,
`ring-*.txt`, `cons-offline.ndjson`, `logcat-main.txt`, frames) and `.../ios-bench/r1014-a127a3/`
(frames, `syslog-canari.txt`).

**How the old lines were produced.** The alpha.2 reading ended on a `pm clear`, so the ring held no
line from alpha.1 any more (411 lines from 12:18, every value already `[N chars]`). The 10 leaking
lines of the alpha.2 export (`inapp-log.txt`: `text="coucou"`, `"ok"`, `"refuse1-a127"`, ...) plus one
`contact="alice" text="coucou"` line were written VERBATIM into `CanariDBLog` as one chunk, over CDP,
while alpha.2 still ran (`inject.mjs`, `old-lines.txt`) - the bytes an older build stores, placed by
hand. alpha.3 was installed over that.

| Reading | Phone | Verdict | What was seen |
| --- | --- | --- | --- |
| #1861 the old lines are redacted at export | Mi 9T | **`PASS`** | The 11 lines come out `contact="[17 chars]" text="[6 chars]"` (`[5 chars]` for `alice`); 0 hit for any known string, 0 `text=`/`contact=` value that is not `[N chars]`, in all three exports. Header `555 lines - 24 values redacted` (22 at read + 2 at write) |
| #1861 the `[APPLOG] ... redacted at read` line appears once | Mi 9T | **`FAIL` against the expectation, P3** | `[APPLOG] 22 values redacted at read, in 11 lines an older build stored` - the count is exact - but it is logged AGAIN, identical, at the second export and the third, and each header counts the 22 again (`25`, then `38`). By design of #1861 (stored records are not rewritten; `ring-end.txt` still holds `coucou` 3 times), so every export of an upgraded device repeats the line until the ring rolls over |
| #1861 the export does not freeze the UI | Mi 9T | **`PASS`, on a small ring** | Tap to the save dialog 482 / 444 / 383 ms; longest frame gap 34 / 28 / 30 ms; no long task; no ANR. The ring was 555-664 lines, not a full ~5000: the yield-by-count path was barely exercised |
| #1861 fresh lines with a double quote | Mi 9T | **`PASS`** | `quote "zorglub" a3` and `trail\ back" end` sent in the DM: `text="[20 chars]"` and `text="[18 chars]"` (the JSON-quoted lengths), nothing of either text in the export or the raw ring |
| App opens on the PIN path | Mi 9T, iPhone | **`PASS`** | PIN gate, then `/posts` (`01-unlocked.png`, iPhone `05-unlocked.png`) |
| DM both ways | Mi 9T + iPhone | **`PASS`** | `a3-plain` and the two quoted texts arrive on the iPhone verbatim; `iosA3send` arrives on the Mi 9T |
| Salon both ways | Mi 9T + iPhone | **`PASS`** | `iosA3salon` arrives on the Mi 9T; `a3salon-mi9t` arrives on the iPhone ("Message lu par Canari T...") |
| Offline cold start: banner, held salon send, network back | Mi 9T | **`PASS`** | PIN path offline: "Impossible de contacter le serveur" (no unlock, by design); vault path ("Rester connecte" ticked online first): the banner on cold start; salon deep link, send: `HELD: salon a4b30b40 is not loaded on this device yet`, "En attente..."; network back: `reconnect - listing the communities again`, `server reachable again`, `released: its salon is loaded`, `settled as 55eabc2d` **4.6 s** after the online event; the iPhone shows `heldA3one` ONCE. **No** `[WORKSPACE-LOAD]` line in the 60 s after |
| Orphan WebView after two navigation-mode switches | Mi 9T | **`PASS`** | threebutton then gestural: same pid, CDP lists ONE page, attached, after each |
| Nothing fatal | Mi 9T, iPhone | **`PASS`** | Logcat: no ANR; the two `FATAL EXCEPTION` lines are `uiautomator` (uid 2000, `UiAutomationService already registered`), not the app. iPhone syslog: no crash line, no crash report |
| #1836 cold-start link | iPhone | **`PASS`** | Terminated, `fr.emse.canari://chat/channel_a4b30b40-...`: `[CanariDeepLink] scene connected with 1 launch url(s)`, PIN, the salon "general" (`14-cold-salon.png`). The DM link lands in the DM (`12-cold-dm.png`). A link to a salon gamma is not in (Bench127) lands on the community list |
| Checkpoints per rejoined group | Mi 9T | **NOT READ** | Needs a `pm clear` and a sign-in; not taken |
| Redaction on iOS | iPhone | **NOT READ** | The exported file cannot be pulled off the TestFlight app's container |

**Noise (P3, unchanged from alpha.2):** ~125 warning/error console lines for two offline cold starts
in ~2 min: `[API] getToken failed ... proceeding without auth`, the `[A] refresh` transport failure,
`Failed to fetch presence` and `[WS] Gateway connection failed` at ERROR, `[PENDING] page did not
arrive`. Logcat adds 24 `AppOps: attributionTag  not declared in manifest of fr.emse.canari`. The
Mi 9T is LEFT on the vault path ("Rester connecte" ticked) - mind the sign-out P1 candidate above.

## The iPhone 12 readings of v1.2.9-alpha.5 (2026-10-17)

TestFlight build `1.2.9 (100200905)`, account `canari-test-gamma`, dev estate, driven over WDA
(`tools/ios-device`), native lines from the device syslog (`pymobiledevice3 syslog live -pn
Canari`). The PIN gate was unlocked with the bench PIN. Evidence:
`<harness-dir>/ios-bench/r1017-a129a5/` (frames, `syslog-canari.txt`). Frames
showing a face, a personal photo library or the iOS password-autofill sheet were deleted.

**How the build arrived.** Automatic updates did their job: TestFlight listed `1.2.9 (100200905)`
with "Ouvrir", so the binary was installed. **But the process still running was the alpha.4 one.**
Settings > A propos read "Version de Canari 1.2.9-alpha.4" and "Une version plus recente
(1.2.9-alpha.5) est disponible". After a `terminate` and a relaunch it read "1.2.9-alpha.5" and
"Vous utilisez la derniere version". The enrolment survived (PIN gate). So, on a bench where WDA
keeps a session open, a background update does not take effect until the next cold start. Read
the version before trusting any row.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1a. "+" menu open, one edge swipe (#1953) | **`PASS`, 7 of 7** | DM 4 of 4, salon "general" 3 of 3. After the swipe the menu is closed, the conversation is still open ("Retour au menu" and the composer are present) and the menu entries are gone. The control is also `PASS`: with nothing open, one swipe leaves the DM for the list, and leaves the salon for the community's salon list. Each menu open logs one native `Foundation` line (the hold, `<private>` in syslog) and each dismissal logs a second one |
| 1b. The keyboard stays up when the "+" menu opens | **`FAIL`, 8 of 8** | With the composer focused and the keyboard up (`[CanariIOS] keyboard overlap=301 -> webview height 543`), opening the "+" menu drops the keyboard every time: `keyboard overlap=0 -> webview height 844` (`12-plus.png` against `11-kbd.png`). **The cause is the menu presentation, NOT the #1953 hold.** In each of the 8 rounds, UIKit logs `Override focusSystemState: (ENABLED)` for `_UIVariableGestureContextMenuInteraction` right after the touch-up. The WebView's input session ends 0.6 to 2.7 ms later (`End asserting activeInput modality`, `responder:(nil)`, `End input session`). The hold's `NSLog` comes 58 to 91 ms AFTER that, and the hold can only act from `willDisplayMenuFor`, just before that line. The `overlap=0` line sits 1 to 4 ms before the hold only because the keyboard-frame notification is posted at the end of the same presentation pass. The two rounds without a keyboard show the override and no input-session end. **Accepted as platform behaviour**, decision and reopen conditions in [mobile](frontend/mobile.md#the-conversations-native-glass-chrome) and the backlog P3 "Accepted: the native + menu drops the keyboard" |
| 1c. Photos and Camera from the "+" | **`PASS`** | "Phototheque" opens the system picker (Photos / Collections, "Acces prive aux photos"), and "Annuler" returns to the conversation. "Ouvrir la camera" opens the in-app camera ("Fermer la camera", "Changer de camera", the "Photo (toucher) ou video (maintenir)" shutter), and "Fermer la camera" returns to the conversation. The keyboard did not come back after either one, because it was already gone (1b) |
| 2. PIN change, confirm field with the keyboard up (#1952) | **`PASS`, with a limit** | Security > Changer > "Changer mon PIN". With "PIN actuel" focused, the confirm field (y 459-514 pt) is under the sticky "Changer mon PIN" button (y 435-483). Focusing "Nouveau PIN" scrolls the form, and the confirm field moves to y 361-416, clear of the button. A tap on it focuses it with the keyboard still up: WDA's active element is "Confirmer le nouveau PIN" at y 348-403, 32 pt above the button. The limit: from the FIRST field, the confirm field is not visible until the second one is focused. The keyboard is alphabetic on these fields. Nothing was submitted, and one stray letter typed into "PIN actuel" was discarded with the modal |
| 3. Payment return announcer (#1952) | **`PASS` (structure), announcement `NOT-OBSERVED`** | `fr.emse.canari://open?url=https://canari.emse.fr/forms/success` with no `submission_id` lands directly on "Paiement introuvable". The AX tree has ONE status region ("etat de l'application", 16,580 358x93) that holds the heading and its sentence, with "Retour aux formulaires" outside it. VoiceOver was not turned on, so the actual announcement was not heard |
| 4. Reel author link (#1952) | **`PASS` on the first reel, `FAIL` on the next ones** | Reel 1: ONE link "Voir le profil de Canari Test Gamma" at 16,628 176x45 pt (height at least 44), covering the avatar and name drawn in the frame, with "9 h" outside it. A tap opens Mon profil. **Reels 2 and 3: the same link reports 16,-206 161x879 pt and 16,-206 250x1723 pt**, stable across four reads 1.5 s apart, and again after swiping back. A tap at (100,400), inside that reported rectangle, does NOT navigate. So only the accessibility frame is wrong, not the hit area, and VoiceOver would outline a box taller than the screen. Reel 2 plays ("Pause"). Also seen: on a feed post the author avatar link is 20x22 / 22x22 pt next to a separate name link of 136-161x23 pt, both below 44 pt |
| 5. Feed tabs and the CanaReels entry | **`PASS`** | Associations / Suivis / Tout select one at a time (switch values 1/0/0, 0/1/0, 0/0/1). Suivis shows "Aucun post" and Tout shows the bench reel post. At the default text size all three tabs and the CanaReels button (330,211 44x44) fit in the row. The CanaReels button is exposed as `Other`, not `Button`. The 2x-text centring (`feedTabScroll.ts`) was not read: Dynamic Type was not changed |
| 6. Sign-out, then sign-in again | **`PASS`** | On the phone the desktop `Navbar` is not rendered (`hidden md:block`), so this was the phone's sign-out: tab 4 > "Deconnexion". iOS asks "<< Canari >> souhaite utiliser << miconnect.emse.fr >> pour se connecter", then "Continuer" lands on `/login` in about 5 s. "Connexion externe (service-account)" then shows the same iOS prompt and an EMPTY MiConnect form that asks for the username, so the MiConnect session did end. No terms stage was shown. With username + password, the app lands on the feed in about 6 s. Discussions lists the DM and the DM decrypts, including a video Delta sent today. No PIN was asked after the sign-in. A cold relaunch then asks for the PIN, and the bench PIN opens the feed with no "n'ont pas pu etre ouverts" |
| Nothing fatal | **`PASS`** | 366k syslog lines: 0 `crash`, `fatal`, `EXC_` or `Terminating app` |

**Not read:** the hold's own log lines (`NSLog` arrives as `<private>` in the syslog of a TestFlight
build), the in-app log (it cannot be pulled off the TestFlight container), and VoiceOver.

## The iPhone 12 readings of v1.2.9-alpha.7 (2026-10-17)

TestFlight build `1.2.9 (100200907)`, account `canari-test-gamma`, dev estate, driven over WDA
(`tools/ios-device`), native lines from the device syslog (`pymobiledevice3 syslog live -pn
Canari`), the sign-out timed from WDA's MJPEG stream (port 9100, a frame every ~100 ms). The PIN gate
was unlocked with the bench PIN. Evidence: `<harness-dir>/ios-bench/r1017-a129a7/` (frames,
`signout-mjpeg/`, `22-signout-contact.png`, `syslog-canari.txt`). Frames showing the iOS
password-autofill sheet, the keypad mid-PIN or a reel's photographed document were deleted.

**How the build arrived.** This time it had NOT been installed in the background: TestFlight listed
`1.2.9 (100200907)` with "Mettre a jour" ~6 min after the release run went green. One tap installed
it ("Ouvrir"), then a `terminate` and a relaunch. Settings > A propos read "Version de Canari
1.2.9-alpha.7" and "Vous utilisez la derniere version". The enrolment survived (PIN gate).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| 1a. The dashboard hub (#1958): rows and navigation | **`PASS`, 9 of 9** | Tab 4 is "Tableau de bord". The groups, top to bottom: the identity row ("Voir mon profil"), EXPLORER (Agenda, Associations, Listes, Institutions, Boutique, Formulaires, Notifs), COMPTE (Parametres, then "Se deconnecter" in the danger tone). The account is not a manager, so no probed group appears. Each row lands on its page: Mon profil, Agenda, Associations, Listes, Institutions, Boutique, Formulaires, Notifs, Parametres. Tab 4 brings the hub back. The sign-out row (y 688-736 pt, scrolled) clears the tab bar (761). Settings > A propos is reached from Parametres |
| 1b. Sign-out busy state | **`PASS`** | MJPEG, tap at t=0: the row is drawn normally up to ~+250 ms. From ~+350 ms to ~+550 ms the "Se deconnecter" label and icon are dimmed and the header avatar is gone. `/login` is drawn by ~+1.1 s, and the iOS end-session prompt ("<< Canari >> souhaite utiliser << miconnect.emse.fr >> pour se connecter") rises over `/login` at ~+1.3 s. **The order differs from alpha.5**, where the prompt came first and `/login` ~5 s after "Continuer". "Continuer" closes the prompt with `/login` unchanged |
| 1c. Sign-out ends the MiConnect session | **`PASS`, 3 of 3** | Each time, "Connexion externe (service-account)" shows the iOS prompt and then an EMPTY MiConnect form that asks for the username |
| 2. Sign-in again: no terms or consent stage (#1990 holds #1955 out) | **`PASS`, 3 of 3** | Username, then password, then Canari's "Connexion en cours / Echange du code d'autorisation..." and the app. No page between the password and the app, and no element matching conditions / accepter / consentement in the tree, sampled every ~0.5 s for 15 s after the submit |
| 2b. The PIN after a sign-in | **`SUSPECT`, not proven** | Sign-ins 1 and 2 landed on the PIN gate. **The first PIN attempt was refused both times** with "PIN incorrect : ce PIN ne correspond pas a celui enregistre pour ce compte". The second attempt, 6 filled dots counted on the frame, opened the app. The same PIN opened the gate at a cold start before and after. Sign-in 3 landed on the feed with NO PIN gate (as in alpha.5), and the DM decrypts. **The limit:** the dots of the two refused attempts were not counted, so a digit lost by the driver is not ruled out. The app log is not readable on a TestFlight build, so the refusal's cause is unknown. Owed: a sign-in on an inspectable bench build, reading the PIN check's request and its answer |
| 3. The "+" menu, one edge swipe (#1953) | **`PASS`, 9 of 9** | DM 5 of 5 and salon "general" 4 of 4, one round in each with the keyboard up. After the swipe, the menu entries (Phototheque, Ouvrir la camera) are gone and the conversation is still open ("Retour au menu" present). The keyboard drop is accepted and not filed. Control: with no menu open, one swipe leaves the DM |
| 3b. **The DM's native chrome with the keyboard up** | **`FAIL`, 2 of 2 in the DM, 0 of 1 in the salon** | Reproduced after a cold start. With the DM composer focused (`[CanariIOS] keyboard overlap=301 -> webview height 543`), the web composer and "Envoyer" sit at y=487 pt, as check W expects. **The native "+" sits at y=186 pt, mid-thread, beside the video bubble** (186 = 487 - 301, one keyboard overlap too high). **The glass header ("Retour au menu", the title, "Plus d'actions") is gone from the screen and from the AX tree.** Both come back when the keyboard closes (`overlap=0 -> webview height 844`). In the salon "general", the same steps leave "+" at 487 and the header in place. The DM's last message is a tall video. Frames `15-kbd-clean.png` and `16-salon-kbd.png`. The chrome code is unchanged since alpha.5, so this is not new in alpha.7. Check W on `1.2.3-alpha.5` had the "+" at 487 |
| 4. Weak network, no sign-out (#1966) | **`PASS`, with a limit** | (a) Airplane mode ON before a cold start: the PIN gate stays for 30 s, past the 20 s refresh deadline, and no sign-in screen appears. Entering the PIN offline answers "Impossible de contacter le serveur. Verifiez votre connexion puis reessayez.", a transport failure, not "PIN incorrect". Airplane OFF, then the same PIN opens the feed, still signed in. (b) Airplane ON ~60 s after a cold start, with the app in front: the PIN gate stays and there is no sign-out. **The limit:** a toggle inside the cold-start refresh's own flight was not achieved. Control Center takes over 3 s through WDA, and a blind fast tap did not register (no path change in the syslog) |
| 5. Feed tabs and the CanaReels entry | **`PASS`** | Associations / Suivis / Tout select one at a time (switch values 1/0/0, 0/1/0, 0/0/1). Suivis shows "Aucun post", and Tout shows the bench posts. The CanaReels button (330,211 44x44) opens the viewer, the reel plays ("Pause"), and "Fermer les CanaReels" returns to the feed. The button is still exposed as `Other`, not `Button` |
| Observation: edge swipe on a hub row's page | **noted, not filed** | From Agenda, opened from the hub, a left-edge swipe (two gesture shapes) stays on Agenda. No back control is drawn there, and tab 4 returns to the hub. No check states what an edge swipe should do on a hub row's page |
| Nothing fatal | **`PASS`** | 1.75M syslog lines: 0 `crash`, `fatal`, `EXC_` or `Terminating app` |

**Left on the bench:** signed in as `canari-test-gamma` on `1.2.9-alpha.7`, unlocked, on the feed.
Dynamic Type and 200 % text were not read (not owed by this build).

**3b, read again from the same evidence.** The emoji keyboard opened over the already-open DM
keyboard (`overlap=388`, 13:50:58), and `11-dmkbd-menu-open.png` then shows the header and the "+"
in place. Only the rise from a CLOSED keyboard goes wrong. The analysis and the three candidate
causes are in [mobile](frontend/mobile.md#the-dm-whose-chrome-stands-one-keyboard-too-high-2026-10-17).
**Owed on the next build that carries `keyboard settled:` (one reading names the cause):**

1. Run `pymobiledevice3 syslog live -pn Canari`, grepping for `[CanariIOS] keyboard`.
2. Open the same DM (last message a tall video) and tap the composer field with the keyboard
   closed. Then run `bun tools/ios-device/ios.mjs shot` and `bun tools/ios-device/ios.mjs webview`
   (543 tall expected), and `find "Ajouter"` for the native "+" rect.
3. Copy the `keyboard settled:` line that follows `overlap=301`.
4. Control 1: the salon "general", same steps.
5. Control 2: the DM after the emoji keyboard. Switch to it, then back.
6. Close and reopen the keyboard three times in the DM. One line per rise is the measurement.

## Traps that outlived the work that found them

Kept because each one costs a full device pass to rediscover.

- **Adding `.setKeySize(256)` to `generateBiometricProtectedKeyForAlias` only affects NEW aliases.**
  It therefore splits behaviour between fresh and upgraded installs. It was held back while the
  upgrade path was still unvalidated; now that that check is retired, do it once B-E pass.
- **An empty `deviceKeyB64` is not "no context".** Both platforms separate the two; a check that
  conflates them reads a missing key as a missing login.
- **The key sits in the keystore as RAW 32 bytes and crosses the FFI as base64.** Writers decode
  before storing, readers encode after loading, on both platforms and in both migrations. Treating
  the stored bytes as text yields no key, silently.
- **An app extension has its OWN data container.** `app_data_dir` inside the NSE is not the app's,
  so a path that is right in the app process is silently wrong in the extension. The App Group is
  the only shared storage. And the NSE runs on a locked device: write with
  `...UntilFirstUserAuthentication` or not at all.
- **Android's `MlsDeviceKeyStore` uses two Base64 flavours on purpose:** `DEFAULT` for the IV/CT
  (KeystorePlugin's at-rest format) and `NO_WRAP` for the key it RETURNS, because `DEFAULT` appends
  a newline and the Rust `decode_base64_to_32_bytes` does not trim. Do not "unify" them.

## Recording the results

Record them **here**, in the table and next to the check: what passed, on which build, and **the log
lines you actually saw**. Only a FAILURE goes to `CLAUDE.md`, as a new Work Package carrying its
captured log - a failure with no log is worth almost nothing, which is exactly why WP-FWD-1 is still
open with nothing to act on.

## The revocation wipe, read off both devices by hand

Moved off [the board](cross-client-testing.md) on 2026-08-28. Four defects, none of which any row on that board asks about, plus the reading that answers the user's question. The product stories are in `CHANGELOG.md`; what is here is the MEASUREMENT.

**AND HEAL-REVOKE NOW READS THE DISK, NOT THE LOG, 2026-08-28.** The rows asserted
`[RESET] done` and `no step failed`, which is a claim about the steps that RAN. Measured on prod the
same morning, the two disagreed: a revoked device printed `nothing of this device remains` and kept
ten `mls_not_ready_since` keys, its per-user MLS database and 8.2 MB, because the SYNC_WATCHDOG - a
5 s interval the revocation path never stopped - rebuilt them 1.25 s later. **Twenty HEAL rows
asserted the log line and not one asked the disk**, so the wipe was believed for exactly as long as
it was broken. `healrevoke.mjs` now samples `localStorage.length`, the count of `CanariDB*` databases
and `navigator.storage.estimate()` seconds after the wipe, and `theWipeLeftNoDatabase` is a FAIL
condition. The localStorage count is deliberately not asserted at zero - the page writes
`PARAGLIDE_LOCALE` back as soon as it renders - while a database is, because nothing re-creates one
without an MLS client. The product defect itself is fixed and shipped in `v0.14.10`; story in
`CHANGELOG.md`, mechanism on
[auth](frontend/modules/auth.md#erasing-a-revoked-device-and-the-125-s-that-undid-it). **The four
HEAL-REVOKE rows must run on a build carrying that fix - which for A1 means a new APK, since the
Tauri app embeds the frontend and a CD deploy never reaches it.**

**AND ASKING THE PHONE THE SAME QUESTION FOUND A SECOND DEFECT BEFORE ANY ROW RAN, 2026-08-28.**
`bun footprint.mjs --device A1` answered `canariDatabases: 1`, `bytesInUse: 5939115` on a device
whose message store is SQLite - so the WebView held 5.9 MB that nothing on that platform writes and,
until that morning, nothing on that platform deleted: `wipeDeviceToFactory` had the native stores and
the WebView's as the two ARMS of one branch. The database existed because the posts mini panel named
its backend by hand instead of asking `getStorage`. Both are fixed, with a guard test on the cause;
story in `CHANGELOG.md`, mechanism on
[auth](frontend/modules/auth.md#erasing-a-revoked-device-and-the-125-s-that-undid-it).

**RUNNING THAT MEASUREMENT BY HAND, ON A BUILD CARRYING THE FIX, FOUND A THIRD DEFECT - AND NO ROW ON
THIS BOARD ASKS THE QUESTION IT ANSWERED, 2026-08-28 14:12.** A1 on a local debug `0.14.11` was
revoked from W1's own panel and STILL kept `canariDatabases: 1` / 5 939 015 bytes, while its native
half fell 42 216 492 -> 29 249 922. **The wipe crashed the app 55 ms in**: `[RESET] wiping...` at
14:12:22.218, the biometric plugin's activity at .223, `FATAL EXCEPTION: main /
ClassNotFoundException: androidx.coordinatorlayout.widget.CoordinatorLayout` at .273, `SIG: 9`. Every
step after the biometric one never ran. Fixed with five tests; story in `CHANGELOG.md`, mechanism on
[auth](frontend/modules/auth.md#erasing-a-revoked-device-and-the-125-s-that-undid-it).

**AND THE THIRD READING OF THE SAME DEVICE FOUND A FOURTH DEFECT, ON THE HALF NO ROW HAS EVER
LOOKED AT, 2026-08-28.** With the crash fixed, A1 was revoked again and its WebView came back
genuinely empty - `canariDatabases: 0`, 261 localStorage keys down to 0, which is the previous fix
working. Reading the native side with `adb` instead of the log found **twenty-eight paths of account
state still on disk**: `mls.bin`, `canari_<userId>.db` and its WAL, `graine_seeds.json` and
`channel_keys.json` (the material the background push service decrypts notifications with),
`push_context.json`, `pending_push_secret.txt`, `fcm_token.txt`, `session-meta.json`, the
`keystore_aliases` index, five `canari_*.xml` preference files and **six cached avatars of real
people**. `clear_app_data` deleted an entry only when its extension was exactly `db`, and every file
in that list was added after that filter was written. Fixed with four Rust tests; story in
`CHANGELOG.md`, mechanism on
[auth](frontend/modules/auth.md#erasing-a-revoked-device-and-the-125-s-that-undid-it), two rules in
[durable-rules](durable-rules.md#mls-state-and-keys---mls-protocol-auth).

**AND THE MEASUREMENT ANSWERS YES, ON BOTH HALVES AND ON BOTH DEVICES, 2026-08-28 16:08.** Taken by
hand on a debug **0.14.12** carrying every fix, A1 in the FOREGROUND, both devices deleted from W1's
own panel by allowlist (`deleted 2/2`, `deletableAfter 0`).

| | A1 BEFORE | A1 AFTER |
| --- | --- | --- |
| native `residue` | **28 paths** | **0** |
| native `rewritten` | `logs/Canari.log` | none |
| `identityKeys` | 3 | 0 |
| localStorage / sessionStorage / caches | 36 / 4 / 2 | 0 / 0 / 0 |
| native bytes | 27 893 083 | 19 171 657 |
| verdict | `STATE PRESENT` | **`nothing of the account remains`** |

The logcat is the mechanism, end to end in **55 ms with no crash**: `[WS RCV] device_revoked` at
16:08:10.774, `[SECURITY] This device was revoked by its owner` at .158, `[RESET] wiping` at .604,
eight `[RESET] leaving <dir> to its owner` lines, **`[RESET] native wipe removed 26 entries, 0
failed`** at .628, `[Flags] no native_flags.json - biometricConfigured is already absent` at .653 -
the flag fix declining to recreate what the sweep had deleted - and `[RESET] done` at .659.

**AND THE USER'S SECOND QUESTION IS ANSWERED BY W3, WHICH WAS OFFLINE WHEN IT WAS REVOKED.** It never
received the frame: it sat on `/chat` reading `Hors-ligne / Connexion en cours` with
`CanariDBMls_<userId>` and 8 343 362 bytes intact, which is exactly what the design says -
`isDeviceRevoked` answers `false` when it cannot reach the server, and a transport failure is not an
answer. **One reload with a network and the deferred wipe landed**: `/login`, `canariDatabases 1 -> 0`,
`identityKeys 0`, verdict `nothing of the account remains`. No run had ever shown this, and it cost
nothing to measure because a revocation had already put a device in that state.

**What this does NOT close: neither reading came from a RUNNER, so neither is in the ledger and
`rows.mjs` will not see them.** They are hand-taken, like the six SETUP rows. The HEAL-REVOKE cell is
still owed as a script, and its predicate is now written for it: `bun footprint.mjs --device <d>`
must read `residue: 0` on a phone and `identityKeys: 0` everywhere, with the offline variant driven by
a reload rather than a frame.

### 2026-10-17 follow-up: the sort row (fixed) and the stale Tauri callback (open, cause not proven)

- **Comment sort row.** At 150-200 % text the row "Afficher les N commentaires" + Récents / Anciens / Aimés did not wrap (page scroller 553 px on a 436 px screen). `PostComments.svelte` now wraps the row and the sort group (`flex-wrap`, `min-w-0`, `gap-x-2 gap-y-1`); `textZoomBoxes.test.ts` asserts it. Owed one look at 200 % on the Mi 9T.
- **`[TAURI] Couldn't find callback id N` every ~15 s after a WebView reload** (`r1017-a129a5/cons-2.ndjson`: 27 lines, ONE id, intervals 14.85-15.05 s). The warning means Rust still answers a callback registered by the previous page. The only recurring Rust-to-JS channel in the app is the `plugin-websocket` listener in `TauriMlsService.connect()` (`addListener`); a reload does not run `pauseSocket()` (only the backgrounding path does, `sessionConnection.ts`), so a socket opened by the old page could keep delivering frames to the dead id. **NOT established from source**: no 15 s server frame was found in `backend/`, and the plugin's per-connection channel was not observed. Muting the line or adding a `pagehide` disconnect without that proof would be a guess. Next step: with the warning live, `adb logcat` for the websocket plugin plus the gateway's connection count for the account (two sockets after a reload would confirm it), then release the socket at `pagehide`.

## One background Welcome on the Mi 9T: the procedure (2026-10-22)

The background Welcome route (`POST /mls/push/send-welcome-and-commit`) now validates its commit as the
push-secret-authenticated committer, so a native path changed and no gate here runs native code.

**Verified from source instead of hardware (2026-10-22).** The rig could not build the trigger: a new
device asks for a background Welcome only when its own external join fails for a reason other than
not being a member. So the request was compared with the route by reading both.
`sendWelcomeAndCommit` in `CanariFirebaseMessagingService.kt` sends `Authorization: PushSecret`, puts
`userId` and `deviceId` in the body, and sends neither `senderId` nor `x-user-id`. The route
authenticates that exact pair and hands it to `validateCommit` as the committer, `senderId` included.
The pair passes the registry check because the push-token row and the key-package row both take
`userId` from `x-user-id`. iOS never posts this route. `push.controller.welcome-commit.spec.ts`
already sends exactly this body. The reading is a row of [the readings owed](plan.md#readings-owed).

The reading has one setup and three checks:

- **Setup.** The Mi 9T is killed, not force-stopped (swiped away), and is a member of a group
  conversation. A new device of another member must send a `welcome_request` for it, which makes the
  phone answer in the background. **That request is sent only when the newcomer's own external join
  for the chat group FAILS for a reason other than `NotAGroupMember`** (no GroupInfo published, a stale
  base, an unreachable server; `requestReAdd` step 9 and `sendWelcomeRequest` in `recovery.ts`). A new
  login on a healthy estate does not send it: see the attempt below. The PROCESS must be cold: a
  process in which the app was loaded since it last died answers `prepare refused
  reason=warm-process` and sends nothing, by design.
- **Phone (logcat).** Both of these lines appear (their wording since the typed answer, see
  [chat-delivery](services/chat-delivery.md#the-background-welcome-answers-what-happened-and-the-stage-is-merged-only-on-an-acceptance-2026-10-22)):
  - `processWelcomeRequestBackground: Welcome staged ... baseEpoch=N`;
  - `processWelcomeRequestBackground: group=... target=... accepted at base N - Welcome sent - staged Add merged`.

  No `REFUSED`, `OUTCOME UNKNOWN` or `ACCEPTED AND NOT HELD` line appears.
- **The same reading with the app OPENED inside the round trip** (open the app between the
  `Welcome staged` line and the answer): the phone logs `stage left in mls.bin (left-to-foreground)`
  or `already settled by the foreground`; the foreground's next load logs `background stage of
  group=... found in the loaded state` (or `already merged`), then the WebView logs `[COMMIT] settling
  1 staged commit(s) by resubmission` and `... accepted - merged`; the newcomer reads the next message.
  No `ACCEPTED AND NOT HELD`, no `is ABSENT from the state this foreground keeps`, no `ERASES`.
- **The same reading with the phone STALE** (its group moved while it was shut, as on 2026-10-22):
  the phone logs `REFUSED epoch_mismatch: built on base N, the group is at M`, the server answers 409,
  the phone then reads the group's next message once opened, and the newcomer's next ask logs
  `already refused as stale from this mls.bin -> not answered`.
- **Server (chat-delivery on the local estate).** For the same group, these three lines appear:
  - `[BG_WELCOME][bg-wlc-...] START ... baseEpoch=N`;
  - `commit accepted -> activeEpoch=N+1`;
  - `DONE`.

  No `REJECT` appears, and in particular no commit-caller refusal.
- **The newcomer.** It opens the group and reads the next message.

## The iPhone 12 readings of 2026-11-15, second sitting

TestFlight `1.6.12-alpha.2`, dev estate, `canari-test-gamma` (`223bc34e`), driven over WDA (`tools/ios-device`), the syslog
from `python -m pymobiledevice3 syslog live`, the second party the rig seat W5 (`43319a65`) with a fake camera and microphone.
Evidence (screenshots, the syslog) is outside the repository. The TestFlight WebView is NOT inspectable
(`pymobiledevice3 webinspector cdp` lists `[]`), so no `[LIVE]`, `[BELL]` or orientation console line can be read on a store
build: such halves are read from the server's `[LIVE_ANNOUNCE]` / `[SOCIAL_PUSH]` / `[NOTIFY]` lines and the phone's picture.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Bell, "Lives seulement" on an association, then a live (entry closed 2026-11-15, both phones read) | **`PASS`** | Phone in the background: `[LIVE_ANNOUNCE] kind=association followers=22 titled=true`, `[SOCIAL_PUSH] sent platform=ios`, and a banner "Club d'Echecs Fictif est en live / Tournoi blitz 1115b" over the home screen. A second live of the same association inside 6 h is not announced, by design |
| Bell, a followed person at "Lives seulement" | **`PASS`** | A person post: `[NOTIFY] type=followed_post ... push withheld by the bell from 1 of 1`; a person live: `kind=member followers=1`, `[SOCIAL_PUSH] sent platform=ios`, SpringBoard `Posting notification ... fr.emse.canari` the same second |
| Live card with title and picture, iPhone (entry closed 2026-11-15, every half read) | **`PASS`** (part) | Title, association, badge and a refreshing picture ("Apercu d'il y a 14 s", then 9 s, a different frame); the push text with a title. Not read: the iPhone as broadcaster, two lives on air, the title-less text, the card's off-screen stop |
| Rotation, live viewer, landscape live ([entry](frontend/screen-orientation.md)) | **`PASS`** (part) | "Passer en paysage" turned the app to 844x390 pt, the controls cleared the left side, and "Passer en portrait" returned; the end of the live drew "Le live est termine" |
| Follow suggestions, iPhone half (entry deleted 2026-11-16, every half read) | **`PASS`** (part) | Banner, empty Pour toi carousel, request toast and the card leaving, an X kept across an OS kill, the inline carousel after the third post (swipes; none in Campus), "Suivez aussi...", a request from a post header |
| Emoji pictures, row 4 full recents and row 5 anchors (entry deleted) | **`PASS`** | The picker held a full recents row (12, two lines) and the Flags category still ended on the Wales flag; the full panel sat at the same place inside the viewport (`y` 375-835 of 844 pt) opened from a message at the top edge and from the last one. The thread's first message is a deleted tombstone that takes no reaction, so the first LIVE message was the top-edge one |
| CanaReels "Voir plus" (entry closed 2026-11-16) | **`PASS`** | One line: no toggle; about 110 characters: two lines, "Voir plus" / "Voir moins" at `y` 705-725 pt, the seek slider's zone from 736 pt, a seek tap moved the reading; about 790 characters: expanded, same |
| A killed iPhone is added to a group (entry deleted 2026-11-17), check (c)) | **`PASS`** | `terminate`, then the other account created a group and added the phone's account from W5: the Welcome was queued `online=false` and the notification extension drew a banner with the group's name and the GENERIC body "Nouveau message de ..."; the next message was generic too (iOS does not join in the background); at the next foreground the group was listed with the latest message readable, and the message after it came as a banner in clear |
| Openings for followers, forms (entry closed 2026-11-16) | **`PASS`** (part) | A follower: "Formulaire ouvert !" at 06:55 and no heads-up; a follower who asked: "Formulaire bientot ouvert" at 06:50 (5 minutes before) and ONE opening banner. On alpha.2 the attached form card draws no reminder bell (fixed by #3576, unreleased); the form page has it. Not read: booking space, validated event, bell at "Rien" |


## The iPhone 12 readings of 2026-11-15, sixth sitting

TestFlight `1.6.12-alpha.2`, dev estate, `canari-test-gamma` (`223bc34e`), driven over WDA, the syslog and `pymobiledevice3`. Seats: W5 (`canari-test-delta`, fake camera) and W2 (fake camera) as broadcasters, W8 (gamma's second web seat) wiped to make a new device. Evidence (screenshots) is outside the repository. The wireless link of the bench was slow during the whole sitting (the app drew "Connexion lente"), which cost two reads below.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| I3, the tab swipe on a slow start (entry deleted by sitting 4) | nothing owed | 24 of 24 strokes taken and the entry deleted on 2026-11-15; no row left on the iPhone |
| Live titles, the iPhone as BROADCASTER (entry closed 2026-11-15, every half read) | **`PASS`** | A live started from the phone's own camera with a 19-character title: `[LIVE] ... started by 223bc34e, title 19 chars` and `[LIVE_ANNOUNCE] ... titled=true`; the WebKit canvas grab stored `[LIVE_POSTER] ... stored (17715 B)` then `(17976 B)`, about 7 % of the 256 KiB bound |
| Live titles, the push text WITHOUT a title on iOS | **`PASS`** | W5 started a live with no title while the phone was on the home screen: `[LIVE_ANNOUNCE] ... titled=false`, and Notification Center read "Canari Test Delta est en live" / "Appuyez pour regarder" |
| Live titles, the carousel with two lives on air | **`PASS`** | W5 (title-less) and W2 ("Deuxieme live 1115f") on air: the feed's "En direct" row drew two cards side by side, the titled one with its title and the title-less one with "Canari Test Delta est en live", each with its picture and badge |
| Rotation, the broadcaster's preview ([entry](frontend/screen-orientation.md)) | **`PASS`** | "Passer en paysage" turned the app to 844x390 pt with the form in a left column and "Fermer" at x 59 pt (clear of the notch); "Revenir en portrait" returned to 390x844; closing the preview while landscape returned to portrait |
| Rotation, nothing else turns | **`PASS`** | The feed, the chat list, a conversation and the settings all read 390x844 pt (WDA `size`) |
| Rotation, a reload while turned | **`PASS`** | With the preview in landscape, `pymobiledevice3 developer dvt kill` on the app's WebContent process: the app came back at 390x844 on the PIN gate (a fresh page, portrait) |
| New-device notices, the iPhone half (entry closed 2026-11-15: the Mi 9T half was read the same day) | **`PASS`** | With the app in the background, W8 (gamma's second seat) had its origin cleared and logged in again (a new gamma device). At the next DM push (W5 -> gamma) Notification Center held ONE "Nouvel appareil / Un nouvel appareil a ete ajoute a votre compte. Si ce n'est pas vous, ouvrez Canari."; opening the app, Notifs held the row "Nouvel appareil sur votre compte (15 novembre 2026 a 12:38)" with its three buttons and the banner was gone, none drawn twice; the DM with delta showed one line "Canari Test Gamma a ajoute un appareil" above the new message; a community salon (empty) drew no line |
| Backup 2: the sealed caches kept out of the backup (entry deleted 2026-11-17), (d)) | **`PASS`** (part) | `pymobiledevice3 backup2 backup --full` (unencrypted, 303 MB): the manifest holds `mls.bin` and `push_context.json` in the app domain AND in the App Group, and holds NO `graine_seeds.json` and NO `fcm_message_cache.ndjson` in either (only `graine_seeds.lock`). Control: the same `graine_seeds.json` exists on the phone (pulled over house_arrest, 15439 B, starts `CNSEAL1`). The App Group's `fcm_message_cache.ndjson` cannot be pulled on a store build, so its absence from the backup has no positive control. The three `at_rest_keys/*.json` markers in the backup read `scheme: hardware` and hold an alias and a check value only (no key). The backup was deleted after reading |

**The slow link cost two attempts, and is the chantier's, not a new defect.** The first open of the live preview after a cold start read "Pas de connexion : les regles du live n'ont pas pu etre lues" (the rules call, 20 s) and, after a relaunch, the first "Demarrer le live" sat on "Demarrage..." for about 45 s and ended on "Pas de connexion : le live n'a pas demarre" with NO request at the server; the immediate retry worked. The app was showing "Connexion lente" and a live of the phone ended itself with "la connexion envoie moins vite que la camera n'enregistre" after 42 s (the slow-link stop, working). Not read: the rotation lock's own state (Control Center cannot be driven from here), the video lightbox and the reel pager on the iPhone, the phone's double tap on the preview.

## The Mi 9T readings of 2026-11-15, seventh sitting

`1.6.12` on the Mi 9T, dev estate, the `alpha` account (a plain member of the "Campus" community, a follower of four
associations), logcat and the server's `srvlog.mjs` window kept, the app killed (`am kill` from the background) before each
push, CDP on the phone for the console. The second party is the `gamma` web seat (rig W4): Secretaire of the BDE Fictif, who
files and validates the events and creates the booking space. Evidence (screenshots, logcat) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Openings for followers, a validated event (entry closed 2026-11-16) | **`PASS`** | `alpha` follows the BDE Fictif (the "Suivre" button, `association_follows` row), app killed, an event filed and validated by `gamma`: `[OPENING] followers ... written for event=...: 2 (opens now)`, then the shade row "BDE Fictif publie un evenement / Reading7 event D" (`canari_social`), and a tap on that row lands on `/calendar` |
| Openings for followers, a listed booking space | **`PASS`** | Same setup, `POST /api/bookings/spaces` as `gamma` with `discoverability: listed`: `[OPENING] ... written for booking=...`, the shade row "BDE Fictif ouvre les reservations / Reading7 salle", a tap lands on `/bookings` |
| Openings for followers, the bell at "Rien" | **`PASS`** | `alpha`'s bell on the BDE Fictif set to "Rien" through the picker (`account_bells` `none`), an event validated: `[REMINDER] open sent: userId=<alpha> event=... origin=followed (push withheld by the bell)`, NO shade row, and the bell page lists "BDE Fictif a publie un evenement : Reading7 event E" among the unread |
| **Why the booking-space push of the earlier sitting never arrived** | explained | The daily push cap. A booking or event opening is COUNTED (`PUSH_BUDGET` in `engagement-push-cap.ts`, owner's "quieter" decision of 2026-11-10, #3316: three pushes a day), and `alpha` had `engagement_push_days.pushed = 3` by then. The first event of this sitting, validated at that count, logged `[NOTIFY] type=event_open withheld 1 of 1 (cap, category events off, or no device at 1.6.9)` and drew nothing; with the day's counter reset to 0 the next three openings all rang. Dev still serves the line that lumps the three causes (main logs each apart since 2026-11-14) |
| Follow suggestions, Mi half (entry deleted 2026-11-16, every half read) | **`PASS`** (part) | Pour toi: "Suggestions pour vous" ONCE between the third and the fourth post; a horizontal swipe moved the row (`scrollLeft` 0 to 445); Campus draws none. "Suivre" on a card toasted "Demande de suivi envoyee a Canari Test Delta" and the card left; the X on another card, then an OS kill and a relaunch: both cards still absent (one `follow_suggestion_dismissals` row). On a person's profile "Suivre" became "Demande envoyee" and a "Suivez aussi..." row of five cards opened under it. Not read: the banner "Suivez des comptes..." (the account follows 7, the banner needs fewer than five), a "Suggestion" post in Pour toi, a request from a PERSON's post header (no unfollowed person's post in Campus, only associations') |
| A live and a reel ask the microphone for one channel (entry deleted 2026-11-15, both halves read) | **`PASS`** (Mi half) | The console, in the same page: `[LIVE-CAM] audio layout: mono (ch=1, rate=48000Hz)` opening the live camera (and the live went on air), and `[camera] audio layout: mono (ch=1, rate=48000Hz)` opening the reel camera |
| A salon carries read receipts (entry deleted 2026-11-15) | **`PASS`** | `alpha`, a plain Membre of the Campus community, sent "RR7 read receipt probe" in `general`; `gamma` (Administrateur) opened the salon on the web seat: the sent bubble drew `gamma`'s face under it and the page carried "Message lu par Canari Test Gamma" |
| Found | note | A tap on the GROUPED Canari shade row (three rows collapsed) opened the app on the feed, not on the first row's destination; the same row tapped alone landed on `/calendar`. A gesture of the shade's group summary, not of the push |

Dev data this sitting wrote: five calendar events and one booking space of the BDE Fictif, one live, one message in the Campus
salon, a follow of the BDE Fictif and a follow request to `delta`, one dismissed suggestion; the day's push counter of `alpha`
reset twice (recorded in the harness folder's `WRITTEN-IDS.txt`).

## The both-phones readings of 2026-11-15

Mi 9T (`alpha`, `1.6.12-alpha.2`) and iPhone 12 (`gamma`, TestFlight `1.6.12-alpha.2`) together, dev estate. The iPhone WebView is
not inspectable on a store build, so its halves are read from the picture, the accessibility tree and the server lines; the Mi
console is read over CDP. The seat W5 (`delta`, fake camera) was the third party. Evidence (console files, `dumpsys`) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Call noise suppression, a call between the phones, Mi half (entry closed 2026-11-16) | **`PASS`** | `alpha` dialled `gamma`, answered in the app: `[CALL_REPORT] ns=off`, then with the switch ON `noise suppression: worklet ready (context running)` and `microphone sender now carries the processed track`; OFF then ON again: `AudioContext suspended` / `running`; `enc_frames` kept growing (978, 1479, 1979, 2480) across the switches. End line `ns=on ns_fallbacks=0`, `cost_ms_per_frame=1.169 realtime_pct=11.7`. `dumpsys audio` before, during and after the switch: `MODE_IN_COMMUNICATION`, preferred device unchanged (earpiece), `MODE_NORMAL` after the hang-up |
| Same, iPhone half | **`PASS`** (part) | The switch turned ON (value 1, label "Couper la reduction du bruit"), the earpiece/speaker button still toggled ("Ecouteur" / "Haut-parleur") with it ON and the switch stayed ON; the phone locked for 12 s and unlocked: the call went on (timer 01:06 to 01:44) and the Mi side kept receiving. Not read: the `unavailable (<cause>)` WARN and `ns_fallbacks` on the iPhone (no console on a store build) |
| Same, a call answered from the native ring (Mi) | **`PASS`** | The Mi in the launcher, `gamma` dialled: the system call row "Appel entrant" with Refuser / Repondre, a tap on Repondre brought the app up in the call (`ring_ms=5`); the switch ON mid-call: `worklet ready`; end `ns=on ns_fallbacks=0` (never `pending`), `cost_ms_per_frame=1.325 realtime_pct=13.3` |
| Live titles, title-less push on the Mi (entry closed 2026-11-15, every half read) | **`PASS`** | `alpha` and `gamma` both follow `delta`. App killed (`am kill`, no process), `delta` went live with no title on W5: `[LIVE_ANNOUNCE] ... by <delta> kind=member followers=2 titled=false`; the Mi shade (`dumpsys notification`, channel `canari_social`) read "Canari Test Delta est en live" / "Appuyez pour regarder"; a titled live earlier the same day had its title as the body |
| Title-less push on the iPhone | **`PASS`** | Same live: Notification Center row "Canari Test Delta est en live" / "Appuyez pour regarder" |
| The iPhone as broadcaster | **`PASS`** | Title typed, "Demarrer le live": `[LIVE_ANNOUNCE] ... by <gamma> kind=member followers=1 titled=true`, `[LIVE_POSTER] stored (35876 B)` then 36317 and 36456 B for the WebKit camera grab, far under the 256 KiB bound; the Mi drew the card with the title |
| The Mi as broadcaster | **`PASS`** | "Direct Mi 1115g": `[LIVE] poster of ...: 3771 B` (a dark preview) every 15 s, `PUT /api/lives/<id>/poster` 200, server `[LIVE_POSTER] stored (3744-3771 B)` |
| Carousel with two lives on air, Mi | **`PASS`** | The feed drew two cards side by side (the iPhone's "Direct iPhone 1115g" on a camera picture and `delta`'s title-less "Canari Test Delta est en live" on the fake-camera picture); console `card poster ...: opened, 3923 bytes` and `28859 bytes`: the HKDF poster key opens on the Android WebView |
| Card stop off screen and in the background, one GET per poster name, Mi | **`PASS`** | `[LIVE] feed card: on-screen refresh every 16000 ms`, one `GET /api/media/public/live-poster/<live>/<name>` 200 per new name (`loading` then `opened`, never repeated); after navigating to `/chat` and then HOME no further `feed card: reading the list` line, only `[FOREGROUND] app in the background` |
| Rotation rows, Mi half ([entry](frontend/screen-orientation.md)) | nothing left on the bench | Every Mi row the bench can stage was read in the earlier sittings (lightbox, mixed gallery, reel pager, live viewer, broadcaster preview, reload, in-place configuration change); what remains is the lock-OFF turn with the phone held sideways and the iPhone's lightbox and reel pager |
| Backup, Mi (entry deleted 2026-11-17)) | **`PASS`** (part) | First export: `[BACKUP_CODE] a recovery code is generated (new)`, the system save dialog, a 3.97 MB `.canari`, the code shown with its explanation; second export: `the device recovery code is reused` and "Le meme code que vos sauvegardes precedentes de cet appareil", the code identical to the first; import of the first file with a wrong code: `wrong_code: AES-GCM tag did not verify`; with the right code: "Sauvegarde restauree : 21 conversations, 463 messages". Not read: the file opened on the OTHER phone (the iPhone runs `gamma`, a backup of `alpha` is another account's) and the new-backup notice after an upgrade |

Dev data written: lives `eb5a0d47` (Mi), `4159bf20` (iPhone), `2a1c8879` and `c5736502` (`delta`), all ended; two calls between `alpha` and `gamma`; one follow request of `alpha` to `delta` accepted; two backup files on the Mi (deleted). Ids are in the harness folder's `WRITTEN-IDS.txt`.


## The phones readings of 2026-11-15, afternoon

`1.6.12-alpha.2` on dev. The Mi 9T is the `alpha` account (Android build 100601202), the iPhone 12 the `gamma` account (TestFlight, WDA and `pymobiledevice3`). Web seats: `gamma` on W4 (restarted with a fake camera), `delta` on W5, `alpha`'s second device on W3, `beta` on W1. Evidence (screenshots, logcat, the WebView console read over CDP) is outside the repository. Rows already read earlier today (birthdays on the iPhone, the group join (c) half, live titles) were not redone.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| The named readers' live chat  (entry deleted 2026-11-15) | **not read, DELETED by the owner** | `beta` holds the grant (Saint-Etienne, whole campus, comments hidden) but joined the chat of two association lives with its composer and a "joined" line, as a viewer who reaches the live without the grant. The bench has four accounts and none is without a space, so the withheld branch cannot be staged. Owner: "Supprimer cette lecture". Two lives (BDE Fictif by `gamma`, Club d'Echecs Fictif by `delta`) were used and ended |
| A group joined in the background, PK2 (entry deleted 2026-11-17)) | **`PASS`** | App killed with `am kill` after an MCS heartbeat; a group created by `alpha`'s other device: `isWelcome=true ... background join`, then `processReceivedWelcomeBackground: group joined` 0.6 s later and `markMembershipActive: HTTP 201`. Two messages sent while killed; the next cold start decrypted both (`[MLS] Message decrypted ... addMessageToChat`) with no `LOST frame`, no `past epoch` and no `Message for absent conversation` |
| A group joined in the background, (b) the sub-second window | **DELETED by the owner** | Owner, "Supprimer les trois": the window cannot be hit on purpose. Not read |
| A HISTORY ask answered "I hold nothing" [entry](protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18) | **not read** | Two cold starts with the console captured: nine communities logged `the history of community ... is not asked: no other member, and none of our other devices on its key group is online to receive the request`, and no ask followed. Staging needs a member online on the key group who joined after the history; the web seats left on `/communities` were not on those key groups. The no-answerer branch behaved (no spurious ask, no re-ask), the answering branch is unread |
| iPhone lightbox, rotate button ([entry](frontend/screen-orientation.md)) | **`PASS`** | A DM with a photo and two landscape videos from `delta`: the photo drew no rotate button and stayed 390x844 pt; on a video "Passer en paysage" turned the app to 844x390 with the back control at x 59 pt, "Revenir en portrait" returned; turned, a swipe to the next item came back to 390x844 |
| iPhone reel pager, a landscape video | **`PASS`** | A post with a landscape video: the pager opened portrait with the rotate button; turned, 844x390 with the close control at x 55, the rotate button at x 745-789, the caption at x 138 and the action column right of the picture, all clear of the notch and the picture whole; back to 390x844; a swipe up while turned paged and returned to portrait; closing returned to 390x844 |
| Birthdays on the iPhone | already read | The sitting 5 reading stands (a row written by hand and removed); the morning notice is tomorrow's |
| Bench build `ios.yml` with `local_url` (entry deleted 2026-11-16 once its last half was read) | **not taken** | A bench build replaces the TestFlight app the `1.7.0-alpha.1` readings need, and its dispatch is a CI run. It stays owed |
| The blind salon banner  (entry deleted 2026-11-15) | **DELETED by the owner** | It needs a debuggable APK (`run-as` removes the seed mirror); owner, "Supprimer les trois". Its "Marquer comme lu" half was read on the Mi earlier |
| The initials of a named author with no photo (the mention entry, entry deleted 2026-11-15; the birthday ring on initials) | **DELETED by the owner** | No bench account is without a photo; owner, "Supprimer la lecture" |
| The native caches' legacy-format pass | **DELETED by the owner** | No device holds the old format; owner, "Supprimer les trois". The other halves of that entry stay |

Dev data this sitting wrote: the lives above (ended), a DM from `delta` to `gamma` with a photo and two videos, a post of `delta` with a landscape video, the group `PK2-1115h` of `alpha` with two messages. Every id is in the harness folder's `WRITTEN-IDS.txt`. End state: the Mi 9T on the feed, the iPhone on the feed, rotation lock left as the owner set it, no live or call open.

## The owner's hands-on sitting of 2026-11-15

About 14:12-14:30, dev `1.6.12-alpha.2`. The owner held both phones and the lead read the logs. Rotation lock OFF unless said.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Mi 9T, a photo in the lightbox | **`PASS`** | `requestedOrientation` stays PORTRAIT: photos stay portrait by design |
| Mi 9T, a landscape CanaReel | **`PASS`**, one defect | It turns with the phone both ways, in place (activity not recreated, the app redraws 36 ms after the system's decision). Defect, filed by the lead elsewhere: about 0.5 s of stale, garbled frame after the system rotation animation, both directions |
| Mi 9T, the feed turned | **`PASS`** | It stays portrait |
| iPhone 12, a landscape reel | **`PASS`**, same defect | The first toggle had turned the lock ON (syslog `CC user locked orientation`); with it OFF the reel turns both ways, the notch on the left and on the right, nothing under it. The same stale frame as on Android |
| Mi 9T, the camera | **`PASS`** | The glyphs turn with the sensor with the lock ON or OFF, the layout stays portrait; a sideways photo comes out landscape and right way up (owner: "ca me semble tres bien") |
| iPhone 12, the camera | **`PASS`** | The same (owner: "Idem") |
| A Mi 9T to iPhone 12 call, noise suppression ON | **`PASS`** (the owner's ears) | One minute, the owner tested it himself: "dans l'ensemble ca a l'air bien". The default stays OFF |
| Reel tabs moving with a landscape video, the action rail clipped | **read, `PASS`** (Mi 9T and iPhone 12) | Fixed by #3537, read on `1.7.0-alpha.1`: [the Mi sitting](#the-mi-9t-readings-of-2026-11-15-170-alpha1-first-sitting-on-it) and [the iPhone sitting](#the-iphone-12-readings-of-2026-11-15-170-alpha1-first-sitting-on-it) |

## The Mi 9T readings of 2026-11-15, `1.7.0-alpha.1` (first sitting on it)

`1.7.0-alpha.1` on the Mi 9T (`alpha` account, dev), installed over `1.6.12` with `adb install -r` from the GitHub release's `app-universal-release.apk` (versionName `1.7.0`, versionCode `100700001`; the APK's signing certificate is the one already on the phone, so the enrolment survived and no uninstall was needed). `a1tester.mjs --tag v1.7.0-alpha.1` ACCEPTED it (the Android job's log prints `Android build targets dev`; bundle `bacebc1`). Rotation lock found ON-by-sensor (`accelerometer_rotation 1`), restored at the end; rotations were forced with `settings put system user_rotation` and the lock off. Evidence (screenshots, logcat, a screen recording and a contact sheet, the dev log windows) is outside the repository. Web seats were not used; the server halves were read over the rig's read-only log windows.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Reel tabs and action rail, a landscape CanaReel held in portrait (#3537, [entry](frontend/screen-orientation.md)) | **`PASS`** | "Pour toi / Recents" read x 106-330 CSS px in a 436 px page (centre 218 = the page centre) with the rotate button drawn at the right; turned to landscape the same tabs read 361-585 in 945 px (centre 473, page centre 472.5). The rail (heart, comment, send, download, sound) is complete in portrait and in landscape, the caption and author clear of it |
| A turn holds the old picture until the new one is drawn (#3626) | **`PASS`** (Android; visual part partial) | 14 forced turns over a landscape reel, both directions: `turn N: the page's frame at the new size is ready after 259-390 ms - draw released` for all 14, no `released WITHOUT`; for every turn the MainActivity window's `finishDrawing of orientation change` comes AFTER the release (14 of 14). A screen recording of 5 turns, read as a contact sheet at 12.5 fps for the first one: the old portrait picture stays whole and still, then the system's turn onto the laid-out landscape page, no frame with the portrait page at its old size beside black. The other turns of the recording were not read frame by frame (the 10 ms classification of the PR's table was not rerun). Android 9-12 and a second Android 13+ maker stay owed, as does the iPhone |
| A booking reminder says when (#3620) | **`PASS`** | Two dev bookings by `alpha` in "Espace 1115e" (1 h and 24 h reminders). Before they fired the list chips read "19:30" (same day) and "Auj. 19:30" (the 24 h one, fired the day before). After the cron sent both: the bell rows read "Rappel : votre reservation commence dans 1 h" (place "Espace 1115e - 20:30") and "... commence demain a 19:30" ("Espace 1115e - 16/11 19:30"), the shade bodies "Espace 1115e - 20:30" and "Espace 1115e - 16/11 19:30" (dd/MM led only on the other-day one), and the chips were gone from the list. Both bookings were cancelled afterwards |
| A group Add with stale devices (#3606) | **`PASS`** (Mi inviter half) | `alpha` created a group, then added `delta` and `beta`. Server: `[WELCOME][welcome-send-...] ADDRESSABILITY ... is offline - the inviter sends it no addressed answer` for each offline device (12 own devices at the creation, then each added account's offline devices), 0 `addressed_unsupported`, no 400 on a send. Inviter console (captured for the `beta` add): `[JOIN_PUSH] ... NOT DELIVERED to <device> - the server answered its Welcome offline ...` at warn for each offline device, one `join push -> <device> (addressable when its Welcome was answered)` for the addressable one, then the empty history bundle, no failed request. The `delta` add's console was not captured (its server lines were) |
| Mesh nginx during the `alpha.1` rolling deploy (#3120) | **partial** | `canari-dev-mesh-1` started 17:07:21Z, the first deploy that carries it, and was reloaded 14 times (17:07-17:09Z) for the replica rotation. Its log holds ONE `[error] connect() failed (111: Connection refused) while connecting to upstream` on `POST /api/internal/presence/shared-communities` to social-service at 17:08:08Z (the retiring replica; nginx answered `upstream server temporarily disabled`, i.e. tried the other), and NO `Connection reset by peer`, no `upstream prematurely closed`. No caller logged a failure for that route. The mesh keeps no access log, so the retried POST's final status was not seen, and the retired replicas' own logs are gone: a reset on a replica that no longer exists cannot be excluded |
| Found | defect | media-service booted at 17:07:59Z beside the OLD social-service and logged `ERROR [RETENTION] read (boot) FAILED (social-service answered 404) and nothing is held: conversation uploads are refused (503) until a read succeeds`; social-service's own boot notice at 17:08:10Z got `read (notice) still failing: social-service answered 404` and `did not re-read the retention durations at this boot (HTTP 201, refreshed=false)`. Nothing later in the window says the read succeeded, so media may still hold nothing until the first conversation upload asks again (not tried). Filed, fixed in `1.7.0` and read on production at its deploy ([reading](#the-production-reading-of-2026-11-18-the-170-stable-deploy)) |
| Found | note | `Refresh refused for the NATIVE app: no canari_refresh cookie ... client=1.7.0-alpha.1` at 17:12Z and 17:27Z on dev, from an Android 16 device that was not this sitting's (the Mi was installed at 18:18Z); one device without its refresh header after the update, not explained |

Dev data written: two bookings of `alpha` (cancelled), the group "RD1700 stale add" (alpha, delta, beta, one message-less group), both ids in the harness folder's `WRITTEN-IDS.txt`. End state: the Mi on `1.7.0-alpha.1`, logged in, on the feed, auto-rotate back to ON.

## The web seat and production readings of 2026-11-15 on `1.7.0-alpha.1`

A sitting with NEITHER bench phone (both were taken by other sittings): one web seat of the rig on dev `1.7.0-alpha.1` (build `dev.bacebc1`), and production through the read-only form (`default_transaction_read_only` forced on and checked, aggregates only). Evidence and queries stay in the harness state folder (`sitting-1700a1-web/`).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| The pre-live screen says a suspension before Start (entry deleted 2026-11-16, every half read) | **`PASS` on a web seat, staging PARTIAL** | A rig account with two cuts on record (two fixture rows, deleted afterwards - not two cuts through `/admin/moderation`): the sheet said "Vous ne pouvez plus lancer de live jusqu'au 14 décembre." and in English "You can no longer start a live until December 14.", Start greyed, `[LIVE] standing` logged and no `[LIVE] start`; the control before and after (no rows) offered Start. The phone WebView read is left. |
| Native devices with no push token, production re-read (entry deleted 2026-11-22, read) | **FAIL, filed as a P1** | 0 of 209 active native devices on a build older than `1.6.12` hold no `push_token` row; **25 of 65 on `1.6.12` do** (Android 14 of 43, iOS 11 of 22), none inside the four-minute ladder. Cause not established (defect deleted 2026-11-22, read). |
| The stricter script policy, the web gestures, re-read (entry deleted 2026-11-16, every half read) | **`PASS` (web)** | Image, video, PDF, GIF picker and trombinoscope export: no violation beyond the edge's injected script. |

**Not taken, and why:** the pseudos remainder, the named readers and the live-title carousel need a second and third signed-in account, and the rig's two spare seats (`W6`, `W7`) hold a vault locked by a PIN older than the file's (the product refused both; recovering would reset the account's PIN for every device), so they cannot be used without re-enrolling a device. LEAF-REFRESH-1..4 still have no runner.

## The iPhone 12 readings of 2026-11-15, `1.7.0-alpha.1` (first sitting on it)

`1.7.0-alpha.1` on the iPhone 12 (`gamma`, dev): TestFlight offered `1.7.0 (100700001)` about 80 minutes after the release run went green and the update was taken from the TestFlight app (the installed `1.6.12 (100601202)` was replaced); Settings > A propos reads "Version de Canari 1.7.0-alpha.1". Driven over WDA (`tools/ios-device`), native lines from `pymobiledevice3 syslog live`, the MJPEG stream on port 9100 for the turn frames. The PIN gate came back after the update and was passed with the keypad. Evidence (screenshots, MJPEG contact sheets of three turns, the syslog's `[CanariOrientation]` lines, the server log window) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Reel tabs and action rail, a landscape CanaReel held in portrait (#3537, [entry](frontend/screen-orientation.md)) | **`PASS`** | "Pour toi" and "Recents" spanned x 83-307 pt of a 390 pt screen (centre 195 = the screen's centre) with the rotate button drawn at the right (x 338-393); the rail (heart, comment, send, download, sound) is complete, the author and caption clear of it. Turned to landscape (2532x1170 px) the tabs' centre is the page's centre again and the rail is whole. Cosmetic note, not filed: in portrait the heart's top edge sits a few points above the video's bottom edge at the right (the rail overlays the picture, as on a tall video) |
| A turn holds the old picture until the page is laid out (#3626, iOS half) | **`PASS`** for the hold and release; the iPad-like resize **stays owed** | Three forced turns through the reel's rotate button, the syslog printing for each `turn N: 390x844 -> 844x390 pt, the old picture held until WebKit has its new layout on screen`, then `the page is at the new width` and `new layout on screen ... old picture released` at 408, 402 and 373 ms (the page's width at 396, 382 and 363 ms); no `ERROR`, no `released WITHOUT`. The MJPEG stream of the turns back and forth (contact sheets) shows the landscape layout whole until the turn, then the OLD picture counter-rotating inside its black corners (the held snapshot), then the new layout at full size: no frame with the old layout at its old size beside black. A fourth turn (the reel viewer closed while landscape) logged only its release line, at 1041 ms, the begin and "page is at the new width" lines being absent from the capture: not read as a pass or a fault, and no frames were recorded for it. A Split View or Stage Manager resize needs an iPad: it stays owed, and the `... with no rotation (a window resize) - not held` line was never printed |
| A booking reminder's wording and chip day (#3620) | **`PASS`** | Three dev bookings of `gamma` in "Banc 163 espace BDE" (the first free space), reminders 15 min, 24 h and 24 h. Before they fired the list chips read "Rappel 19:45" (same day), "Rappel Auj. 20:00" (the 24 h one, firing the day before) and "Rappel Dem. 20:00" (the booking two days out). At 19:45 the bell row read "Rappel : votre reservation commence dans 15 min" over "Banc 163 espace BDE - 20:00"; at 20:00 the 24 h one read "Rappel : votre reservation commence demain a 20:00" over "Banc 163 espace BDE - 16/11 20:00"; each fired chip was gone from the list at the next look, the third kept "Dem. 20:00". The push banners were not read: the app was in the foreground |
| A group Add with stale devices (#3606), iPhone inviter | **`PASS` for the server half and for "no 400"; the inviter's own console line is NOT READ** | `gamma` created a group on the phone and added `alpha` (ten enrolled devices) at 19:44: the group shows "Canari Test Gamma a ajoute Canari Test Alpha au groupe". Dev's delivery service, read over the read-only log window for 18:43-18:46Z: 13 `[WELCOME] ... ADDRESSABILITY` lines, 3 "is addressable" and 10 "is offline - the inviter sends it no addressed answer", **0 `addressed_unsupported`** in the window. The `[JOIN_PUSH] ... NOT DELIVERED` line is a page console line: the syslog does not carry the WebView console and the in-app log export (2.1 MB, saved to Files) hung Files' Quick Look when searched, so the line was not read; the Mi inviter's reading of the same rule stands. The absence of `POST /api/mls/send -> 400` is the server's count, not the phone's network panel |
| A reply swipe along a thumb's arc, a RECEIVED bubble on WebKit (#3605, entry closed 2026-11-16) | **`PASS` (6 of 6)** | Not in the brief, taken because the entry's last failure was this exact cell and #3605 is in `alpha.1`. A W3C touch sequence of ten moves on a text bubble of `delta` ("nd ping ..."), 110 pt to the right: drift 45, -45, 60, -60, 45 and -45 pt each staged exactly one "Repondre a Canari Test Delta" bar with its cancel (the page did not scroll instead); a straight 110 pt stroke did too. On `1.6.12` the same arcs staged 0 of 5. The strokes after the first ran with the composer focused by the previous reply's staging, the reply cancelled between strokes |

**Bench notes (iPhone).** The system language of this phone is English, so a Files picker and Quick Look read "On My iPhone", "Save", "Search". The in-app log exported to Files cannot be read from the workstation: Quick Look's text view of a 2 MB file stopped answering (WDA taps and a scroll-indicator drag did nothing, the screenshot never changed) and only a `terminate` of the Files app freed it. A smaller export, or a log viewer in the app, would give the iPhone's console lines. `ios.mjs`'s keyboard guard refuses taps on Quick Look's toolbar (it believes a field has focus): `--no-guard=<reason>` passes it. The reel's rotate button answers a coordinate tap much faster than `tap <text>` (a `tree` call each, about 5 s on that screen), which the MJPEG timing needs. The page showed "Connexion lente" twice during the sitting (after the app came back from Files, and while an empty group was being created, which took about 25 s on "Creation en cours"): not measured, not filed.

**Taken from the plan's "readings owed" and left on purpose:** every row that needs a second account to send, a second seat (the harness Chrome slots were in use by other sittings), a hardware key or an ear, the F1 bench build, and the iOS 16 device. Nothing else was read on this build.

Dev data written: three bookings of `gamma` in "Banc 163 espace BDE" (the 15 min one is in the past, the two 24 h ones on 2026-11-16 and 2026-11-17 stay, to be cancelled by the next sitting), the group "Groupe 1700a1" (`gamma`, `alpha`). A log export `canari-log-1.7.0-alpha.1-20261115-1952.txt` sits in the iPhone's Files "On My iPhone". End state: the iPhone on `1.7.0-alpha.1`, signed in as `gamma`, on a DM thread.

## The iPhone 12 readings of 2026-11-15, `1.7.0-alpha.1` (second sitting)

`1.7.0-alpha.1` on the iPhone 12 (`gamma`, dev), driven over WDA (`tools/ios-device`), native lines from `pymobiledevice3 syslog live` (filtered captures, stopped at the end), the dev server's logs read-only, `gamma` and `delta` on the rig's web seats W4 and W5 (`delta` with a fake camera). Cleanup first: the two 24 h bookings of `gamma` (2026-11-16 and 2026-11-17) in "Banc 163 espace BDE" were cancelled. Evidence (screenshots, syslog captures) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| The live card stops off screen and in the background (entry closed and deleted) | **`PASS`** | Counted from the server's request log, not from a console the store build does not give: the phone's `GET /api/lives` lines stopped while the card was off screen and while the app was in the background, and resumed when it came back. The entry's every half is now read, and it is deleted |
| A first message from someone with no conversation (entry deleted 2026-11-16, every half read) | **`PASS` for the group variant only** | A group minted by `delta` with `gamma` in it: `[CanariNSE] outcome=fallback cause=group-absent;direct=mls-refused` (the phone has no record of the group), the banner is the generic group one, and a tap on it opened the new conversation in the list. The DM from an account with no conversation is not stageable (four bench accounts, all paired); see the defect filed below for what the conversation's first line said |
| Openings: a booking space, a validated event, the bell at "Rien" (entry closed 2026-11-16) | **`PASS` (3 of 3)** | `delta` (BDE Fictif, permissions raised to 225 for the sitting, reverted to 128) listed a space and validated an event: both banners arrived on the phone (the app in the background), each opening a tap on its own target. With `gamma`'s bell at "Rien" the opening was written, the push withheld (no banner) and the bell page lists it. `engagement_push_days` of `gamma` was reset to 0 first so the daily cap of three did not mask the push (the cap explanation of the Mi sitting 7) |
| The card's reminder bell after #3576 | **`PASS`** | A form of BDE Fictif opening 21:08 local: the opening card shows the bell control, the choice taken on the card is the one the bell page shows |
| Sharing, a finger tap on the banner ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **`PASS` through the app row** | Safari, "Canari" from the share sheet's app row: `share extension launched, intent=false`, `opened with 1 item(s), intent=false, send_message_intent=false, suggestion=false`, `share notification posted`; a finger-like tap on the banner (`hold` then `tap`) logged `share banner tapped - the share is imported on activation`, `share imported (share ready)`, and the "Envoyer a..." picker opened on the item. **The suggestion-row path was NOT observed in this capture**: no extension launch with `intent=true` or `suggestion=true` appears, so the P2 entry stays as it is and its cause is still unread |
| Call noise, the `unavailable` WARN and `ns_fallbacks` (entry closed 2026-11-16) | **PARTIAL: the mechanics read, the console lines NOT read** | A dev call with `delta` (W5): the switch ON, the speaker button, a 12 s lock survived, then hung up. The syslog carries no app console, and the only `unavailable` lines in it are the system's own (`GenerativeModels`, `suggestd`), which are not the app's WARN. The in-app log exported to Files (24539 lines) could not be searched from the workstation: Quick Look's text view of a log that size does not answer to WDA. Nothing is claimed about `ns_fallbacks` |
| A 13 MB attachment, kill with a file queued | **NOT TAKEN here, READ in the [third sitting](#the-iphone-12-readings-of-2026-11-15-170-alpha1-third-sitting)** | Time went to the rows above and the two that failed to read |
| The native caches sealed at rest, App Group half (entry deleted 2026-11-17)) | **NOT TAKEN here, PARTLY READ in the [third sitting](#the-iphone-12-readings-of-2026-11-15-170-alpha1-third-sitting)** | Needs a device backup read through `Manifest.db`; not started |

**What the pushes of the sitting showed.** Twice the delivery service's Welcome frame reached the app with `[CanariPush] ... isWelcome=1 NOT acted on - outside the background allowlist` (the designed behaviour for a Welcome in the background); the NSE outcomes were `server-content` for every ordinary message and `fallback` only for the two group-absent ones above.

**Bench notes.** The Files Quick Look overlay of a 2 MB+ log cannot be closed over WDA (its close button turns to "Cancel" and stays), and a relaunch of Files reopens it: `terminate` Files and do not open a log that size again. A shorter export, or a viewer in the app, would give the console lines the syslog cannot. `tapText` logs the typed keypad digits to stderr, so a PIN script must redirect stderr.

Dev data written (all in the harness's `WRITTEN-IDS.txt`): a booking space, two events, a form with its post, a live (ended), the group "I1700b nouveau groupe" (`gamma`, `delta`); the temporary permission raise of `delta` was reverted. End state: `1.7.0-alpha.1`, signed in as `gamma`.

## The Mi 9T readings of 2026-11-15 on `1.7.0-alpha.1`, second sitting

`1.7.0-alpha.1` (versionName 1.7.0, versionCode 100700001, the Play tester build, dev estate) on the Mi 9T, the `alpha` account. Web seats used: beta (`W2`, restarted with Chrome's fake microphone for the call) and alpha's two seats; the other two accounts' seats were not touched (another sitting held them). Evidence (screenshots, logcat, the notification dumps) is outside the repository. The shade of this phone carries the owner's own apps' notifications: none of it was read into any note.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Every menu: the hardware back and a reload on a section (entry deleted) | **`PASS` for the back; the reload read, and a sign-out found** | From the dashboard hub a tap on "Boutique" then on "Formulaires": the hardware Back returned to the hub each time. A `location.reload()` of the WebView on `/forms` came back on `/forms`; **a tap on a bottom tab a minute later signed the account out, twice in two tries** - re-read the same evening with the console and the network captured: **NOT A SESSION DEFECT**. The reload re-armed the PIN gate (vault path off), and the tap at the "Discussions" tab's place landed on the gate's own "Se deconnecter" drawn over it; no request answered 401 or 403. The P2 is closed, and the native sign-out line now names its cause ([sessions](sessions.md#a-sign-out-names-who-decided-it-2026-11-15)) |
| The call survives the app leaving the screen, Back at the root (#3544, entry deleted) | **`PASS`** | Beta dialled the alpha account from a seat with a fake microphone; the call was accepted on the Mi (the microphone prompt came up, `RECORD_AUDIO` having been revoked by the earlier sitting: "Lorsque vous utilisez l'appli"), `CallForegroundService isForeground=true types=0x80`. On the feed (a root tab) the call banner showed; the first Back was taken by the WebView history (the session had walked ten pages), the second logged `Back at the root with no history on API 36 - moving the task to the background`: same process id, the foreground service still up, the seat's timer still running; the app brought back to the front showed the call banner, hung up from it, service gone (no `isForeground=true` left) |
| The push of a request to republish a post, the tap landing (entry and the P3 defect deleted) | **`PASS`** | App killed (`am kill` from the background), beta's association "Fanfare Fictive" asked to relay one of alpha's posts: the shade row "Fanfare Fictive demande a relayer votre publication", the group expanded and the ONE row tapped, PIN gate, then the unlock typed WITHOUT any navigation of the rig: the app stood on `/notifications/requests` ("Demandes de republication") with both requests listed. The first row of the sitting (a second association) was lost to the rig's own unlock, which navigates to `/chat` first, so it counts for nothing. The push is raised once per (post, association): a withdrawn and re-asked pair rings nothing, hence the second association. The earlier sitting's "landed on the feed" is not reproduced on a build carrying #3584 |
| CanaReels "Voir plus", three-button navigation (entry closed 2026-11-16) | **`PASS` (part)** | A 125-character caption clamps to two lines with "Voir plus" over the seek slider (CSS px 800-814 against 828-860), toggling to "Voir moins" and back; the 114-character reel of the iPhone sitting does not overflow on this phone. The inset reads 49 px with the bar (24 px on gestures), never 0. Two seek taps moved the video, a tap at 88 percent of the line did not |
| Sharing into Canari, the suggestion row ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **`PASS` (part)** | The chooser lists three Canari conversations as direct-share targets; picking the person opens Canari on "Envoyer a..." with that row highlighted |
| The stricter script policy, Mi gestures (entry deleted 2026-11-16, every half read) | **`PASS` (part)** | 0 `securitypolicyviolation` events across the chat attach menu, the GIF picker, the reel viewer and its comments, and seven routes |
| Overlays, a report dialog and a picker over a sheet over a viewer (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **`PASS` (part)** | The GIF picker and the comment report dialog each draw above the comment sheet and the reel viewer |
| Follow suggestions, the onboarding banner (entry deleted 2026-11-16, every half read) | **`PASS` (part)** | With the account under five follows the Pour toi tab draws "Suivez des comptes pour remplir votre fil" and a row of person cards |
| A HISTORY ask answered "I hold nothing", the in-session join through the deep link | **NOT READ** | Not staged: the first needs a third account joined after the history, the second an invite link only a free web seat can make, and dev links do not open the Android app (history [entry](protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18), join [entry](protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18) |
| "Seeds mirrored" (an old APK), campus trends | **NOT TAKEN** | No old APK of the right age was found on disk for the mirror reading; the trend crossing cannot be staged with four bench accounts |

**Bench notes.** The rig's `unlock.mjs` navigates to `/chat` before it asks for the PIN, so it cannot be used when the question is where a notification tap landed: `pin.mjs --device A1` types the PIN and leaves the route alone. The three-button navigation was set with `cmd overlay enable com.android.internal.systemui.navbar.threebutton` and put back with the gestural overlay; the activity restarts on the PIN gate each time.

Dev data this sitting wrote (also in the harness folder's `WRITTEN-IDS.txt`): one personal post of alpha, two republication requests of beta's associations (declined on the phone), one caption edit of an alpha reel (restored) and one comment of beta on it (deleted), three association follows of alpha removed and put back.

## The iPhone 12 readings of 2026-11-15, `1.7.0-alpha.1` (third sitting)

`1.7.0-alpha.1` on the iPhone 12 (`gamma`, dev), driven over WDA (`tools/ios-device`), native lines from `pymobiledevice3 syslog live` (stopped at the end; the Canari, NSE and push lines kept, the rest of the 690 MB capture deleted), `delta` on the rig's web seat W5. Two readings only, the two halves one iPhone can stage. Evidence (screenshots, the filtered syslog, the manifest reading) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| A 13 MB attachment, the app killed with the file queued (iPhone half of a former entry, now deleted: its Mi 9T half was read on 2026-11-15) | **`PASS`: the queued file survived the kill and was sent** | A 13 631 488-byte file (13,6 MB in Files) chosen through "Tous les fichiers", the Wi-Fi switched OFF from Settings (no SIM, so no link at all), then "Envoyer": the bubble read "En attente de connexion - nouvel essai automatique" with "Reessayer maintenant" and "Annuler l'envoi". The app was ended with `ios.mjs terminate` 24 s after the send and relaunched. Once the Wi-Fi was back and the PIN gate passed, the same bubble was in the conversation reading "Envoi 2 % - 384 Ko sur 13 Mo", then "blob13.bin 13 Mo", with no `upload_error` anywhere: the bytes were still in the outbox's IndexedDB after the kill, so the evicted-blob branch did not occur. Seen on the way: the progress went from 2 % to 50 %, then read 6 % and climbed again to 84 % and the sent state (one attempt restarted at about half, cause not read: the store build has no console), and the upload ran at roughly 40 to 65 KB/s on the bench Wi-Fi, about 5 minutes from the relaunch to the sent state |
| The native caches sealed at rest, App Group half: (c) and (d) | **PARTLY READ: (d) READ for `graine_seeds.json` in the data directory; the App Group files NOT read; (c) for the group NOT read** | `pymobiledevice3 backup2 backup` (device backup encryption off, run twice, the second with the app killed and a push just handled) and its `Manifest.db` read on the workstation. **Data directory:** `graine_seeds.json` EXISTS (15 796 bytes, pulled over house_arrest, first bytes `CNSEAL1`) and is ABSENT from both manifests, while `mls.bin` (1,8 MB), `push_context.json` and `graine_seeds.lock` are PRESENT: that file carries `isExcludedFromBackup`, the two that must not do not. **App Group:** the manifests list `mls.bin`, `push_context.json` and `graine_seeds.lock` and carry neither `graine_seeds.json` nor `fcm_message_cache.ndjson`, but nothing proves they EXISTED in the group at backup time: house_arrest does not serve the group, a store build has no `bench_native_store`, and the second backup came after the push had woken the app, which booted and drained the cache. The syslog does show the NSE writing it with the app killed (`writeFcmCache: messageId=... groupId=...`, `outcome=decrypted`), then the app's boot logging `drainAppGroupFcmCache: 1 entry/entries carried over` and `backupExclusion: 2 cache file(s) excluded`: the code path ran, the flag itself was not read in the group. The injection of the killed-app message was read: the conversation list showed its text (a DM from `delta` sent while the app was killed). Not read: the `cs1:` header of `fcm_message_cache.ndjson`, the `isExcludedFromBackup` flag of the two group files, and the hardware-key list |

**What would close the App Group half.** A file the manifest lacks proves nothing unless it is known to exist. Either a bench build (it has `bench_native_store list`, which reads the group), or a backup taken between the NSE's write and the app's boot: the push wakes the app within the same second (`didReceive` at 22:12:08.30, the drain at 22:12:08.47), so no backup fits in that gap and the bench build is the way.

**Bench notes.** (1) A file reaches the iPhone's "Sur mon iPhone" without a store or a cable-served folder only through Safari: `python -m http.server` on the workstation, `ios.mjs url http://<workstation>:8123/file` (an `http` URL opens Safari), then "Download"; it lands in the picker's Downloads. `pymobiledevice3 afc push` into `/Downloads` is NOT surfaced by Files (the `blob*.bin` files already there never appear). (2) **The PIN gate needs the server**: with the Wi-Fi off the keypad answers "Impossible de contacter le serveur", so a relaunch cannot be read offline, and a second terminate-and-relaunch was needed after the Wi-Fi returned (the web view kept its offline verdict). (3) A script that types a PIN reads it through the rig's `accounts.mjs` and taps by element rectangle (`flatten` of the tree), and prints nothing of it. (4) `pymobiledevice3 backup2 backup` takes about 30 s and 330 MB on this phone, and `backup2 encryption` answers `off`. (5) Git Bash rewrites a leading `/` argument: `MSYS_NO_PATHCONV=1` for the device path of an `afc` command, a `F:/` path for the local one, and `bun` needs `F:/` paths too.

Dev data written (all in the harness's `WRITTEN-IDS.txt`): one message from `gamma` to `delta` carrying a 13 MB file, one text from `delta` to `gamma` sent while the phone's app was killed. End state: `1.7.0-alpha.1`, signed in as `gamma`, Wi-Fi on.

## The web rig readings of 2026-11-16 on `1.7.0-alpha.2`

A web-only sitting on dev `1.7.0-alpha.2` (build `dev.9ca790c`): the rig's three spare seats W6 (alpha), W7 (beta) and W8 (gamma) as three signed-in accounts, plus production and dev through the read-only form (`default_transaction_read_only` forced on and read back, aggregates only). No phone and no seat W1-W5 was touched. **Seats:** W6 and W7 held a vault locked by a PIN older than the file's (the product refused both); they were NOT recovered (that resets the PIN for every device) but made NEW devices with `newdevice.mjs` ([README](../../tools/cross-client-harness/README.md#running-it) - "re-enrolling a spare seat"), the abandoned ids purged. W8 unlocked as it was. Evidence (console captures, the drill's ndjson, scripts) stays in the harness state folder (`sitting-1700a2-weball/`); every dev write is in its `WRITTEN-IDS.txt`.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| "Modifier les pseudos", the remainder [entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning) | **(1), (4) community half, (6), (7) with a third member, (8) PASS; (5) LEFT** | A third seat closed during a set, a reset and a second set converged from the log; a community set against a target who blocked the setter answered "Impossible : un blocage existe entre vous et cette personne."; a reported community nickname was listed in `/admin/moderation` with its text and lost the text once changed; a blocked setter's nickname read "Un pseudo que vous ne voyez pas est defini pour vous" on the target while a third member still read it, and the target's reset cleared it on both other seats; sign-out left no `canari_nicknames:*` key. (5) needs a build older than the web's |
| A HISTORY ask answered "I hold nothing" [entry](protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18) | **PASS (web half)**, Mi half left | One ask per member and one `holds nothing ... recorded` per answering device in the joining session, then no `asked` line for that community at a true cold start; answerers were other devices of alpha and gamma, not a web seat that joined after the history |
| The checkpoint every commit awaits (entry deleted: every half is read) | **LEAF-REFRESH-3 PASS (by hand); 1 and 2 PASS, 4 PASS-DIRTY on the runner's own narration gap, in [the leaf-refresh rows](#the-leaf-refresh-rows-on-the-web-rig-2026-11-16-170-alpha2-then-alpha3-dev-builds-dev9ca790c-and-dev68983e3)** | A refresh with the third seat closed: epoch 6 to 7, one `[COMMIT]`, the seat reopened read both texts once, no `[WELCOME]`; the runner `leaf.mjs` then read -1, -2 and -4 |
| The live seen-cipher mark ([entry](backlog.d/reading-owed-the-live-seen-cipher-mark-written-at-the-checkpoint.md)) | **NOT REPRODUCED (3 runs), cause unproven** | TAB-3b's shape on two small seats read 0 accusation lines; the order `processIncomingMessage` (checkpoint) then `noteFrameConsumed` is the candidate window |
| The organiser alert for a payment over capacity ([entry](#the-readings-of-2026-11-23-180-alpha4-mi-9t-the-live-sheets-camera-sentence-the-switch-the-bell-the-mute-the-group-creation-log)) | **NOT TAKEN: cannot be** | The switch is a compiled `false`; no Lydia, no money. The flip pull request is owed |
| Campus trends ([entry](backlog.d/reading-owed-campus-trends-and-the-daily-cap-wp-8-wp-10-and-the-quieter-batch.md)) | **STAGED, NOT FIRED** | Two dev posts sit one reaction below `TREND_THRESHOLD`; the next like crosses; it rings the phones' accounts, so a phone sitting fires it |
| Native devices with no push token (entry deleted 2026-11-22, read) | **Server half read; the fix itself waits for the stable** | Production still `1.6.12`: 27 of 73 `1.6.12` devices tokenless, all born since the deploy; older builds 0 of 205. Dev: both `1.7.0` devices hold a token, `[PUSH_COVERAGE]` names the pre-fix builds |
| The institution's spaces and public ([entry](backlog.d/reading-owed-an-institution-chooses-each-post-s-spaces-and-public.md)) | **Web half re-read; reel path NOT reachable on the web** | The composer's picker, hints and chip again; a post staged for the phones |
| The pre-live screen says a suspension (entry deleted 2026-11-16, every half read) | **PASS on the web (the `/admin/moderation` staging, French and English, console lines); phones: English and console lines STILL OWED** | Two real cuts, strike 1 warning and strike 2 suspension; the sheet in French and English; the control after |
| A deploy's 502/503/504 ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)) | **Web half PASS** (host restart, NOT a deploy; the true deploy drill and the phone half stay OWED) | 257 texts every 3 s across a 2-minute 502: "En attente du serveur..." then "En attente...", no failure state, all 257 on the watcher once; phones and a true deploy owed |
| Follow suggestions, "Suggestion" post (entry deleted 2026-11-16, every half read) | **PASS (web)**, staged for the phones | "Suggestion" and Suivre in Pour toi, none in Campus |
| Openings for followers (entry closed 2026-11-16) | **Nothing web-side owed** | The production booking-space re-read could not be taken (that read was unavailable) |

**Dev data written** (all in `WRITTEN-IDS.txt`): the group and communities of the pseudos and history readings, two live broadcasts and their two cuts (deleted), three reports, two blocks (lifted; they deleted alpha's follow of beta, re-created), the trend and suggestion probe posts with synthetic reaction keys, one institution post, the drill's texts. **Left in place on purpose for the phone sittings:** the trend probes (two posts), the suggestion probes (two posts) and the institution post (ids in `WRITTEN-IDS.txt`).

## The iPhone 12 readings of 2026-11-16, `1.7.0-alpha.2` (the all-entries sitting)

`1.7.0-alpha.2` (TestFlight, build `100700002`) on the iPhone 12, `gamma` on dev, driven over WDA (`tools/ios-device`); the second account was the `delta` web seat (W5, an idle seat left from the earlier iPhone sittings: every port of W1-W5 already had a Chrome, none was started or stopped). Evidence is outside the repository (`iphone-all/` of the harness folder).

**A way to read the page console of a store build (read 2026-11-16).** The in-app log is persisted by `appLog.ts` in IndexedDB (`CanariDBLog`), inside the app container that `house_arrest` serves, so `pymobiledevice3 apps pull` takes the sqlite file and its WAL and the lines decode on the workstation: `bun tools/ios-device/applog.mjs <out.txt>` (its first run prints the database directory to pass as `--db` next time, which skips a 30 s scan). 24 262 lines came out, the whole ring. It replaces the Settings > About export read in Files Quick Look (which hangs on a 2 MB text). The limit: the ring is written in batches, so the newest minutes are not on disk yet (a 34-message send loop left 4 of its lines in the file).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Call noise, the `unavailable` WARN and `ns_fallbacks` (iPhone console half, entry closed 2026-11-16) | **`PASS`** | Read from the pulled log, for the two calls of 2026-11-15 with the switch ON (`1.6.12-alpha.2` at 12:56 and `1.7.0-alpha.1` at 21:24, phone local time): `switched ON by the user`, `building the RNNoise pipeline`, `AudioContext running` (second call), `worklet ready (context running, clock date)`; the end lines `ns=on ns_fallbacks=0 frames=5000 cost_ms_per_frame=0.611 realtime_pct=6.1` and `ns_fallbacks=0 frames=9500 cost_ms_per_frame=0.455 realtime_pct=4.5`, and `[CALL_REPORT] ... phase=end ... ns=on ns_fallbacks=0 enc_frames=5520`. No `unavailable (` line of the noise suppression in the whole ring. The iPhone's half of the entry is read |
| A group Add with stale devices (#3606), the inviter's console line | **`PASS`** | The same log holds the 19:44 add of `alpha` by `gamma`: `[JOIN_PUSH] ... NOT DELIVERED to <device> - the server answered its Welcome offline ...` at WARN for each offline device and `join push -> <device> (addressable when its Welcome was answered)` for the addressable ones |
| The pre-live screen says a suspension before Start, phone WebView half (entry deleted 2026-11-16, every half read) | **`PASS`** | Two fixture rows in `live_cuts` for `gamma` (strikes 1 and 2, cut 3 days and 1 day before, not made through `/admin/moderation`), then composer, "En direct": "Vous ne pouvez plus lancer de live jusqu'au 15 décembre." with "Réessayer", "Démarrer le live" greyed (screenshot). With the rows deleted the same sheet offered Start with no line. The `[LIVE] standing` console line was not on disk when the log was pulled, so it is not claimed |
| A deploy's `502`/`503`/`504` is "not now", DM half ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)) | **PARTIAL** | The dev job of `release.yml` run `43768081052` was re-run (23:34-23:40Z) while the phone sent 34 numbered texts to `delta` in a DM, one every 16-32 s: every send went through (the driver's log records no error for any of the 34; the label sweeps and the `delta` seat's one-copy count were read live and are NOT kept in the evidence folder, so they rest on the sitting's notes), and the phone logged two gateway reconnects (`4 pings without server response - closing zombie connection`, `Reconnecting...`, `Connected` in 1 s) at the restart. **The edge never answered a 502/503/504**: a probe of `/api/version` every 4-6 s read 200 for the whole deploy window (88 of 88 samples between 23:33Z and 23:42Z; one curl failure, `000`, at 00:09:47Z, half an hour after it), so the "not now" path itself was NOT exercised, and the salon half and the Mi 9T were not taken. A first loop (a bug of mine: it typed without focusing the composer) and a second concurrent one sent about 30 stray texts during an earlier re-run (23:20-23:26Z); they are in the DM |
| A share, the suggestion row ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning), the P2 since deleted) | **REPRODUCED on `1.7.0-alpha.2`** | Safari on a plain page, Share, the row of four conversations drawn with the Canari badge, a tap on "Canari Test Alpha": the sheet closed, the syslog (filtered on `CanariShare`, `intent`, `suggest`, 437 lines) holds no Canari line at all (the extension did not even launch), no notification card in Notification Center, and Canari opened by hand offered no picker. One attempt on this build; the P2 stands |
| The composer stands still while the keyboard rises (entry closed 2026-11-25 on `1.8.2-alpha.1`) | **STILL NOT CLEAN** | WDA's MJPEG stream (9.5 frames/s here, a frame every 105 ms) while tapping the field of a group: one frame shows the keyboard half up, the native "+" at its raised place and NO web composer field, the next has everything settled. The shape of 2026-10-11 (the web layer behind the native "+") is shorter, at most two frames of a 105 ms cadence, but still there. The stream's cadence is too coarse to give a duration |
| A reel, "Voir plus" and the seek line | not retaken | The iPhone half was already read; the far-right seek tap and a zero-inset phone are Mi-side |
| Stricter script policy, iPhone gestures | **NOT READABLE** | `securitypolicyviolation` is not a console call the app log hooks, and a store build's WebView is not inspectable; no iOS 16 device exists |
| The camera preview for a real take | **NOT POSSIBLE** | The "En direct" camera preview is black: the lens is still covered, so no real-content take exists on this phone |

**Not taken in this sitting, and why.** Birthdays (the morning notice and the next-day ring are read by the morning tick, which cannot be forced), an institution reel and its edit form (no staging account other than `gamma`, who is the global admin and was not used for a reel upload), the "Suggestion" post in Pour toi (a third account has to publish; not staged), the pseudos remainder, the remaining overlays (a comment report needs another account's comment on a reel; the message-actions sheet over a reel waits for CanaReels in chats), a first message from an account with no conversation (none of the four bench accounts is without one and a fifth needs an identity-provider sign-in), the iOS rig adapter (a campaign of its own, target 1.10.0), the iPhone enrolment record (it lives in `cas-test.json`, a file this sitting was not to open), and the F1 readings (see below). The in-dialog dropdown of "Nouvelle discussion" was seen drawn above its dialog with the recent names tappable, a tap on one closed nothing; not a verdict.

Dev data written (all in `WRITTEN-IDS.txt`): about 36 DM texts `DD...` from `gamma` to `delta`, two `live_cuts` fixture rows (deleted), a dev re-run of the release's dev job.

## The leaf-refresh rows on the web rig, 2026-11-16 (`1.7.0-alpha.2` then `alpha.3`, dev builds `dev.9ca790c` and `dev.68983e3`)

The runner the reading "the checkpoint every commit awaits" was missing: `tools/cross-client-harness/archive/leaf.mjs` (table and judges `leafrows.mjs`, pinned by `archive/leaf-selftest.mjs`, phase `LEAF` in `checks.mjs` for -1 and -2) on the two spare Chrome seats W6 (alpha) and W7 (beta); no other seat, no phone, nothing on production. Every fault goes through CDP `Fetch` (`fault.mjs`) and `Network.emulateNetworkConditions` (`net.mjs`); every step waits on a logged fact (a held request, the client's own `[COMMIT] ... resubmission ...: <verdict>` line, the gateway reconnecting, a pane showing a marker). The gate's `[COMMIT]` lines in order are the evidence. Each row mints its own `LEAF<n>-<mark>` group (ledger-owned, deleted through the product on a pass). LEAF-REFRESH-3 (a refresh with a member offline) arms no fault and was read by hand on the same day ([web rig](#the-web-rig-readings-of-2026-11-16-on-170-alpha2)).

| Row | Verdict | What was seen |
| --- | --- | --- |
| LEAF-REFRESH-1, the link cut while a due refresh is submitted | **`PASS`** on `dev.68983e3` (every assertion, both invariant passes, both consoles and the server window clean; on three other runs of the same build `PASS-DIRTY` on the filed creation defect below only) | The owner's ledger was backdated eight days; its trigger text made the refresh commit, whose POST was held before the server, the link cut and the held request failed (it never left: the gate decided nothing). The client wrote `resubmission of the commit from epoch 2: unknown` and kept the stage. The commit POST was then answered `503` unsent with the link UP and the gateway reconnected: in that window the owner's two row-group texts were shown 0 times on the peer while its text in a side group reached the peer. With the 503 lifted the client wrote `resubmission ...: accepted`, the gate wrote one `ACCEPT` (epoch 2 to 3), no refusal, no duplicate, and the trigger and both texts arrived once. The ledger then named epoch 3 as a refresh, dated after the backdating, for a new leaf. The first request never reached the server, so the answer is ACCEPT; the lost-answer shape (DUPLICATE) is DUP-1 and OFF-2 |
| LEAF-REFRESH-2, a reload while the commit POST is held | **`PASS`** on `dev.68983e3` | The refresh commit's POST was held (the gate had decided nothing), the page reloaded (about 250 ms). After it the client wrote `[COMMIT] settling 1 staged commit(s) by resubmission` and `resubmission of the commit from epoch 2: accepted`; one `ACCEPT` to epoch 3, no duplicate, no refusal; the ledger named epoch 3, a refresh, a new leaf. The stage and its record therefore came back from disk |
| LEAF-REFRESH-4, a device of the peer revoked | **`PASS-DIRTY` on `dev.9ca790c`, before the narration below; replayed clean over its recorded consoles, NOT re-run** | W7's own campaign-owned device was revoked with `DELETE /api/mls/devices/...` (200) and, in the same page script, a commit was attempted from it: `403 {"code":"DEVICE_REVOKED"}`, and the gate logged `[COMMIT][...] REJECT device_revoked` for the row's group. W6 was then reloaded: it logged one `[STRAY] <group>... 1 revoked device(s) still hold a leaf - removing` in each of 12 groups (12 distinct groups, none twice), each followed by `is now at epoch N - the revoked leaves are gone from the tree`; the row's group moved 2 to 3 by a commit of W6's own device. Those 11 other groups are real test conversations shared by alpha and beta: the product removed only the revoked device's leaf there. Not re-run because it revokes W7's device and W7 is then re-enrolled by hand; its server window was not read |

**How `PASS-DIRTY` became `PASS`.** The first runs were `PASS-DIRTY` on lines the rig's narration did not cover. Each was classified, and the sentences are pinned (at their level, in their happy spelling) in `leafrows.mjs`: the overlay stack, one `join push ->` per delivered Welcome, the peer's `already in tree ... vouching` and its add-lock skip, the group view settling and its one history ask, the boot's decisions (`[LEDGER]`, `[NICKNAME]`, the `[GRAINE]` reasons for a history not asked), the history requests addressed to the owner's other devices, the delivery crossing's one sentence, and the notification-permission asks of an idle window; on -4 only, the revoked seat's wipe steps and the 403 of the commit it was told to attempt. On the SERVER side the window was dirty too (a `PASS-DIRTY` is also a dirty server window), on routine lines `srvlog.mjs` had never read: the gateway's frame census, a Welcome's addressability, the page's boot reads, an avatar `304`, a push registration's end after a sign-out, and the `seat=` the distribution-group read now prints. They are BENIGN now, each pinned beside its dirty twin (`seat=pending`, an unavailable avatar, a push registration that was NOT ended); a phone install of the bench account without a push token is the leaf rows' own (`ROW_RULES`). **One line is a defect and is NOT narrated**: creating a group sometimes makes the creating device discover it as a placeholder (and once recover it), on `dev.68983e3` and not on `dev.9ca790c` ([chat](frontend/modules/chat.md#between-the-registration-and-the-row-a-creating-group-looked-lost-to-the-connection-sweeps-2026-11-16), fixed by #3666 and read below); a run it touched stayed `PASS-DIRTY`, which was its honest verdict.

**Rig facts found.** The server window of a row on the shared dev estate also carries other sittings' sign-outs and deploys: a run overlapped by a release is `VACUOUS` (several were, while `v1.7.0-alpha.3` deployed and `social-service` briefly ran twice). Docker reads a fractional `--since` exactly (measured on the local estate, to the nanosecond), so a fractional instant is not what dropped a `REJECT` line from -4's window on dev: the log's clock is the container's and the instant is the host's, and -4's first gate line follows its start by well under a second. -4 therefore opens its window two seconds early; the other rows of `leaf.mjs` read windows whose first gate line follows their start by seconds, and need no margin. During the cut, a commit POST held at the request stage is released by `fail()`, and one released by `release()` while offline fails by itself: both read as a transport failure. The `newdevice.mjs` re-enrolments of W7 between 01:57 and 02:11Z each wrote a `HEAL-NEW-0` `FAIL` into `results.ndjson` (it reports `sameAccount=false` on a spare seat): those records are a seat being re-enrolled, **not a reading of HEAL-NEW-0**, and no page cites them. Dev data written is in `WRITTEN-IDS.txt` (the row groups, all deleted; the revoked W7 devices).

**The group-creation placeholder, read on `dev.9c109dc` (`1.7.0-alpha.4`, 2026-11-16): `PASS`, entry deleted.** The two spare seats were reloaded past the cache onto the served bundle (`__sveltekit_ndkbj0` to `__sveltekit_7ybmrn`, no PIN gate); every result's `build` names `9c109dcf2`, the fix's bundle, and `estateBuild` `dev.9c109dc` at the start and the end. Five `bun archive/leaf.mjs --row LEAF-REFRESH-1` runs, ten group creations (each run mints the row's group and a side group): all five assertions `PASS`; four runs `PASS` clean, one `PASS-DIRTY`. None of `[DISCOVERY] Placeholder`, `absent locally`, `already in WASM`, `[HISTORY_RECONCILE] no member online` for a new group, or a `[PENDING] N pending invitation(s) to process` line counting the creating seat's rows appears on the owner's seat (W6): the four clean runs carry no unexplained line, and `leafrows.mjs` narrates none of these sentences, so a clean verdict is their absence; the dirty run's console (the only one the runner keeps, `LEAF-REFRESH-1-...T04-48-43-516Z-W6.log`) was searched for each and holds none. The one `[PENDING] 3 pending invitation(s) to process` pair in it is on the peer seat (W7), the invitee, as it must be. **The dirty run shows the window was crossed:** at 05:46:26 on W6 a connection sweep ran while the group was being created and wrote `[Pending] c8c28876... is being created by this device - its 13 row(s) are left to the creation's own Add; any row it does not answer waits for the next sweep` and `[Discovery] c8c28876... is being created by this device - its row is the creation's to write`, the fix's own two sentences, and nothing followed (no placeholder, no recovery). Those two sentences were not in `leafrows.mjs`'s narration, so that run was `PASS-DIRTY` on them only; they are now pinned at `debug` in `LEAF_ROW_NARRATION` (and `leaf-selftest.mjs` judges a run carrying them clean, a placeholder still dirt). The window overlapped in one run of five, so the other four are a negative reading.

## The iPhone 12 readings of 2026-11-16 (second sitting), `1.7.0-alpha.2`: the staged readings, cut short by a sign-out

`1.7.0-alpha.2` (TestFlight) on the iPhone 12, `gamma` on dev, driven over WDA (`tools/ios-device`); the other account was the idle web seat W7 (`beta`, one send). Evidence is outside the repository (`iphone-next/` of the harness folder).

**HOW IT ENDED, FIRST.** The sitting stopped at about 02:00 phone time with the app **signed out** of `gamma`. The PIN gate came up on a WebView reload the app made itself (the log: `App in background` at 01:54:14, then `Initialised in TAURI mode`, `No device key in vault for this account - auto-login impossible` and `Keypad shown` at 01:56:15), and the unlock script that followed ended on MiConnect's "Se connecter". The `[A] logout` line is not on disk (the log ring is written in batches and the pull stops at 01:58:36), so **which tap signed the account out is not read**. The candidate is the known P3 (the gate's one-tap "Se deconnecter" under the tab bar; entry deleted 2026-11-16, every half read): on the iPhone the same overlap holds, the gate's "Se deconnecter" at 127-263 x 761-794 points and the floating tab bar at y 761-844. Signing back in needs the account's identity-provider credentials, which live in `cas-test.json` (not opened, by rule), and the keyboard's AutoFill held no saved password for the identity provider. **The iPhone is left at the Canari login page and nothing more can be read on it until `gamma` is signed back in.** Nothing was uninstalled, TestFlight was not touched, and the bench IPA was not installed (its precondition, a local-stack account, was not met, and installing over a phone with no way back in would have stranded it).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| "Modifier les pseudos", iPhone half, group [entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning) | **`PASS`** | In a group `alpha` created (members `alpha`, `beta`, `gamma`): "Gestion du groupe" > "Modifier les pseudos" opens a sheet listing the three members; `gamma`'s own nickname set earlier from the web shows as "Gam1 / Canari Test Gamma - Defini par Canari Test Alpha" with a reset and an edit control. Set from the iPhone: the pencil on `beta`, the field, "Valider" gave "Bet1 / Canari Test Beta - Defini par Canari Test Gamma". `beta` (web seat) then sent a text: in the conversation the sender's name read "Bet1" on the phone. "Reinitialiser" on `beta` brought "Definir un pseudo" back at once. Dark theme not taken |
| "Modifier les pseudos", iPhone half, community | **`PASS`** | In a community where `alpha` is administrator and `beta`, `gamma` are members: the salon's "Membres" lists `gamma` as "Gam3" (set by `alpha`); the sheet says "Seuls les moderateurs en definissent ; chacun peut effacer le sien", shows "Canari Test Gamma - Defini par Canari Test Alpha" with "Reinitialiser" and no edit pencil for a member; "Reinitialiser" cleared it |
| An institution CanaReel, the publish step on the iPhone ([entry](backlog.d/reading-owed-an-institution-chooses-each-post-s-spaces-and-public.md)) | **`PASS` for the step, `PARTIAL` for the rest** | "Publier" > "Photo/video" opened the system picker over the library (it holds black 3-5 s clips, the lens being covered); one clip attached, with the notice "Une video verticale de 90 secondes au plus est un CanaReel". "Publier en tant que" > "Ecole Fictive": the "Rayon d'action" picker with nothing pre-selected, "Choisissez au moins un espace et un public pour publier." and "Publier" greyed; with "Saint-Etienne" (all its cells) and "Etudiants" ticked the hint reads "Seuls les etudiants des espaces coches et les membres de Ecole Fictive le verront." and "Publier" is live. Published: the card in "Organisations" carries the chip "Etudiants - 5 espaces" with the title "Visible par : ..." naming the five spaces, and the CanaReels viewer carries the same chip in its bottom row, legible on the black. **The edit form was not found**: a reel's card menu offers Partager, Republier (pour mes abonnes), Proposer a une association, the "Epingler pour ..." rows, "Supprimer le post" and "Signaler ce post", and no "Modifier" (the viewer has none either), so no edit form was read; a text post by an institution was not staged before the sign-out. Light theme only; the republished card was not taken |
| The "Entre etudiants" switch and chip, iPhone | **`PARTIAL`** | "Publier en tant que" > "BDE Fictif": the switch "Entre etudiants" with the line "Visible par tout le public de BDE Fictif, personnel et lecteurs nommes compris." (off) and, once on, "Seuls les etudiants et les membres de BDE Fictif le verront. Le personnel et les lecteurs nommes ne le verront pas." (read from the accessibility tree); with a clip attached it published, and the card drew the chip "Entre etudiants". The chip in the CanaReels viewer, the switch in an edit form, and the dark theme were not read |
| The "Suggestion" post in "Pour toi" | **NOT TAKEN** | Signed out before it was staged |
| Overlays: the comment report dialog on a POST comment, and the "Nouvelle discussion" dropdown drawn above its dialog | **NOT TAKEN** | Signed out before either. No defect is filed for the dropdown: it was not read properly in this sitting |
| The alpha.2 rows, the flat versus glass look, the back-arrow controls | **NOT TAKEN** (one observation) | Seen only in passing: the floating glass tab bar draws OVER the lower items of a long card menu (a menu opened from a card low in the feed extends under the bar, "Epingler pour PDIS" and "Supprimer le post" half behind it until the menu is scrolled); not a verdict on the entry |
| A first message from a new contact | **NOT STAGEABLE on dev** | A read-only query of the dev database: `gamma` already shares a direct conversation with each of the three other test accounts that hold a device (`alpha`, `beta`, `delta`). The only other accounts with key packages are two real members' accounts (not used); the 21 seeded "Fictif" accounts hold none, so none can send an end-to-end message. A fifth test account needs an identity-provider sign-in |
| F1 notification tap and the App Group, on the bench IPA (entry deleted 2026-11-16 once its last half was read) | **NOT TAKEN** | The local stack is up (`canari-local-nginx-1` healthy, `:8081`) and the IPA is at `F:/tmp/ios-bench-43773355205/`, but no local-stack account was prepared, and the phone could no longer be signed in to dev afterwards, so installing a differently signed build over it was not attempted. "Bench IPA install over TestFlight refused" is therefore **not recorded: it was never tried** |

**Observations that are not verdicts.** (1) In the group above the first system line reads "Utilisateur inconnu a ajoute Utilisateur inconnu, Utilisateur inconnu au groupe" on the phone, while the lines after it name `alpha`, `gamma` and `beta` ("a ajoute un appareil"): the same symptom as [the notice-ids entry](protocols/history-reconciliation.md#the-acting-device-writes-its-own-notice) fixed by #3657, which `1.7.0-alpha.2` does not carry; seen again here, a group `alpha` created on a web seat, and it is that entry's reading on the next pre-release that settles it. (2) A plain WDA tap on the composer's microphone (a channel with an empty composer) started a voice recording that the trash icon, a swipe left, a second tap on the microphone and a W3C press-and-drag did not stop; it ran 2:09 until the screen was left with the back arrow, which ended it (no note was sent). A held finger is the intended gesture, so this may be an artefact of a synthetic tap that never lifts; it was not retried by hand and is not filed. (3) The WDA focus guard believed a field had focus while none was drawn (a stale element after a sheet closed), so a tap in the lower band needed `--over-keyboard`; typing into a pseudo field needed a tap on the field first (the first `type` read 17 characters in another element and cleared it).

Dev data written (all in the harness's `WRITTEN-IDS.txt`): one group text from `beta` ("In1 nick probe") in the pseudos group, left; the nickname of `beta` set and reset from the iPhone; the community nickname of `gamma` cleared; two reels by `gamma` (an institution's and an association's) published, then DELETED by SQL because the phone could no longer delete them from the card menu.

## The Mi 9T readings of 2026-11-16 on `1.7.0-alpha.4`

`1.7.0-alpha.4` (versionName 1.7.0, versionCode 100700004, the release's `app-universal-release.apk`) on the Mi 9T, the `alpha` account, dev estate. The phone ran a sideloaded `alpha.2` (100700002); `adb install -r` over it succeeded (`firstInstallTime` unchanged, no uninstall, the enrolment and the account survived; Play Protect's "send for a check" prompt answered "Ne pas envoyer"). `a1tester.mjs --tag v1.7.0-alpha.4` ACCEPTED it (the Android job's log prints `Android build targets dev`; the running bundle is `9c109dcf2`, built 2026-11-16T04:26Z). The web seat used was W2 (`beta`, idle, no focus taken) to create one group; no other seat was touched, and the iPhone was not used. Taps went through `cdp.mjs click` and the harness's held-press helper; the Android system dialogs (Play Protect, the file picker) were answered through the Android-MCP selector click, never a coordinate tap. Evidence (screenshots, logcat, the console capture of the upload) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| The PIN gate's sign-out in a top row (entry deleted 2026-11-16, every half read), Mi half | **`PASS`** | The gate came up on its own after the install and after every full document load (a rig navigation re-armed it). "Se deconnecter" is drawn at the top right, 42-72 css px from the top, left 304, 121 wide; the screenshot shows it clear of the status bar. The 436x945 css page has nothing near the bottom edge except the "Deverrouiller" button, so nothing under the bottom tab bar can sign out. It was not tapped |
| The composer's "Plus d'options" and "Entre etudiants uniquement" | **`PASS`** | As `alpha` the composer shows no such control; choosing "Bureau des eleves" in "Publier en tant que" adds "Lier a un evenement valide" and a collapsed "Plus d'options" (`details` closed); one tap opens it on the toggle "Entre etudiants uniquement", OFF. The switch was not flipped by a read I can vouch for (it is a checkbox input and the selector click did not change it), so only the disclosure and the default are read. Nothing was published; the composer was closed |
| A Back to the feed lands on the remembered post, Pour toi, 3 runs ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)) | **`PARTIAL`: the post is right, the place is not exact** | Route: feed scrolled to 1500 css px, a post's author profile, an association from it, the hardware Back twice. The same anchor post came back in all three runs, but 45, 48 and 45 px lower in the viewport than where it was left (its top at -513 before, -468, -465, -468 after; the page scroll box at 1500 before, 1455, 1452, 1455 after). The runs repeat to 3 px. It is not the 226 px of `alpha.2`, and it is more than the "within a pixel" the restore asserts |
| A Back to the feed, Organisations, 3 runs | **`FAIL`, one defect, 3 of 3** | The same route started on the "Organisations" tab (scroll box at 1500, the anchor at -234): every Back returned to `/posts` with the "Pour toi" tab selected and the page at the top (0). The remembered place is not restored on this tab, and the tab itself is not remembered. Filed in the entry above |
| The group Welcome names, a group made by a web seat ([entry](protocols/history-reconciliation.md#the-acting-device-writes-its-own-notice)), Mi half | **`PASS`** | `beta` (W2) created "MIA4-WELCOME-1116" and added `alpha`; the Mi joined from the Welcome and the thread's first line read "Canari Test Beta a ajoute Canari Test Alpha au groupe", also after the app was force-stopped and relaunched. No "Utilisateur inconnu" in that thread. The web seat's own view and the iPhone were not read |
| The header icons | **read on the mobile bar; the desktop bar is not shown** | The Mi draws the mobile bar (publish, search, notifications, "Nos autres sites", the avatar). The desktop bar's three controls (apps, sign-out, avatar) are in the DOM at 0x0, hidden; the mobile bar's apps and avatar controls measure 44x44. The "one centre line" fix is a desktop-bar change and is not readable on this phone |
| A 13 MB attachment, queued offline, the app killed, relaunched (entry), Mi half | **`PASS` for the send, "never goes back" NOT read** | A 13 631 488-byte `.bin` chosen through "Tous les fichiers" in the group above. Wi-Fi OFF (`svc wifi disable`; no SIM), "Envoyer": the bubble read "En attente de connexion - nouvel essai automatique". The app was force-stopped 15 s later and relaunched with the Wi-Fi back; after the PIN gate the file was sent. Console: `[OUTBOX] payload read in 92 ms (13631488 file bytes)`, `uploadResumably: ... new session`, `[UPLOAD-RESUME] session ... opened: 13631504 bytes`, `round 1: 13631504 bytes committed in 8536 ms (1597 KB/s), 14/14 part(s) held`, `completed`, `[OUTBOX] ... sent`. The figure was not watched while it ran after the relaunch (the bytes went in one round), so the bar never going back is NOT read on this run |
| The same file, the Wi-Fi cut once mid-upload | **`PASS`** | Sent with the Wi-Fi on, cut 3 s later for 12 s, then back on: `round 1: 1048576 bytes committed in 12315 ms (85 KB/s), 1/14 part(s) held`, `attempt ended (UploadNetworkError, no answer) - session kept for the next attempt`, `transient failure (attempt 1)`, `Flush skipped - offline` twice; on reconnect `resuming ...` then `[UPLOAD-RESUME] session ... resumed: the server holds 3/14 part(s)` (k = 3 > 0), `round 1: 10485776 bytes committed in 7503 ms (1398 KB/s), 14/14 part(s) held`, `completed`, sent. One read of the bubble during the resume said "Envoi 51 % - 6,7 Mo sur 13 Mo". On this phone and this Wi-Fi the link rate is 1.4 to 1.6 MB/s (the 85 KB/s round is the cut one), so nothing here reproduces the iPhone's 40 to 65 KB/s. Logcat does NOT carry the app's console: the `[UPLOAD-RESUME]` lines were read over CDP (`Runtime.consoleAPICalled`, which replays the buffer on attach) |
| The front-camera CanaReel take left last time [entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning) | **`PASS` for the take; the editor only opened** | The composer's "Ouvrir la camera" (this time neither lens was covered: both drew a real scene), "Changer de camera" to the `user` lens (720x1280), the shutter held 4 s through the harness's held-press helper: a 4.02 s 720x1280 video, then the review with its edit and discard controls and "Suivant". "Modifier la photo ou la video" opens "Modifier la capture" with text, emoji, draw, erase, undo and trash tools; none was exercised and "Suivant" was not taken. The discard asks "Abandonner cette capture ? Elle ne pourra pas etre recuperee." with "La garder" and "Abandonner" (read, taken). Camera, then composer, closed; nothing published |

Seen on the way: a full `nav` of the WebView re-arms the PIN gate (the vault path is off), and the hardware Back then left the app on a stale `/settings` document, so the route measurements went through in-app links only; the chat list's rows sit under an open conversation, so a text click on a row name opened another conversation twice (a DM with `gamma`, a group) before the file was sent: the 13 MB file was removed from that composer before any send, and nothing went to `gamma`. The Android-MCP keyboard (`AdbKeyboard`) is the phone's default input method.

Dev data written (all in the harness's `WRITTEN-IDS.txt`): the group "MIA4-WELCOME-1116" (by `beta`, `alpha` added) and two 13 MB file messages from `alpha` in it, all deleted with the group through the product; the file was removed from the phone's Download folder. While cleaning up, four `adb logcat -v time` processes of this workstation were stopped with one command; one was this sitting's, the other three are unattributed (stale, or possibly another sitting's).

## The both-phones readings of 2026-11-16 on `1.7.0-alpha.4`

Mi 9T (`alpha`, `1.7.0-alpha.4`, console over CDP through a small logger kept outside the repository) and iPhone 12 (`gamma`, TestFlight `1.7.0-alpha.4`, WDA; the console read afterwards from the persisted in-app log with `tools/ios-device/applog.mjs`), dev estate. Evidence (console captures, `dumpsys audio`, screenshots) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Call noise suppression, a call between the phones (entry closed 2026-11-16) | **`PASS` on both** | `alpha` dialled `gamma` (header menu, "Appel audio"), the iPhone accepted. Switch ON on both phones mid-call. Mi: `worklet ready (context running)`, ticks `ns=on`, end `ns=on ns_fallbacks=0 frames=3000 cost_ms_per_frame=1.323 realtime_pct=13.2`; `dumpsys audio` `MODE_IN_COMMUNICATION` and the earpiece before and after, `MODE_NORMAL` after the hang-up. iPhone: switch value 1 ("Couper la reduction du bruit"), `worklet ready`, end `ns=on ns_fallbacks=0 frames=3500 cost_ms_per_frame=0.486 realtime_pct=4.9`, no `unavailable (` line in the ring (23 675 lines). The speaker button could not be read ("Haut-parleur" never drew; the button read "Ecouteur") and no lock was taken in this call, the earlier sittings having read both |
| Rotation, the reel pager on the iPhone ([entry](frontend/screen-orientation.md)) | **`PARTIAL`** | A portrait reel refused a WDA turn; a landscape reel turned (844x390) with the rotate button, clear insets and the rail; a swipe to a vertical item put the app back in portrait and refused the next turn; in portrait the landscape reel is letterboxed and "Passer en paysage" / "Revenir en portrait" forced and released landscape. Lock ON, lightbox, live viewer and the Mi lock-OFF turn NOT read |
| The PIN gate's sign-out in a top row, iPhone half (entry deleted 2026-11-16, every half read) | **NOT READ** | After sign-out and a sign-in through the local password page, and a relaunch, the app opened with no gate (vault path on): nothing to measure |
| The Organisations Back on the Mi with a history logger ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)) | **NOT REPRODUCED; the ghost walk's `history.back()` observed** | Two runs landed on the Organisations tab (scroll 1500 to 1184). With a ghost `canariOverlay` entry left by a sheet closed through Escape, the app issued one `back` after the Back landed on it, and ended on the feed's entry. Detail in the entry |
| The in-session community join through the deep link; a first message from someone with no conversation; sharing into Canari on iOS | **NOT TAKEN** | Staging not done (join), no account without a conversation exists (first message), time (sharing) |

Seen on the way: the app's "Plus d'actions" call menu holds the audio and video call buttons on this narrow layout (the header ones are 0x0); a WDA tap at the close control while the window was still landscape landed on the home screen and started Weather's location prompt, answered "Don't Allow", Canari relaunched in the reel pager (the process had been replaced). Dev data written: one call record between `alpha` and `gamma`; nothing else.

## The iPhone 12 readings of 2026-11-16 (third sitting), `1.7.0-alpha.4`

TestFlight `1.7.0-alpha.4` (build `100700004`) on the iPhone 12, `gamma` on dev, driven over WDA (`tools/ios-device`); web seats W6 (`alpha`) and W7 (`beta`) were used once each (a group, a comment), no other seat was touched and nothing was killed. Evidence (screenshots, the pulled in-app logs, the signing log) is outside the repository.

**Health.** The phone was seen over USB (`pymobiledevice3 usbmux list`) but nothing answered on `:8100`: the WDA daemon had gone with the unplug, so `tools/ios-device/wda-daemon.py` was started again (tunnel up in 3 s, runner on `:8100`, `/status` answered at once); no re-pair was needed. The app was `alpha.2` (`100700002`); the TestFlight app offered `100700004`, and "Update" then "Open" installed it (no uninstall). `pymobiledevice3 syslog live` streamed at once. **Signing `gamma` back in needs no CAS**: the login page's "Connexion externe (service-account)", the system alert "Canari Wants to Use miconnect.emse.fr to Sign In" (Continue), then MiConnect's own "Connexion par mot de passe" page ("Email or Username", then the password) and the PIN gate; the login, password and PIN came from the rig's `test-accounts.json` (`accounts.third`) through stdin and were never printed. Two driver traps: the first `ios.mjs type` into the Safari view's field answered "typed 17 characters but the field reports 17 characters; field cleared" (equal lengths, still cleared), and a `tap --over-keyboard` on the field first made the next `type` stick; and `ios.mjs long x y ms` fails on this runner with `WDA 500 -[NSNull floatValue]` (use `hold <label> <seconds>` on the element instead).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| The CanaReels composer, viewer and editor on real content, iPhone half [entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning) | **`PASS`** (take, editor, export, publish, viewer); frame timing NOT measured | The lenses are uncovered: the composer's "Ouvrir la camera" drew a real scene (the rear lens, a floor and a skirting board). The shutter held 4 s (`hold "Photo (toucher)" 4`) gave a take; "Modifier la capture" opened and a white pencil stroke, the sticker panel (an emoji placed at the centre) and a text ("Bench iPhone", OK) all drew. **"Suivant" WITH overlays on a video take now works**: "Nouveau CanaReel" opened with the 1-year notice, its thumbnail black for about 4 s then showing the take with the text, the sticker and the stroke burned in (the `alpha.2` run FAILED here); "Publier" posted it (the card read "A l'instant" in Campus, overlays drawn), and the CanaReels viewer played it with the overlays; a swipe up moved to the next reel and a swipe down came back. Not read: the viewer swipe frame timing (WDA's MJPEG runs at about 9.5 frames a second, too coarse), check CR "Garder comme post" (not looked for), and the edited PHOTO take |
| The PIN gate's sign-out in a top row (entry deleted 2026-11-16, every half read), iPhone half | **NOT READ on `alpha.4`** | The gate showed once in the sitting, on `alpha.2` (its sign-out still at the bottom, over the tab bar's zone: the geometry the entry already records). After `alpha.4` was installed no document showed the gate again: a misplaced tap ticked "Rester connecte sur cet appareil" on the first sign-in, and from then a terminate and relaunch, a sign-out and sign-in, and a TestFlight replace all went straight to the feed. The phone's Securite & appareils page does not offer the switch, so the gate could not be raised on demand; the reading needs a sign-in with the box left UNTICKED |
| A group's Welcome notice names its people, a group made by a web seat ([entry](protocols/history-reconciliation.md#the-acting-device-writes-its-own-notice)), iPhone half | **`PASS`** | `alpha` (W6) created a sandbox group and added `gamma`: the phone's log shows `[QUEUE] Processing Welcome group=5fd9196d...`, `[WELCOME] ... ready` and `System event 'memberAdded'` at 08:45:30; the list preview and the thread's one system line read "Canari Test Alpha a ajoute Canari Test Gamma au groupe", also after `terminate` and a relaunch (the load from the store). The old "Utilisateur inconnu" of `alpha.2` is gone for a group a web seat made. The group `I1700b`, whose line was damaged under `alpha.1`, reads "Canari Test Delta a ajoute Canari Test Gamma au groupe" - **read after the TestFlight replace described below, so it may be a fresh load and not the in-place repair of a damaged stored row**. The same group read on a web seat was tried through a harness script on W8 and returned an empty pane: NOT read |
| A newcomer's own "X a ajoute Y" notice ([entry](protocols/history-reconciliation.md#the-acting-device-writes-its-own-notice)) | **`PARTIAL`** | Same cause and same code as the row above, and the Welcome path reads right on the phone; the link-and-accept route of that entry was not repeated |
| The composer's "Plus d'options" and the students-only toggle (#3660) | **`PASS`** | As `gamma` the composer shows none; "Publier en tant que" > "BDE Fictif" adds "Lier a un evenement valide" and a collapsed "Plus d'options"; one tap opens one plain toggle, "Entre etudiants uniquement", with no sub-line; ON (the track turns yellow) it stays on after the section is closed and opened again. Nothing was published; light theme only |
| A Back to the feed puts the same post back (#3655, [entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)), iPhone half | **`PASS`, one run, Organisations tab** | Organisations scrolled by four swipes (the "PL pdf" card of BDE Fictif 194 points from the top), a tap on that card's association name, then the page's "Retour : Associations": the feed came back on the Organisations tab with the same card at the same place (the two screenshots are identical at the pixel). This is the card-header route, not the Mi's profile-then-association route, and Pour toi was not run on the iPhone |
| A 13 MB upload killed and relaunched (entry) | **`PASS` for the send and the rate; "never goes back" and the mid-upload cut NOT read** | `blob13.bin` (13 631 488 bytes, already in Files), "Tous les fichiers" in the DM with `delta`, Wi-Fi OFF from Settings, send: "En attente de connexion". `terminate` 20 s later, relaunch, Wi-Fi back. The in-app log pulled by `applog.mjs`: `Flush skipped - offline`, `payload read in 39 ms (13631488 file bytes)`, `upload started outside the lane`, `[UPLOAD-RESUME] session c8497081... opened: 13631504 bytes`, `round 1: 13631504 bytes committed in 5707 ms (2389 KB/s), 14/14 part(s) held`, `completed`, `[OUTBOX] ... sent` (08:34:03 to 08:34:10). **The phone's rate is 2.4 MB/s on this Wi-Fi, so the 40-65 KB/s of `alpha.1` is not the phone's path.** The whole upload takes 6 s, so the bubble's figure was never sampled, and a Wi-Fi cut needs a toggle faster than WDA's 3 s; not attempted. The first pull stopped at 08:34:07 and lacked the round line: the ring is written when the app goes to the background (`button home` then a second pull held it) |
| The comment report dialog on a POST comment (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **`PASS`** | `beta` (W7) commented on the first Organisations post; on the phone the "Commentaires" sheet shows it with a flag; the flag opens "Signaler ce commentaire" (Spam, Harcelement, Contenu inapproprie, Autre; "Signaler" greyed) drawn whole over the sheet and the feed; "Annuler" closed the dialog only |
| A confirmation raised from a modal | **`PASS`** | The sheet's trash (shown on another account's comment: `gamma` is the global admin) raised "Supprimer ce commentaire ? Ses reponses seront supprimees aussi." over the sheet; "Supprimer" removed it ("Soyez le premier...") |
| The "Nouvelle discussion" dropdown inside its dialog | **`PASS`** | "Canari" typed in "Contact": a listbox of four names (Beta, dev smoke, Alpha, Delta) is drawn over the dialog's lower part (the "Demarrer la discussion" button sits under it); a tap on "Canari Test Beta" filled the field and closed the list |
| The message-actions sheet and the emoji picker | **`PASS` over a chat; NOT over a reel** | A hold on a message of the DM drew the reaction strip and the action bar over the dimmed chat; the "+" of the strip opened the full emoji picker above the chat, and a tap outside closed it with the chat unchanged. The native composer "+" stays drawn at the picker's bottom left (native controls sit above the web layer). Over a reel: CanaReels in chats are not flipped. Not read: the guided help and the toast over the stack |
| The "Suggestion" post in Pour toi (entry deleted 2026-11-16, every half read) | **`PASS`** | The post `alpha` staged for this phone ("Suggestion probe A 1700", four synthetic reactions) is the last card of Pour toi, after the followed people's posts: "Canari Test Alpha - 7 h - Suggestion - Suivre", then "Vous avez tout vu !". Campus lists the same post with "Suivre" and no "Suggestion" word. "Suivre" was not tapped (a request would push `alpha`'s phone). With the Mi's rows this closes the entry |
| F1 notification tap and the App Group, on the bench IPA (entry deleted 2026-11-16 once its last half was read) | **NOT READ; the install was NOT refused** | `tools/ios-device/sign-install.mjs` signed the CI bench IPA (`ios-bench-43773355205`, `1.7.0` build `100700001`, local origin at the workstation's LAN address, which still answered) and installed it OVER the TestFlight build: `Installation succeeded`, the app now signed by the development certificate, opening on the login page. The local-estate sign-in as the rig's `owner` account (`alpha`) went through the same "Connexion externe" page, "Allow Canari to find devices on local networks?" was answered Allow, and the local feed drew. **No notification was staged**: the local stack's push path to APNs was not checked and no second local seat was opened, so neither the tap nor the group container were read. To put TestFlight back, the TestFlight app offered "Install" (not "Update") with "You already have this app installed. Do you want to replace the current app version with the test version? You may lose the app's data."; "Install" brought `100700004` back (signer "TestFlight Beta Distribution") at its login page. `gamma` signed in again and reached the feed with no PIN prompt, so the device key survived the two replaces |

**Not taken, and why.** The "Voir plus" and seek-line rows, the rotation row and the guided help were not part of this sitting. The viewer frame timing needs a recorder faster than WDA's MJPEG. Dark theme was not taken anywhere.

Dev data written (all in the harness's `WRITTEN-IDS.txt`): the sandbox group `SBXIP3-mwiykit9yx1` (`alpha` creator, `gamma` member, ledger-recorded); one personal CanaReel of `gamma` (a 4 s take with text, sticker and stroke) in Campus; a 13 MB file message `gamma` to `delta`; one comment of `beta` (deleted by `gamma` from the phone). The local stack saw one sign-in of its `alpha` account from the phone. The iPhone ends on TestFlight `1.7.0-alpha.4`, signed in as `gamma`, Wi-Fi on, the WDA daemon (started this sitting) still running.

## The Mi 9T readings of 2026-11-16 on `1.7.0-alpha.5`

`1.7.0-alpha.5` (versionName 1.7.0, versionCode 100700005, the release's `app-universal-release.apk`) on the Mi 9T, the `alpha` account, dev estate (`/api/version` named `1.7.0-alpha.5`, `dev.2b11ff1`). The phone ran the sideloaded `alpha.4` (100700004); `adb install -r` over it succeeded, no uninstall, the enrolment survived, Play Protect's prompt answered "Ne pas envoyer" through the Android-MCP selector click. The web seat was W2 (`beta`, the second party); the iPhone and its accounts were not touched. Taps went through `cdp.mjs click` (a system shade row and the Play Protect dialog through Android-MCP), the held shutter through `holdAndSlide`, the hardware Back through `input keyevent`. Evidence (screenshots, logcat, the history logger's log) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Native caches sealed at rest, the `alpha.4` to `alpha.5` upgrade (entry deleted 2026-11-17)), (a) key | **`PASS`** | Before the install `NativeCacheKey: ensure: present` on `alpha.4` (killed and relaunched); after `install -r` the first launch of `alpha.5` logs `ensure: present` again, no `created`: the key survived the upgrade. No `[NATIVE_CACHE] ... now sealed` line, as expected, since `alpha.4` had sealed already |
| Same, (b) a DM pushed with the app killed | **`PASS`** | Process dead (`pidof` empty), a DM from `beta`: `onMessageReceived`, `decryptProto: success type=text chars=35`, `writeFcmCache`, `showNotification ... bodyChars=35`, and the notification dump holds `android.text=A5 sealed push probe b1 [...]`. After the next start the message was in the conversation list preview (the cached message injected) |
| Same, (c) `CNSEAL1` header read | **NOT READ** | The release APK refuses `run-as` ("package not debuggable"), as on 2026-11-15. The legacy plaintext-to-sealed pass stays unstageable on a release build; the hardware-key list is untouched |
| Editing a CanaReel's caption: the form sends the caption alone (entry deleted) | **`PASS`** | A 4.02 s personal CanaReel with the rear lens was published ("Ouvrir la camera", held shutter, "Suivant", caption "MIA5 reel caption v1"). "Plus d'actions" then "Modifier le post" opened the inline form: its controls are "Mise en forme", "Annuler", "Enregistrer" and the editor, with no file input, no attach, camera or media control and no media strip; the line "1/10 pieces jointes" is still drawn as a counter. Clearing the editor left "Enregistrer" disabled; typing "MIA5 reel caption v2 edited" enabled it; saving closed the form and the card read the new text. After a full document load and a re-unlock the card (Campus) still read v2 and not v1, and the CanaReels viewer showed "MIA5 reel caption v2 edited" under the author row. The HTTP status itself was not captured on this WebView (the app's requests are not in the CDP network log); a 400 would have kept the form open with "Impossible de modifier le post", and the persisted text proves the save landed |
| Rotation on the video, live and camera screens ([entry](frontend/screen-orientation.md)), Mi half | **NOT READ** on `alpha.5` | Every lock-ON row was read on the Mi on `1.6.12-alpha.2` (2026-11-15); the lock-OFF rows need the phone physically turned, which the bench cannot do. No landscape video or live was staged in this sitting, so nothing was re-read on `alpha.5` |
| In-session join through a link, Mi half (entry deleted 2026-11-17)) | **`PASS` for the join, `FAIL` for a private salon granted afterwards** | `beta` made a community with `salon-pub` and a private `salon-priv`, and posted the invitation link in a DM. As on the iPhone, `dev.canari-emse.fr` is no app link on the phone: `am start -a VIEW` (with and without `-n fr.emse.canari/.MainActivity`) opened the system browser, or was delivered to the running app and ignored. The invitation card in the DM opened `/c/join/...`, "Rejoindre la communaute" joined, and the rail listed `general` and `salon-pub` at once, no reload, and NOT `salon-priv` (which `alpha` may not read). `beta` then granted `alpha` the private salon through its access panel: `salon-priv` appeared in the rail with its lock, no reload, and its first message ("MIA5 priv first") was readable on opening. A message in `salon-pub` raised the OS banner and a badge of 1, then 2 after the second. **But the private salon raised no badge**: `salon-priv` showed none for its first message; a second message after it had been opened raised "1 message non lu". A second private salon, `salon-priv2`, granted and then written to twice, showed no badge for either message, still none a minute later, and both messages were in it when opened. Filed, fixed 2026-11-16: [reading owed](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning). Left: the universal link into the app on the real host (a stable on `canari-emse.fr`) |
| A FIRST message from someone with no conversation yet (entry deleted 2026-11-16, every half read), Mi half, the DM variant | **`PASS`** | The owner authorised deleting the existing `alpha`-`beta` DM: `beta` used "Supprimer la discussion" (settings of the discussion, "Supprimer"); the phone then listed it as "Canari Test Beta a supprime cette conversation" and "Supprimer localement" removed it. A stale tombstone of the same pair on `beta`'s side (already "Cette conversation a ete supprimee") was dismissed locally too. With the process dead (`pidof` empty), `beta` started a fresh DM ("Nouvelle discussion", the contact's suggestion) and sent "MIA5 first contact hello" 8 s later: the app was woken twice, `isWelcome=true ... background join`, `processReceivedWelcomeBackground: group joined`, `markMembershipActive: HTTP 201`, then `decryptProto: success chars=24` and `showNotification ... bodyChars=24` five seconds after the Welcome; the dump held title "Canari Test Beta", text "MIA5 first contact hello". A second message was sent with the app killed again and the shade row tapped (Android-MCP click on the row): the app opened behind the PIN gate, and after the unlock the Beta DM was the open conversation (composer shown, both messages in order), and the conversation was in the list without a restart. `builtBy` was not read. Not read: the invitation into a community variant (a DM message carrying an invitation link showed as a card, but it was sent with the app open) |
| Back to the feed lands on the remembered post, Pour toi and Organisations ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)), with the history logger | **`PARTIAL`: the tab is kept, the place is 8 to 13 px off** | Logger installed (`pushState`, `replaceState`, `back`, `go`, `popstate`, the tab and the scroll box). **Organisations**, tab chosen in the page, scroll box set to 1500, an association name tapped in a card header, hardware Back: 4 runs, the tab stayed Organisations every time and the place came back 11, 8, 8 and 11 px below where the page was left (left at 1987, back at 1998, 1995, 1995, 1998; the last run through the association's "Membres" page and two Backs). This is no longer the alpha.4 Organisations-lands-on-top failure. **Pour toi**, an author's profile then BDE Fictif then hardware Back twice, and the profile alone with one Back: 6 runs, left at 1446, back at 1455, 1457, 1455, 1457, 1455 and 1459 (9 to 13 px low), tab kept. So the 45 px of `alpha.4` is gone and the restore is still not within the 1 px the entry asks. Method note: a CDP click on a link under the bottom bar scrolls the page into view first (a link at 844 css px moved the page from 1500 to 1997), so a run reads the scroll box at the `pushState` from the logger, not the value set before |
| Found | note | A CDP click on "Ouvrir les CanaReels" while a dialog was up landed on the viewer's like button and liked the reel (the like went with the deleted reel); a click on the "Campus" tab by text opened a photo lightbox. The selectors that read the rail were switched to a marked element |

Dev data this sitting wrote (all in the harness's `WRITTEN-IDS.txt`): one personal CanaReel of `alpha` (caption edited, one like of `alpha` on it), deleted through the product on the phone; two communities `MIA5JOIN7q7s` and `MIA5JOIN80y9` (the second by a duplicated stage run) with their salons, deleted through the product from W2; the `alpha`-`beta` DM deleted by `beta` on the owner's authorisation and a fresh DM started by `beta`, left in place (its two messages `MIA5 first contact ...`). The phone ends on `alpha.5`, signed in as `alpha`, unlocked, Wi-Fi on, the history logger still installed in the WebView page.

## The iPhone 12 readings of 2026-11-16 (fourth sitting), `1.7.0-alpha.5`

TestFlight `1.7.0` build `100700005` (`1.7.0-alpha.5`, dev answering it) on the iPhone 12, `gamma` on dev, driven over WDA (`tools/ios-device`) with `pymobiledevice3` for the syslog and the app's own log (`applog.mjs`); the second account was the `delta` web seat (CDP 9227), and the `gamma` web seat W8 (CDP 9230) was used once, to delete the phone's device. The Mi 9T was driven by another session at the same time and was not touched. Evidence is outside the repository. TestFlight offered `100700005` about 25 minutes into the sitting (its "can now be installed" push was 5 minutes old): the readings that need no new build were taken first, then "Update" and "Open" installed it (no uninstall).

Three driver facts: **the accessibility tree of Springboard costs 19 s**, so a banner cannot be found in it and is tapped at its known place (`tap 195,78`) a few seconds after the send; `ios.mjs gesture` takes ONE sequence object (the `{ "actions": [...] }` wrapper answers `WDA 500 reverseObjectEnumerator`) and Control Center was not reached, so **the rotation lock's own state was not read**; and a syslog stream started with `timeout 400` ended in the middle of the sitting (a share count of 0 was the stream, not the product).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Editing a CanaReel's caption: the form sends the caption alone (entry deleted by the Mi 9T half the same day), iPhone half | **`PASS`** for the save, the form and the card; "cleared again" and the viewer NOT read | `gamma`'s own reel (a take with no caption, in Campus), "Plus d'actions" > "Modifier le post": the form draws the text field, "AA", a counter, "Annuler" and "Enregistrer" (pale with the field blank) and NO attachment strip or toolbar. A caption typed, "Enregistrer" enabled and tapped: the app's log shows `PATCH /api/posts/7d26a37d... -> 200 (434 ms)` and the card reads the new text. Not read: the button going disabled again once the caption is cleared, and the CanaReels viewer showing the new text |
| A notification tap to a usable conversation: F1 (entry deleted 2026-11-16 once its last half was read), iPhone, store build | **`PARTIAL`**: warm and killed both land in the conversation, no timing | **Warm** (app on the home screen): `delta` sent a DM, the banner was tapped about 5 s later, the app opened on the DM with the message drawn and the composer up at the first poll (1.2 s after the tap, a poll costs about 1 s). **Killed** (`terminate`): the same send raised "Canari Test Delta / the text" (the NSE decrypted it: sender, text, avatar); the banner was missed (a screenshot took the 3 s), the row in Notification Center was held (`hold`) then tapped: Canari opened on the DM, message and composer drawn, no PIN gate (the box was ticked). **Not taken, as the entry says:** the four timed readings and the App Group on a BENCH build with the inspector bridge: a store build is not inspectable and the figures above are polls of a tree, not a trace |
| Sharing into Canari on iOS, S5 picking, and the P2 "picking a conversation suggestion offers nothing" ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning), P2 (entry deleted 2026-11-16)) | **S5 picking `PASS` once; the P2 `PARTIAL`: 3 of 4 picks reached the extension, the fourth is unexplained** | Safari on example.org, Share, the first suggestion ("Canari Test Delta"): the extension card "Ready. Tap Canari's notification to choose the conversation." and the banner "Choose the conversation" drew, and the syslog read `[CanariShare] share extension launched, intent=true`, `share extension opened with 1 item(s), intent=true, send_message_intent=true, suggestion=true`, `share ready`, `share handed over`, `share notification posted`. The banner was gone by the time it could be tapped (a screenshot costs minutes); the row in Notification Center was held and tapped, and Canari opened on "Envoyer a..." with **Canari Test Delta highlighted** and nothing sent (closed with "Fermer"). Three more scripted picks (menu, "Share", the suggestion, "OK"): the extension launched for two (`suggestion=true` both times) and no line at all appeared for the third; whether that tap reached the suggestion was not looked at. So the finding of 2026-11-14 to 16 (nothing offered, no extension line) was not reproduced on this build in the picks that reached the extension, but a miss without a line in 1 of 4 is not "fixed". The finger-like banner tap right after a suggestion pick was not read |
| Rotation on the video, live and camera screens ([entry](frontend/screen-orientation.md)), iPhone halves | **`PASS`** for the lightbox, the live viewer and the broadcaster's preview; the lock's state NOT read | A landscape video (`land1.mp4`, 4.8 MB) sent to `gamma` by `delta` in their DM and opened full screen: "Passer en paysage" turned the app to 844x390 pt (back control at x 59, header and buttons inside the notch), "Revenir en portrait" returned to 390x844; the syslog: `[CanariOrientation] turn 1: ... new layout on screen 467 ms ... old picture released`, `turn 2` at 373 ms, `safe area changed: left 47, right 47`. The live viewer, on a live `delta` started with a title: the same turn (415 and 389 ms), the top controls and the close cross inside the side insets, the comment bar and the reaction column clear, back to 390x844; the viewer closed on "Le live est termine". The broadcaster's preview ("Publier" > "En direct"): 844x390, "Fermer" at x 59, and back; **no live was started**, so "frozen on air" and the double tap were not read. A video post of the feed opens the CanaReels pager (a portrait take, no rotate button), which is not the lightbox: the lightbox row was read on a chat video. The rotation lock is the phone's own setting and was not read, so "lock ON" is the phone as found |
| The native caches sealed at rest: the upgrade readings (entry deleted 2026-11-17)), iPhone half | **`PARTIAL`**: the alpha.4 -> alpha.5 update served as "upgrade from the current store build"; the App Group half stays owed | Before the update `graine_seeds.json` (`house_arrest` pull) started `CNSEAL1` (15 796 bytes, written 2026-11-15); after "Update" and "Open" the same file, same size and date, still `CNSEAL1` (nothing rewrote it). The new process's log: `[AT_REST_KEY] hardware-held key read from the keystore`, `hardware-held key in hand before the token`, then `[PIN] Stay signed in on a hardware-held key - keystore unlock, no prompt` (the box was ticked: **stay signed in across the update's restart `PASS`**). **A push readable with the app killed after the migration `PASS`:** `terminate`, a DM from `delta`, the banner read "Canari Test Delta / the text". Not read: how long the storage gate is held by a re-key (nothing re-keyed), and the App Group files (`fcm_message_cache.ndjson`, the `cs1:` header, the `isExcludedFromBackup` control), which need a bench build. The legacy pass over a plaintext file stays deleted |
| The PIN gate's sign-out in a top row, iPhone half (entry deleted 2026-11-16, every half read) | **`PASS`** | **How the gate was raised (owner, 2026-11-16: `gamma` may lose its local history on this phone):** from the `gamma` web seat, Parametres > "Securite & appareils" > "Gerer" lists 10 devices, exactly one "iOS / iPhone / Canari 1.7.0-alpha.5"; "Supprimer l'appareil" > "Supprimer" (the dialog: "L'appareil sera deconnecte, ne pourra plus dechiffrer vos conversations ... il repartira de zero"). The phone dropped to its login page within 12 s. Signing in again needed no CAS: "Connexion externe", Continue on the system alert, MiConnect's password page (login then password, from `accounts.third` through stdin), then the PIN dialog. **The gate: "Se deconnecter" is a top-right row at 243-379 x 55-87 points (right-aligned, under the status bar, nothing near the floating tab bar), in the keypad view and in the manual-entry view; the footer carries "Deverrouiller" alone.** It was NOT tapped. **"Rester connecte sur cet appareil" was TICKED when first seen (value 1) after the re-enrolment**, unticked by one tap (value 0, and it stayed 0 when the gate came back), the PIN typed in manual entry; after `terminate` and `launch` the gate came up again (the keystore unlock no longer applies), with the same geometry. `gamma` was then unlocked with the PIN and left signed in on the feed, the box unticked. The old local history of this phone went with the revoke |

**Not taken, and why.** The notification-tap timings and the App Group half (a bench IPA is not installed on a phone that must stay on TestFlight for the next pre-release); the rotation lock state; the broadcaster on air and its double tap; the reel viewer showing the edited caption; the guided help and dark theme.

Dev data written (also in the harness's `WRITTEN-IDS.txt`): six DMs from `delta` to `gamma` (`F1P5probe`, `F1P5warm1` twice, `F1P5cold1`, `F1P5a5killed`, `RotVid5` with a 4.8 MB video), one live of `delta` titled "Rot5" (ended by the seat), one caption edit on `gamma`'s own reel, and **`gamma`'s iPhone device deleted and registered again** (a new device row). No share was sent (the picker was closed twice). The iPhone ends on TestFlight `1.7.0-alpha.5`, signed in as `gamma`, the box "Rester connecte" unticked, unlocked on the feed, Wi-Fi on, the WDA daemon running.

## The iPhone 12 readings of 2026-11-16, fifth sitting: F1 timings

TestFlight `1.7.0` build `100700005` (`1.7.0-alpha.5`, dev answering it) on the iPhone 12, `gamma` on dev, driven over WDA (`tools/ios-device`); the sender was the `delta` web seat (CDP 9227), a DM to `gamma` per run. The Mi 9T and its accounts were not touched. Evidence (the syslog stream, the app's own log pulled with `applog.mjs`, screenshots) is outside the repository.

**Sign-in with the box ticked.** `gamma` was signed out from the dashboard ("Se deconnecter", no confirmation) and signed in again through "Connexion externe" (MiConnect local login, no CAS); the PIN gate came up and "Rester connecte sur cet appareil" was ticked by one tap, the PIN typed, "Deverrouiller". A `terminate` then `launch` came up on the feed with no gate and `[PIN] Stay signed in on a hardware-held key - keystore unlock, no prompt` in the log: the cold start of every run below never stopped at the PIN.

**How a run is timed, and the one trap.** The phone is a bench build without the inspector bridge (a store build is not inspectable), so there is no page trace. The two ends are read from the phone's OWN clock, which agreed with the workstation's to within about 0.5 s: **the tap** is the line `SpringBoard{UserNotificationsServer} [fr.emse.canari] Received response ... UNNotificationDefaultActionIdentifier` of `pymobiledevice3 syslog live` (a WDA `tapAt` call returns 2.4 s after the touch, so its own clock is useless), and **the events** are the timestamped lines of the in-app log. The ring is written in batches: **it only reaches `house_arrest` after the app goes to the background** (`button home`, a few seconds, then `applog.mjs`); a pull taken with the app in front misses the newest minutes. The banner was tapped blind at `195,78` 3.5 s after the send finished, as the fourth sitting says. **A first set of warm runs measured nothing**: the app had been left IN the conversation, so there was no routing and no `[HISTORY]` line (the log read only `[NotifTap]` then `[LIFECYCLE] App in foreground`); the app is now put on the feed first (back control, then the first tab) and `Pour toi` is checked in the tree before the home press. Two of the discarded runs also left the composer in a stuck voice-recording state (a tap meant for the tab bar landed on the composer); the app was backgrounded for its log, then terminated, nothing was sent.

All times are milliseconds after the tap, three runs each, the app on the feed and the box ticked:

| Step (line in the in-app log) | Warm 1 | Warm 2 | Warm 3 | Killed 1 | Killed 2 | Killed 3 |
| --- | --- | --- | --- | --- | --- | --- |
| `[NotifTap] native tap taken` (the page has the link) | 294 | 313 | 288 | 1021 | 1135 | 1022 |
| `[notifNav] routing to /chat` | 296 | 313 | 288 | 1023 | 1136 | 1023 |
| `[PIN] Stay signed in ... keystore unlock, no prompt` | - | - | - | 1095 | 1195 | 1093 |
| `[CHAT_VIEW] entry settled` (rows drawn, 60 rows) | 1540 | 1487 | 1334 | 1355 | 1466 | 1361 |
| `[INIT] MLS ready` | - | - | - | 1706 | 1884 | 1696 |
| `[HISTORY] stored page drawn (60 row(s)) before the server probe` | 922 | 768 | 673 | 1774 | 1965 | 1777 |
| `[ADD_MSG] Message upgraded ... selected=true` (the new message in the pane) | 1400 | 1328 | 1104 | (in the queue, `1 early-drawn row withdrawn` at 2334, 2465, 2256) | | |

**Reading.** Warm: the link reaches the page about 0.3 s after the tap, the stored page is drawn at 0.7-0.9 s, the new message is in the pane at 1.1-1.4 s and the entry is settled at 1.3-1.5 s. Killed (the process started by the tap): the link reaches the page at 1.0-1.1 s (the cold start), **the pane is settled with its 60 rows at 1.36-1.47 s, BEFORE `MLS ready` (1.7-1.9 s)**, which is F1's claim (the conversation is drawn from the local store before the session); the keystore unlock costs 70 ms and the gate never rose. The WDA tree polls agree within their resolution: the marker and a composer ("Zone de saisie") were first in a tree 1.2-1.7 s after the tap returned for warm and 1.6-3.0 s for killed (a tree costs 1.2-1.8 s here, and the first killed poll of run 2 saw no marker yet). The Mi 9T on 2026-11-15 had the route at about 2.3 s with the PIN gate up (the PIN path); the iPhone with the box ticked has no gate, so the two are not the same case. The new message of the killed runs arrives through the FCM cache and the queue (about 2.3-2.5 s), which the `[ADD_MSG]` line of the warm runs does not show for them.

**Not read, and why.** The PIN path (a cold open that stops at the gate): after the sign-out and the sign-in `gamma` came back with no gate, the stay-signed-in key outliving the sign-out, so the gate that would carry the box could only be raised by deleting the phone's device from the `gamma` web seat; that delete was **refused by the permission system** when it was tried (the device list was read, the confirmation dialog opened and closed, nothing was deleted). **"Rester connecte" was therefore NOT unticked at the end: it is still ticked.** The deep-link runs of the entry (`url fr.emse.canari://chat/<groupId>`, which need a bench build) and the App Group half were not taken.

Dev data written (also in the harness's `WRITTEN-IDS.txt`): thirteen DMs from `delta` to `gamma` in their DM (`F1P6probe`, `F1P6warm1`-`3`, `F1P6warmB4`-`6`, `F1P6warmC1`-`3`, `F1P6coldD1`-`3`); nothing was cleaned (the thread is theirs). The iPhone ends on TestFlight `1.7.0-alpha.5`, signed in as `gamma`, the box "Rester connecte" TICKED, on the Security & devices settings page, Wi-Fi on, the WDA daemon running.

## The Mi 9T readings of 2026-11-16, third sitting on `1.7.0-alpha.5`: the link-and-accept group notice

`1.7.0-alpha.5` on the Mi 9T (already installed by the day's first sitting), the `alpha` account, dev estate. The second party was `beta`'s web seat W2; the iPhone and its accounts (`gamma`, `delta`) were not touched, and no dev service was stopped. `alpha`'s web seat W1 was reloaded once. The page was reached with a client-side navigation to the invitation path (a reload of the WebView re-locks the PIN, and `am start -a VIEW` opens the system browser on this host). Evidence outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| A newcomer's own "X a ajoute Y" notice names both people, the link-and-accept route (entry deleted) | **`PASS`** | `beta` (W2) made the one-member group "MIA5C-Grp-1116" and generated its invitation link ("Lien d'invitation", "Generer un lien"). On the Mi the invitation page showed the group and "Rejoindre le groupe"; the request answered "Demande envoyee !". `beta`'s pane then read "Canari Test Alpha veut rejoindre la conversation" with "Accepter" and "Refuser", and the accept followed. On the Mi the list preview read "Canari Test Beta a ajoute Canari Test Alpha au groupe" within 25 s and the thread's first line read the same, **also after a document reload and a re-unlock**; no "Compte supprime" and no "Utilisateur inconnu" at any point. `beta`'s thread read "Canari Test Alpha a ajoute Canari Test Beta au groupe" in its own wording of the same Add. The `/api/users/batch` call itself was not captured (the release WebView's requests are not in the CDP network log); the names drawn after a reload are the observable |
| A group's "X a ajoute Y" notice keeps its names, a web seat (entry deleted) | **`PASS`** after a reload | `alpha`'s web seat W1, which had held the page open across the build, drew the group's line as "Utilisateur inconnu a ajoute Utilisateur inconnu au groupe" with the banner "Canari a ete mis a jour pendant que cette page etait ouverte": the OLD build, not a defect of the fixed one. After a reload (and the PIN already open) the same thread read "Canari Test Beta a ajoute Canari Test Alpha au groupe". With the Mi (here and on `alpha.4`) and the iPhone (`alpha.4`) every half of the entry has passed |
| The pre-live screen says a suspension before Start, Mi half (entry deleted 2026-11-16, every half read) | **NOT READ** | No free dev admin seat (`gamma` is the global admin and the iPhone's account; `delta` the BDE moderator, also the iPhone's), and no product route lifts a suspension, so it could not be staged and undone through the product. Nothing was written for it |

**Not taken, and why.** The other Mi halves of the plan's "Readings owed" either passed in the day's two earlier Mi sittings or need what this phone and `alpha`/`beta` cannot give: the Emojis row and the once-per-spell unreachable line are in #3678, merged after `alpha.5`; the deploy drill stops dev's services; the history-ask and nickname rows need a third account's seat; the seed-mirror row an uninstall; the zero-inset "Voir plus" another phone; the call-noise rows the iPhone.

Dev data written (also in the harness's `WRITTEN-IDS.txt`): one group of `beta` ("MIA5C-Grp-1116") with `alpha` as its second member, deleted by `beta` through the product ("Supprimer le groupe"); `alpha` removed its local copy ("Supprimer localement"). The Mi ends on `alpha.5`, signed in as `alpha`, unlocked on `/chat`, Wi-Fi on.

## The Mi 9T readings of 2026-11-16, second sitting on `1.7.0-alpha.5`: the staged rotation and editor rows

`1.7.0-alpha.5` (versionCode 100700005, already installed by the first sitting of the day) on the Mi 9T, the `alpha` account, dev estate. The second party was `beta`'s web seat W2 (a landscape video post, then a live with a 1280x720 fake camera, in the Campus space `alpha` reads). The iPhone and its accounts were not touched; no other seat was driven (a harness `unlock.mjs` run also touched the web seats' PIN gates). Taps went through `cdp.mjs click` (a small page-side helper that dispatches in the visual viewport's coordinates was needed while the keyboard was up: `cdp.mjs click` mis-hits by the keyboard's pan and closed the comments sheet three times), the held shutter through `holdAndSlide`, the hardware Back through `input keyevent`. The system's rotation values were put back (`accelerometer_rotation 1`, `user_rotation 0`). Evidence (screenshots, logcat) is outside the repository.

**How the turn was emulated, and what it is not.** The bench cannot tilt a phone. With `accelerometer_rotation 0` (the system lock ON) and `user_rotation 1`, a screen that requests `auto` (`SCREEN_ORIENTATION_USER`) turns to the system's chosen rotation, and a screen that requests `portrait` does not: this exercises the app's orientation requests and the turn hold, and is NOT a sensor turn. One system trait showed on the way: after the app asked for `portrait` (a swipe to a vertical reel) the system value `user_rotation` read 0 again, so each emulated turn had to put 1 back.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Rotation, the reel pager on a staged LANDSCAPE video post ([entry](frontend/screen-orientation.md)) | **`PASS`** | Opening it from the post: `orientation portrait -> auto (requestedOrientation=2)`. With `user_rotation 1` it turned in place: `configuration changed in place: landscape (activity not recreated)`, `turn 1 laid out at 2340x1080`, the page at the new size after 244 ms, `draw released` at 293 ms, then `finishDrawing of orientation change` 408 ms. Caption, rail and the rotate button inside the turned frame, the picture whole. A swipe up to a vertical reel logged `auto -> portrait` and rotation 0. The rotate button ("Revenir en portrait" then "Passer en paysage") logged `landscape -> portrait` and `portrait -> landscape (requestedOrientation=11)`; the hardware Back closed the pager in landscape and the phone went to `portrait (1)` |
| Rotation, the live viewer on a staged LANDSCAPE live | **`PASS`** | The feed's live card opened the viewer (`portrait -> auto`); with `user_rotation 1` it turned (the comment bar at the left, the reaction column at its right, the top buttons inside the frame, the 1280x720 picture whole with side bars); the rotate button forced portrait and landscape again; Back returned to portrait with the viewer gone. Across the whole sitting 10 turns: 10 `draw released` (256-374 ms), 0 `released WITHOUT`, 0 `onCreate` |
| Nothing turns outside the four screens, with the system rotation at 1 | **`PASS`** | `/chat`, `/settings`, `/posts` and `/communities` read `SCREEN_ORIENTATION_PORTRAIT` and rotation 0 with `user_rotation 1`. A cold start (`am force-stop`, launcher) opened the PIN gate in portrait, but `user_rotation` read 0 by then, so that start does not prove a held-sideways launch |
| Rotation, the physical turn (lock OFF) | **NOT READ** | Needs a hand; the owner's sitting of 2026-11-15 read it |
| Composer, viewer and editor on a real clip, Mi half ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **`PASS`** | The composer's camera drew a real scene; a 4 s take (shutter held 4 s), "Modifier la capture": a stroke and its undo, an emoji and a text ("Bench Mi") drew; "Suivant" exported the video with the overlays (thumbnail), under "Une video verticale de 90 secondes au plus est un CanaReel : supprime au bout de 1 an." and with no "Garder comme post"; "Publier" toasted "CanaReel publie" and the viewer played it with the text and the emoji. Viewer swipes (three up, three down), `dumpsys gfxinfo`: 1305 frames, 28 janky (2.15 %), p50 32 ms, p90 38 ms, p99 46 ms, gpu p99 19 ms (the whole session, video decode included; the first measurement was 11.5 %) |
| A confirmation raised from a modal (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)), Mi half | **`PASS`** | The trash on `alpha`'s own comment, in the comments sheet of `beta`'s post, raised "Supprimer ce commentaire ? Ses reponses seront supprimees aussi." over the sheet, drawn whole, the sheet dimmed; "Annuler" closed it alone and left the sheet; "Supprimer" removed the comment ("Soyez le premier..."). The toast over the stack was not caught, the guided help not staged |
| The stricter script policy, the PDF viewer and a reload under the listener (entry deleted 2026-11-16, every half read), Mi half | **`PASS`** | A listener in the document, a post's PDF opened in its viewer (one page on a canvas, "Agrandir" taken) and closed: 0 violations. A listener installed through `addScriptToEvaluateOnNewDocument` and a `Page.reload`: the document came back at the PIN gate, listener defined, nothing recorded. The trombinoscope export was not reached |
| Found | **filed** | In the live viewer's top bar at 436 css px (portrait) the broadcaster's name truncates ("Canari Te...") and the flag button sits over the viewer count's row; the count is readable and landscape is clean. Filed as a P3 (entry deleted 2026-11-17); not measured on the iPhone |

**Not taken, and why.** The deploy drill's salon half needs dev's services stopped while the other bench phone is in use. The history-ask and nickname rows need a third account's seat that joins a roster, the seed-mirror row needs an uninstall (not taken at that sitting; allowed on the bench phones since the owner's decision of 2026-11-16), the daily-cap fourth push needs a server-side counter write, the pre-live suspension needs a suspended account, "Voir plus" with a zero bottom inset needs a phone this one cannot be, and the call-noise and iPhone rows need the iPhone.

Dev data written (also in the harness's `WRITTEN-IDS.txt`): one video post of `beta` (deleted by `beta` through the product), one live of `beta` titled "Rot A5B" (it ended with the seat's page being navigated away), one comment of `alpha` on that post (deleted by `alpha`) and one personal CanaReel of `alpha` (deleted by `alpha` through the product). The Mi ends on `alpha.5`, signed in as `alpha`, unlocked, Wi-Fi on, rotation settings restored.

## The Mi 9T readings of 2026-11-16, fourth sitting: the pre-live suspension

`1.7.0` (`versionCode` `100700005`, the `alpha.5` build) on the Mi 9T, dev estate, the `alpha` account over CDP; `gamma`'s WEB seat (W8, the dev global admin) did the reports and the cuts. The iPhone and its accounts were not touched and no dev service was stopped. A `console` hook installed on the page before each sheet opened carried the log (a release build prints nothing to logcat, but the page's own console is readable over CDP).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Control, good standing | **`PASS`** | "Passer en direct", Start enabled, the log `[LIVE-BROADCAST] rules v2, accepted v2; standing clear, 0 cut(s) on record` |
| Two real cuts of `alpha`'s lives through `/admin/moderation` | **`PASS`** | `alpha` went live from the composer on the Mi (phase "live", segments stored); `gamma` (W8) opened the feed card, "Signaler ce live", Spam, then in `/admin/moderation` "Couper le live", Spam, "Continuer", "Couper le live". The Mi's overlay read "Votre live a été interrompu par la modération" within 4 s. After cut 1 the sheet still said `standing clear, 1 cut(s) on record` (the warning rung). A second live, reported and cut the same way, wrote `live_cuts` strike 2 |
| Pre-live screen, suspended, FRENCH | **`PASS`** | "Vous ne pouvez plus lancer de live jusqu'au 16 décembre." (the second cut's day plus 30), "Réessayer" beside it, "Démarrer le live" present and `disabled`. Console: `[LIVE] limits`, `[LIVE] rules`, `[LIVE] standing`, then `[LIVE-BROADCAST] ... standing suspended, 2 cut(s) on record`, and **no `[LIVE] start`** line |
| Pre-live screen, suspended, ENGLISH | **`PASS`** | The language switched in Settings, Preferences (the page reloads and the PIN gate re-locks: `pin.mjs --device A1`). "You can no longer start a live until December 16." with "Try again", "Start the live" `disabled`, the same three `[LIVE]` lines and no `[LIVE] start` |
| Back to French, and the control after the undo | **`PASS`** | The language set back to "Français" (PIN again). After the two `live_cuts` rows were deleted (below) the sheet read `standing clear, 0 cut(s) on record`, Start enabled, no standing line |

**The undo (owner-authorized reversible dev write, 2026-11-09).** No product route lifts a suspension. On the DEV database only: a `SELECT` of the `live_cuts` rows for `alpha` returned exactly the two this sitting wrote (strike 1 and strike 2, live ids in `WRITTEN-IDS.txt`), a `DELETE` of exactly those two live ids answered `DELETE 2`, and `SELECT count(*) FROM live_cuts` read 0 (the table held only those two). The two ended lives left no row (a live's row is purged at its end); the two `content_reports` the reports wrote stay, marked reviewed by the cut, and no product route deletes a report. **What this closes:** every half of the pre-live reading, so its entry is deleted. **Side effect not read:** each live start may have pushed `alpha`'s followers (not checked). The Mi was left on `/posts`, unlocked, in French.

## The iPhone 12 readings of 2026-11-16 (fourth sitting b), `1.7.0-alpha.5`

TestFlight `1.7.0-alpha.5` (build `100700005`) on the iPhone 12, `gamma` on dev, driven over WDA (`tools/ios-device`); `delta`'s web seat (CDP) staged the join and the messages; the Mi 9T and the Pixel were not touched. The sitting started by deleting the six delta-to-gamma test DMs of the previous sitting through the product ("Supprimer" on each message, from `delta`'s seat; the phone shows "Ce message a ete supprime" for each). Evidence (screenshots, the pulled in-app logs, the syslog) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| The share sheet's conversation suggestion, ten picks ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning); the P2 is deleted) | **`PASS`, 10 of 10** | Each pick from Safari reached the extension: `share extension launched, intent=true`, `opened with 1 item(s), intent=true, send_message_intent=true, suggestion=true`, `share notification posted`, with the card "Ready. Tap Canari's notification..." and the banner "Choose the conversation" on the after-shot; the row's order changed between picks (read from the screenshots) so the picks covered four different suggestions. The tenth banner was tapped like a finger: `share banner tapped`, `share imported`, "Envoyer a..." opened on the picked conversation. Nothing sent. Not reproduced, against 5 of 5 on `alpha.2`: the P2 is deleted. |
| The broadcaster ON AIR, orientation and double tap ([entry](frontend/screen-orientation.md)) | **`PASS`** | On air the orientation is frozen (a landscape request is refused, no rotate button); a double tap on the on-air picture does not flip the lens; on the preview a double tap flips it and the controls stay. |
| The on-air top row on a 390 pt screen | **FAIL, filed** | The chat toggle and End are drawn past the right edge and absent from the tree (P2 (entry deleted 2026-11-17)). |
| A live of about four minutes | **ended itself, cause unproven** | `ended (upload-too-slow) after 256 s: 124 segments`, after two reconnects, a missing manifest and a `LIVE_POSTER_TOO_FAST` 429 ([P2](backlog.d/p2-a-live-ended-itself-upload-too-slow-after-256-s-on-the-iphone.md)). |
| In-session join through the card, iPhone half (entry deleted 2026-11-17)) | **`PASS` 3 of 3 for the join** | Three fresh communities, each listing `general`, `salon-a`, `salon-b` at once, no reload; the private salon not listed. The universal link on the real host is still owed. |
| A private salon granted after the join | **FAIL, filed** | Listed with its lock but unreadable and no badge: the key-distribution Welcome was ignored as already held after the external commit was refused (P2 (entry deleted 2026-11-18, every half read)). |
| First message after an in-session join raises its badge ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **0 of 3 reproduce** | Both salons of each community showed "1 message non lu" (gaps 0.53, 2.6 and 2.1 s). Kept open: an intermittent defect, no gap under 300 ms tried. |
| F1 notification tap, App Group half, on the bench IPA (entry deleted 2026-11-16 once its last half was read) | **timings NOT taken** | A cold start of the bench build lands on the PIN gate ("Rester connecte" unticked), so a timing would measure the PIN. The four readings need that box ticked at sign-in. |
| Sealed caches, the App Group (c) (entry deleted 2026-11-17)) | **`PARTIAL`** | The group listing was read (no `fcm_message_cache.ndjson`: no push is possible on a bench build); both seed mirrors open with the app key; a full backup lists `mls.bin`, `push_context.json` and `graine_seeds.lock` and not `graine_seeds.json` (excluded as designed). The `CNSEAL1` header was not read: no bench op reads it, and `footprint` fails with "Operation not permitted" on `SystemData`. |

**Bench build.** `ios.yml` (`workflow_dispatch`, `local_url` and `local_client_id`, ref `v1.7.0-alpha.5`) built the IPA; `sign-install.mjs` installed it over TestFlight (`Installation succeeded`); the rig's `owner` account signed in through the local MiConnect password page. The bench inspector bridge answered on a non-default port (the default was taken by the workstation's Chrome). **Phone state at the end:** TestFlight `1.7.0-alpha.5` reinstalled over the bench build (the replace prompt answered Install), `gamma` signed in again on dev (password page, PIN by hand), on the Campus feed, "Rester connecte" unticked.

Dev data written (all in the harness's `WRITTEN-IDS.txt`): the six test DMs (deleted from `delta`'s seat), the three communities `IPA5B*` with their salons (deleted by `delta` through the product), one live of `gamma` (ended), and `gamma`'s earlier reel (deleted from the phone's card menu). The bench build wrote only to the local estate.

## The Mi 9T readings of 2026-11-16, the uninstall sitting (`1.7.0-alpha.5`): the seed mirror's wipe and the "Envoyer a..." rows

The owner's decision of 2026-11-16 (the bench phones are a sandbox) made the uninstall the entry asked for possible. **How the phone was put there.** `adb uninstall fr.emse.canari`, then the release APK of `v1.6.7-alpha.1` (versionCode 100600701, cut 2026-11-07 14:27 UTC, before the label commit of 16:35 UTC the same day) installed; `a1tester.mjs` REFUSED to record it (`no release.yml run for v1.6.7-alpha.1 among the last 30`), so the estate is read from the other end: `beta`'s own device panel on dev lists the phone's device as "Android", "Canari 1.7.0-alpha.5" after the update. `alpha` signed in (local MiConnect login, then the PIN gate) and signed out through the dashboard; `beta` signed in with `login.mjs --account peer` and `pin.mjs --account peer` (both scripts take the account from the device's owner unless told, and the Custom Tab keeps the previous account's identity-provider cookies, cleared with `am force-stop com.android.chrome` between accounts), and let its first community sync run (logcat: ten `[GRAINE_MIRROR] stored seed, dropped 0 older session(s)` lines at that first sync, unlabelled by this build). `adb install -r` of `v1.7.0-alpha.5` over it (Play Protect's "send for a check" answered "Ne pas envoyer" through the Android-MCP selector click; `firstInstallTime` kept), `beta` unlocked, then the phone **removed from `beta`'s own web seat (W2) through its device panel** ("Supprimer l'appareil", the Android row). `alpha` was then signed back in on the phone (a fresh enrolment). The camera and microphone permission dialogs of a fresh install were answered "Lorsque vous utilisez l'appli". Evidence (logcat, the app's log ring read over CDP, screenshots) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Seeds mirrored before the writer label (the wipe half, entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable) | **`PARTIAL`: steps 1-3 read, the entry's own closing sentence NOT met** | The page's lines: `[REVOKED-LOCAL] c71e1a5b 1 other account(s) recorded on this install`, then `mirrored Graine seeds: 0 seed entry(ies) removed from the app's copy (alone on the install: false)`. Rust's, one line (Android has one copy): `[GRAINE_MIRROR] the account's seeds in the app's copy: 0 removed, 0 kept for another writer, 0 of unknown writer removed, 25 of unknown writer left, 0 channel(s) dropped`. So the point of step 3, `0 of unknown writer removed` with another account on the install, HOLDS; the 25 entries mirrored by the pre-label build stay, which is what step 3 expects (`K of unknown writer left`) and what step 5 says goes with the install's LAST account. **The entry's closing sentence (`0 of unknown writer left`) contradicts step 3 and cannot be read on an install that still holds another account**: it is a step-5 outcome. Not read: step 5 (the last account's wipe needs a throwaway account on the install, not `alpha`), steps 2 and 4 (a banner decrypted through the labelled push writer needs a push token, which a bench build has none of) |
| `CHAT_REEL_WRITER_ENABLED` on dev (the switch) | **ON** | The camera tab offers "Envoyer a..." after a take and the chat camera records video; the build is a dev pre-release |

The "Envoyer a..." rows of [section 21.4](frontend/modules/reels-in-chat.md#214-the-bench-readings-before-the-flip), the **Mi as the sender** only (`alpha`), `beta`'s web seat W2 the receiver (it plays the tiles), `alpha`'s web seat W1 the sender's other device. Targets were the DM with `beta` and two groups both accounts are in ("mi9t PK2", "SBXCHK-..."), never `gamma` or `delta`. Takes through the shutter's held press (`holdAndSlide`), the page console captured live over CDP. The Mi's real camera was uncovered (3.5 to 40 s takes).

| 21.4 row | Verdict | What was seen |
| --- | --- | --- |
| 1 RC-0 on phone B | **NOT TAKEN** | Phone B is the iPhone, driven by another session. As a measure on the Mi only: a 29.6 s take, 14 984 517 raw bytes, became 4 086 507 bytes in 17.3 s, and a 40 s take 20 119 276 -> 5 164 458 bytes |
| 2 One take to a DM and two more conversations | **`PASS`** (the second DM replaced by a second group) | ONE `[video-prep]` (`1545140 -> 400963 bytes` in 2798 ms), ONE `take ... upload started for its 3 send(s)`, `every send settled, 3 of 3 went`. On W2 each of the three conversations carried "CanaReel de Canari Test Alpha, 0:03", and the DM, one group and the other group played (`readyState 4`, duration 3.6 s, no error) |
| 3 Feed AND chats | **`PASS`, the same-video comparison NOT read** | With "Publier sur CanaReels" and two chats ticked the sheet read "Les conversations recevront la video publiee elle-meme."; the publish step took a caption; the log: `take ... waits for its publish step's upload`, then `adopts the published file ...`, `chat hold placed on ...: HTTP 201` BEFORE the first send (`sent in` x2), no upload of its own. The DM tile played on W2; the group's tile was deleted by row 7 before it could be compared with the post, so "the same video" rests on the log's adopted file id, not on a pixel comparison |
| 4 A refused target while the others go | **`PASS`** | Wi-Fi off, a take queued for the DM and a new group "MIENV-R4-1116" (made by `beta`, `alpha` its second member); `beta` removed `alpha` from the group on W2; Wi-Fi back on: `media entry in d7208482..., evicted - permanent failure`, `a reel send failed for good - one notice: named`, then the DM's `sent in ...`, `every send settled, 1 of 2 went`. The group's bubble read "Non envoye : vous ne faites plus partie de cette conversation" |
| 5 "Annuler partout" | **`PASS`, `[UPLOAD-RELEASE]` not exercised** | Wi-Fi off, a take queued for three targets, the long press of the queued bubble then "Supprimer": "Cette video part dans 3 conversations : << Annuler partout >> l'arrete dans chacune." Pressed: `delete everywhere ...: 3 queued and 0 sent message(s)`, three `withdrawn from the queue before this tab sent it`, `take ... withdrawn ... - it held no uploaded file`. The take was queued offline BEFORE its upload began, so no session existed to release; the release path is the one of row 6 |
| 6 "Supprimer partout" | **`PASS`** | After row 2: the confirmation read "Cette video a ete envoyee dans 3 conversations : << Supprimer partout >> la supprime de chacune."; pressed: `delete everywhere ...: 0 queued and 3 sent message(s)`, `take ... withdrawn (its last standing message was deleted for everyone) - its file ... is released`, `chat reel ... released: HTTP 200`; W2 drew "Ce message a ete supprime." in all three and no tile |
| 7 The sender's other device | **`PASS`** | On W1 (`alpha`, a reload and the PIN first) the menu of a chat reel's bubble offered "Supprimer" and the confirmation carried neither "Annuler partout" nor "Supprimer partout"; the plain delete removed that group's bubble on W2 and the DM's tile still played there (the file was kept) |
| 8 A moderator's purge | **NOT TAKEN** | Needs an admin seat to delete the feed post; the global admin is `gamma`, driven by another session |
| 9 Weak network | **`PASS`** (both halves) | A 40 s take to three targets: Wi-Fi off (no SIM) in the upload: `round 1: 1048576 bytes committed in 11225 ms (93 KB/s), 1/5 part(s) held`, `UploadNetworkError, no answer - session ... kept`, `Flush skipped - offline`; Wi-Fi on: `[UPLOAD-RESUME] ... resumed: the server holds 1/5 part(s)`, `5/5 part(s) held`, `completed`, `3 of 3 went`. A second take: Wi-Fi cut and the app force-stopped in the upload, relaunched: `resumed: the server holds 3/6 part(s)`, `6/6`, `completed -> ...` once, `3 of 3 went`, each send once |
| 10 A kill during "Preparation NN %" | **`PASS`** | A 30 s take, the app force-stopped 4 s after "Envoyer" (`video-prep` had printed `loudness`, not `done`); relaunched and unlocked, the same take id prepared again from the start (`done in 20029 ms: 14857332 -> 3862135 bytes`, once), then `resumable session ... recorded`, `upload ended`, one `sent in` per conversation, `2 of 2 went` |
| 11 The chat camera's single send | **`PASS`** for the send, the 60 s ring NOT read | In the DM and in a group, "Ajouter" > "Ouvrir la camera", a 4 s hold: the review, "Envoyer", `1 of 1 went` (`1608592 -> 430304 bytes`); the tile on W2. The 60 s ring was not recorded (a 4 s take) |
| 12 The lock screen (B-reel) | **NOT TAKEN** | Needs a second device with a camera sending to the Mi while its app is killed; the only other phone is the iPhone, driven by another session |
| 13 No salon is offered | **`PASS`** | The sheet listed the DMs and the groups, no salon or community channel. In the Campus community's "general" salon, "Ajouter" > "Ouvrir la camera" and a 3.5 s hold logged `[reel-capture] pressing -> photo on release` and a 718x1278 photo review, no video; abandoned |

**Dev data written** (also in `WRITTEN-IDS.txt`, all undone through the product): the group "MIENV-R4-1116" (`beta` deleted it from its panel, `alpha` removed its local copy), a feed CanaReel "MIENV-1116 row3" of `alpha` (deleted from its menu), every chat reel sent above (deleted for everyone from the Mi's bubbles), and `alpha`'s previous Android device row, left by the uninstall (purged from W1's device panel). End state: the Mi on `1.7.0-alpha.5`, `alpha` signed in and unlocked on `/chat`, Wi-Fi on; `beta` stays known to the install as a parked account (its device was revoked by design).

## The web and production readings of 2026-11-16, no phone, dev on `1.7.0-alpha.5`

Two fresh Chrome seats of the rig (profiles outside the work tree, own CDP ports, as `beta` and `delta`; the Mi 9T and the iPhone 12 were held by other sessions and not touched), plus read-only aggregates on production. Three entries, one paragraph each.

**The trombinoscope export under a `securitypolicyviolation` listener (entry deleted, all halves passed).** A `beta` seat opened a BDE's members page on dev (`/associations/<slug>/members`, six members, some with no photo) with a listener installed before each document and pressed "Trombinoscope". The export ran to the end: the console logged four `[Trombinoscope] member photo did not load, initials drawn instead` (the designed fallback, a listener and not an inline `onerror=`) and `[download] saving "<asso>.pdf" (tauri=false)`, and Chrome reported the download `completed`, a 158 947-byte PDF. **The listener read ONE violation, the same `script-src-elem` / `inline` refusal of the edge's injected JavaScript-detections script that every document draws**, and its count did not move between the page load and the end of the export: the export itself provokes no policy refusal. **Web half of the entry complete (the gestures were already read on `alpha.1`, the export is the last): `PASS`. The Mi 9T console half stays owed**, so the entry stays.

**Openings for followers, the production booking-space half (entry deleted, all halves passed).** Read-only on production (`opening_reminders`, `booking_spaces`, counts and dates only, the session forced `default_transaction_read_only=on`). **`opening_reminders` holds no `booking` row at all**: 132 `event` rows (every one told, 16 distinct events, openings from 2026-11-11 to 2026-11-15) and 40 `form` rows (every one told, 6 forms, 2026-11-12 to 2026-11-15), none still to come. Production has 3 booking spaces, the newest created 2026-11-03; two belong to an association and are listed with no `opensAt` and no audience, and both were updated on 2026-11-11, after `v1.6.9` (2026-11-10), yet wrote no follower row: an update of a space that was already listed changes none of what L29 announces (listed, an association's, at creation, when `opensAt` moves or it becomes listed, or its audience is cleared). So **the production booking-space opening has not happened yet and cannot be read: no association has listed a space or moved its `opensAt` since the stable.** Nothing to measure, not a pass and not a refutation; the dev halves are read ([sitting 7](#the-mi-9t-readings-of-2026-11-15-seventh-sitting)). The entry stays, with the iPhone booking-space/event/bell half. To read it the day an association lists a space: `select count(*), count(*) filter (where "notifiedOnOpen") from opening_reminders where kind = 'booking'` should read the followers written and, one tick after the opening, all told.

**A HISTORY ask answered "I hold nothing", the staging for the Mi half [entry](protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18).** Staged, not read: the Mi half is the next Mi sitting's. The state left on dev is written in the entry.

## The iPhone 12 readings of 2026-11-16 (sixth sitting), `1.7.0-alpha.5`: a ten-minute live, and a newcomer after a nickname

TestFlight `1.7.0-alpha.5` (build `100700005`) on the iPhone 12, `gamma` on dev with "Rester connecte" ticked (never touched), driven over WDA (`tools/ios-device`); `delta`'s web seat W5 (CDP 9227) created and deleted the groups; the Mi 9T and `alpha`/`beta` were another session's and were not touched. Native lines from `pymobiledevice3 syslog live`, the page console from `applog.mjs`, the dev server's lines from `srvlog.mjs --raw` (read-only). Evidence is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| A live of about five minutes, the re-run of [the `upload-too-slow` entry](backlog.d/p2-a-live-ended-itself-upload-too-slow-after-256-s-on-the-iphone.md) | **NOT REPRODUCED, 1 run of 1: the live went on for 10 min 21 s (past 256 s, past 600 s) and was ended by me, not by itself** | "IPH6 live" started from the composer at 14:48:17 (times are the app's clock, UTC+1; the server's own lines are one hour earlier), rear camera, no viewer. The app's own log over the whole live: **276 segment PUTs on disk (the ring is written in batches: the server counted 302), 276 answered `200`, none refused**, 35 poster PUTs all `200`; no `[LIVE-BROADCAST] reconnecting`, no "segments waiting, over the ... the reconnect window holds", no "manifest had no response", no `LIVE_POSTER_TOO_FAST`, no `429` anywhere in the window (the only two warnings in it are the `[LOUDNESS]` lines of the relaunch after the kill). `[LIVE-PIPE] summary` every 15 segments: seal 2.7-3.3 ms average, two-fragment chunks 0, dropped 0, one generation open, 130.6 MB for 270 segments. The server, for the same live: segment N stored every 2 s, **483 659 B on average** (191 stored lines in the first 6 min 22 s, 92.4 MB), and its sweep at the end: `ended by the sweep: dropped, duration=621s segments=302`. No poster refusal line, no 429 line. |
| The upload rate behind that run | **evidence recorded** | Segment PUT durations as the app logged them: **mean 664 ms, p50 630, p95 971, p99 1 340, max 3 082 ms** for a 2 s, about 484 kB segment (about 1.9 Mb/s of media, so about 5.8 Mb/s while a PUT is running: three times the margin). The manifest poll answered in p50 201 ms, max 1 932 ms. The failing run of the morning had `reconnecting` about 1:46 and 3:19 into the live; this one had none for 10 minutes, on the same phone and the same Wi-Fi, so the phone's path alone does not explain it, and the lead (the dev estate's load that minute, or the poster's pacing against the limiter) is neither confirmed nor refuted by one clean run. |
| Ending the live from the phone | **could not be done through the product** | On air the top row is the camera, microphone, camera-off and share buttons (the tree lists no End and no chat toggle); the End button is past the right edge on a 390 pt screen on `alpha.5`, as filed (the on-air top row (entry deleted 2026-11-17), built after this build). The live was ended by `terminate` of the app (an OS death); the server's sweep then closed it at 621 s. |
| A member added after a nickname shows it on first open, iPhone half [entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning), item 2) | **`PASS`** | `delta` (W5) made the one-member group "IPH6G", opened "Modifier les pseudos" (the sheet lists the member, `delta` himself) and set "Del6" on himself ("Del6 / Canari Test Delta - Defini par Canari T..."), then added `gamma` through "Ajouter". The inviter's console: `[COMMIT] ... admits 10 device(s) at epoch 2`, `[JOIN_PUSH] ... join push -> 223bc34e...:tauri-...-mwj3k80m-cfcy`, **`[HISTORY_BUNDLE] Empty bundle sent for 5c0261ea... (group has no history), addressed to ...tauri-...-mwj3k80m-cfcy`** (the iPhone's device; ten web devices of `gamma` got the Welcome too, two of them a `Full history sent: 1 of 1`). The phone's log: `[QUEUE] Processing Welcome`, `[HISTORY_ADDRESSED] ... admitted - the inviter's push is solicited`, `[WELCOME] Group ... ready`, **`[HISTORY_BUNDLE] 1 nickname(s) taken (unverified) for 5c0261ea... from ...'s join push`**. Opened on the phone, "Parametres du groupe" > "Modifier les pseudos": **"Del6 / Canari Test Delta - Defini avant votre arrivee"** at once, and "Definir un pseudo" for `gamma` herself. Not read: the `localStorage` key `canari_nicknames:v1:<account>:<group>` (a store build exposes no page storage). The account is `gamma`, who has 10 devices, not a fourth account with none; the reading's core (a newcomer's first open, the join push restating the register) is the same. |
| A new group joined while the app is in front | **FAIL, filed (2 of 2)** | Both groups (IPH6G at 15:07:31, IPH6H at 15:17:55 on the app's clock) were joined by the phone within a second (`[WELCOME] Group ... ready`, `Drain complete`), yet **the chat list did not draw the row**: IPH6G stayed absent for 3 min and through a tab change and a pull-down; IPH6H for more than 80 s with a tree read every 10 s. After `button home` and `launch` (a resume) the first screen already listed both, "11 min" and "2 min" old. filed (the entry was read on the Mi 9T and deleted 2026-11-17, see the alpha.7 sitting). |
| "Modifier les pseudos", the web-only halves (1, 3, 4 community, 5, 6, 8) | **NOT TAKEN here** | They are web rig readings, taken on 2026-11-16 by the web sitting; the iPhone has no more to give than the second sitting's group and community halves plus the newcomer above. |
| A HISTORY ask answered "I hold nothing" is final for its roster [entry](protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18), iPhone half | **NOT STAGEABLE with `gamma` and `delta` alone** | The reading needs an answerer that holds no seed row of a `shared` community AND is the only online device of every member on the key group's tree, so that "nothing" is final (a member counts as answered only once EVERY tree device of theirs has said it). `delta` has one device (W5), and any community W5 creates, it holds the seeds of; a community `gamma` creates on the phone, the phone holds. The only "holds nothing" answerers the rig has are `alpha`'s and `beta`'s seats, which the Mi 9T session was driving. Nothing was written for it. |

**Not taken, and why.** Another iPhone-only row of the plan's "Readings owed" that needs no bench build and is not the private-salon Welcome or F1: the live viewer's top bar and the on-air top row are built after `alpha.5` (the End button was still off-screen), the Emojis row and the "server already unreachable" line are in #3678 (after `alpha.5`), the birthday morning notice needs a fixture row dated two days back and an hourly tick, the deploy drill stops dev's services, and the iOS 16 policy row needs an iOS 16 phone. Time went to the ten-minute live and the join.

Dev data written (also in the harness's `WRITTEN-IDS.txt`): one live of `gamma` ("IPH6 live", ended by the sweep), the groups `IPH6G` and `IPH6H` (`delta`, then `gamma`), both DELETED by `delta` through "Supprimer le groupe". `gamma`'s phone keeps the two rows as "Canari Test Delta a supprime cette conversation" (a local copy is removed by "Supprimer localement", not done). **Phone state at the end:** `1.7.0-alpha.5`, `gamma` signed in on dev, "Rester connecte" still ticked (no PIN gate after two relaunches), unlocked, on the chat list, Wi-Fi on, charging; the WDA daemon running.

### The owner's hand rows of the desktop screen share, 2026-11-16 (`1.7.0-alpha.6`)

Read by the owner at about 17:15 in a fresh desktop Chrome on dev, a real share:

| Row | Verdict | What was seen |
| --- | --- | --- |
| 1. The real picker, a WINDOW chosen; a dismissed picker | **`PASS`** | The scene stayed as it was when dismissed. |
| 2. The shared window resized twice | **`PASS`** | Clean. |
| 3. "Arreter le partage" from the browser's bar | **`PASS`** | "Je reviens", live not ended. |
| 4. Sound option and sound heard, webcam light off when cut, overlay drag | **`PASS`** | All three read well. |
| 5. One live in the bell, one push on a watching phone | **NOT TAKEN** | Still owed; the bench takes it with a phone. |

The side-by-side scene was seen and removed the same evening ([decision 23](decisions/owner-decisions-of-2026-11-16.md)).

## The iPhone 12 readings of 2026-11-16, sixth sitting, `1.7.0-alpha.5`: "Envoyer a..." rows 1, 12, 8 (partial) and the F1 PIN path

TestFlight `1.7.0` build `100700005` (`1.7.0-alpha.5`, dev), `gamma` on the iPhone 12 over WDA; senders and the second seat were the `delta` and `gamma` web seats (the Mi 9T's `alpha` and `beta` were not touched). Evidence (syslog, app log, screenshots) is outside the repository.

| Reading | Verdict | What was read |
| --- | --- | --- |
| [21.4](frontend/modules/reels-in-chat.md#214-the-bench-readings-before-the-flip) row 1, RC-0 on phone B (a 58 s take from the tab to one DM) | **PASS** | the take was prepared on the phone and sent to the DM, the tile played on the other seat, no WebView reload; the exact `[video-prep]` figures were not kept off the session, so the bar (10 MB, 30 s) is stated as passed, not as a measurement |
| 21.4 row 12, the lock screen for a take sent to G, the app killed | **PASS** | the push read "CanaReel" (with the clapper) under the group title in French and in English; **one anomaly**: the first push after switching the language to English read "[Media]" with no group title |
| 21.4 row 8, a moderator's purge everywhere | **NOT READ** | the take staged from the web seat was landscape, so the server stored it as a plain post, not a reel: the admin's delete took the plain-post path and the shared file stayed. That says nothing on the reel purge path; the row needs a PORTRAIT take by a non-admin author, then `gamma` as the deleter, then a relaunch with the network cut |
| F1 PIN path (killed app, "Rester connecte" unticked) | **PASS** | see below |

**F1, the PIN path.** The gate was raised by deleting the phone's device from the `gamma` web seat and signing in again with "Rester connecte" unticked (the iOS app has no such switch in Settings; the box is on the gate's "Manual entry" view). Run in one process (send, tap, poll, PIN, poll), the app terminated, a DM from `delta`: the banner tap at about 3 s after the send; **the gate was up 0.5-0.9 s after the tap** (a cold start by the push); the PIN typed through the keypad (3.3-3.4 s, the rig's cost) and "Unlock"; **the conversation with the new message drawn 1.9-2.9 s after Unlock** (1.9, 2.0, 2.9 s, three runs). So the gate costs the PIN and nothing else: the pane is not drawn behind it and is complete about two seconds after it drops. A first, hand-timed pair (banner tapped 70 s late, then 3 s) showed the same landing. The box was ticked again at the gate ("Stay signed in on this device"), and a `terminate` then `launch` came up on the feed with no gate.

**Dev data written** (also in `WRITTEN-IDS.txt`): a reel/plain post by `delta` with its DM and CanaReels sends and the feed post deleted through the product by `gamma`; a 58 s take `gamma` to `delta`; one accidental like of a pinned post, undone through the product; `gamma`'s phone device deleted and re-enrolled; DMs `F1PIN1 probe`, `F1PIN1 second`, `F1PIN2a`, `F1PIN2b`, `F1PIN2c` from `delta` to `gamma` (not cleaned, the thread is theirs).

**Not read in this sitting:** the rotation lock row, the two institution/overlay entries, the first-message DM variant, the editor's edited PHOTO take, the `alpha.6` rows (the update was not taken). They stay owed.

**Defects and oddities to weigh:** the native tab bar overlaps the bottom of a post's menu and of the profile list (the last item sits under it); the server logs `[REEL] delete of undefined` after the repository's remove (the id is read after it); the English "[Media]" first push above.

## The iPhone 12 readings of 2026-11-16/17, seventh sitting, `1.7.0-alpha.6`: the priority rows

TestFlight `1.7.0` build `100700006` (`1.7.0-alpha.6`, dev), `gamma` on the iPhone 12 over WDA, app in English at the start and put back to French at the end; sender and second seat the `delta` web seat (fake-media camera for the lives). The Mi 9T, `alpha` and `beta` were not touched. Evidence (screenshots, the in-app log ring) is outside the repository.

| Reading | Verdict | What was read |
| --- | --- | --- |
| Private salon granted after an in-session join (entry deleted 2026-11-18, every half read), iPhone half | **PASS** | `gamma` joined a community through the invitation card in the DM (general and the public salons listed at once), `delta` then granted `gamma` a private salon and sent three messages: the salon showed its lock and a badge of 3, and opened with all three messages readable. The log reads `externalJoin succeeded`, then `[WELCOME] key group ... installed at epoch 1 - seeds on it now open here`; no `already held`, no `refused`, no race line. The race window of #3691 was therefore not hit in this run (the "arrived while" line was not seen): the PASS is the end-to-end result, not a proof of the new branch. |
| [A salon message arriving before its seed raises its badge](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning), iPhone half | **NOT REPRODUCED: 5 of 5 trials show the badge, but the staging missed the gap under 300 ms** | Five communities, the app backgrounded right after tapping Join, one message to each of the two salons from one web tab, then a relaunch: both salons showed "1 unread message" every time. The first message left about 0.7 s after the Join tap, but the two messages were 1.6 s (trial 1) and 4.4-5.0 s (trials 2-5) apart, never under 300 ms (one tab switching between salons takes 1.6-4.9 s). The log shows `[UNREAD] live stream back: 13 salon(s) unread on the server, 2 count(s) moved here` and NOT the `could not be opened here - its badge is asked of the server's count` line: the new branch was not exercised. The entry stays open. |
| A salon invitation's notice reads as a sentence (entry deleted 2026-11-17) | **NOT TAKEN** | It needs a third account invited by an admin while `gamma` is already in the salon; only `gamma` and `delta` were allowed on this sitting. The granted private salon showed no notice. |
| Emojis preference row (entry deleted 2026-11-18) at 390 pt and at a doubled root font | **PASS** | At 390 pt the description runs in two lines at the full card width with the System/Canari control under it; at a doubled font (iOS dynamic type at its largest, cold start) it runs in four lines, the control still under it. The narrowest text column among the switch rows is about 52 % of the card (the repost row at the doubled font wraps heavily): borderline against "no text column narrower than half", to weigh with the Mi reading. |
| Broadcaster's on-air top row (entry deleted 2026-11-17) at 390 pt and at a doubled font, iPhone half | **PASS** (pill seen once) | With a title, the actions (flip, microphone, camera, share, chat toggle, red End, each 44 x 44) wrap whole onto their own row at both sizes, End and the chat toggle on screen and tappable. End asks "End the live? It disappears for every viewer." and ends it. The "Reconnecting... 10 segments waiting" pill was provoked at the doubled font by turning Wi-Fi off from Control Center; that live then ended by itself, the cut having lasted over two minutes. The pill was not reproduced at 390 pt. |
| Live viewer's top bar (entry deleted 2026-11-17), iPhone half | **PASS for the name staged; the longest name NOT staged** | At 390 pt and at the doubled font the name "Canari Test Delta" is whole and the actions sit on their own row, nothing over the second row. The longest name the app allows could not be staged: the two allowed accounts have fixed names. |
| [Rotation lock](frontend/screen-orientation.md) | **stageable; one observation read** | Control Center opens from a WDA swipe (370,2) to (370,400); the rotation-lock tile is at (72,328) on its main page (a tap lands on the media page when Control Center reopens on it: tap the heart icon in the side rail first); the status bar then shows the lock. With the lock ON the live viewer's "Rotate to landscape" turned the window to 844 x 390 with the top bar and reaction column whole, and the revert button returned 390 x 844. The lock-OFF and lightbox cases of the entry were not taken. Owner decision 20 does not apply: the bench can stage the lock. |

**Not taken in this sitting:** "Envoyer a..." row 8 (a PORTRAIT reel purge from a non-admin author), institution spaces and public, overlays stacked by open order, the first-message DM variant, the CanaReels editor's edited PHOTO take. The sitting ended on the priority rows and the lock; none is claimed. They stay owed on the next iPhone sitting.

**Oddities to weigh (no file yet):** the live-card carousel on the feed did not appear until a relaunch; a stale "Gamma est en live" card stayed on `delta`'s feed after `gamma` ended the live.

**Dev data written** (also in `WRITTEN-IDS.txt`): the communities IPA6a-IPA6g (salons, one private salon, messages) created by `delta` and all DELETED by `delta` through the product; invitation-card DMs to `gamma` (left in the DM); two lives of `gamma` and three of `delta`, each ended (two by loss of connection, the rest through the product).

**Phone left as found:** `gamma` signed in, app in French, rotation lock OFF, Wi-Fi on, default text size, no `syslog live` process running.

## The Mi 9T readings of 2026-11-16, sixth sitting, `1.7.0-alpha.6`: "Envoyer a..." rows 2, 3, 6 and 13 from the CanaReels tab

Mi 9T `fa71073b`, `alpha`, `1.7.0-alpha.6` (dev served `dev.9c544c9`), page console over CDP (A1, 9333); `beta` on web seat W2 (CDP 9223, relaunched after the PC reboot with the fake-media flags, already signed in and unlocked) is the receiver. The iPhone and its accounts (`gamma`, `delta`) were not touched. The rig preflight printed `STOP` on the shared venue (the Mi's account is not among its members) and `pin.mjs` exited 1 on its first repair; neither concerns these rows, which use no shared venue. The Mi's real camera was uncovered (a 4 s take in each row). Evidence (the console lines) is outside the repository.

**Where the sheet is, so the next sitting does not look again.** The CanaReels TAB is `/camera` (`CAMERA_PLACE`, no icon in any bar): from the feed (`/posts`, the "Feed" button of the bottom bar) a right swipe (`adb shell input swipe 150 1200 900 1200 250`) opens it. The shutter is `button[aria-label^="Photo (toucher)"]`; `holdAndSlide` with `holdMs: 4500` films, and the review offers "Modifier la photo ou la video", "Supprimer et refilmer" and **"Envoyer a..."** (`sendToOffered`: destination `feed`, writer on, a video). The sheet lists "Publier sur CanaReels" and every conversation (DMs and groups, no salon). A conversation the other account just added the Mi to is listed within seconds, without a restart. Two driver traps, not product defects: a click on the label "Publier" also matches the publish step's account picker ("Publier en tant que"), so the confirmation button is matched on its exact text; and the DELETE of a post answered 502 then 530 for about three minutes at 22:28-22:31 local (dev's edge could not reach its origin, every `/api/*` path alike), then 200 with no action of ours, the same delete going through at 22:31.

**Targets.** `beta` (W2) created two groups with the product, `MIENV-G1` and `MIENV-G2`, and added `alpha`; with the DM `alpha`-`beta` they are the three conversations of row 2 (the second DM is replaced by a second group, as in the fifth sitting: no third rig account was needed).

| Reading | Verdict | What was read |
| --- | --- | --- |
| [21.4](frontend/modules/reels-in-chat.md#214-the-bench-readings-before-the-flip) row 2, one take to a DM, G and a second conversation from the tab | **PASS** | ONE `[video-prep]` (`2022727 -> 813205 bytes` in 2975 ms), ONE `take ... upload started for its 3 send(s)`, one resumable session (`completed -> f94efd8f`), then `sent in` x3 and `every send settled, 3 of 3 went`. On W2 each of the DM, `MIENV-G1` and `MIENV-G2` carried "CanaReel de Canari Test Alpha, 0:04" ("Appuyer pour voir"); tapped, each played (`readyState 4`, duration 4.18 s, no `error`, `currentTime` advancing to the end). The "third DM read on the server" half is replaced by the second group, read on `beta`'s own seat, not in the database |
| 21.4 row 3, feed AND chats (CanaReels + the DM + G ticked) | **PASS**, the same-video comparison read on decoded frames only | The sheet read "Les conversations recevront la video publiee elle-meme." and "Envoyer (3)". After "Envoyer" the publish step took a caption ("MIENV row 3"); the log: `take ... waits for its publish step's upload`, ONE `encryptAndUpload` (1542879 bytes, segmented, the publish step's), `take ... adopts the published file adf8389f`, `chat hold placed on adf8389f: HTTP 201` BEFORE the first `sent in`, `published 8ada5e6e`, then `every send settled, 2 of 2 went`. The take made no upload of its own. On W2 the post and the G tile are both 718x1278 and 4.075 s; the 16x16 frame signatures at t = 1.5 s agree within about 10 levels per channel (post `126,121,113;187,174,167;90,82,74;26,26,22`, G tile `129,121,114;177,170,161;93,85,76;26,27,20`), where a different feed video reads `111,97,80;...`. The DM tile read 4.033 s on its own probe, 42 ms from the other two for the same file (a duration estimate at the moment of reading, not measured further). This is NOT a byte comparison: the "same video" rests on the adopted file id in the log and on these frames |
| 21.4 row 6, "Supprimer partout" after row 2 | **PASS** | Long press of the tile in `MIENV-G1` then "Supprimer": "Cette video a ete envoyee dans 3 conversations : << Supprimer partout >> la supprime de chacune." Pressed: `delete everywhere ...: 0 queued and 3 sent message(s) of take ...`, `take ... withdrawn (its last standing message was deleted for everyone) - its file f94efd8f is released`, `chat reel ... released: HTTP 200`. On W2 the DM, `MIENV-G1` and `MIENV-G2` each ended on "Ce message a ete supprime." and no `video` element. The earlier half of the row (a plain delete of ONE bubble leaving the other two and the file) was not repeated: it was read in the fifth sitting on `alpha.5` |
| 21.4 row 13, no salon is offered | **PASS** | The sheet listed the DM and the groups only, no salon or channel. In the Campus community's `general` salon, "Ajouter" > "Ouvrir la camera" and a 3.5 s hold logged `opened for chat`, `pressing -> photo on release`, `photo 718x1278` and a photo review: no video in a salon. The review was closed without sending |

Row 3's chat sends were then deleted with "Supprimer partout" ("Cette video a ete envoyee dans 2 conversations": `delete everywhere ...: 0 queued and 2 sent message(s)`, `its file adf8389f is released`, `chat reel ... released: HTTP 200`); the feed post was then deleted by `alpha` through the product (`DELETE /api/posts/8ada5e6e: 200`, `deleted post`). Whether the post's video kept playing after the chat release was not read.

**Dev data written** (also in `WRITTEN-IDS.txt`): groups `MIENV-G1` and `MIENV-G2` (made by `beta`, deleted by `beta` through the product); two takes sent by `alpha` (row 2 and row 3), their chat tiles deleted everywhere by `alpha`; the feed post "MIENV row 3" published and deleted by `alpha`. Nothing else was written; the Campus salon got no message.

**Phone state at the end:** `1.7.0-alpha.6` in the foreground on the feed (`/posts`), `alpha` signed in and unlocked, camera closed, no draft, no offline queue; W2 (`beta`) up on `/chat` with the fake-media flags. The phone's Wi-Fi was never toggled.

**Not taken** (the rows are not the Mi's in this sitting): 1 and 12 (the iPhone as phone B), 8 (an admin seat, held by another session). Rows 4, 5, 7, 9, 10 and 11 stay as read in the fifth sitting on `alpha.5`, not repeated here.

## The iPhone 12 readings of 2026-11-16, eighth sitting, `1.7.0-alpha.6`: the "Envoyer a..." rows 2 to 8, 10, 11 and 13

TestFlight `1.7.0-alpha.6` on the iPhone 12, `gamma`, French, over WDA; the second party was the `delta` web seat (a 500 px window, widened for the clean-up) and the `gamma` web seat for the sender's other device and the moderator. The Mi 9T and its accounts were not touched. Only two accounts were usable, so the "second DM" of row 2 was a second group (`IPE13G2`); the groups `IPE13G1`, `IPE13G2` and `IPE13G3` were created by `delta` and deleted through the product at the end. Rows 1 and 12 were read as phone B in the [sixth sitting](#the-iphone-12-readings-of-2026-11-16-sixth-sitting-170-alpha5-envoyer-a-rows-1-12-8-partial-and-the-f1-pin-path) and are not retaken.

| 21.4 row | Verdict | What was read |
| --- | --- | --- |
| 2, one take to a DM, G and a second conversation | **PASS** | one 4 s take, three targets: `Queued take ... for 3 conversation(s)`, one `take prepared: 3786397 -> 445550 bytes`, `every send settled, 3 of 3 went`; the tile played on `delta` in all three (540x960, 4.2 s). |
| 3, feed AND chats | **PASS** | the sheet said the conversations receive the published video itself; the log read `waits for its publish step's upload`, `adopts the published file`, the chat hold placed BEFORE `sent in`, 1 of 1 went; the group tile plays at 718x1278, the published file's size. "The same video" rests on the adopted file id, not on a pixel comparison. |
| 4, a refused target while the others go | **PASS** | take online, DM and G1 ticked, network cut (`Flush skipped - offline`), `delta` removed `gamma` from G1, network back: `evicted - permanent failure`, `a reel send failed for good - one notice: named`, `every send settled, 1 of 2 went`. G1's bubble read "Non envoye : vous ne faites plus partie de cette conversation"; the DM send went. The toast itself was not seen on screen (log only). |
| 5, "Annuler partout" | **PASS**, `[UPLOAD-RELEASE]` not exercised | offline, queued for three; the dialog offered "Annuler partout" for the 3 conversations; `delete everywhere ...: 3 queued and 0 sent`, three withdrawn, `it held no uploaded file`. The release path needs an upload session and is not reached while the take never uploaded. |
| 6, "Supprimer partout" | **PASS** | a take to the DM, G2 and G3 played on `delta` in all three; a plain delete of ONE (G3) left the other two and the next dialog said "envoyee dans 2 conversations"; "Supprimer partout" then read "Ce message a ete supprime." on `delta` in the three; `0 queued and 2 sent`, `file ... is released`, `chat reel ... released: HTTP 200`. |
| 7, the sender's other device | **PASS** | the `gamma` web seat's sent-take bubble offered only a plain "Delete" ("Permanently delete this message?"), no "everywhere" act; after deleting one copy the DM tile still played on `delta`, so the shared file was kept. |
| 8, a moderator's purge, everywhere | **PASS**, second attempt | `delta` (non-admin) published a PORTRAIT file (720x1280, gallery input) with CanaReels + DM + G2; the `gamma` web seat (admin) deleted the feed post: server `Reel purge (moderation) deleted ..., a file chats held (reel_moderated)`. On the iPhone the DM tile read "Media expire." then "CanaReel de Canari Test Delta supprime"; after airplane on, a force-kill and a relaunch it still read "supprime" (durable); G2, tapped online, became "supprime" too. **The first attempt was void:** the iPhone had already played the feed video, and a device that fetched a file keeps playing its local copy after the purge (the file route answered 410 meanwhile). The purge does not reach a copy already on a device. |
| 9, weak network | **NOT READ on the iPhone** | a 42 s take, 3 targets, uploaded in 2 s once prepared (12 s), while the airplane switch takes about 90 s to settle: no upload could be interrupted. The Mi half is in the [Mi sitting](#the-mi-9t-readings-of-2026-11-16-second-sitting-170-alpha2). |
| 10, a kill during "Preparation NN %" | **PASS**, thin proof | a 30 s take to two targets, force-kill 6 s after "Envoyer (2)" (preparation takes 8 to 12 s), relaunch: `preparing its chat-reel take (25756562 raw bytes)` again, `take prepared`, one upload session, `sent in` once per conversation, `every send settled, 2 of 2 went`. The pre-kill lines never reached the log ring (unflushed), so that the kill landed inside the preparation is inferred from timing, not read. |
| 11, the chat camera's single send | **PASS in a DM; the group half NOT taken** | "Ajouter" > "Ouvrir la camera", a hold the WDA cut at 60 s: one review "Envoyer", one `take ... upload started for its 1 send(s)`, one `sent in`, and the tile on `delta` plays 60.16 s. |
| 13, no salon is offered | **PASS** | no salon in the sheet's list; in a salon ("general") "Ajouter" > "Ouvrir la camera" opened a camera whose 3 s hold produced a PHOTO (the pending file was named `canari-ph...`); removed unsent. |

**Dev data written** (also in `WRITTEN-IDS.txt`): the three groups above (deleted through the product), the DM and group tiles of the takes (left in a bench DM), two portrait CanaReels published and deleted through the product (one by `gamma` on the phone, one by the `gamma` web seat), and possibly one earlier portrait CanaReel by `delta` ("IPE13 portrait reel r8") left on the feed by a stopped attempt, still to delete through the product. Nothing was sent from `alpha` or `beta`.

**Defects and oddities:** the chip of a ticked target that the search field filters out shows the raw hex id instead of the name (fixed: [reels-in-chat section 22](frontend/modules/reels-in-chat.md#22-the-two-paths-owner-2026-11-16)); the dialog's "N conversations" count stayed stale on the phone after another device deleted one copy; after the network returned, the camera kept "Canari est injoignable" until a retry tap (a dev edge 530 blip at that minute, not separated); one take opened its review with "Suivant" instead of "Envoyer a..." while the camera still said "Ouverture de la camera", and did not repeat.

## The Mi 9T readings of 2026-11-16, fifth sitting on `1.7.0-alpha.6`: the salon badge and grant rows, the live bars, the push

`1.7.0-alpha.6` (`versionName` 1.7.0, installed by the earlier sitting of the day; `/api/version` named `1.7.0-alpha.6`, `dev.9c544c9`) on the Mi 9T, the `alpha` account, dev estate. The second party was `beta`'s web seat W2; `gamma` and `delta` (the iPhone's accounts) were not touched. Taps went through `cdp.mjs click` (the live's "Demarrer le live" and every system key through `adb`), and each badge was read only after `am start`, a preflight and the app in the front. **Cleanup first, from the sitting before:** `beta`'s communities `MIA6T1` and `MIA6T2` were deleted through the product from W2 ("Supprimer la communaute", the typed name), then the two invitation cards left in the `alpha`-`beta` DM ("Plus d'actions", "Supprimer", confirmed). Evidence (screenshots, the console capture) is outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| A salon message arriving before its seed raises its badge, Mi half ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **`PASS`, 5 of 5 valid trials** | Each trial a fresh community (`salon-a`, `salon-b`) whose invitation card `beta` posted in the DM; `beta`'s composer was armed in `salon-a`, `alpha` tapped the card then "Rejoindre la communaute", `beta` fired 600 to 1000 ms after that click (measured 800, 800, 601, 801 and 1001 ms) and the phone went HOME at once. **Validity, read on the dev database (read-only):** `alpha`'s `channel_members.createdAt` was BEFORE the first message in all five, by 0.79, 1.46, 0.55, 0.74 and 1.18 s. After `am start`, the preflight and the community opened, `salon-a` showed a badge of **1** in every trial and `salon-b` none |
| Same, the log line | **NOT READ** | The release build prints nothing to logcat, and the page's console is readable over CDP only while the page is in the front and its socket is the live one; the frames arrived with the app backgrounded. The line `could not be opened here - its badge is asked of the server's count` was therefore not seen. A badge of 1 shows the count arrived, not that the seed was missing at that instant |
| A private salon granted after an in-session join is readable, Mi half (entry deleted 2026-11-18, every half read)), two trials | **`PASS`, 2 of 2** | In the community just joined by the card, `beta` opened the salon's access panel first, then granted `alpha`, closed the panel and sent three messages (a first after 3 s, the next two 10 to 20 s apart). On the phone the rail listed `salon-p` with its lock at once, **no reload**, with a badge of **3** (exactly the messages sent after the grant); opened, the room held the three messages. The second trial (`salon-p` made after the join, a 2 s then 10 s cadence) read the same. The race of the iPhone log (`already held - redelivered Welcome ignored`) was not met, so the fix's own branch was not exercised on this phone |
| A salon invitation's notice reads as a sentence, live and from history (entry deleted 2026-11-17)), Mi half | **`PASS` for what the bench could stage** | The invitee had to be a non-member: `alpha` left a community through its settings, `beta` invited `alpha` again from the members panel ("Generer une invitation"). The salon's thread read, centred and neutral, "Canari Test Beta a ajoute Canari Test Alpha au groupe" (the same sentence as a group's), no raw `{"newUsers"...}`, and **no unread badge and no ring** on any salon of the community; after a document reload (PIN again) the same line was there. The id shape is still not sent (the writer is held), so the "older sentence notice" is the shape just read. **Not staged:** an account C that is neither the inviter nor the invitee (the only other accounts are the iPhone's), so the reading is `alpha` as the invitee reading its own add |
| The live viewer's top bar, name whole (entry 360-436 px (entry deleted 2026-11-17)), Mi half | **`PASS` at 436 and at 360 css px** | `beta`'s live ("A6 bars") from W2, opened from the feed card. At **436** (the phone's own width): the identity column is 412 css px wide (name, then LIVE, time and count), the six actions are one group on their own row under it, "Canari Test Beta" whole, nothing over the second row. At **360** (`wm density 480`, then put back to the original override 396): identity 336 wide, the actions on a third row from x=44 to 348, each 44x44. 360 is an EMULATION of a small phone by density (the page reloads and the PIN re-locks), not a small phone. **Longest name: not staged**, see below |
| The broadcaster's on-air top row, with a title and the "Reconnexion..." pill (entry on-air top row (entry deleted 2026-11-17)), Mi half | **`PASS` at 436 and at 360 css px** | `alpha` went live from the composer with a 42-character title (limit 80), then Wi-Fi was cut for 9 s: the pill read "Reconnexion... 7 segments en attente" (8 at 436). The actions form one non-shrinking group on their own row: at **436** End spans 380-424 and the chat toggle 328-372; at **360** End spans 304-348 and the toggle 252-296, all 44x44 and inside the page. Both lives were ended through "Terminer" then "Terminer le live". The doubled root font was not read |
| One push when a desktop seat goes live (entry screen share, item 5 (entry deleted 2026-11-17)), Mi half | **`PASS`, with a synthetic capture** | `beta` (W2, the rig's fake devices) went live, then pressed "Ecran" on the scene bar (a synthetic capture, never a real screen). The phone's tray held ONE notification for it, "Canari Test Beta est en live" over the live's title, on the social channel, at the live's start; the scene change raised no second one. There is no bell row by design (a live's row is deleted when it ends, [lives](services/lives.md)), so the "bell" is the account's push switch. The real tab or window capture stays the owner's |
| "Server already unreachable" once per spell (entry deleted 2026-11-18, fully read), Mi half | **`NOT READ`** | A `[CONNECTIVITY]` hook was put in the page. Wi-Fi and data cut, six in-app navigations over 100 s, then back: the hook holds only `browser reports offline` then `browser reports online`; no request failed (the screens were cached), so neither `server unreachable` nor `already unreachable` fired. A system HTTP proxy to a non-routable address (to make requests stall instead of fail) was set and is NOT honoured by the WebView (a fetch answered in 30 ms), and was put back to none. The once-per-spell line needs a REQUEST DEADLINE while the verdict is "unreachable", which needs packets dropped on the way, not a link that is down |
| "Envoyer a..." to several targets, the Mi rows ([entry](frontend/modules/reels-in-chat.md#214-the-bench-readings-before-the-flip)) | **`NOT READ`** | The sheet is offered only on the CanaReels TAB's review of a video. The composer's own camera ("Ouvrir la camera") reviews a clip with "Suivant" and a post's CanaReel page, as before; the reel viewer's "Partager" opens the older share sheet (it lists salons: not the new sheet). The tab's camera was not found in this sitting, and the rows also need a third conversation account. Two groups were made for them and deleted unused |

**Longest-name half, deleted 2026-11-16 (owner decision 20).** The live viewer's name is the account's display name, which comes from the identity provider and is not editable from the product, so no staging puts the longest name the app allows on a live without changing a test identity. What the bar does with a long NAME is therefore read only by its layout test (`LiveViewer.svelte.test.ts`) and by the 436 and 360 geometry above.

**Found.** Nothing new to file. Observations: `pin.mjs` still exits 1 on the first preflight after a reload or a density change and passes on a later one; `am start` after HOME brings the app forward (a monkey launch does not); the hardware Back pressed three times from a composer left the PIN gate up.

Dev data written (all in the harness's `WRITTEN-IDS.txt`, every one undone through the product): `beta`'s communities `MIA6U1` to `MIA6U5` and groups `MIA6G1`, `MIA6G2` (deleted by `beta` from W2; `alpha` was re-invited once into `MIA6U5`), one live of `beta` (ended from W2) and two lives of `alpha` (ended on the phone); `lives` reads 0 rows. No dev service was stopped. **Phone state at the end:** `1.7.0-alpha.6`, `alpha` signed in and unlocked on `/posts`, display density back to the original override (396, 436 css px), the HTTP proxy `:0`, Wi-Fi and mobile data on.

## The iPhone 12 readings of 2026-11-17, night sitting, `1.7.0-alpha.6`

TestFlight `1.7.0 (100700006)` (`1.7.0-alpha.6`, tag on `17732cc0c`) on the iPhone 12, `gamma` on dev with "Rester connecte" ticked (never touched), driven over WDA (`tools/ios-device`), 00:19-00:55 on the phone's clock (UTC+1). `delta`'s web seat W5 (CDP 9227, fake media) staged the live and the community, `gamma`'s web seat W4 (CDP 9226) deleted a leftover post; the Mi 9T, `alpha`, `beta` and the Pixel were another session's and were not touched. The pulled in-app log (`applog.mjs`) and the screenshots are outside the repository. **Scope:** the plan's "Readings owed" entries whose code is in `alpha.6` (checked with `git grep` on the tag: the admission-ordered list row, the popover and notification fixes and the composer-place banner are built AFTER `alpha.6` and were not read), minus everything touched by the open PRs `#3704`, `#3712`, `#3719`, `#3720` and `#3725`.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| The Emojis preference row at 390 pt (entry deleted, closed by this reading) | **`PASS`** at 390 pt (the doubled root font was not set) | Settings > Preferences: the Emojis description ran in two lines at 252 pt inside the 308 pt card with the "Systeme / Canari" control UNDER it, full width (41,716, 308x41). No row kept a text column narrower than half the card: Bruitages 158 pt, Vibrations 183, Suggestions dans le partage 188 (its nine-line description sits beside a switch), Theme 245, Emojis 252, against a floor of 154. The entry's closing reading is the 390 pt screenshot; the doubled root font is not something the bench sets on iOS and is not claimed |
| The live viewer's top bar at 390 pt (entry deleted 2026-11-17)) | **`PASS`** at 390 pt | `delta` (W5) on air with an 80-character title; the phone opened the live from the feed card (after a pull-down: the card follows a start only after a refresh on this build). The name "Canari Test Delta" is whole (118x22 at 44,60), LIVE, the time and the count are one row under it, and the six actions (report, sound, rotate, chat, share, close) are ONE group on their own row (y 111, each 44x44, the close ending at x 378 of 390), none over the second row. The doubled root font was not set |
| The broadcaster on-air top row at 390 pt (entry deleted 2026-11-17)) | **`PASS`** at 390 pt, the pill half DELETED (decision 20) | `gamma` on air from the composer ("En direct") with a 76-character title: the identity column (name whole), LIVE 0:08 and the count, the title button (256x32), then ONE row of flip, microphone, camera, share, chat toggle and End (y 155, each 44x44, End at 334-378). "Terminer" was tapped: the confirmation "Terminer le live ? Il disparait pour tous les spectateurs." then "Live termine"; the live ended through the product. The "Reconnexion..." pill could not be drawn: it needs the network cut while the app stays in front, and the bench has no Control Center (Settings takes the app off screen, which pauses the live) |
| An edited PHOTO take, iPhone half [entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning) | **`PASS`** for the export (the room was dark) | Composer, "Ouvrir la camera", the lens flipped, a short tap on the shutter (both lenses drew black at 00:29: it is night, so the frame is a real capture of nothing much), "Modifier la photo ou la video", an emoji placed and "IPN photo" typed and confirmed with OK, "Suivant": "Nouvelle publication" holds a 1/10 attachment whose thumbnail shows the text and the emoji burned onto the frame. Not published; closing the composer left a draft, cleared with "Effacer" |
| Overlays, the guided help over a quiet app (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **`PASS`** | Preferences > "Revoir la visite": "Bienvenue sur Canari 1/6" drew over the feed, a live card included, with the header and the tab bar dimmed under it; "Passer" closed it |
| Overlays, the toast over the stack | **`PARTIAL`, not closed** | In the CanaReels viewer, Partager then "Copier le lien": "Lien copie" drew at the top of the screen above the viewer, but the sheet had already closed when it drew, so a toast over an OPEN sheet was not captured (the Mi's reading ended the same way) |
| Institution reach, the card chip in the dark theme and the composer ([entry](backlog.d/reading-owed-an-institution-chooses-each-post-s-spaces-and-public.md)) | **`PASS`** for the dark chip; the edit form is **NOT STAGEABLE with `gamma`** | As "Ecole Fictive" with the five Saint-Etienne spaces and "Etudiants": the hint "Seuls les etudiants des espaces coches et les membres de Ecole Fictive le verront." and the card chip "Etudiants - 5 espaces" read in the dark theme (Sombre) as they did in the light one on 11-14. The card menu offered no "Modifier le post": `viewerIsPublisher` is true only for a MANAGER of the institution, and `gamma` is a platform admin who publishes as any institution without managing it (`Supprimer le post` comes from the moderation tier, and `Signaler ce post` is offered too). Seen in passing: with the five spaces ticked the text field sits BELOW the picker and is reached by scrolling inside the dialog (a swipe that starts on the footer scrolls nothing); the card menu of a post low in the feed still ends under the tab bar (its fix is after `alpha.6`). The post was deleted through the card menu and the theme set back to "Clair" |
| A salon opened on a cold start reads its rows after the key-group drain (entry deleted, closing reading met) | **`PASS`, 1 run of 1; the deferral branch itself was not exercised** | `gamma` joined a fresh community by the invitation card (`delta` the only other member), the app was ended with `terminate`, then `delta` posted the first message of `salon-d` (a seed minted while the phone was away). The killed-app banner read "IPNdrain... - #salon-d / Canari Test Delta / IPN drain one" in clear; a hold then a tap on it cold-started the app on the salon. The in-app log of that start: `[QUEUE] Drain start ... messages=1`, `Drain complete` at 00:44:17.685, then `[CHANNEL] page of ffa9b7f8 decoded after its salon entry was decided` at 00:44:17.898 and the row "IPN drain one" drawn at the first open. No `missing seed` line, no `[GRAINE]` request for the salon's seeds, and no `drained` deferral line (the drain was over 213 ms before the page was decoded, which the entry allows). At the join: `externalJoin REFUSED ... (base 0, reason epoch_mismatch, group at 1) - attempt 1/3` then `externalJoin succeeded ... (base epoch 1)` 355 ms later, the first-attempt base-0 pattern already described in [the two-devices entry](backlog.d/p3-two-devices-of-one-account-joining-a-community-at-once-one-exhausts-its.md) |
| A HISTORY ask answered "I hold nothing", iPhone half [entry](protocols/channel-encryption.md#24-a-history-ask-answered-i-hold-nothing-is-final-for-its-roster-wp-hold-nothing-decided-2026-10-18) | **deleted under decision 20** | Not stageable with `gamma` and `delta` alone (the 11-16 sixth sitting's finding, unchanged): the answerer must hold no seed row and be the only device of its member |
| Rotation: the iPhone's lock ON, the physical lock-OFF turn and an iPad-like resize ([entry](frontend/screen-orientation.md)) | **deleted under decision 20** | The rotation lock is not settable from the bench (no Control Center), a phone cannot be tilted from here and an iPhone has no Split View |
| A salon invitation's notice read by an account that is neither inviter nor invitee; a private salon granted after an in-session join; a salon message before its seed raises its badge | **not taken** | The first needs an account C beyond `gamma` and `delta` that is not the other session's; the other two are touched by `#3704` and were excluded by the brief |
| A form's respondent account fields; the live scenes bar; the desktop screen share | **not taken** | `#3719` and `#3712` touch the first two (excluded by the brief); the third is a desktop reading |
| The deploy drill, iPhone salon half | **not taken** | It stops dev services while the Mi session was sending |
| Birthdays, the iPhone morning notice | **not taken** | The notice runs at minute 13 of every hour from 08:00 Paris: a night sitting cannot see it |
| Campus trends, the iPhone crossing | **not taken** | The two staged probes of 11-16 were crossed by the Mi sitting (each now shows its heart beside the nine staged reactions); a fresh crossing needs nine synthetic reaction keys written to dev's database per probe, not done from a night sitting |
| One "server already unreachable" line per spell | **not taken** | Same finding as the Mi's: with the network off, requests fail at once and never reach a deadline; the bench has no silently dropping uplink |
| "Modifier les pseudos" item 5, an older build in the same group | **not taken** | It needs a pre-nickname build installed from TestFlight over a signed-in phone |
| Overlays over a REEL from a chat | **not taken** | CanaReels in chats are not flipped |

**Found.** Nothing to file. Observations, none a verdict: the feed's live card appears only after a pull-down on this build (`#3720` is its fix, after `alpha.6`); a notification held then tapped over WDA cold-started the app on the salon in about twelve seconds; the camera's frame was black in a dark room, so a take at night proves the pipeline and not the picture.

Dev data written (all in the harness's `WRITTEN-IDS.txt`): two lives (`delta` from W5, `gamma` from the phone), both ended through the product; one institution text post by `gamma` as "Ecole Fictive", deleted through the card menu; the leftover post "IPE13 portrait reel r8" of `delta`, deleted by `gamma`'s web seat through "Delete post"; the community `IPNdrainqdln` with `salon-d` and one message, deleted by `delta` through the product. **Left in place:** the invitation-card message `delta` sent to `gamma` (the bench DM keeps its earlier test tiles; the rig's bubble delete could not target a card). **Phone state at the end:** `1.7.0-alpha.6`, `gamma` signed in and unlocked on the chat list (no PIN gate), theme "Clair", Wi-Fi on, charging, the WDA daemon running; the deleted community's row may still show until the next refresh.

## The Mi 9T night readings of 2026-11-17, `1.7.0-alpha.6`

Mi 9T, `1.7.0-alpha.6` (`versionCode` `100700006`, read with `dumpsys package`), dev, `alpha`; the peer was `beta`'s web seat W2 (CDP port 9223). `gamma` and `delta` (the iPhone's) were not touched. **Scope:** only code that is in `v1.7.0-alpha.6` (checked per entry with `git merge-base --is-ancestor`): #3687 (the salon page decoded after the key group's drain), #3678 (the Emojis row, the once-per-spell line) and #3690 (the on-air top row) are in it; #3711 (a group joined with the list in front), #3714 (a banner in the composer's place), #3713 (the popover and notification fixes) and #3684 (the form's respondent account fields) were merged after it and were NOT read. The rows of the open PRs #3704, #3712, #3719, #3720 and #3725 and the "Envoyer a..." rows were left alone. The doubled root font is `settings put system font_scale 2.0` (root `32px`, read from the page), the 390 css width is `wm density 443`; both were put back (0.85, 396, 436 css) at the end. Evidence (screenshots, the push reading's logcat) is outside the repository, in `mi-night/` of the harness directory; every dev write is in `WRITTEN-IDS.txt`.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| The Emojis preference row at 390 css px and at a doubled root font (entry deleted 2026-11-18) | **`PASS` for the Emojis row; `FAIL` for its neighbours** | 390 css px: the description runs in two lines at 255 of 358 css px (icon column on the left) with the "Systeme / Canari" control under it. At `font_scale` 2.0 the description wraps to five lines at the same width and the control stays under it, whole. **Neighbours at 2.0:** "Langue" reads one word per line beside the FR / EN control, and the "Visite guidee" row keeps a 148 px text column (0.41 of the card; 0.39 at the normal font) with its "Revoir la visite" button cut off at the screen's right edge. The entry's bar "no text column under half the card" is not met by that row: fixed in the same shape in the entry above, the reading at 2.0 is owed. The switch rows keep 0.53-0.54 |
| The live viewer's top bar at a doubled root font, Mi half (entry deleted 2026-11-17)) | **`PASS` at 390 and at 436 css px** | `beta` live ("N2 bar") from W2, opened from the feed card. 390 css: "Canari Test Beta" whole, LIVE / time / count on the next row, the six actions one group on their own row (x 74-378, each 44x44, inside the 390 page); 436 css: the group at x 120-424. `beta`'s live ended from W2 |
| The broadcaster's on-air top row at a doubled root font, Mi half (entry deleted 2026-11-17)) | **`PASS` at 390 and at 436 css px** | `alpha` on air with a 42-character title and the "Reconnexion... 6 segments en attente" pill (Wi-Fi and data off 10 s): the actions are one group on their own row, End at 380-424 (436 css) and 334-378 (390 css), the chat toggle beside it, all 44x44 and inside the page (screenshots). Both lives ended through "Terminer" then "Terminer le live" |
| A shut phone joins a private salon granted to it before it ever loaded the community (PK2 (c), entry (entry deleted 2026-11-17)) | **`PASS`, by the admitter's Welcome** | MCS heartbeat checked, the app dead (`am kill`, no UI process). `beta` (W2) made community `NPK1` (`salon-pub`, a private `salon-p`), added `alpha` through the members panel (logcat: `isWelcome=true ... background join`, `processReceivedWelcomeBackground: group joined`, `markMembershipActive: HTTP 201`), then granted `alpha` the private salon and sent two messages: a second `isWelcome=true ... background join` for the salon's key group at the grant, then `decryptProto: graine key material, 1 seed(s)`, `handleChannelMessage: ... showsMessage=true bodyChars=19`, and the shade row "NPK1 - #salon-p / Canari Test Beta : NPK priv secon..." in clear. A tap on it started the app (PIN): the rail listed `salon-p` with a badge of 2 and both messages were drawn on the first open. **The route read is an online admitter's Welcome, not `joinKeyGroupFromPush`** (the push join is for a seat nobody admitted; with `beta` online it is never reached, and the bench cannot take the admitter away without breaking the community: deleted under decision (20)) |
| A salon opened on a cold start reads its rows after the key-group drain (entry deleted 2026-11-17)) | **`PASS`, the "no deferral" branch** | Same staging: the salon's seed arrived through the push while the app was dead, the cold start came from the notification tap. The in-app log ring (`CanariDBLog`, read after a home press) holds `key group 44e69ae0 drained`, then `channel_294699d1 stored page drawn (2 row(s)) before the server page`, **no** `unreadable` / `missing seed` line for that salon and **no** `[GRAINE]` request for it. The `decoded after key group y drained` line never printed because every seed was already held, which the entry allows; the deferral branch itself was not exercised |
| The toast over the overlay stack (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **NOT read** | Looked for a toast raised while an overlay stays open: a comment sent from a post's comments sheet with Wi-Fi and data off drew an inline error in the sheet ("Impossible de contacter le serveur...") and no toast, the draft stayed. Nothing landed on dev (the sheet reopened online lists none). No other action found that toasts under an open overlay |
| "Server already unreachable" once per spell, Mi half (entry deleted 2026-11-18, fully read) | **deleted under decision (20)** | Tried twice on `alpha.6` (2026-11-16): the line needs a request deadline while the verdict is "unreachable", i.e. packets dropped on the way, and a downed link or a system proxy the WebView ignores produce neither. The bench has no silently-dropping network |

**Deleted under decision (20), each with its measured reason** (the entries carry the dated lines): the seed mirror's step 5 (a throwaway account deleted from Settings alone on an install: none exists, `alpha` is not to be deleted); "Modifier les pseudos" item 5 and its undefined "row 3" (an older build means an uninstall and a fresh enrolment, and no text defines row 3); the history ask's Mi premise (the phone must hold no seed of a community a web seat joined after its history: a join hands it one, measured twice); the sealed caches' "file opened on the other phone" and new-backup notice (a pre-seal build with data, and the server's floor `v1.6.6` is later than the seal); the salon-invitation notice's account C (a third account that is neither inviter nor invitee: the bench's only others are the iPhone's); the rotation's physical lock-OFF turn, Android 9-12 and a second Android 13+ maker (no sensor to tilt, no second device); PK2 (c)'s push-join route proper (above).

**Not taken, and why.** The salon half of the deploy drill (it needs a dev container stopped over the private SSH route, not done in this sitting), sharing's sign-out with a second account, campus trends' fourth counted push and Recents order, and every row whose code is not in `alpha.6` (above).

**Traps met.** `adb input tap` on the comment send arrow while the AdbKeyboard bar is up lands on the IME's "Switch IME" row (the layout moved): click the button with `document.querySelector('[aria-label="Envoyer le commentaire"]').click()`. A hardware Back with the comments sheet open and the keyboard up closes the sheet. A tap computed before the pre-live sheet's layout settles misses "Demarrer le live": read its rectangle again after the title fill, then tap.

Dev data written (all in `WRITTEN-IDS.txt`, undone through the product): two lives of `alpha` (ended on the phone) and one of `beta` (ended from W2), community `NPK1` (made, populated and deleted by `beta` from W2); no comment landed. **Phone state at the end:** `1.7.0-alpha.6`, `alpha` signed in and unlocked on the feed, font scale 0.85, density 396 (436 css px), Wi-Fi and mobile data on.

## The iPhone 12 readings of 2026-11-17, ninth sitting, `1.7.0-alpha.7`: the "Envoyer a..." rows on the new screens

TestFlight `1.7.0` build `100700007`, installed over alpha.6 from TestFlight ("Update", then read in the app: Settings, "A propos", "Version de Canari 1.7.0-alpha.7"), `gamma` on dev, French, driven over WDA (`tools/ios-device`); the second party was `delta`'s web seat W5 (CDP 9227, relaunched once after its tab crashed, signed in and unlocked). The Mi 9T and `alpha`/`beta` were not touched. Two groups stood for the second and third conversations (`IPA7G1`, `IPA7G2`, made by `delta`, `gamma` added). Evidence (screenshots, the pulled in-app log ring, the syslog) is outside the repository.

| 21.4 row (on section 22's screens) | Verdict | What was read |
| --- | --- | --- |
| 2, one take to a DM, G1 and G2, from the tab | **PASS** | The tab's camera (right swipe from the feed): the review reads "Publier" and "Envoyer a...", no "Suivant". The list shows "CanaReels / Publier", "Recents" and "Groupes et discussions", round ticks, chips and "Envoyer (3)"; a group row names its other member. The log read `Queued take ... for 3 conversation(s)`, ONE `take prepared: 1242102 -> 79394 bytes`, `every send settled, 3 of 3 went`; the camera was free again. On `delta` the tile played in all three (540x960, 3.7 s) |
| 2, the same with a PHOTO | **PASS** | A tap on the shutter, the same review and list, "Envoyer (3)": `a camera photo to 3 of 3 conversation(s)`, one upload per conversation; on `delta` an ordinary image (`canari-photo-...jpg`, 718x1278) in the DM, G1 and G2, not a tile |
| 3, feed AND chats (Publier + G1) | **PASS** | The sheet said "Les conversations recevront la video publiee elle-meme."; "Envoyer (2)" opened the publish step ("Nouveau CanaReel", the caption) with the toast "Envoi a 1 conversation"; log: `Queued take ... awaiting its publish step`, `waits for its publish step's upload`, `adopts the published file`, `every send settled, 1 of 1 went`; the camera then went to the feed. G1's tile played on `delta`. "The same video" rests on the adopted file id, as before |
| 11, DM half | **PASS** | The camera header read "Envoyer a" over "Canari Test Delta"; the review showed "Ajouter des destinataires" and the primary button named "Envoyer a Canari Test Delta" (drawn "Canari ..." with a send arrow: the name is truncated in the button, its accessible name is whole). "Ajouter des destinataires" opened the list with the DM ticked ("Envoyer (1)"); ticking G2 gave "Envoyer (2)", and the press returned to the conversation with the tile "envoye A l'instant"; G2 got its tile (2 in all). The name button alone sent one bubble (0:02), the camera closed back onto the conversation; it arrived on `delta` |
| 11, group half | **PASS** | In G1 the header read "Envoyer a / IPA7G1", the button "Envoyer a IPA7G1", "Ajouter des destinataires" pre-ticked G1; ticking the DM sent to both (G1 +1, DM +1) and returned to the group; the name button alone sent one bubble to G1 (3 then 4 tiles on `delta`) |
| 13, no salon is offered | **PASS** | No salon row in any list read (the sheet lists the groups and the DMs only). In the salon "general" of a community the camera has no "Envoyer a" header, a 3 s hold gives a photo-only review whose button is "Ajouter", removed unsent |
| The old oddity "a take opened its review with Suivant" | **Not recurred** | Seven reviews (six takes and a photo) all read "Publier"/"Envoyer a..." or the conversation's name; "Suivant" never appeared. Seven is not proof of absence |

**Observation, filed nowhere yet.** After the first take's list send the tab's camera re-armed (`reel-camera#2`) and 41 s later, with the phone idle and nothing sent, the log carried `[AUDIO] microphone released by reel-camera#2 (its audio tracks stopped)` then `W [camera-session] #3 the microphone ended - photos only` and `W [reel-capture] live with no microphone (feed): photos only`. The next camera open re-took the microphone and every later hold made a video, so no user-visible effect was met; whether the track ended on its own (an OS interruption) or was stopped by the previous session's cleanup is not separated.

### Ninth sitting, continued: the alpha.7 code, the institution form, the live bars, trends, rotation, frame timing

All on `gamma` (iPhone, `1.7.0-alpha.7`, French) with `delta` on the W5 web seat as the second account; the clock is Paris time, 09:00-10:30.

| Reading | Verdict | What was read |
| --- | --- | --- |
| #3713, a menu ends above the tab bar | **PASS** | A post menu opened low in the feed clamps above the tab bar (panel bottom about 752 pt, bar at 761 pt) and scrolls inside; "Supprimer le post" (y 697-737) is whole and tappable above the bar, and deleted my own post. The profile overflow menu was not read |
| #3713, a group notification keeps its title | **PASS** | `delta` sent a photo to the group IPA7G1 with the app backgrounded: title "IPA7G1", sender "Canari Test Delta", body "Photo" - in French and again after switching the app to English; the language was put back to French |
| #3711, a group joined with the list in front is ordered by admission | **PASS** (visible half) | With the chat list in front (longer than one screen) `delta` made IPA7G3 and added `gamma`: the row appeared at the top ("A l'instant") within about 3 s. The log line `the Welcome carries no server time` is NOT in the iPhone's app log of the sitting (24,361 lines): the visible order is read, the mechanism line is not |
| #3719, closing a form by hand | **PASS** (owner half) | On the published form "Banc paid cash" the menu offers "Clore le formulaire", a confirmation dialog, the toast "Formulaire clos." and the badge "Ferme"; the menu then offers "Rouvrir le formulaire" and the badge goes. The respondent half ("Ce formulaire est ferme") is NOT read: `/forms/<id>` and `/f/<id>` redirect on both seats of the rig |
| #3684, respondent account fields | **PASS** (editor half) | "Qui a repondu" on a public draft: six boxes (Nom and Prenom ticked; E-mail, Promo et formation, Statut eleve / personnel, Campus unticked); public off gives five (no E-mail). Not read: the anonymous variant (switch disabled), the respondent notice, the list columns, the filter and the export |
| #3720, the feed's live card follows a start and an end | **PASS** | `delta` went live (fake media seat): the card "Canari Test Delta est en live" appeared on `gamma`'s feed in about 4 s with no relaunch and went about 10 s after `delta` ended |
| Institution edit form ([entry](backlog.d/reading-owed-an-institution-chooses-each-post-s-spaces-and-public.md)) | **PASS** | `gamma` (Admin of "Institution Banc Evenements") published "IPA7inst" as the institution: picker "Rayon d'action", the five Saint-Etienne spaces ticked through the campus chip, public "Etudiants", hint "Seuls les etudiants des espaces coches et les membres de Institution Banc Evenements le verront."; the card carries "Etudiants - 5 espaces" and a "Visible par :" title. "Modifier le post" reopens the inline form with the same spaces, the same public and the same hint, "Annuler" closes it; the post was then deleted through the product |
| Live viewer top bar, 390 pt and the largest Dynamic Type | **PASS** | At 390 pt the name "Canari Test Delta" is whole and the actions are on their own row. At iOS "Larger Accessibility Sizes" at the maximum (cold start, notification tap into the live): the name is whole, LIVE, time and count are one row, and the six actions are one row ending at x 363 of 390 (close included); nothing over the second row. The longest name stays deleted (decision 20) |
| Broadcaster's on-air row, 390 pt and the largest Dynamic Type | **PASS** | `gamma` on air with a 66-character title: the title is a pill with an ellipsis, the six actions (flip, microphone, camera, share, chat toggle, End) are one row of 44 x 44 at y 205, End at x 334-378; End tapped, the dialog "Terminer le live ?" confirmed, the live ended |
| "Reconnexion..." pill on the on-air row (Control Center airplane) | **PASS** | Airplane on from Control Center keeps the app in front: the pill "Reconnexion... 14 then 25 segments en attente" appeared with the actions row below and End on screen. The live then ended by itself ("Live termine: la connexion a ete perdue trop longtemps...") because the cut lasted more than a minute; Wi-Fi came back after airplane off. Not read: the pill at the largest Dynamic Type |
| Rotation, lock ON from Control Center | **PASS** | With "Portrait Orientation Lock: On", "Passer en paysage" turned the viewer to 844 x 390 and "Revenir en portrait" reverted it; the lock was turned back off |
| Rotation, lock OFF, a turn by WDA | **PASS** | WDA's orientation set to LANDSCAPE turned the live viewer to 844 x 390 (top bar whole, reactions at the right, comment field at the bottom), PORTRAIT returned it to 390 x 844. WDA answers "Unable To Rotate Device" while the app rotates: an error of the driver, not of the app. Minor, looked at once: the close circle looks clipped by the right safe-area edge in landscape. The iPad-like resize stays out |
| CanaReels viewer swipe frame timing | **PARTIAL** | Screen recording from Control Center (the tile added through "Add Controls"), 98 s at 60 fps, 4,230 frames, pulled over AFC (`pymobiledevice3 afc`) and read with ffmpeg: twelve swipe sessions, 3,349 frames in motion windows, 543 repeated (16 %), the longest run of identical frames 4 (67 ms), most runs 2-3. The source video itself plays at about 30 fps, which alone repeats every second frame of a 60 fps recording, so the 16 % is an upper bound on the swipe's own repeats and no stall above 70 ms was seen. The Mi's 11.5 % janky measure is a different instrument (Android frame stats); the two are not compared |
| Campus trends, the crossing push (threshold 3 on dev) | **PASS** | `delta` liked a fresh post of `beta` carrying two staged synthetic reaction keys (count 3, watermark 0): the post was stamped `trendAnnouncedAt` at once, social-service logged `[TREND] took off: 16 to tell of 16 eligible ... told 16: 1 push group(s), 0 failed`, and `gamma`'s lock screen read "Suggestion : TWT probe 3 - campus trend staging" / "Une publication qui fait reagir votre espace" (no "Aimee par": `delta` shares no activity). The switch "Notifications push de suggestions" was OFF by default ("Desactive par defaut") and had to be turned on first; a like of "Trend probe B" before that, on a post past its 24 h window, did nothing (the window, as the entry now records). Not read: the second crossing the same day, the fourth counted push, the Recents order |
| A history ask answered "I hold nothing" (restored recipe) | **NOT STAGED** | The recipe needs `alpha` (W1) to create a `shared` community and close, then `beta` (W2, another sitting's seat) and `gamma` to join by link, then a `terminate` and relaunch read against the pulled log. It was not built: three web seats and a join link on the iPhone are a 40-minute staging of their own, and the sitting spent that time on the rows above and on two waits for the hourly birthday tick. The recipe on the entry stands unchanged |
| Birthdays, the morning notice | **PASS** (bell, tap and server), push **not read** | A dev row for `delta` (11/17, `followers`, date set three days back, `gamma` an accepted follower) was claimed at the 10:13 Paris tick: social-service logged `[BIRTHDAY_NOTICE] announced to 2 follower(s)` and `due=1 claimed=1 told=2 failed=0`, `lastAnnouncedOn` carries the day. `gamma`'s bell row "Canari Test Delta fete son anniversaire aujourd'hui. Souhaitez-le-lui !" is under "Nouveau"; a tap opens `delta`'s profile with "C'est son anniversaire aujourd'hui" and the party emoji. **No push reached the lock screen, and the server says why: `push withheld by the bell from 1 of 2`** - `gamma`'s own Settings > Notifications > "Notifications reduites" lists "Canari Test Delta" as "Lives seulement", and the reduced account's push is withheld while its bell row is kept (the entry's own claim, read from the other side). A first tick at 09:13 Paris gave the same result with the W4 web seat killed, so the web seat was not the cause. **To read the push text, set "Tout recevoir" for Canari Test Delta in `gamma`'s settings and stage the next hourly tick (minute 13).** Not read: `Anniversaires` off, the next-day ring, a second tick after a restart |

Dev writes of this part, all in `WRITTEN-IDS.txt`: the delta birthday row (11/17, followers) staged for the 09:13 and 10:13 Paris ticks, the two synthetic reaction keys on beta's post `6a194dd8` (left for the lead to delete), and the bell rows of the first tick (deleted so the push could be retaken).

## The decision (20) review of 2026-11-17 - each deletion re-verified against what the bench can stage

Scope: every reading deleted under owner decisions (16) and (20) in the pull requests merged from 2026-11-16 to 2026-11-17 (the Mi 9T readings-ready, uninstall, fifth, sixth and night sittings, the iPhone sixth, seventh and eighth sittings, and #3697 and #3695). The test applied: could the bench (Mi 9T, iPhone 12, web seats, `alpha` `beta` `gamma` `delta`, the dev estate; no Pixel, no production write, no host change) stage it in under an hour, by a product gesture, a CDP override, an older release APK, or the other phone's recorder? **Restored** below carry a dated line in their entry; every other deletion is confirmed.

| Deleted reading | Verdict | Reason or how to stage |
| --- | --- | --- |
| Seed mirror step 5 and the push-writer steps 2, 4, 6 | **RESTORED** | A fresh install of `v1.6.7-alpha.1` with one account, updated, its device removed from its web seat (the way the partial reading was taken); a release APK has a push token |
| "Modifier les pseudos" item 5 (older build in the same group) | **RESTORED** | Same install of `v1.6.7-alpha.1` (older than `v1.6.9-alpha.1`, accepted by the floor). Its "row 3" stays deleted: no text defines it |
| "Voir plus", the zero-bottom-inset phone | **RESTORED** | CDP override of `--safe-area-inset-bottom` to 0 on the Mi, the same emulation as the 360 px density rows |
| CanaReels viewer swipe frame timing, iPhone | **RESTORED** | Control Center screen recording, pulled over AFC, frames counted |
| "Server already unreachable", Mi half | **half stays deleted, line RESTORED on a web seat** | CDP `Fetch` holding the requests; the module is shared code |
| 360 css px small Android (on-air top row, viewer bar) | confirmed | Read by `wm density` emulation on the Mi; no more hardware needed |
| Android 9-12, a second Android 13+ maker, iPad Split View | confirmed | Hardware the bench lacks (decision 16) |
| Rotation lock-OFF physical turn, Mi | confirmed | The app sees the same configuration change from `wm user-rotation`, already read |
| Longest display name on a live | confirmed | The name comes from the identity provider; no product gesture edits it |
| Universal link on the real host | confirmed | The entitlements associate only the production hosts; a read needs a production write |
| PK2 (a) answering a `welcome_request`, PK2 (b) the app opened inside a Welcome round trip, PK2 (c) push-join route | confirmed | (a) needs a join failing for a reason the rig cannot build (a close call: a CDP-forced 5xx on a web seat's external commit might, unproven), (b) is a timed coincidence, (c) needs the admitter offline, which breaks the community |
| F1 deep-link `url` runs and the App Group half, sealed-cache header and NSE cache, re-key hold time | confirmed | The timings were read through the notification tap (F1's claim holds); the header needs a code change to the bench IPA, the NSE copy a real APNs credential on a build whose container cannot be read |
| Sealed caches, Mi: legacy pass, "file opened on the other phone", new-backup notice | confirmed | A pre-seal build the server still accepts does not exist (floor `v1.6.6` is later than the seal); a debuggable APK would need a CI build and the local estate (over the hour) |
| First share's copies leaving the disk (Mi) | confirmed | A release build refuses `run-as` |
| History ask, Mi premise | confirmed | The web rig read the three-account case (PASS) and the Mi's ring holds the ask, the answer and three starts with no re-ask; the Mi's join hands it a seed |
| Salon-invitation notice, account C | confirmed | Needs a third account that is neither inviter nor invitee on the Mi; the web half passed |
| Openings for followers, production booking-space event | confirmed | A production write; the dev openings read PASS 3 of 3 |
| Call noise, iPhone `unavailable` WARN | confirmed | Read PASS from the pulled log |
| "Envoyer a..." rows (Mi sixth sitting, iPhone eighth sitting) | nothing was deleted | Rows left (Mi 1, 8, 12; iPhone 9, 11 group) are still owed in the entry, not deleted |

**Open pull request #3753 (the iPhone night sitting, not merged when this review ran)** deletes four things that this review judges stageable, to be restored there or after it merges: the history ask's iPhone half (the answerers can be `alpha` and `beta` web seats, as in the web rig reading; "gamma and delta alone" was a scope limit of that sitting, not of the bench), the institution TEXT post's edit form on the iPhone (grant `gamma` a manager role of the institution through the product's members panel on dev), the "Reconnexion..." pill of the on-air row (Control Center's airplane switch keeps the app on screen, as the seventh and eighth sittings used it), and the rotation rows (the lock ON was set from Control Center in the seventh sitting; the lock-OFF turn is a WDA orientation set; only the iPad-like resize stays deleted). That pull request also deletes the CanaReels composer entry as "every half read" while the iPhone frame timing, restored above, was not measured.

**Addendum 2026-11-17, after #3753 merged.** The four deletions that pull request made and this review judged stageable are restored with a dated line in their entries: the history ask's iPhone half (`alpha` and `beta` web seats as answerers), the institution TEXT post's edit form on the iPhone (`gamma` granted a manager role through the product), the "Reconnexion..." pill of the on-air row (Control Center's airplane switch) and the iPhone rotation rows except the iPad-like resize. The CanaReels composer entry is back with ONE half owed, the iPhone frame timing. The rows above that called these entries deleted now link them.

## The Mi 9T readings of 2026-11-17, `1.7.0-alpha.7`: the "Envoyer a..." retakes on section 22's screens

Mi 9T `fa71073b`, `alpha`, `v1.7.0-alpha.7` installed over `alpha.6` with `adb install -r` of the release's `app-universal-release.apk` (versionCode `100700007`, enrolment and account kept, PIN gate answered by `pin.mjs`); `a1tester.mjs --tag v1.7.0-alpha.7` ACCEPTED it (the Android job prints `Android build targets dev`; the running bundle `07b56eac2`, built 2026-11-17T02:29Z). `beta` on web seat W2 (CDP 9223) is the receiver; the iPhone and its accounts (`gamma`, `delta`) were not touched. The page console was captured by a long-running CDP listener (the app's console does not reach logcat on this build); evidence is outside the repository.

| 21.4 row | Verdict | What was read |
| --- | --- | --- |
| 2, one take to a DM, G and a second conversation, from the tab (video) | **PASS** | `/camera` by a right swipe from the feed; the review of a video offers "Publier" and "Envoyer à...". Targets: the DM with `beta` and two groups (`mi9t PK2`, `mi9t banc C`). ONE `[video-prep]` (`1017721 -> 183466 bytes`, 2977 ms), ONE `take ... upload started for its 3 send(s)`, `a send went - every send settled, 3 of 3 went`. On W2 each of the three conversations carried the tile "Appuyer pour voir 0:04"; tapped, each played (`readyState 4`, 540x960, 4.1-4.2 s, no `error`, `currentTime` to the end). The camera was free again after the press ("Envoi à 3 conversations" toast) |
| 2, the same with a PHOTO | **PASS** | A photo from the tab: the SAME review ("Publier", "Envoyer à..."), the same list; to the same three conversations. On W2 each carried an ordinary image (`canari-photo-....jpg`, 718x1278), not a reel tile |
| The list (section 22) | **PASS** | Title "Envoyer à", search on top; a "CanaReels" section whose one row is "Publier"; "Récents" with six conversations (the DM and groups by last activity, the group rows naming their members, e.g. "Canari Test Beta"); then "Groupes et discussions", the rest alphabetically (`Groupe 1700a1`, `mi-all PK2 1116`, `mi9t banc C`, `PK2-1115h`, `RD1700 stale add`, `RW1700phgtxv`, `Soirée d'intégration`); round ticks, footer chips with a remove cross each, "Envoyer (N)" |
| 3, feed AND chats | **PASS** (same video on the adopted file id, no pixel comparison this time) | "Publier" and `mi9t PK2` ticked: the sheet read "Les conversations recevront la vidéo publiée elle-même." and "Envoyer (2)". The publish step ("Nouveau CanaReel", caption, "Publier") then logged `take ... adopts the published file 392b2264`, `chat hold placed on 392b2264: HTTP 201` BEFORE the first `sent in`, `[reel-publish] published 16e60138`, `every send settled, 1 of 1 went`; the take made no upload of its own. The camera closed and the feed showed |
| 11, the conversation camera, in a DM | **PASS** | "Ajouter" > "Ouvrir la caméra" from the DM: the header reads "Envoyer à" over "Canari Test Beta". A 63 s hold: `recording -> finishing on limit` exactly 60.0 s after the press (07:52:09.8 -> 07:53:09.8). The review offers "Ajouter des destinataires" and "Canari Test Beta" with a send arrow (accessible name "Envoyer à Canari Test Beta"), no "Publier", no save button. One tap on the name: ONE `Queued take ... for 1 conversation(s)`, `video-prep` 15953043 -> 2916965 bytes, `every send settled, 1 of 1 went`, the camera closed onto the conversation; the tile on `beta`'s seat reads 0:59. Then a 4 s take and "Ajouter des destinataires": the list opened with `Canari Test Beta` already ticked ("Envoyer (1)", one chip); `mi9t PK2` ticked made "Envoyer (2)"; sent: ONE take, `upload started for its 2 send(s)`, `2 of 2 went`, back on the conversation; the tile played on W2 in the DM and the group |
| 11, the same in a GROUP | **PASS** (the ring's 60 s was read in the DM only) | In `mi9t banc C`: the review's primary button is "Envoyer à mi9t banc C"; one tap, `Queued take ... for 1 conversation(s)`, `1 of 1 went`. Then "Ajouter des destinataires" with `mi9t PK2` ticked beside the pre-ticked group: `2 of 2 went`, back on the conversation |
| 13, no salon is offered | **PASS** | No salon or channel anywhere in the list. In the Campus community's `salon-1`, "Ajouter" > "Ouvrir la caméra" and a 3.5 s hold logged `pressing -> photo on release`, `photo 718x1278` and a review with "Ajouter" only (no "Envoyer à", no video) |

**Readings of code that entered in `alpha.7`, and the rest of the sitting.**

| Reading | Verdict | What was read |
| --- | --- | --- |
| A group joined with the list in front is ordered by its admission (#3711, [entry deleted 2026-11-17](frontend/modules/chat.md#a-joined-conversation-is-ordered-by-its-admission-2026-11-16)) | **PASS** | The Mi on the chat list (29 rows, longer than a screen); `beta` (W2) created `MIA7G1` and added `alpha`. `[WELCOME] Group b6937f04... ready` at 08:00:25 and, within seconds and with no resume or reload, the first screen of the list read "MIA7G1 / A l'instant / Canari Test Beta a ajoute Canari Test Alpha au groupe" ABOVE every older row. No `the Welcome carries no server time` line in the capture. The entry named the iPhone for the closing reading and allowed the Mi to take it |
| A banner in the composer's place clears the Android navigation bar (#3714), Mi half (entry deleted 2026-11-18) | **PASS** for the deleted-conversation banner | Three-button navigation by `cmd overlay enable com.android.internal.systemui.navbar.threebutton` (the gestural overlay put back at the end). `beta` deleted `MIA7G1`: "Cette conversation a ete supprimee." and "Supprimer localement" stood wholly above the bar (button bottom 2218 px, the bar from about 2232 of 2340); the tap on it removed the conversation locally. The read-only salon half was not taken (no salon the account may not write in was found) |
| The feed's live card follows a start and an end with no relaunch (#3720, entry deleted 2026-11-17) | **PASS** | `alpha` on the feed top, `beta` started a live from W2 (fake media): the card "Canari Test Beta est en live" was there at the first poll (6 s). Ended: the card was still there at 6 s and gone at 12 s, no relaunch. Second round with the app in the background (Home): the live started and ended while it was away; on `am start` the card was still drawn at 1 s and gone at 4 s |
| Form respondent account fields (#3684), Mi half (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **PASS** for a named form | Editor (web): five boxes on a named form, Nom and Prenom ticked by default. Mi (`alpha`, the form opened from a link in a DM): the notice "Transmis a l'organisateur avec votre reponse : Nom, Prenom, Promo et formation, Statut eleve / personnel, Campus"; the answer reached the manager's list as 2024 ICM / Eleve / Saint-Etienne with the three filters. A second form with the default read "Nom, Prenom" |
| Closing a form by hand (#3719), Mi as the respondent (entry deleted 2026-11-18, fully read) | **FAIL on the member page, filed** | Closed from the manager's list, the form opened on the Mi drew OPEN (a fresh `GET /api/forms/:id` 200) and was refused only at "Envoyer" (`400 FORM_CLOSED`, then "Ce formulaire est ferme."); after "Rouvrir" the answer was accepted (201). The closed notice exists only on the public page. fixed in the `1.7.0` line (one `isClosedForm` rule on the member page; [forms](frontend/modules/forms.md#closing-a-form-by-hand-and-the-closing-date-owner-2026-11-16)), re-read owed in the entry |
| Campus trends, dev threshold 3 ([entry](backlog.d/reading-owed-campus-trends-and-the-daily-cap-wp-8-wp-10-and-the-quieter-batch.md)) | **NOT TAKEN** | `[TREND_THRESHOLD] 3` read in the dev log, but the probe posts were crossed on 2026-11-16 and a fresh crossing needs the iPhone's two accounts; a like of `beta` on gamma's untouched probe G rang nothing (see the entry). The like was undone and `alpha`'s push switch turned off again |
| Birthdays, the morning notice | **NOT TAKEN** | the tick had run, and "today" cannot be set through the product; staging for tomorrow morning is left to the next sitting (see the entry) |
| A menu ends above the tab bar (popover fix), the Mi glance | **PASS** | The "Plus d'actions" menu of a feed card opened with its button at 802 css px of 945: it drew ABOVE the button (591-776), "Signaler ce post" whole, clear of the bottom bar. The iPhone half and the group-notification title are not the Mi's |
| The shared post card's rich caption, Mi half | **NOT TAKEN** | `beta` published a post with a line break, a `#hashtag`, bold and a link (web: the hashtag is styled, the bold is bold, the link draws an "Ouvrir dans Canari" card); the Mi's feed did not list it within a minute and `beta`'s seat was then taken over (below), so the share into a conversation was not made |

**The "live scenes bar has four scenes" (#3712) reading has no Android half** (a desktop live) and was not taken.

**Traps met.** Another session drove the `beta` seat W2 (port 9223) during the second half: its tab was sent to an identity-provider authorize URL with `redirect_uri=http://localhost:8081/login` and `state=termsprobe` (a "Redirect URI Error" page), twice, while a process that is not this sitting's held the CDP sockets; `login.mjs` and `pin.mjs` could not bring it back in that state. The web-side clean-up that needs `beta` (below) was therefore not done. The console of the app does not reach logcat on this build: a long-running CDP listener (`Runtime.consoleAPICalled`) was the only way to read the take's lines. A `holdAndSlide` needs the page's `scrollIntoView` before its coordinates are read for a button low in a form, or the click lands elsewhere (the form's "Publier" was pressed three times at a stale position).

**Dev data written** (also in `WRITTEN-IDS.txt`): chat sends by `alpha` in the DM with `beta`, `mi9t PK2` and `mi9t banc C` (reel tiles, photos), left in place; the feed post `16e60138` (row 3, **still to delete through the product**, it could not be found by text on the Mi's feed after the seat trouble); group `MIA7G1` (made and deleted by `beta`, removed locally on the Mi); two lives of `beta` (ended from W2); three forms of `beta` (`eb643c58` with one answer of `alpha`, `456a9e2c` with one answer, and the draft `84a10692`) and one feed post of `beta` ("MIA7 ligne un ...") - **all four still to delete through the product**; `alpha`'s suggestions push switch (on, then off again) and a reaction of `beta` on gamma's probe G (added, then removed).

**Phone state at the end:** `1.7.0-alpha.7` (versionCode 100700007) in the foreground on the feed, `alpha` signed in and unlocked, gestural navigation, camera closed, no draft, no offline queue; the Wi-Fi was never toggled. W2 was left on an identity-provider error page by the other session.

## The phone readings of 2026-11-17, `1.7.0-alpha.8`: both phones, one sitting

Mi 9T `fa71073b` as `alpha` and the iPhone 12 as `gamma`, one phone at a time, dev serving `1.7.0-alpha.8` (`/api/version` build `dev.ae14c59`). **Builds read on the devices:** the Mi 9T's versionCode `100700008` (the Play internal track held it but did not offer it to the phone, even after clearing the store's data, so the release's `app-universal-release.apk` was installed with `adb install -r`; `a1tester.mjs --tag v1.7.0-alpha.8` ACCEPTED it, bundle `ae14c59`); the iPhone's `CFBundleVersion` `100700008` (TestFlight update, read with `pymobiledevice3 apps query`). Web seats: W1 `alpha`, W2 `beta`, W4 `gamma` (English UI, dev global admin), W5 `delta`. The Mi's page console was read by a CDP `Runtime.consoleAPICalled` listener, the iPhone's through `pymobiledevice3 syslog live` and `applog.mjs`. Evidence (screenshots, logs) is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| "Envoyer à..." on the flip build, Mi 9T | **PASS** | From `/camera`, a 4.5 s video to the DM with `beta` and a group: `Queued take ... for 2 conversation(s)`, `video-prep done in 2928 ms: 2018263 -> 610690 bytes`, `every send settled, 2 of 2 went`; both tiles played on W2 (`readyState 4`, 540x960, 4.1 s). A photo to the same two arrived as an ordinary image (718x1278) in both. The review read "Publier" and "Envoyer à..."; the sheet "CanaReels / Publier", "Récents", "Groupes et discussions" |
| The same, iPhone 12 | **PASS** | A photo to the DM with `beta` and a group, then a 4.7 s video to the same two: on W2 the image in both, the video tile "0:04" played in the DM and the group (`readyState 4`, 540x960, 4.7 s). One long press driven through WebDriverAgent came out as a photo (sent to two other conversations); the next showed the recording counter and gave a video - a rig gesture artefact, not separated further |
| Closing a form, the respondent page and badge, the end instant (#3719, #3766, #3776) | **PASS**, two steps left | Badge "Fermé" 0.7 s after the close with no re-entry; the Mi with the form open pressed "Envoyer" after the close: `400 FORM_CLOSED`, the page redrew "Ce formulaire est fermé." with the field and the button disabled; a fresh open read closed; "Rouvrir" then 201. A closing date of 13:40 Paris: past it `delta`'s fresh page read closed, the server `windowState=closed`, `closedAt` the instant. Not read: a closing date before the opening date, `/f/:id` signed out (entry deleted 2026-11-18, fully read) |
| Removing an unlisted device from the devices panel (#3764) | **PASS** | W3's `key_package` row deleted on dev: the Mi's panel drew it as a login row with the note that removing it erases the machine; the own row offers "Renommer" only. The confirmation read `Supprimer "Chrome - Windows" de votre compte ?`; `[DevicePanel] Deleting device ... (named by a login, not listed by the server)`, `DELETE /api/auth/sessions/... 200`, a `revoked_device` row with reason `owner`. W3 at its restart: `session dead: a device was revoked by its owner`, `[RESET] wiping this device back to a fresh install`, `/login`; re-enrolled under a NEW id. The server's refusal of the bound device was not exercised (no screen offers it). Noise filed, fixed in `1.7.1` (the seen-set read stands down on the typed session end; entry deleted) |
| The iOS seed mirror (#3768) | **PARTIAL** | App killed, two joins, salon messages: every banner showed its text and the extension logged `seed source=mirror ... outcome=decrypted`, with the app killed, in the foreground on another screen, and in the background; no `[PUSH_BLIND]`. The app's former `graine_seeds.json` is gone. The `[GRAINE_MIRROR] ... folded` line is unreadable on a store build (entry deleted 2026-11-22, read) |
| The association writer line (#3770) | **PASS** | A `BDE Fictif` post by `delta`: `authorId` served to `gamma` (admin) and `delta` (writer), absent for `alpha` and `beta`. The Mi (`alpha`) drew "BDE Fictif" alone; W4 and the iPhone (`gamma`) drew the pen and "Canari Test Delta" linking the profile, the tooltip "Published in the association's name - you see who wrote it because you are its writer or you moderate this post"; the "Hidden posts" tab names the writers |
| Live moderation (#3772): pushes, lift, switch | **PASS** on the Mi and the web, iPhone half not read | See [the entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning). Withdrawal after a synthetic third cut on dev (a suspended broadcaster cannot start a third live). Two defects: [the list not re-read](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones), the lift only on a pending report (closed in code in 1.7.0, [reading owed](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) |
| Community-open profile (#3769), Mi 9T | **PARTIAL** | Cold and warm medians in [the slow-link chantier](backlog.d/slow-link-local-first-chantier.md); `--profile-salon` and `--chain` not run. The warm runs' attach and navigation columns (about 225 s) are the rig waiting, not a reading |
| The history ask "I hold nothing", iPhone half | **PASS** | `alpha` (W1) made a `shared` community, three messages, then W1 closed and the Mi's app was force-stopped; `beta` (W2) joined by its link, then the iPhone by the invitation card. The iPhone's log: `asked <beta> ... reason no-seed-held`, `<beta> holds nothing ... recorded, every device ... has answered`, the same for `gamma`'s web device, then `waits for a member to come online`. After `terminate` and a launch: no `asked` line for that community, only `waits for a member to come online - 1 member(s) could answer` |
| Birthday push text | **PASS** | [The entry](backlog.d/reading-owed-birthdays-on-profiles-3180-first-stable-v1-6-9-birthdays.md): the 15:13 Paris tick, `told=2`, the text on both phones |
| Trend crossing push | **NOT READ** | `gamma` has no weekly slot left until 2026-11-23 |

**Also seen.** A community joined from another device, or just joined, was not drawn until a cold start or a reload ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)). On the iPhone, a lock-screen tap on the birthday notification did not open the app (the device stayed on the cover sheet), not separated from the rig's tap.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): chat sends in the DMs and groups named above; a form of `beta` (deleted); a synthetic `live_cuts` row and a pending staging report (both deleted, with the two real cuts, so `alpha` has no cut on record); `lives_mode` closed and reopened; two communities (deleted through the product); a birthday row for `delta` (deleted); `gamma`'s notification setting for `delta` left at "Tout recevoir".

## The phone readings of 2026-11-17, `1.7.0-alpha.9`: both phones and the rig

Mi 9T `fa71073b` as `alpha` and the iPhone 12 as `gamma`, dev serving `1.7.0-alpha.9` (`/api/version` build `dev.ff5d933`). **Builds read on the devices:** the Mi 9T's versionCode `100700009` (the release APK installed with `adb install -r`; `a1tester.mjs --tag v1.7.0-alpha.9` ACCEPTED it, bundle `ff5d933`); the iPhone's `CFBundleVersion` `100700009` (TestFlight update). Web seats: W1 `alpha`, W2 `beta`, W4 `gamma` (English UI), W5 `delta`. Consoles as in the `alpha.8` sitting (CDP listener on the Mi, `pymobiledevice3 syslog live` and `applog.mjs` on the iPhone, logcat `CanariFCM` for the Android push service). To let pushes reach a closed Android app the Mi was closed with `am kill` after Home, never `am force-stop` (a force-stopped package is in the stopped state and its FCM intents are cancelled). For the iPhone's "app not running" rows, Background App Refresh for Canari was turned off for the sitting (a content-available push otherwise launches the app in the background) and turned on again at the end. Evidence (screenshots, logs) is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| KILL-3 on dev (#2515's ledgers, the new "accused a frame it had read" assertion) | **PASS** on the entry's condition, recorded `PASS-DIRTY` by the rig | `bun archive/kill.mjs --row KILL-3`: twelve runs, three per window (send-before-server, send-after-accept, after-send, after-receive), every run "delivered once" and every assertion held, including "the revived seat accused no frame it had read (0)". The dirt is the rig's: the W1/W2 `unexplained` lists are a seat's ordinary start lines (fixed 2026-11-23: `SEAT_START_NARRATION`, applied to every seat of the KILL rows), and the server window carried the sitting's own W4/W5 traffic. Two launches before it were VACUOUS on the rig's side (a narrow W1 window that could not close the side panel; W2 on a stale bundle), fixed by resizing and reloading the seats |
| Salon push catch-up at a large key group (#3781), iPhone 12 | **PASS** | A community whose key group was grown by `beta` joins and removals until the killed iPhone was 32 commits behind (epoch 19 to 51), then a salon message by `delta`: the extension logged `catchup: replay since epoch=19 took 67 ms (state 1774341 B, commits 64185 ch) answered=true` and `outcome=decrypted ... peakMB=3`; Notification Center showed the community, `#général`, the sender and the text |
| The same, Mi 9T | **PASS** | App `am kill`ed, 32 commits behind (from epoch 99): `fetchCommitsFromBackend: 32 commit(s) since epoch=99`, `catchup: replay since epoch=99 took 363 ms (state 2934337 B, commits 89549 ch)`, `notification posted showsMessage=true`; the tray read the community, `#général`, the sender and the text. Also seen: each silent key-group control push replays the whole catch-up again (about 357 ms each), since nothing in the background persists it - the cost [channel-encryption section 28](protocols/channel-encryption.md#28-a-salon-pushs-catch-up-against-a-key-group-of-production-size---measured-2026-11-17) leaves, now measured on both phones far under the ~10 s that would reopen work |
| "Modifier les pseudos": a newcomer offline at its Add gets the nicknames (#3777), iPhone 12 | **PASS** | `delta` (W5) made a group, set "Del9" on himself and added `gamma` with the iPhone app not running. The inviter logged one `[JOIN_PUSH] ... NOT DELIVERED` warning per unconnected device of `gamma` (stale text, [now a debug line naming the newcomer's ask](frontend/modules/chat.md#per-conversation-nicknames-modifier-les-pseudos-2026-11-08)); the iPhone, launched by the Welcome's push: `[REGISTER] <group>... owes its register`, `[HISTORY_BUNDLE] 1 nickname(s) taken (unverified) ... from <delta>'s register answer`, `register received (register answer)`; W5 `[REGISTER] Answered ...'s register ... (1 nickname(s), sealed)`. The sheet: "Del9 / Canari Test Delta · Défini avant votre arrivée" |
| The same, Mi 9T | **PASS** (by the background-join path) | Another group, "Del9m", `alpha` added with the Mi `am kill`ed: CanariFCM `processReceivedWelcomeBackground: ✓ group joined`, `markMembershipActive: HTTP 201`; at the app's start `[WELCOME] ... joined in the background - its redelivered Welcome taken as the admission`, `[REGISTER] ... owes its register`, `1 nickname(s) taken ... from <delta>'s register answer`, `register received (register answer)`. The sheet read "Del9m / Canari Test Delta · Défini avant votre arrivée"; the key `canari_nicknames:v1:<account>:<group>` exists |
| Lives G9 (#3783): the Mi broadcasts, the iPhone watches | **PARTIAL** | Rules screen (60 s window text, title 11/80), `[LIVE-BROADCAST] on air (recorder 1)`; a `[LIVE-PIPE] summary` every ~30 s for 10+ min, `not on keyframe 0, dropped 0` (two-fragment chunks 24%). The screen stayed awake with a 60 s timeout (a `SCREEN_BRIGHT` wake lock held). Home for 20 s: "recording paused: the app is in the background", then the camera re-acquired, a new generation and `on air (recorder 5)` on the same live. "Terminer" then "Continuer" kept it; "Terminer le live" ended it, and the iPhone read "Le live est terminé" within ~3 s. The iPhone viewer: `viewer joined ... at segment 16`, `30/60 segments played, 0 skipped`. Chat both ways (the broadcaster's line with an "Hôte" badge on the iPhone); a heart from the iPhone floated on the Mi |
| Lives G9: the iPhone broadcasts, the Mi watches | **PARTIAL** | Viewer count 1, "Canari Test Alpha a rejoint" on the broadcaster. The Mi: `viewer joined ... at segment 15`, a MediaSource `avc1.42E01F,mp4a.40.2`, the playhead advancing 5-6 s behind the live edge. Chat both ways ("G9B Mi viewer" on the iPhone; "G9B iPhone host" with the "Hôte" badge on the Mi); a clap from the Mi floated on the iPhone. "Terminer le live" on the iPhone ("Live terminé - Rien n'en est gardé"); the Mi read "Le live est terminé" ~1 s later, `116 segments played, 0 skipped, 1 seeks`. That end logged a warning on every viewer (fixed in 1.7.1: `logViewerStop`, an end is one `log` line) |

**What the lives rows leave.** Both scenes were dark on both cameras, so the picture's content and the glass-to-glass delay were not readable; the steps of LIVE-B1 and Check Y not walked here (rotation, the network cut, a call interrupting, the share link, the report path) stay owed in the entry (deleted 2026-11-18).

**Not read in this sitting.** The ring-end push (#3779) and the HEAL repair walk (the sitting's time went to the rows above); Minesweeper replay (a won game cannot be played to the end through WebDriverAgent or adb taps in reasonable time); the push-token row, which is read on production after the stable; item 5 of "Modifier les pseudos" (an older build).

**Also seen.** A community member removal aimed at `beta` removed `alpha` on the bench, four times out of four, and the confirmation never names whom ([fixed](frontend/modules/chat.md#a-removal-names-its-member-and-no-remove-control-is-live-while-the-order-is-settling-2026-11-17)). An Android background Welcome that failed said only "join failed" ([the Rust logger, installed since 1.8.4](frontend/mobile.md#the-rust-half-of-a-push-in-a-killed-android-app-logs-184), amended).

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): the catch-up community and its `beta` join and removal cycles; the two nickname groups and their nicknames; the two lives (each ended through the product); chat sends in the lives. The Mi's screen timeout was left at 60 s.

## The phone readings of 2026-11-17, `1.7.0-alpha.10`: both phones and the rig

Mi 9T `fa71073b` as `alpha` and the iPhone 12 as `gamma`, dev serving `1.7.0-alpha.10` (`/api/version` build `dev.20111e3`). **Builds read on the devices:** the Mi 9T's versionCode `100700010` (the release APK installed with `adb install -r`; `a1tester.mjs --tag v1.7.0-alpha.10` ACCEPTED it, bundle `20111e3`); the iPhone's `CFBundleVersion` `100700010` (TestFlight update, offered about 35 min after the upload; the iPhone's ring-end row was read on `100700009` before it, a server-only change). Web seats: W1 `alpha`, W2 `beta`, W4 `gamma` (English UI), W5 `delta`, all on bundle `20111e3e7`. Consoles: CDP on the Mi's WebView, logcat `CanariFCM`, `pymobiledevice3 syslog live` and `applog.mjs` on the iPhone, the dev services' logs. Evidence (screenshots, logs) is outside the repository. The test accounts' `firstName` on dev is their whole display name ("Canari Test Beta"), so an unnamed group's label reads the full names - the data, not the label code.

| Row | Verdict | What was read |
| --- | --- | --- |
| #3797 a removal removes the member tapped, group, Mi 9T | **PASS** | In an unnamed group of three the Mi created, the remove control of `delta` (live, `disabled=false`, once the list had drawn) opened "Retirer Canari Test Delta du groupe ? ..."; "Retirer" removed `delta` and nobody else (the panel then listed `alpha` and `beta`; `delta`'s seat read "Vous avez été retiré de ce groupe"). Taps by adb at the control's own pixel centre |
| The same, community, Mi 9T | **PASS** | A community made by W1 (`alpha`), `beta` and `delta` joined by its link: three rows; the trash of `beta`'s row opened "Retirer Canari Test Beta de la communauté ? La personne sera retirée de tous les canaux.", and the list then held `alpha` (Administrateur) and `delta` |
| The same, group and community, iPhone 12 | **PASS** | Group: "Retirer Canari Test Beta du groupe ? ..." then `beta` removed, the Mi's row for the group following to "Canari Test Gamma". Community (made on the iPhone; `delta` invited and accepted on W5): "Retirer Canari Test Delta de la communauté ? ...", then `gamma` alone. A member whose profile loads late was NOT staged: every profile was cached, and the controls were live at the first read |
| #3793 one "Nouvelle discussion" panel, Mi 9T | **PASS** | People chosen first (chips above the search, check circles on the recent peers), "Créer un groupe avec 2 personnes", the name step's empty field with the greyed suggestion "Canari Test Beta et Canari Test Delta". Kept empty: `dm_groups.name` is NULL on the server; the header, the list and the search draw the label; `beta` reads "Canari Test Alpha et Canari Test Delta" and `delta` "Canari Test Alpha et Canari Test Beta". An in-app (foreground) Android notification from `delta` was titled "Canari Test Beta et Canari Test Delta : Canari Test Delta". After `delta`'s removal the label followed on the Mi ("Canari Test Beta") and on W2 ("Canari Test Alpha"). Named "ND10 nomme" from the panel (every list followed); a second group with that name was REFUSED with "Un groupe porte déjà ce nom. Ouvrez-le depuis la liste des discussions." and created nothing. One person chosen opened the existing 1:1 |
| The same, iPhone 12 | **FAIL** (entry deleted 2026-11-18, read PASS on `1.7.0-alpha.11`) | The group was created WITHOUT the two people chosen: `[GROUP] created an unnamed group; inviting the 2 person(s) chosen`, then `W [GROUP] an invitation added nobody (add-lock-busy)`. The server shows why: `gamma`'s web seat (W4), admitted by the creation's own commit, took the group's add lock (`[ADD_LOCK] ... owner=<gamma>:web-... acquired=true`) in the same second, and the iPhone's invitation was refused the lock (`acquired=false`). The panel read "Membres (1)"; no notice was on screen 6 s later. Added by hand from the panel ("Ajouter", both people): the header then read "Canari Test Alpha et Canari Test Beta", the list too, the Mi's row "Canari Test Beta et Canari Test Gamma", and an in-app banner over the feed was titled "Canari Test Alpha et Canari Test B..." with "Canari Test Alpha: ND10I third". Also seen: choosing a second recent peer right after the first landed on a DIFFERENT person - the first chip pushed the list down under the finger |
| #3792 a reaction while the app is open elsewhere, Mi 9T | **PASS** | On the feed: one notification on `canari_reactions_v2` ("Canari Test Beta / a réagi ❤️ à votre message"), logcat `notifyMessageFromWebSocket: reaction queued` beside the FCM side's `App in foreground ... skip`. On the reacted conversation: none (the foreground skip line only). In the background: the push drew exactly one (`reaction: group=... actor=...`, `showNotification: notifId=1017`) |
| #3792 the page's twin and the push are one entry, iPhone 12 | **PASS** | App open on another conversation: one identifier for the page's post and the push, `[CanariPush] push while active: a delivered twin delivered - kept in the list`, and Notification Center held ONE entry ("Canari Test Delta / a réagi ❤️ à votre message"). Under Control Center: one identifier again and one `Delivered user visible push notification` from SpringBoard (presentation options 7, then 26 for the replacement - the second sound the entry accepts); Notification Center cannot be read while Control Center is down, and the app's return to the foreground clears it. On the reacted conversation: `a delivered twin absent - not presented`, presentation 0 |
| The ring-end push (#3779), Mi 9T | **PASS** | Locked, rung by `delta` from W5 (`showIncomingCallNotification: ringing call=...`); the hang-up 19 s later: `onMessageReceived: type=call_ring_end ... groupId=null`, `call_ring_end: call=... reason=cancelled`, `takeDownRingNotification: native ring taken down` within 1 s; the server: `[ring] ring-end call=... notified=1/1` |
| The same, iPhone 12 (`100700009`) | **PASS** | Locked: `[CanariCallKit] voip push`, `ringing call=... (voip, 59121 ms left)`, the CallKit ringtone; the hang-up: `[CanariCallKit] call ... ended (reason=2)` 1 s later, the ringtone stopped, the display back to sleep with no ring left; the server: `notified=1/1` |
| The HEAL repair walk (`HEAL-repair`, `archive/heal-web.mjs`) | **FAIL** ([entry](backlog.d/p2-a-repair-ask-is-absorbed-by-another-device-s-exchange.md)) | Four runs, none HEALED: W2 ended holding 5, 6, 7 and 7 of the 14 frames W1 sent from its rewound state, W1 holding 14/14. No run logged the walk (`holds nothing ... electing another`, `a repair landed`). W2's own ask was absorbed by the exchange the Mi (`alpha`'s second device, as unable to read those frames) opened at the same moment: W2 answered the Mi's describe ("9 to send, 0 to pull"), told it `we hold nothing it lacks ... it should ask another member`, and then logged `was asked 30s ago at most - not asking again, that exchange is still the one that repairs this` at every later lost frame - the holder, W1, was never asked for what W2 lacked. The batch was stopped after four runs. A first launch was refused by the rig (two tiles titled "Canari Test Beta" on W1; the one `beta` had deleted days before was deleted locally on W1) |
| Lives G9, the steps left (the Mi broadcasts, the iPhone watches) | **PARTIAL** | The share link: the viewer's "Partager le live" opened the iOS share sheet with the dev link in its preview. The report path: "Signaler ce live" opened its dialog with four reasons (Spam, Harcèlement, Contenu inapproprié, Autre), closed without sending. Rotation: the viewer's "Passer en paysage" turned the page to 844x390 with the controls on one row, and back; the Mi turned to landscape by `user_rotation` stayed `portrait-primary` on air. A network cut: the Mi's wifi off for 12 s, then the broadcaster read "Connexion rétablie" and "1 spectateur", the viewer still LIVE with 1 viewer. A call interrupting: `delta` called `alpha` on air; the Mi rang in-app over the live (`the page in front holds the socket -> it rings in-app`), "Refuser", and the live went on with its viewer. "Terminer le live" ended it; the iPhone read "Le live est terminé". The room was dark again: the picture and glass-to-glass stay unread |
| A banner in the composer's place, iPhone 12 | **PASS** (the iPhone half) | A conversation `delta` had deleted: "Cette conversation a été supprimée." and "Supprimer localement" at 777-810 pt of 844, the home indicator's 34 pt below it; not tapped |

**Not read in this sitting.** A member whose profile loads late (not staged); a live's picture and glass-to-glass (a dark room), a call ANSWERED on air, a report sent, and the iPhone-broadcasting half of the new lives steps; the #3792 rows in a group, a salon and a locked iPhone, and the web's hidden tab; the rows-before-ratchet kill and the other `1.7.0` readings (the sitting's time went to the rows above); the push-token row, read on production after the stable; the rows that need an older build.

**Also seen.** In the community members tab every trash reads `aria-label="Retirer le membre"`, the member unnamed for a screen reader (fixed in `1.7.1`: [chat](frontend/modules/chat.md#a-removal-names-its-member-and-no-remove-control-is-live-while-the-order-is-settling-2026-11-17)). On the iPhone, a WebDriverAgent tap on the composer's microphone started a voice recording that neither the trash, a slide nor a full gesture stopped; the app was terminated (nothing was sent) - not separated from the rig's tap. On the Mi, with the adb keyboard up, a conversation drew without its header. The workstation's `F:` drive filled during the sitting (a 634 MB syslog capture); the captures that failed with it were retaken.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): two unnamed groups (one renamed), two communities (`RM10`, `RM10I`) with their joins, invitations and removals; messages and reactions in the DMs and groups named above; one dead conversation deleted locally on W1; four HEAL rig runs; one live (ended through the product) and a declined call. The Mi's screen timeout was left at 60 s.

## The phone readings of 2026-11-18, `1.7.0-alpha.10`: the iPhone broadcasting, and reactions in a group, a salon and a locked iPhone

Same builds as the sitting above: the Mi 9T `fa71073b` as `alpha` on versionCode `100700010`, the iPhone 12 as `gamma` on `CFBundleVersion` `100700010`, dev serving `1.7.0-alpha.10` (`/api/version` build `dev.20111e3`). The reactor and the caller is `delta` on the W5 web seat (bundle `20111e3e7`, Chrome started with the fake-media flags). Consoles: CDP on the Mi's WebView (its buffered console replayed by `Runtime.enable`), logcat, `pymobiledevice3 syslog live` and `applog.mjs` on the iPhone. Evidence (screenshots, logs) is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| #3792 a reaction in a GROUP, the Mi on the feed | **PASS** | `delta` reacted ❤️ to `alpha`'s line in a group of two: `[NOTIF] Reaction to my message ... while the app is open on /posts showing the list - asking`, `Raised for reaction:<group> by the native builder on canari_reactions_v2`; logcat `notifyMessageFromWebSocket: reaction queued`, `showNotification: notifId=1019 messages=1`, beside the FCM side's `App in foreground ... skip`. One record on `canari_reactions_v2`, titled with `delta`'s nickname in that group ("a réagi ❤️ à votre message") |
| The same, the Mi in ANOTHER conversation (its 1:1 with `delta`) | **PASS** | A second line reacted 😂 while the Mi showed the 1:1: one more `reaction queued`, the same id updated (`notifId=1019 messages=2`), no second record |
| #3792 a reaction in a SALON, the Mi on the feed | **PASS** on the second reaction, **FAIL** on the first ([entry](frontend/mobile.md#the-frame-trigger-of-a-reaction-2026-11-17)) | Second: `[NOTIF] Reaction to my message ... in channel_... - asking`, `Raised ... on canari_reactions_v2`, logcat `reaction queued groupId=channel_`, `showNotification: notifId=1020`, then the push skipped in the foreground: ONE record. First: NOTHING drawn. The reaction was the first frame of `delta`'s new seed session in that salon (the salon's distribution epoch had moved), and it reached the Mi 60 ms before its seed: `[CHANNEL] Message ... is unreadable and is not rendered - no seed for session ... (repairable)`, then the seed, then `drain over - re-reading 1 salon(s) once for the seeds it brought`. The re-read drew the 👍 on the bubble but logged no `[NOTIF]` line at all; the push had arrived in the same second and was dropped in the foreground (`onMessageReceived: type=social ... App in foreground ... skip`) |
| #3792 a reaction while the iPhone is LOCKED, then unlocked | **PASS** (twice) | Locked through WDA (`/wda/lock`), `delta` reacted, the iPhone stayed locked about 30 s. Each time ONE `Received remote notification request` with alert content and ONE `Delivered user visible push notification`, the lock screen listing one row ("Del9 / a réagi ❤️ à votre message", then 😂). Unlocked: the app became active, cleared the row with the conversation's notifications, and its catch-up said `[NOTIF] Reaction to my message ... - not a live frame (a catch-up never announces a reaction); nothing raised` - no second notification. The first time the app sat on the reacted conversation, the second time on the feed |
| Lives G9: a call ANSWERED by the BROADCASTER (the iPhone broadcasts, the Mi watches) | **PASS** | `delta` called `gamma` on air from W5; the iPhone rang in-app over the broadcaster ("Accepter l'appel entrant"), answered: "Appel chiffré de bout en bout", 00:06 on both ends. Reduced: the broadcaster read LIVE, the timer running, "1 spectateur", a "Revenir à l'appel" bar on top. The viewer kept playing throughout (`delivery of 1 appended` every ~2 s, `t` 168.7 -> 177.9 s over 10 s). Hung up from W5: the broadcaster's own controls back, still LIVE |
| Lives G9: a call ANSWERED by the VIEWER | **PASS** | `delta` called `alpha` while the Mi watched; the Mi rang in-app over the viewer, answered by an adb tap at the button's own pixel centre; the call screen up 22 s, and the viewer's `<video>` underneath went on playing (`t` 234.4 -> 251.3 s, `paused=false`). Hung up: the viewer LIVE, still playing |
| Lives G9: a report SENT (dev) | **PASS** | The Mi's "Signaler ce live" > "Spam" > "Signaler": `[LIVE] report: filing spam`, `← 201 POST /api/moderation/reports`, "Merci, votre signalement a été transmis à la modération.", then the block offer (`report: block offer ... answered false`). The live went on |
| Lives G9, the iPhone broadcasting: the share link, the viewer in landscape | **PASS** | The Mi viewer's "Partager le live" opened Android's "Partage du lien..." with the dev link of the live; Back returned to the viewer, playing. "Passer en paysage": `[ORIENTATION] auto -> landscape (live-viewer set landscape)`, the page 945x436, the portrait picture pillarboxed, every control on one row; "Revenir en portrait" back to 436x945 |
| Lives G9, the iPhone broadcasting: a short network cut | **PASS** | The iPhone's Wi-Fi off from Control Center for about 22 s, then on: the broadcaster stayed LIVE with "1 spectateur" (its page then read "Connexion rétablie."); the viewer stalled 389 ms, then `seek to the live edge (stall) at 82.05, 2069 ms behind` - the about 10 s of media made during the cut were skipped (ranges `[67.71-69.76 79.98-82.05]`), and it played on |
| Lives G9, the iPhone broadcasting: a LONG network cut | **PASS** | A first cut ran about 84 s (Control Center stuck on another page). The viewer read "Le live est interrompu, il devrait reprendre.", then "Le live est terminé" (`viewer ... -> ended`); the broadcaster read "Live terminé - Le live s'est arrêté : la connexion a été perdue trop longtemps pour que la diffusion reprenne." |
| Lives G9, the iPhone broadcasting: the end | **PASS** | "Terminer" opened "Terminer le live ? Il disparaît pour tous les spectateurs." with "Continuer" / "Terminer le live"; ended, the Mi read "Le live est terminé" about 2.5 s later |
| Lives G9: the PICTURE | **PASS** (a dim scene) | The room was dark again, but the iPhone's FRONT lens saw a dimly lit wall and ceiling corner with a fixture on it; the Mi viewer showed that same scene, mirrored as a front lens is for its own preview, and so did the feed card's poster. The back lens saw black |
| Lives G9: glass-to-glass | **MEASURED** | A visible event, the broadcaster's "Changer de caméra" (the dim wall to black), against the Mi viewer's own frames sampled every 100 ms through a canvas (`<video>` mean luminance 2 -> 0), the two clocks matched over CDP (offset -337 ms, round trip 3 ms): the viewer turned black 8.6-8.7 s after the end of the tap command, whose tap lay within the 1.3 s before it - so **8.7 to 10.0 s**, the broadcaster's own lens switch included. Above [WP-L1](frontend/modules/live.md#wp-l1---measured-2026-10-19)'s 5.8 s p50 for the same direction (the Mi watching the iPhone): this viewer had raised its target buffer to 6.2 s after delivery gaps of 2.0-2.9 s (`a delivery gap of 2883 ms - target buffer now 6208 ms`). One event, not a distribution; no gate names a bound |

**Not read in this sitting.** The iPhone BROADCASTER turned: WebDriverAgent refuses to rotate the device (`POST /orientation` -> "Unable To Rotate Device"), and no hand was at the bench. The web with its tab hidden: the four rig seats report `Notification.permission` `denied` and CDP's `Browser.setPermission` did not move it (the rig refuses to open `chrome://settings` on a seat), and a fresh sign-in on the chrome-devtools MCP browser stalled on Chrome's local-network prompt before the account's credentials reached the page - no account was signed in there.

**Also seen.** With the broadcaster's "Terminer le live ?" sheet up, the iPhone's accessibility tree (WDA) listed the FEED's controls and the sheet's text and buttons, and none of the broadcaster's own controls - not separated from WDA's snapshot, so not filed. On the Mi, `uiautomator dump` twice returned the system photo picker's tree while the screen showed the share sheet (a stale window of the dump, not of the app). A first share tap landed on the report's block offer, which had just opened under it.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): six lines in two groups and a salon with their reactions, two lives by `gamma`, one spam report on the first, two answered calls. The Mi was kept awake on USB (`svc power stayon usb`) for the sitting and set back afterwards.

## The phone readings of 2026-11-18, `1.7.0-alpha.11`: a new group's invitation with the creator's web seat online, and reactions in the background

Mi 9T `fa71073b` as `alpha` and the iPhone 12 as `gamma`, dev serving `1.7.0-alpha.11` (`/api/version` build `dev.eb803c8`). **Builds read on the devices:** the Mi 9T's versionCode `100700011` (the release APK of `v1.7.0-alpha.11` installed with `adb install -r`); the iPhone's `CFBundleVersion` `100700011` (TestFlight "Update", read back with `pymobiledevice3 apps query`). Web seats, each reloaded onto the `alpha.11` bundle before the first creation (W5 and W2 after it): W4 `gamma` (the iPhone account's web seat), W1 `alpha` (the Mi account's), W2 `beta`, W5 `delta`. Consoles: CDP on the four seats and on the Mi's WebView, logcat `CanariFCM`, `applog.mjs` and `pymobiledevice3 syslog live` on the iPhone, the dev chat delivery service's log (read-only). Evidence (logs, screenshots) is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| #3799 a new group invites everyone chosen with the creator's web seat online, iPhone 12, creation 1 (`delta`, `alpha`) | **PASS** | "Nouvelle discussion", two people, the name left empty, "Créer la discussion de groupe". The iPhone: `[GROUP] created an unnamed group; inviting the 2 person(s) chosen`, `Inviting 2 member(s)`, then `[COMMIT] ... admits 22 device(s) at epoch 2`. The server: `[ADD_LOCK] ... owner=<gamma>:tauri-... acquired=true` for the creation's commit, `RELEASE_LOCK`, the same again for the invitation, `ENROLLED by commit ... decidedBy=invitation` for both people, `ACCEPT newEpoch=2`. W4 (`gamma`'s web seat) processed the Welcome (`[WELCOME] Group ... ready`) and its sweep only vouched (`[PENDING] web-... already in tree ... - invitation fulfilled, vouching`): **no `[ADD_LOCK]` from any `gamma` web seat** for the group. The thread read "Canari Test Gamma a ajouté Canari Test Delta, Canari Test Alpha au groupe", the panel "Membres (3)". One `[ADD_LOCK] ... acquired=true` from `delta`'s web seat (W5) came 2 s AFTER the invitation and released with no commit: W5 still ran the `alpha.10` bundle (page loaded at 22:20 UTC, before the `alpha.11` cut), whose sweep took the lock before reading its rows - it was reloaded at once |
| The same, creation 2 (`delta`, `beta`) | **PASS** | Only the iPhone took the group's add lock (twice, creation then invitation, each `acquired=true` and released); both people `ENROLLED ... decidedBy=invitation`; W4 vouched without a lock; "Canari Test Gamma a ajouté Canari Test Beta, Canari Test Delta au groupe" |
| The same, creation 3 (`alpha`, `beta`) | **PASS** | As creation 2: two `[ADD_LOCK]` lines, both the iPhone's; both people enrolled; "Canari Test Gamma a ajouté Canari Test Alpha, Canari Test Beta au groupe" |
| The same, Mi 9T (`delta`, `beta`), W1 (`alpha`'s web seat) online | **PASS** | `[GROUP] My other devices: 13`, `addMembersBulk result: welcome=true ... added=13`; the server: two `[ADD_LOCK]` from the Mi (`tauri-...`), both people `ENROLLED ... decidedBy=invitation`; W1 `[WELCOME] Group ... ready` then vouching only, no lock; "Canari Test Alpha a ajouté Canari Test Delta, Canari Test Beta au groupe". The four groups were later deleted through the product, and each `[DELETE_GROUP]` line counted `"members":3` |
| A reaction to my message notifies a backgrounded and a killed phone, Mi 9T half | **PASS** | `delta` reacted from W5 to `alpha`'s messages. **1:1, app on the home screen:** `reaction: group=<8> actor=<8>`, `showNotification: notifId=1023 messages=1`, one record on `canari_reactions_v2` ("Canari Test Delta / a réagi ❤️ à votre message"); a second reaction REPLACED it (`notifId=1023 messages=2`, "a réagi 😂"). **Group, same:** one record (`notifId=1019`), replaced by the second. **Killed** (`am kill`): the group (`notifId=1019 messages=3`, a new process started by the push) and the 1:1 (`notifId=1023 messages=3`). **Salon** (RM10 general), killed then on the home screen: `reaction: group=channel_ ...`, `notifId=1020`, replaced by the second. No `App in foreground` line in any; the server: `[SOCIAL_PUSH] sent ... platform=android ... kind=message_reaction` per reaction. The channel "Réactions à vos messages" has importance 3 (on). Not read: an unread MESSAGE notification of the same conversation beside the reaction (none was sent) |

**Lives G9, the iPhone BROADCASTER turned: CLOSED BY THE OWNER'S DECISION, NOT READ** (owner, 2026-11-18: *"Considère cette lecture faite et validée"*, [decisions](decisions/owner-decisions-of-2026-11-18.md)). It was the last step of the lives phone-reading entry, which is deleted; WebDriverAgent cannot rotate the device and no hand was at the bench. No reading of it was taken.

**What row 1 did not exercise.** In none of the four creations did the inviting phone meet another device's add lock, so the `add-lock-owed` record, its wake and its drain were not reached on a phone (they are proven by `BaseMlsService.unresolvedCommit.test.ts` and `lostInvitation.test.ts`); the notice naming who was not added was not seen either.

**Not read in this sitting.** The iPhone half of the background reactions: WebDriverAgent stopped answering in the middle of the clean-up (the `wda-daemon.py` process, which this sitting did not start, still held port 8100 with no runner behind it) and was left for whoever owns it. The other `1.7.0` readings: those needing a hand at the phone, production or the stable are listed in the plan; the rest were not reached.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): four unnamed groups of three (three by `gamma` on the iPhone, one by `alpha` on the Mi), each deleted through the product afterwards; ten reactions by `delta` in the `alpha`-`delta` DM, the group MI9N and the RM10 salon. The rig seats W1, W2, W4 and W5 were reloaded onto the `alpha.11` bundle. The Mi was kept awake on USB for the sitting and set back afterwards.

## The phone readings of 2026-11-18, M1 and I1 (1.7.0-alpha.11)

Mi 9T `fa71073b` as `alpha` (versionCode `100700011`, `pkgFlags` without `DEBUGGABLE`) and the iPhone 12 as `gamma` (`CFBundleVersion` `100700011`, read with `pymobiledevice3 apps query`), dev serving `1.7.0-alpha.11` (`/api/version` build `dev.eb803c8`). Web seats on the `alpha.11` bundle (`__sveltekit_11nvph` on W1, W2, W4, W5): W1 `alpha`, W2 `beta`, W4 `gamma`, W5 `delta`. Consoles: CDP on the seats and on the Mi's WebView, logcat `CanariFCM`, `pymobiledevice3 syslog live` and `applog.mjs` on the iPhone. Evidence (consoles, logs, screenshots) is outside the repository. WebDriverAgent was restarted first: the bench's `wda-daemon.py` (started 2026-11-16, not by this sitting) held port 8100 with no runner behind it (`/status` empty); it was stopped by PID and started again.

| Row | Verdict | What was read |
| --- | --- | --- |
| Rows before ratchet (#3786), web half: a kill inside the drain's checkpoint | **PASS** | B (`beta`, W2) cut hard (socket closed, network offline), A (`alpha`, W1) sent 40 messages in their DM, B's network restored with its console watched and its CPU throttled 8x. Run 1: the browser process killed 2 ms after `[MLS] Bulk ingest done - flushing an encrypted checkpoint if needed.` (the rows still buffered, `Batch into` not printed). Run 2: killed 6 ms after `[ADD_MSG] Batch into "<group>": 40 added`, before `checkpoint persisted` (the export took about 1.1 s under the throttle). Revived (a new sign-in in run 1: the crash rolled the profile's session back): 40 of 40 in the pane each time, no `SecretReuseError`, no `LOST`, no `[History] frame never read here`; run 1 decrypted the 40 again from the server (`Batch into ...: 40 added` after the relaunch), run 2 had them stored. **The line the entry names, `[ADD_MSG] A checkpoint is about to export: storing the N buffered message(s) first`, never printed in seven drains**: the window's own close hands the buffer to the store chain before the checkpoint's hold runs (`onBulkIngestEnd` starts the flush asynchronously), so the hold waits on that store and finds the buffer empty, and no checkpoint started inside an open window (`Disk writes deferred`). The kills were placed at the two instants that window leaves: the close, and between the rows' store and the export |
| The same, Mi 9T half: the app killed during a catch-up | **PASS** | The Mi's radios off, `beta` (W2) sent 40, the Wi-Fi back with the WebView console watched; the app killed (`am force-stop`, the swipe-away's effect) at the rows' store before the export (run 1) and at the window's close (run 2). Relaunched: 40 of 40 in the DM each time, no `SecretReuseError`, `LOST` or accusation in the console |
| CanaReels "Voir plus" at a zero bottom inset, Mi 9T | **PASS** | `--safe-area-inset-bottom` overridden to `0px` over CDP on the reel viewer. A long-caption reel (frame ending above the screen bottom, `data-reel-caption-inset="none"`): "Voir plus" at 800-814 CSS px, the seek slider at 828-860, no overlap; "Voir moins" at the same place after the tap, and three seek taps with the caption open (11, 65, 88 % of the width) moved the video to about 0.5, 2.6 and 3.5 s of its 4 s. A reel whose frame reaches the bottom (`safe-area` mode) padded its caption by 46 px with the override and 70 px without it (the 24 px inset added), so at a zero inset both modes draw the clearance alone, the geometry read above. No long-caption reel whose frame reaches the bottom exists on dev. The override was removed afterwards |
| The Langue and Visite guidée rows at `font_scale` 2.0, Mi 9T | **PASS** | Settings > Préférences at 436 CSS px (density 396), root font 32 px: "Langue" and its description at the full width with FR / EN below (41-396 px), "Visite guidée" with "Revoir la visite" below (41-396 px). Emojis as before (control below). **Also seen, filed:** the Thème control's third segment "Sombre" runs to 478 px, past the 436 px screen ([entry](#the-phone-readings-of-2026-11-19-s9-171-alpha3)). `font_scale` set back to 0.85 |
| A banner in the composer's place: the read-only salon, Mi 9T, and the desktop padding | **PASS** | `beta` (W2) made a community, set its salon's "Qui peut écrire ?" to "Admins uniquement", and `alpha` joined by its link. On the Mi with three-button navigation (the gestural overlay disabled, then enabled again): "Seuls les administrateurs peuvent écrire dans ce salon." in a `.chat-docked-banner` at 867-945 CSS px with `padding-bottom` 49 px (the inset), its text above the bar (screenshot). W1 at 1384 px wide: the same banner with `padding-bottom` 12 px |
| A reaction to my message notifies a locked and a killed iPhone, with a message notification beside it | **PASS, one divergence filed** | `gamma` wrote from W4 in the `beta`-`gamma` DM, `beta` (W2) sent a message then reacted ❤️ then 😂. **Locked** (Canari in the background, `/wda/lock`): `[CanariNSE] didReceive type=message` then `type=social` twice, `outcome=server-content`, each `Delivered user visible push notification`, the reaction sound `canari_gazouillis_reaction.wav`; Notification Center (read after the unlock, on the home screen) held "a réagi 😂 à votre message", "a réagi ❤️ à votre message" and "I1RC delta message beside". **Killed** (`terminate`, state 1 throughout): the same three entries. **The second reaction did not replace the first on the iPhone**: two entries, as `reactionCollapseId` keys the iOS identity on each reaction's instant ([mobile](frontend/mobile.md)), while the Android shade replaces (entry deleted 2026-11-26). An earlier locked run read nothing in Notification Center because the app was in the foreground under the lock and its return cleared them |
| The same, Mi 9T: the message notification beside the reaction | **PASS** | App on the home screen, `alpha` wrote from W1 and LEFT the conversation, `beta` sent a message then reacted twice: the shade held `canari_messages_v2` "M1RF delta message beside" (id 1000) and `canari_reactions_v2` "a réagi 😂 à votre message" (id 1017, the ❤️ replaced). A first run with W1 still on the conversation saw the message notification removed by `FCM silent from self -> cancelling notification` (W1 had read it): the read on another device, as designed |
| A 45 MB upload on the iPhone: the figure, and a Wi-Fi cut mid-upload | **PARTIAL** | `blob45.bin` (47 185 920 bytes; the 50 MB limit refused a 60 MB file with "Fichier trop volumineux (60.0 Mo). Limite : 50 Mo.") sent in the `gamma`-`delta` DM online: "En file - envoi imminent", then "Envoi 2 %", "11 %", "19 %" (samples about 1.8 s apart, never lower). The in-app log: `[UPLOAD-RESUME] session ... opened: 47185936 bytes`, `round 1: 47185936 bytes committed in 15819 ms (2983 KB/s), 46/46 part(s) held`, `completed`, `[OUTBOX] ... sent`. **The cut did not land mid-upload**: airplane mode through Control Center took 60 s, after the upload had ended, so `resumed: the server holds k/n part(s)` was not reached. **Also seen, filed:** the sent file's bubble, which failed to load during the outage (`[MessageBubble] media not shown (other) ... TypeError: Load failed`), kept its red retry icon more than a minute after the Wi-Fi returned ([entry](backlog.d/p3-the-offline-reconnect-reads-owed-of-batch-10.md)) |

**Not read in this sitting.** Sharing into Canari on the Mi (sign-out and a second account): signing the bench's `alpha` device out and in again was not taken in the sitting's time. On the iPhone: the three live-moderation pushes (they need a staff seat other than `gamma` and a synthetic third cut on the dev database; no second staff account was found among the rig's four), and the salon-badge bursts under 300 ms (not reached).

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): about 270 text messages in the `alpha`-`beta` DM (the kill runs); a community `RO1118M` by `beta` with an admins-only salon, joined by `alpha`; three `gamma` messages with a message and two reactions each from `beta`, two more with `alpha`; a 45 MB file in the `gamma`-`delta` DM. W4's local language set to French for the sitting and back to English. The Mi kept awake on USB and set back; its navigation overlays and font scale restored.

## The phone readings of 2026-11-18, S3 (1.7.0-alpha.11): the community joined elsewhere, a deploy's 502, the shared post card, the salon badge bursts

Mi 9T `fa71073b` as `alpha` (versionCode `100700011`) and the iPhone 12 as `gamma` (`CFBundleVersion` `100700011`), dev serving `1.7.0-alpha.11` (`/api/version` build `dev.eb803c8`). Web seats: W1 `alpha`, W2 `beta`, W4 `gamma`, W5 `delta`. Consoles: CDP on the seats and the Mi's WebView, `applog.mjs` on the iPhone (the in-app ring is flushed when the app goes to the background, so each read was taken after a `button home`). Evidence (consoles, logs, screenshots) is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| A community joined from another device: the diagnostic ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)) | **REPRODUCED, cause located** | Joined from the phone's own account's web seat with the phone on the communities screen. **Socket up (foreground): drawn** within 1 s on the iPhone and 2 s on the Mi (`[WORKSPACE-LOAD] community joined in-session - loading its salons`). **Socket down at the join (home pressed; the iPhone released it, `[WS] Paused`; the Mi lost it while dozing): NOT drawn**, 2 of 2 on the iPhone (4 min 20 s, then a second background/foreground round) and 1 of 1 on the Mi (60 s); a cold start drew both (`the list on screen is the server's now (17 community(ies))`). On the return the phone logged the reconnect, `[UNREAD] live stream back: 12 salon(s) unread on the server, 0 count(s) moved here` (one more than before the join), `[PENDING] No pending MLS messages`, and no listing: the `channel.member.joined` published during the gap is lost, and `retryFailedListing` (the foreground and reconnect triggers) lists again only after a listing that gave up. The code of that path is unchanged since `v1.6.12`. The "just joined on this device" variant did not reproduce, 3 of 3 (Mi, W1, W4: messages posted 2 s after the join drawn within 12 s, no skeleton). The capture is in the entry |
| A deploy's 502/503/504, iPhone DM half ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)) | **PASS** | Dev's `chat-delivery-service` container stopped 45 s (03:01:08Z to 03:01:53Z) while the iPhone sent 10 texts to `delta`, one every 14 s. Dev's nginx access log holds the phone's own native requests (`tauri-plugin-http`) answered `POST /api/mls/send` 502 (four), `GET .../user-members` 502 and `POST /api/presence` 503. The screen read "En attente du serveur…" then "En attente…" on the held texts and never "Échec" nor "Non confirmé" (the accessibility tree read after every send); W5 holds the ten texts once each |
| The same drill, the salon half (both phones) | **NOT READ - the drill does not reach it** | 12 salon texts from the iPhone and 8 from the Mi into a fresh community across stops of 41 s and 45 s of `chat-delivery-service`: every one arrived once on W2, and nothing was flagged, **but a salon text is `POST /api/channels/:id/messages` to the social service, answered 201 throughout** (nginx log): stopping `chat-delivery-service` never puts a salon send on the 502 path. The salon half needs the social service stopped, which no entry or harness page documents for dev; not taken |
| The shared post card's rich caption, posts ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **PASS, both phones** | `alpha` (W1) published a six-line caption (a line break, `**gras ici**`, `#s3carte`, a link), and the iPhone sent its link into the `alpha`-`gamma` DM. Both phones drew the card with the author, the first line, "gras ici" in bold (`font-weight` 700 on the Mi), `#s3carte` in the accent colour, the link underlined, and "ligne trois…" as the fourth and last line. On the Mi the caption is `inert` inside the card's link to `/posts/<id>`; a tap ON the hashtag opened the post on both phones (the iPhone's page title "Publication", the Mi's `/posts/<id>`). The CanaReel half was not read (no reel with a rich caption on dev) |
| The profile's overflow menu, iPhone, and the Mi glance (the popover and notification entry, deleted: fully read) | **PASS** | iPhone: `delta`'s profile, "Plus d'actions sur ce profil" opens a bottom sheet over the tab bar; its last action "Bloquer" whole at 766-810 pt of 844. Mi: a post menu opened low in the feed draws over the DOM bar (bar 873-945 CSS px, last item "Signaler ce post" at 857-894) and `elementFromPoint` at the item's centre is the item |
| A salon message arriving before its seed raises its badge, iPhone ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **PARTIAL** | Five trials with an invitation card tapped and the app sent home 0.6 s later, `beta` and `delta` firing salon-a and salon-b in one `Promise.all` (0 ms apart by the seats' clocks): every salon showed "1 message non lu" before it was opened, 5 of 5. But the membership lands at the INVITATION, not at the tap (`community joined in-session` logged at the invite, about 25 s earlier), so those messages were openable on arrival. Three more trials fired right after the invite returned, the iPhone in the foreground: in one, the message arrived 0.4 s after the join and the new branch ran, `[UNREAD] ... could not be opened here - its badge is asked of the server's count` then `salon ... arrival not opened here: 23 salon(s) unread on the server, 1 count(s) moved here`, and the badge read 1; in the other two the seed was already there |

**Not read in this sitting** (the sitting's time went to the diagnostic and the drill): the toast over an open overlay (both phones) and the message actions and emoji picker over a reel on the iPhone; the iPhone half of the three live-moderation pushes (it needs a second staff account and a broadcaster on the iPhone's account); the 13 MB upload's Wi-Fi cut mid-upload; sharing into Canari on the Mi (sign-out and a second account).

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): communities `S3J1`-`S3J3`, `S3M1`, `S3M2`, `S3V1`-`S3V3`, `S3D1` by `beta` and `S3B1`-`S3B8` by `beta` then `delta` (`beta` met the community-creation rate limit, `429` on `POST /api/channels/workspaces`, after about a dozen), joined by the bench accounts; about 60 test texts in their salons and the `gamma`-`delta` DM; a post by `alpha` shared into the `alpha`-`gamma` and (by a mis-aimed click) the `alpha`-`delta` DMs; `gamma`'s rail order changed by an accidental drag on the iPhone. Dev's `chat-delivery-service` was stopped three times for 41-45 s and started again. The Mi kept awake on USB and set back.

## The web rig readings of 2026-11-18, S4 (`1.7.0-alpha.11`): the false accuser's cost and the web rows

Dev serving `1.7.0-alpha.11`; the Mi 9T `fa71073b` as `alpha` (versionCode `100700011`). Web seats: W1 `alpha` (owner), W2 `beta`, W3 `alpha`'s second seat, W4 `gamma` (platform admin, English UI), W5 `delta`. Consoles by CDP on the seats and the Mi's WebView; the server's lines from dev's logs; dev's nginx access log from its `frontend` service container. Evidence is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| D5, what a false accuser costs per cold start ([entry](backlog.d/p2-a-false-accuser-costs-n-online-elections-per-cold-start.md)) | **0 elections, 0 accusations in 5 cold starts; moved to `1.8.0`** | A four-account group with 38 active device memberships, four other seats and the Mi online. W1's browser killed the instant it showed frame 1 (or 4) of a four-text burst from W2, relaunched, 75 s with the group open: 0 `frame never read here and unreadable for good`, 0 `LOST frame`, 0 `[HISTORY_REQ]` for the group on the server, 0 `history_cannot_repair`; 1-3 history-stream reads of its own catch-up; `[HISTORY_RECONCILE] no sweep - away 0 d, ... every group already audited`. "Before #3762" is not on dev (every build since `alpha.8` carries it). The table and the verdict are in the entry |
| GRP-ADDR-1 (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **`PASS` except "nothing logs `REFUSED`": filed** | The newcomer held only what followed its arrival and got nothing of the new device's answer; the new device (W3, minted) restored M1..M4 from sealed, addressed chunks (e.g. W2 `Chunk 1/3 - 200 msg ... (addressed to ..., sealed)`). W3 logged five error-level `REFUSED an addressed history_bundle ... it answers no ask this device has open` for EMPTY join pushes in five other groups ([p2-a-new-device-refuses-...](backlog.d/p2-a-new-device-refuses-the-join-push-of-groups-it-was-admitted-to-unsolicited.md)). The rig's `createGroup` no longer matches the `1.7.0` "Nouvelle discussion" modal (people first, then "Créer un groupe avec N personnes", then the name): the group was made by hand |
| A private salon granted late badges only what follows the grant (grantlate, entry deleted, fully read) | **`PASS`** | `unread-communities.mjs run grantlate` on a fresh fixture: `badge="1" floor=... read-mark=- rows-after-floor=1 rows=11`, `GRANTLATE PASS` |
| The live scenes bar on a desktop live ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **`PASS` but the reaction column (not seen)** | `delta`, fake camera and fake display capture: four icon buttons with tooltips, one line, the scene marked and `aria-checked`, arrow keys move focus, no overlap at 1284 and 640 px; screen + camera adds the second row |
| An institution's moderator ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **PARTIAL** | Grant offered and given; queue, hide and restore of an institution post, and a student's comment bin, seen by an account that also moderates two associations; the mute wording and the pin control not read |
| Closing a form by hand, step 4 and `/f/:id` signed out (entry deleted, fully read) | **`PASS`** | `gamma`'s draft: closing days before the opening are disabled in the picker; a closing date equal to the opening is refused, "The closing date must be after the opening date.", under the field and at Publish; the draft unchanged in the database. A public form closed from the list ("Close the form"): signed out, `/f/:id` read "Ce formulaire est fermé." with the field and "Envoyer" disabled; "Reopen the form" opened it again |
| "Server already unreachable" once per spell (entry deleted, fully read) | **`PASS`, one wording defect filed** | W3, `/api/*` paused by CDP `Fetch` (never answered) for 150 s while navigating, twice: `(stall 1/2)`, `(stall 2/2)`, `server unreachable (transport failure)`, then ONE `(server already unreachable)` per spell, closed by `server reachable again (39 more request deadline(s) expired while it was unreachable)` and `(54 more ...)`; 117 requests paused. The verdict reached by two deadlines was worded "transport failure" (fixed in 1.7.1: the line states its evidence, [offline-and-weak-network](frontend/offline-and-weak-network.md)) |
| A deploy's 502, the SALON half, Mi ([entry, closed by the S5 readings](#the-phone-readings-of-2026-11-18-s5-170-alpha12-the-alpha12-fixes-on-both-phones)) | **`PASS`** | Dev's `social-service` stopped 47 s while the Mi sent salon texts: nginx answered the phone's `POST /api/channels/<id>/messages` 502 throughout; "En attente du serveur", no "Échec", no "Non confirmé", each text once on W2. The drill's steps are in the entry |

**Not read in this sitting** (time): the iPhone salon half of the 502 drill; the respondent account fields' web half (a guest on `/f/:id`, the anonymous form, the export); the toast over an open overlay and the iPhone's message actions and emoji picker over a reel; the iPhone half of the live-moderation pushes; the shared post card's CanaReel half; the iPhone's four invite-then-burst trials of the salon badge.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): six four-text bursts by `beta` in the D5 group; a group by `alpha` with `beta`, `delta` and later `gamma`, four texts; W3 minted as a new device of `alpha` (its abandoned device purged); a community and a late-granted private salon by `alpha` (grantlate); a live by `delta`, ended; an institution grant to `delta` and an institution post by `gamma`, a comment and a report by `beta`, the hide restored and the grant removed; a form closed and reopened; seven salon texts from the Mi. Dev's `social-service` was stopped once for 47 s and started again. The Mi kept awake on USB and set back.

## The phone readings of 2026-11-18, S5 (`1.7.0-alpha.12`): the alpha.12 fixes on both phones

Mi 9T `fa71073b` as `alpha` (versionCode `100700012`, the release APK of `v1.7.0-alpha.12` installed with `adb install -r`) and the iPhone 12 as `gamma` (`CFBundleVersion` `100700012`, TestFlight "Update", read back with `pymobiledevice3 apps query`), dev serving `1.7.0-alpha.12` (`/api/version` build `dev.9c31c94`). Web seats reloaded onto the `alpha.12` bundle first: W1 `alpha`, W2 `beta`, W4 `gamma` (platform admin, English UI), W5 `delta` (a BDE staff seat, French UI). Consoles: CDP on the seats and the Mi's WebView (a history and console logger installed in the page; for a cold start, the WebView's console buffer replayed by `Runtime.enable`), logcat `CanariFCM`, `applog.mjs` and `pymobiledevice3 syslog live` on the iPhone, dev's nginx and chat-delivery logs (read-only). Evidence is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| The feed offset after Back (#3803), Mi 9T, Pour toi: a post author's profile, an association from it, the hardware Back twice, 3 runs | **PASS** | The logger snapshotted the first anchor post at each `pushState`; after the two Backs the same post was **0.00, 0.00 and 0.00 px** from where it was left (left at 1751, 2680 and 4074 css px; anchor offsets -453.93, -526.94 and -5.09 px, the same after), still 0.00 px 8 s later; `[scrollMemory] entry ...: content ready, restored to anchor <id> at -454px`; `/posts?feed=foryou` and the "Pour toi" tab kept |
| The same, Organisations: a card header's association name, the hardware Back, 3 runs | **PASS** | Drift **-0.41, 0.00 and -1.21 px** (left at 2055, 2209 and 3141 css px), unchanged 8-10 s later; `/posts?feed=associations` and the "Organisations" tab kept. Seen off the entry's route: with `/posts` under `/posts?feed=associations` in the history (an earlier tab tap), one hardware Back from the Organisations feed went to `/posts` and kept drawing Organisations at its offset |
| A push opening the notifications list while it is open (#3805), Mi 9T | **PASS** | On `/notifications`, the app on the home screen, a `live_reinstated` push tapped: `CALL pushState /notifications`, `[notifications] read list (reentry)`, `GET /api/posts/notifications?limit=50` 1 ms later, the new row at the top of "Nouveau". A cold open from the same push (process killed with `am kill`): `[notifNav] deep link received`, then ONE `[notifications] read list (mount)` and one GET. A first cold-open try after `am force-stop` got no push at all: Android does not deliver to a force-stopped app |
| The same, iPhone 12 | **PASS** | The app suspended on `/notifications`, the push opened from Notification Center: `[NotifTap] native tap taken: fr.emse.canari://notifications`, `[notifNav] deep link received ... -> /notifications` (05:46:33.819 local), `[API] → GET /api/posts/notifications` 38 ms later, the new row in the list. The page's `Log.d` line `read list (reentry)` is not kept in the store build's in-app ring (no `Log.d` line is), so the GET following the deep link is the evidence |
| The withdrawn list and the lift (#3804), web staff seats ([entry](#the-phone-and-web-readings-of-2026-11-18-s6-170-alpha12-live-moderations-last-halves-the-reel-card-overlays-the-birthday-morning)) | **PASS but the BDE-scope negative** | A withdrawal row written on dev for `alpha`, then for `gamma` (no report left pending). W4 listed `alpha` with name, date, reason and "Cuts on record: 0 of 3"; "Restore the right" asked once, naming the account; the toast "The right to broadcast was restored." on the neutral surface; the tab re-read empty. W5 (BDE staff) listed and lifted `gamma` the same way in French. A second lift from a stale tab: "The right to broadcast was no longer withdrawn.", no bell row, no push |
| The "restored" notice, Mi 9T and iPhone 12 | **PASS** | Mi: `showSimpleNotification: type=social channel=canari_social ... deepLink=fr.emse.canari://notifications`, "Droit de lancer un live rétabli"; iPhone: `[CanariNSE] didReceive type=social`, `outcome=server-content`, the same text in Notification Center. Each tap opened the list; the row read "Votre droit de diffuser a été rétabli ; une suspension en cours reste appliquée jusqu'à sa fin." with the `video-off` icon and no avatar |
| A community joined while the socket was down (#3808), iPhone 12 | **PASS** | On the communities screen, home pressed (`[WS] Paused - disconnect sent, socket released`), W4 joined `S5J1` by its link; the foreground 22 s later: `App in foreground` at 05:49:43.907, `[WORKSPACE-LOAD] live stream back after a gap - re-listing the communities` and `GET /api/channels/workspaces/user/me` at 05:49:44.236, `communities/channels loaded` at 05:49:46.384; `S5J1` drawn at the end of the rail |
| The same, Mi 9T | **PASS** | On the communities screen, Wi-Fi and data off, W1 joined `S5J2`, the radios back 15 s later: `[WORKSPACE-LOAD] live stream back after a gap` and `GET /api/channels/workspaces/user/me` 6 s after the radios (200 in 426 ms); `S5J2` in the rail 1 s after |
| The same, a plain cold start must not log it | **PASS, both phones** | Mi (`force-stop` and launch, console replayed): `[WORKSPACE-SNAPSHOT] drew 27 community(ies)`, the boot listing, `[WS] Connected`, `the list on screen is the server's now (27 community(ies))`, no `after a gap`. iPhone (`terminate` and launch): the boot listing, `[WS] Connected`, `the list on screen is the server's now (28 community(ies))`, no `after a gap`. Every later foreground of the iPhone and every push-opened resume of the Mi logged the line once, as designed (one listing per socket return) |
| A new group with the creator's web seat online (#3799), iPhone 12, one creation (`delta`, `alpha`) | **PASS** | "Nouvelle discussion", two people, "Créer un groupe avec 2 personnes", the proposed name kept: `[GROUP] created an unnamed group; inviting the 2 person(s) chosen`, `Inviting 2 member(s)`, `[COMMIT] ... admits 22 device(s) at epoch 2`. The server: exactly two `[ADD_LOCK] ... acquired=true`, both the iPhone's (`tauri-...`), each released; `ENROLLED by commit ... decidedBy=invitation` for both people; `ACCEPT newEpoch=2`. W4 only vouched (`[PENDING] web-... already in tree ... - invitation fulfilled, vouching`); no `[ADD_LOCK]` from any web seat for the group 30 s later. The thread: "Canari Test Gamma a ajouté Canari Test Delta, Canari Test Alpha au groupe" |
| A deploy's 502, the iPhone SALON half (the drill of the S4 sitting; entry deleted, fully read) | **PASS; one defect filed** | Dev's `social-service` stopped twice for about 48 s while the iPhone wrote into `S5J1`'s `général`. Dev's nginx: the phone's `POST /api/channels/<id>/messages` answered 502 (once 504) through each stop, 201 before and after. The app: `channel send ... HELD: the server is not serving (status=502) - not a refusal`, backoffs 2, 5, 15, 30 s, then `[SALON-ECHO] ... settled`; the screen read "En attente du serveur…" on the held text and never "Échec" nor "Non confirmé". The 8 texts the app took (`handleSendChat`) are 8 server rows with 8 distinct client ids, each once on W2. **The held texts were posted out of their written order** (2, 8, 7, 4): [entry](backlog.d/p3-salon-texts-held-by-a-502-are-posted-out-of-order.md). Several texts the driver typed never reached `handleSendChat` (the WebDriverAgent tap on "Envoyer le message" missed while the keyboard was up, and the next `type` replaced the text): a rig limit, not counted |

**Not read in this sitting:** a BDE staff seat NOT listing an account outside its spaces; the iPhone half of the three live-moderation pushes (two lives on the iPhone and a synthetic third cut); the toast over an open overlay and the iPhone's message actions over a reel; the form respondent fields' web half; the salon badge's four iPhone trials; the shared post card's CanaReel half.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): `live_broadcast_withdrawals` rows for `alpha` (three times) and `gamma` (once), each removed by the product's lift (the table is empty again), and the `live_reinstated` bell rows those lifts wrote; `gamma`'s pending live report (filed by `alpha` in an earlier sitting) dismissed from the queue; communities `S5J1` and `S5J2` by `beta`, joined by `gamma` and `alpha`; a group of three by `gamma`; 9 salon texts by `gamma` in `S5J1`. Dev's `social-service` was stopped twice for about 48 s and started again. `gamma`'s community rail order was changed by a slow swipe on the iPhone (read as a drag). The Mi was kept awake on USB and set back.

## The phone and web readings of 2026-11-18, S6 (`1.7.0-alpha.12`): live moderation's last halves, the reel card, overlays, the birthday morning

Mi 9T `fa71073b` as `alpha` (versionCode `100700012`) and the iPhone 12 as `gamma` (`CFBundleVersion` `100700012`, read with `pymobiledevice3 apps query`), dev serving `1.7.0-alpha.12` (`/api/version` build `dev.9c31c94`). Web seats: W1 `alpha`, W2 `beta`, W3 `alpha`'s second seat, W4 `gamma` (platform admin, English UI), W5 `delta` (`MODERATE` in the BDE governing the Saint-Etienne ICM space, French UI). Consoles: CDP on the seats and the Mi's WebView, `pymobiledevice3 syslog live` and `applog.mjs` on the iPhone, dev's `social-service` log (read-only). Evidence (consoles, logs, screenshots) is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| A BDE staff seat does not list or lift an account outside its spaces (the withdrawn list's last sentence; entry deleted, fully read) | **PASS** | Two withdrawal rows written on dev: a seed account of the Gardanne ISMIN space (no BDE governs it) and `beta` (Saint-Etienne ICM, inside W5's BDE). After a reload, W5's "Diffusion retirée" listed ONE account, `beta` (`[LIVE_STRIKE] withdrawn list read: 1 of 2 row(s) in scope` in dev's log); W4 (platform admin) listed both. W5's own credential then asked `GET .../broadcasters/<seed>/standing` and `DELETE .../broadcasters/<seed>/withdrawal`: both `403 MODERATION_OUT_OF_SCOPE` ("Outside the spaces your BDE governs"), the row unchanged, no `live_reinstated` bell row; `GET .../broadcasters/<beta>/standing` answered 200. Both rows were then lifted from W4 through "Restore the right" |
| The three broadcaster pushes on the iPhone (the live-moderation entry's reading 1, iPhone half; entry deleted, fully read) | **PASS** | `gamma` went live twice from the iPhone ("En direct", "Démarrer le live"), the app sent home each time; W5 (BDE staff) cut each live (`POST /api/lives/<id>/cut`, `spam` then `harassment`), then, after a synthetic third cut row, withdrew the right (`inappropriate`). Each act: `[CanariNSE] didReceive type=social`, `outcome=server-content`, `Delivered user visible push notification`. Notification Center read "Votre live a été interrompu" / "La modération a coupé votre live. Ceci est un avertissement.", "Lives suspendus" / "Après une nouvelle coupure par la modération, vous ne pouvez plus lancer de live pour le moment.", and "Droit de lancer un live retiré" / "La modération vous a retiré le droit de lancer un live.". The first and third cards, held then tapped, opened the app on the notifications list, whose rows read "Votre live a été interrompu par la modération - Spam", "Vous ne pouvez plus diffuser pendant un temps - Harcèlement" and "Votre droit de diffuser a été retiré - Contenu inapproprié", none with an avatar (the second card was not tapped: the same target). G9 is closed by this row ([live-production](frontend/modules/live-production.md#2-the-gates-each-with-its-evidence)) |
| The shared CanaReel card's rich caption, both phones (entry deleted, fully read) | **PASS** | `delta` (W5) edited the caption of one of its reels to six lines (a line break, `**gras ici**`, `#s6reel`, a link) and sent the reel's link into its DMs with `alpha` and with `gamma` ("Envoyer à..." fills the composer with the link; the send is a second gesture). Both phones drew the 9:16 card with the author, the "CanaReel" chip, "Reel riche S6", "ligne deux **gras ici** #s6reel" (bold `font-weight` 700, the hashtag in the accent colour), the link underlined and "ligne quatre…" as the fourth and last line (`-webkit-line-clamp: 4`, the caption `inert` inside the link, on the Mi). A tap on the hashtag (Mi) and on the caption (iPhone) opened `/posts/<id>`. The caption was restored afterwards |
| The message-actions sheet and an emoji picker over a reel, iPhone (the overlays entry) | **PASS** | In the `delta` DM, a hold on the reel card raised the reaction bar and the actions row (Répondre, Transférer, Copier, Partager, Épingler) over the dimmed card; "Plus de réactions" opened the full emoji picker drawn above the card; a tap outside closed it and left the thread |
| The toast over an open overlay, Mi 9T (the overlays entry) | **PASS; two defects filed** | In the new-post composer (a dialog, `z-index` 200), eleven images dropped on its drop zone (the path a pick takes) raised the cap's toast with the dialog still open: the toast host `z-index` 310, `elementFromPoint` at the toast's centre is the toast, the dialog's header under it. **Filed:** the toast of a partial drop read the raw key "post_attachments_partial" ([fixed](frontend/architecture.md#i18n-paraglide)); the error toast's surface is translucent, so the dialog's title shows through its text ([entry](#the-phone-readings-of-2026-11-19-s9-171-alpha3)) |
| The same, iPhone 12 | **NOT READ; a defect filed** | The same cap was asked through the composer's "Photo/vidéo" picker: 11 items picked gave 3 attachments, then 8 more gave 2, and no toast; the in-app log holds `[NativeAttachPicker] a picked file could not be read: picked file unreadable: No such file or directory (os error 2)` once per lost item, and the screen said nothing ([entry](#the-phone-readings-of-2026-11-19-s9-171-alpha3)) |
| A form's respondent account fields, web and iPhone (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **PASS, but the pre-`1.7.0` export** | A public form by `beta` (W2, six boxes) and an anonymous one (three boxes). A signed-out guest (an isolated browser context on `/f/:id`) refused with "Ce champ est obligatoire." and no request until all seven fields were given, then `POST /api/public/forms/<id>/submit` 200. `alpha` (W1) and `gamma` (iPhone 12) read "Transmis à l'organisateur avec votre réponse : Nom, Prénom, Promo et formation, Statut élève / personnel, Campus"; their rows hold the account's snapshot. The anonymous form asked `alpha` the three, refused, then `201` with no user id. The responses list's columns and the "Année d'entrée" filter; the Excel export's columns read from its OOXML (no spreadsheet application on the bench) |
| A salon message arriving before its seed raises its badge, iPhone: the invite-then-burst staging (entry deleted, every half read) | **PASS, 4 of 4** | Four communities created on dev (S6B1, S6B2, S6B3 by `delta`, S6B6 by `beta` once `delta` reached the community-creation limit), each with a second member joined by link; the creator's seat invited `gamma` and the two seats posted one message each in `général` 3 to 13 ms after the invite request returned (06:01:32Z, 06:04:20Z, 06:04:41Z, 06:07:27Z), the iPhone 12 open on the app. In each trial the pulled in-app log carries `[UNREAD] ... could not be opened here - its badge is asked of the server's count`, then `[UNREAD] salon ... arrival not opened here: N salon(s) unread on the server, 1 count(s) moved here` within 1.2 s (and one `silent, no badge owed` line for the frame that carries no message). With the one trial of S3 that is five reads of the branch; the Mi half was read on `alpha.6`. The rail's badge itself was not looked at during these four trials (the invitation cards in the creators' DMs still offer "Rejoindre la communauté", and a later scroll of the rail did not find the four communities), so what is read is the branch and the count it moved |
| The 13 MB upload's cut mid-upload, iPhone 12 (entry) | **NOT READ; retargeted to `1.7.1`** | Xcode's network conditioner (`pymobiledevice3 developer dvt condition set SlowNetwork100PctLoss`, held open) did not cut the app's upload: a 47 185 936-byte file went `round 1: ... in 15071 ms (3131 KB/s), 46/46 part(s) held`, `completed`, no `resumed` line. A Wi-Fi cut inside 15 s needs a hand at the phone or the router |
| GRP-ADDR-1's link joiner (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **NOT READ** | `newgroup.mjs --with` on a web seat landed both chips, then timed out on `[data-testid="new-chat-proceed"]`, which `alpha.12` does not carry (the panel's test ids came with #3810, merged after the cut). The row waits for the next pre-release |
| An institution's moderator moderates its own content, and no person (entry deleted, every step read; [fixed](moderation-and-blocking.md#reporting)) | **PASS; one defect filed** | `beta` holds `MODERATE` only in a non-BDE club, so its moderation door was shut (`/admin/moderation` sends it to `/dashboard`); a membership with `MODERATE` alone in "Institution Banc Evenements" was written on dev (the grant through the members panel was read in S4). With it: `/admin/moderation` opened on the queue and listed `alpha`'s report on the institution's post; "Masquer le post" hid it (`hiddenByModeration` true, the report `reviewed` by `beta`) and "Restaurer" in "Posts masqués" brought it back; `alpha`'s comment under it showed "Supprimer" in the comments sheet. The queue row offered no mute control, and a direct `POST /api/moderation/:userId/mute` on a student and on the post's author answered `403 MODERATION_OUTSIDE_OWN_INSTITUTION` ("An institution moderates its own content only, and no person"; the client's wording is `moderation_refusal_outside_own_institution`, not the BDE's "outside your spaces", by decision 4). With PDIS Saint-Etienne (in the post's reach) governed by the institution for the reading: `beta`'s post payload `canPin: false`, `pinSpaces: []`, no pin item in the card menu, while `delta` (a BDE Fictif moderator) read `canPin: true` for ICM Saint-Etienne only. But "Posts masqués" offered `beta` "Supprimer + muter", whose handler swallows the mute's refusal and deletes anyway (filed). Every write reverted: the membership deleted, the space's governor back to none, the comment deleted; the door shut again |
| Minesweeper replay as a global admin (entry deleted, fully read) | **PASS** | `gamma` (the global-admin test account) on its web seat emulating a 390 x 844 touch screen, since WDA is too slow to play: a ranked game (18 x 32, 150 mines, generator 2) won in 1:42.88 and 271 moves - the seed was read from the challenge response and the board rebuilt with the `alpha.12` engine to choose the safe cells, each tapped through the page 250 to 500 ms apart. The server verified it (`minesweeper_scores` row) and stored its log (`minesweeper_replays`, 271 moves): migration 175 is applied on dev. The Games ranking showed "Replay this game" on the row; the viewer opened "Canari Test Gamma's game 1:42.88 - generator 2 - 271 moves", "Move 0 / 271"; Play ran (Move 5 after 2.5 s); the scrubber went forward to Move 158 (215 numbered cells), back to Move 12 (41), to the end (Move 271, "Cell opened at 9,32 at 1:42.88"); "Back to the start" returned to 0; 1x advanced the clock 2017 ms in 2 s and 4x 7980 ms, each button `aria-pressed`. The score is left on dev (`WRITTEN-IDS.txt`) |
| The CanaReels composer, viewer and editor on real content: the iPhone's viewer-swipe frame timing, its last step (entry deleted, CLOSED on the `alpha.7` figure, not retaken) | **CLOSED, not retaken** | The `alpha.7` recording (98 s at 60 fps through Control Center, pulled over AFC) is taken as the reading: 543 of 3,349 frames in motion windows repeated, longest run 4 frames (67 ms), no stall above 70 ms. The 16 % is an upper bound that a frame-diff count cannot lower, because the reels themselves play at about 30 fps, so every other display frame repeats in a still part of the clip; a retake with the same tool would give the same bound, and WDA hung this morning before one could be staged. What the reading exists to catch, a visible stall in a swipe, was not there; every other step of the entry was read on both phones (`alpha.4` to `alpha.7`) |
| The live scenes bar's reaction column, desktop (entry deleted, its last step read) | **PASS** | `delta` live from its desktop web seat (Chrome's fake camera, never a real screen), `alpha`'s seat watching and sending forty reactions (J'aime, Feu, Bravo, Canari, Rire) about 450 ms apart, read in screenshots of the broadcaster's page. At 1284 px the reactions rise from about x 300-380 over the left of the picture and the bar sits bottom-right (x 1115-1272, one row, no text): no overlap with it, the comment field or its send button. At 640 px the column rises from above the send button (x about 370-435) and the bar sits at x 474-626: clear. In screen + camera at 640 px the bar takes its second row (sizes, shapes) and the comment field narrows to end at x about 398; the reactions stay over the picture, clear of both. The live was ended by "Terminer le live" (`endReason` `broadcaster`) |
| A live viewer brought back from the background, iPhone (not a reading owed; [fixed in 1.7.1, read in S10](#the-phone-readings-of-2026-11-19-s10-171-alpha3)) | **FAIL, seen once** | While WDA was stuck, its queued taps opened `delta`'s desktop live on the iPhone and a queued home press suspended the app one second later, mid manifest request. On the return, 74 s after the live had ended, the viewer logged `stopped (TypeError) TypeError: Load failed` at error level and drew "Live indisponible" rather than retrying and learning the end. WDA was restarted (`wda-daemon.py`) and the phone set back to portrait through WDA's orientation call |
| An institution post's spaces changed and saved, iPhone ([entry](backlog.d/reading-owed-an-institution-chooses-each-post-s-spaces-and-public.md)) | **NOT READ; needs a hand** | The S4 institution post drew "Tous - 5 espaces" and its card menu opened; for `gamma` the pin items come first and WDA reached neither "Modifier le post" by a swipe in the menu nor by text (its queries on the feed hung past 60 s). A hand is needed |
| The birthday morning with `Anniversaires` off, both phones ([entry](backlog.d/reading-owed-birthdays-on-profiles-3180-first-stable-v1-6-9-birthdays.md)) | **PASS; "gone the next day" staged for 2026-11-19** | The 08:13 Paris tick told the one follower who kept the category on (bell row and push on the iPhone) and nobody else; the lines and the next day's three steps are in the entry |
| An older build in a group and a community with nicknames set ("Modifier les pseudos" item 5; entry deleted, every item read) | **PASS** | The Mi 9T on `v1.6.7-alpha.1` (versionCode `100600701`, a release APK from before the nicknames; the install wiped and reinstalled for M2) as `beta`. A web seat set a nickname on `gamma` in a group with `beta`, and another on `delta` in a community `beta` shares: the old build's console logged only `[MLS] System event 'nickname' from <setter> in <group>…`, no warning, no error, in 621 and 650 lines captured; the community drew `delta` under its profile name. Both nicknames were reset through the product afterwards |
| An export from the store build before `1.7.0` on a form with respondent fields (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **PASS against the corrected expectation** | The same install, `beta`, the S6 public form's download icon on `/forms`, "Excel - Une ligne par réponse": `GET /api/forms/<id>/export?labels=...&format=xlsx` answered **200**, not the 400 the entry expected. Since 2026-11-16 the server humours an old build with the default French identity words (`LEGACY_IDENTITY_EXPORT_LABELS`), and dev logged `[LEGACY] export of <form> without identity words (a build older than the account fields): written in the default ones`. The entry's 400 line was stale and is corrected |
| Sharing into Canari, the Mi half: a sign-out, then a second account (entry deleted, every half read; [noise filed, now a reading](#the-phone-readings-of-2026-11-19-s9-171-alpha3)) | **PASS; one P3 filed** | Before the sign-out `dumpsys shortcut` listed 17 of Canari's shortcuts; the sign-out logged `ShareTargets: clear: 5 target(s) removed` and `ConversationShortcuts: clear: 13 conversation shortcut(s) removed`, and 0 were left. The second account (`beta`) then published its own five targets only, none of the first's. On the way: 23 `publishShareTargets` calls in about 27 s of its first sync, most removing one target, filed as a P3 |
| The seed mirror's push writer, step 2 (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **PASS** | The install updated in place from `v1.6.7-alpha.1` to `1.7.0-alpha.12` (`adb install -r`), `beta` alone on it. A first try was void: `am force-stop` leaves an Android app in the stopped state, and GCM logged `broadcast intent callback: result=CANCELLED` for both pushes; an app `am kill`ed from the background receives them. Second try: `gamma` (W4) joined `beta`'s community S5J2 by its link, which mints a new session, and sent a message in its général. Logcat: `CanariFCM: decryptProtoWithCommits: graine key material, 1 seed(s)`, `absorbGraineSeeds: stored 1 seed(s)`, `handleChannelMessage: seed source=mirror ...`, `notification posted showsMessage=true bodyChars=27`; the banner read "S5J2 - #général : Canari Test Gamma" over the sent text. No `carries no writer account` line and no line at ERROR |
| The seed mirror, step 5: the install's last account takes the entries of unknown writer (entry deleted 2026-11-18, fully read in [S7](#the-web-and-phone-readings-of-2026-11-18-s7-170-alpha12-the-last-sitting-before-the-stable)) | **PASS for a revocation; the deletion path NOT READ** | Same install, `beta` alone, its device removed from W2's "Gestion des appareils". A revoked install holding one account is wiped WHOLE by design (`revokedWipeScope`), so the per-account lines the procedure names never print on this path. The page logged `[RESET] no other account on this install - the whole install is wiped`, `wiping this device back to a fresh install`, `done - nothing of this device remains`; native: `[PushEnd] sign-out decided by: device-revoked`, `DELETE FROM graine` (39 rows), `[RESET] native wipe removed 31 entries, 0 failed`. `graine_seeds.json` sits at the top of the app data directory, outside `KEPT_AT_TOP_LEVEL`, so it is one of the 31, and the push writer had written it two minutes before. The procedure's `(alone on the install: true)` and `0 of unknown writer left` belong to an account DELETED from Settings (`wipeDeletedAccountLocalData`); that needs a throwaway account and is not read. The entry's 2026-11-17 note ("removing the device is how step 5 is taken") is corrected there |

Seen on the way, M2: the `v1.6.7-alpha.1` install logged a `RESTORE` register refused `403 RESTORE_ORIGIN_NOT_ALLOWED` against dev at a warning. The code answers what it is: "this build of the app is not one this estate vouches for" (`auth.controller.ts`), a verdict on the BUILD that the client records and does not ask again until it runs another version, so it costs one line per version. Which origin the old build presented, and why dev refused it, was not read. On `alpha.12` the four minutes of page console and logcat captured before step 5 hold no such line.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): forms and communities for the rows above (S6B1-S6B3, S6B6), a Minesweeper score, an ended live, a reviewed report; `delta` and `gamma` joined the S5 community S5J2 by its link and posted one message each; two nicknames, both reset; `beta`'s two Mi devices removed from its web seat. `beta`'s and `alpha`'s birthday rows and `gamma`'s follow of `beta` stay for the 2026-11-19 check (the entry's three steps). **End state:** the Mi 9T on `1.7.0-alpha.12` (a fresh install after the whole-install wipe) with `alpha` signed in again; the iPhone 12 on `1.7.0-alpha.12` as `gamma`.

## The web and phone readings of 2026-11-18, S7 (`1.7.0-alpha.12`): the last sitting before the stable

Dev serving `1.7.0-alpha.12` (`/api/version` build `dev.9c31c94`). Web seats: W1 `alpha`, W2 `beta`, W4 `gamma`, W5 `delta`, and W7 (`beta`'s second seat) minted as a NEW device of `beta` by `newdevice.mjs` (`alpha` was at its 15-device cap, so `beta` was the member whose new device asks). The Mi 9T `fa71073b` and the iPhone 12 as `gamma` (`1.7.0-alpha.12`, build `100700012`). Consoles: a CDP recorder attached to every seat and to the Mi's WebView before each step, logcat on the Mi, screenshots through WDA on the iPhone. Evidence is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| GRP-ADDR-1, the LINK joiner who waited before the Add (the newcomer P1; entry deleted, every row read) | **`PASS` but "nothing logs `REFUSED`" (the filed P2, now with a second shape)** | Made by hand through the product, never the rig's `createGroup`: W1 "Nouvelle discussion", `beta` and `gamma` picked, "Créer un groupe avec 2 personnes", named; M1..M3 by `alpha`; "Paramètres du groupe" > "Générer un lien". `delta` (W5) opened the link and asked ("Rejoindre le groupe", 08:00:33Z); while it waited, M4 (`alpha`) and M5 (`beta`) were sent and W1/W2 showed "Canari Test Delta veut rejoindre la conversation - Accepter / Refuser"; 63 s after the ask `alpha` pressed "Accepter", then M6. `beta`'s device answering `delta`'s register ask logged `filtered on the reader's 1 window(s): withheld 6 ... kept 0` and `Every message selected ... was withheld - no message sent`; `delta` held M6 only (and the Add notice), before and after a reload - M4 and M5, sent while it waited outside, never reached it. W7 then minted: `delta` answered its ask `Chunk 1/1 - 3 msg → ... (addressed to <beta>:<W7>, sealed)`, `alpha`'s device answered with 6, and W7 restored M1..M6. `delta` logged no `[HISTORY_BUNDLE] ... received` in the group at any point. In the group itself nothing logged `REFUSED`; W7 logged six error-level `REFUSED` lines in two OTHER groups - five empty join pushes (the filed P2) and one sealed 43-message answer that duplicated an answer already ingested for the same ask, added to [that entry](backlog.d/p2-a-new-device-refuses-the-join-push-of-groups-it-was-admitted-to-unsolicited.md) (`1.7.1`, not shown a regression) |
| The toast over an open overlay, iPhone 12 (the overlays entry's last row; entry deleted, every row read on both phones) | **`PASS`** | In "S7LINK addr", "..." > "Paramètres" opened "Gestion du groupe" (the full-height panel with its close cross); "Générer un lien" raised "Lien copié", drawn over the panel's group card while the panel stayed open (screenshot 08:17:21Z), the link field filled under it |
| A form's respondent account fields, "two cursus shown both" (entry deleted, every row read) | **`PASS`** | A throwaway MiConnect LOCAL test account, created for this sitting with two cursus (2024 ICM and 2025 ISMIN) under the owner's decision of the morning, signed in on dev only. It answered `beta`'s S6 public form from the Mi (the notice read "Transmis à l'organisateur avec votre réponse : Nom, Prénom, Promo et formation, Statut élève / personnel, Campus"); `beta`'s responses list (W2) shows its row "2024 ICM, 2025 ISMIN", Élève, Saint-Étienne |
| The seed mirror, step 5: an account deleted from Settings on an install updated over a pre-label build, alone on it (entry deleted, every step read) | **`PASS`; one P3 filed** | The Mi uninstalled, the release APK of `v1.6.7-alpha.1` (before the label) installed, the throwaway account alone signed in (local login) and joined `beta`'s community S6B6 by its link: `[GRAINE_MIRROR] stored seed` twice, unlabelled. `adb install -r` of `1.7.0-alpha.12`, the PIN, the form above, then Paramètres > "Supprimer mon compte", "SUPPRIMER", "Supprimer définitivement": the page logged `[DEL-LOCAL] <id> mirrored Graine seeds: 2 seed entry(ies) removed from the mirror (alone on the install: true)` and Rust `[GRAINE_MIRROR] the account's seeds in the mirror: 0 removed, 0 kept for another writer, 2 of unknown writer removed, 0 of unknown writer left, 1 channel(s) dropped` (the line's wording since #3768), the app ending on `/login`. In the same second: `[Push] FCM token deregistration refused: HTTP 401 - the server still lists device ... as a push destination` at error level, for an account the server had just deleted - filed and fixed in `1.7.1` (the deletion latches the erasure and the sign-out skips the call; entry deleted). The account's identity-provider user was then deleted |

**Settled without a reading** (the evidence is in each entry's dated line): the institution post's change-and-save on the iPhone deferred to `1.7.1` under the owner's rule of 2026-11-18 (a hand, no regression); campus trends and birthdays' "gone the next day" moved to `1.7.1` by the owner's decision of the morning (read after the stable); the MiConnect terms stage, the media retention at the production deploy, the push-token row, the iOS seed mirror's production count and the WebKit reply swipe each say they are read on or after the stable and do not block cutting it.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): the group "S7LINK addr" (`alpha`, `beta`, `gamma`, then `delta` by link) and six texts, its invite link generated by `alpha` and regenerated by `gamma` on the iPhone; W7 minted as a new device of `beta` (its abandoned device purged by `newdevice.mjs`); an invite link generated for S6B6; the throwaway account (created, joined S6B6, answered the S6 public form, deleted with its dev data, its identity-provider user removed). **End state:** the Mi 9T on `1.7.0-alpha.12` (reinstalled for step 5) with `alpha` signed in again; the iPhone 12 on `1.7.0-alpha.12` as `gamma`.

## The phone readings of 2026-11-18, S8 (`1.7.0-alpha.12`): the MiConnect terms prompt, not taken

The Mi 9T `fa71073b` as `alpha` and the iPhone 12 as `gamma`, both on `1.7.0-alpha.12` and left untouched. The identity provider was READ only (an `ak shell` listing of the nine OAuth2 providers' authorization flows and the test accounts' `cgu_version`), and the `1.7.0` release run's deploy log was read with `gh run view`. Evidence is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| The terms prompt on the Mi 9T against the `Canari Local` client: page, tick and "Continuer", back in the app signed in, skipped the second time (entry (read and deleted 2026-11-22)) | **NOT TAKEN: no provider is bound** | The `1.7.0` stable (cut 08:26 UTC) ran `apply-blueprints.sh apply` at 09:08:06 UTC (`held/45-consent.yaml is NOT applied` in its log), and the provider's update event is at 09:08:29: `miconnect-canari-local`, bound to `miconnect-authorization` for this reading on 2026-11-17, is back on `default-provider-authorization-implicit-consent`, like the eight others. The flow `miconnect-authorization` still exists, inert. With no provider asking for the terms, there is no page to read; binding one again is an identity-provider write outside this sitting |
| The same on the iPhone 12 (the `terms` stage of `signInThroughSheet`, `findTermsBox` against the live page) | **NOT TAKEN: the same** | Not attempted for the same reason; `findTermsBox` is therefore still unproven against the live page |
| Which client a phone's sign-in on dev reaches | **Found: `Canari Dev`, never `Canari Local`** | Dev's web bundle names the `Canari Dev` client id (`6cNHJotT...`), and the pre-release builds take the same development environment secret (`android.yml`, `ios.yml`). So even with `Canari Local` bound, an in-app sign-in on dev would not have shown the page. A reading in the app, signed in, needs `miconnect-canari-dev` bound for its duration, or a local-estate build on the phone; the entry says so and moves to `1.7.1` with the hold in place |

**State read on the identity provider:** `beta` carries `cgu_version` `2026-10-16` (the web read of 2026-11-17); the other test accounts, `alpha` and `gamma` among them, carry none, so each would be asked once when a provider is bound again.

**Dev data written:** none. **End state:** the Mi 9T on `1.7.0-alpha.12` as `alpha`, the iPhone 12 on `1.7.0-alpha.12` as `gamma`, as found.

## The production reading of 2026-11-18, the `1.7.0` stable deploy

No phone: production's own logs from the deploy (media-service replaced at 09:06:05Z, social-service at
09:06:36Z) to 10:18Z, and read-only counts. Counts only; no id, no account.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Media-service holds the retention durations after the deploy that adds the relay (P1, entry deleted) | **`PASS`** | The ordering the entry waited for happened: media-service booted beside the retiring social-service and logged at 09:06:08Z `ERROR [RETENTION] read (boot) FAILED (social-service answered 404) and nothing is held: conversation uploads are refused (503) until a read succeeds`. The new social-service listened at 09:06:41Z and its boot notice handed the values: 09:06:41.40Z `[RETENTION] the retention durations are readable again (handed) after 33 s: 0 upload(s) refused meanwhile`, then `[RETENTION] held as handed by the notice (no read): chat reels 30 days, idle files 90 days`; social-service, same millisecond: `media-service holds the retention durations at this boot (handed chat reels 30 days, idle files 90 days)`. Those three are every `[RETENTION]` line media-service wrote. Asked afterwards over its internal route, media-service answered `held: 30 / 90 days, readAt 09:06:41.399Z`. The window lasted 33 s, nothing was refused in it, and no `no retention durations held (outage): upload refused (503)` line appeared later |
| A conversation upload is accepted after the deploy | **`PASS`, by the absence of any refusal; no sample yet** | No conversation file was sent in the 71 minutes read: no `ephemeral` or `chat-reel` upload or upload session, and no `[RETENTION] ... upload` debug line. That is ordinary for the hour: over the 7 previous days the media index gained 6 conversation files between 09:00 and 10:00 UTC and 20 between 10:00 and 11:00 (158 in all), none in the hour before the deploy and 40 in the 24 hours before it. Every media upload request was accepted: 21 upload sessions opened and completed (`201`), 26 parts (`200`), all feed media (`archive`); no `503` on any route of the 20 000 requests the front served to 10:00Z. Since a refusal is possible only while nothing is held, and the holder held the values from 33 s after boot, the first conversation upload is stamped from them |
| Every `1.7.0` service, error and warn lines | **expected or known, plus three NEW entries** | ERROR: only the boot read above (expected once, at this release; on every later release the retiring social-service answers the relay). Expected: the deploy probe's two `curl` calls (`GET /api/media` `404`, `POST /api/media/touch` `401` with media-service's `[auth] request refused, 401: Missing Bearer token`); two `426` `generator_update_required` from a minesweeper client too old for the new generator ([legacy-compatibility](legacy-compatibility.md)); `404`s for assets of the previous build from a tab open across the deploy, for absent avatars, deleted forms and one minesweeper replay; the operator's adminer session WARN; the daily reports `[PUSH_COVERAGE]` and `[PUSH_MISSING]` (entry deleted 2026-11-22, read), `reportQueueDepth` and `reclaimExpiredKeyPackages` ([chat-delivery](services/chat-delivery.md)); two `[AGENDA_LEGACY_LINK]` ([legacy-compatibility](legacy-compatibility.md)). Known: one `[PUSH_SECRET] rejected ... reason=mismatch` from an iPhone ([entry](backlog.d/p3-ios-launch-push-refresh-races-register-and-its-secret.md)). NEW, filed for `1.7.1`: one `Refresh refused for the NATIVE app ... x-canari-refresh=absent client=1.6.6` from an iPhone two minutes after the deploy, the second such line after the dev one of `alpha.1` above ([entry](backlog.d/p3-a-native-app-asks-a-refresh-with-no-credential-to-carry.md)); the 7 `ephemeral` entries created since the deploy are post media moved to `ephemeral` by the retention-class route and carry no idle stamp ([entry](backlog.d/p3-an-object-moved-onto-the-idle-window-carries-no-idle-stamp.md)); a push timeout logged as two lines, three `frame after its disconnect` from web devices, one `CORS DENIED origin "null"` and the association no-logo WARN ([entry](backlog.d/p3-what-the-1-7-0-stable-day-log-read-left-unexplained-or-noisy.md)). Nothing in the mesh, the edge, call-service or the SSR server beyond start and reload notices |

## The phone readings of 2026-11-19, S9 (`1.7.1-alpha.3`)

The Mi 9T `fa71073b` as `alpha` and the iPhone 12 as `gamma`, both on `1.7.1-alpha.3` (store build
`100700103`) against dev (`/api/version` `1.7.1-alpha.3`). The iPhone took the build from TestFlight
and was found signed out after the update; Play's internal track offered no update on the Mi, so the
release APK of the same run was installed with `adb install -r`, as S5 did. Logs: the Mi WebView's
console over CDP and `logcat`, the iPhone's syslog (`pymobiledevice3`) and its in-app log
(`tools/ios-device/applog.mjs`). Evidence is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| The Thème control at `font_scale` 2.0, Mi 9T (entry deleted) | **PASS; a defect filed** | The three segments sit inside the screen and Clair, Sombre and Automatique each switched the theme. The label "Automatique" does not wrap and spills past its segment (filed, then both halves read whole at `font_scale` 2.0 on `1.8.1-alpha.3` and the entry deleted, with the feed's tabs cutting "Campus" at the same scale). `font_scale` restored to 0.85 |
| The cap toast over "Nouvelle publication", Mi 9T dark theme and iPhone 12 (entry deleted) | **PASS** | Eleven items gave "10 ajoutées, 1 laissée de côté : une publication contient au maximum 10 pièces jointes." on an opaque surface, nothing readable through it, on both phones. Both drafts were closed unpublished |
| The iPhone's photo picker, a pick of 11 (entry deleted) | **PASS** | Limited library, ten short videos and one screenshot: the composer counted `10/10 pièces jointes` with the cap's notice, the previews drawn, no `No such file or directory` |
| The chips row of "Nouvelle discussion", iPhone 12 (entry deleted) | **PASS** | The hint holds the slot before any pick; Delta then Beta chosen in a row, each tap landing on the row under the finger, the list unmoved, the chips on one line that scrolls sideways. Closed without creating anything |
| The share targets after a first sync, both phones (entry deleted) | **PASS** | Mi: sign-out logged `[ShareTargets] cleared 5 (signed out)`; after the sign-in the first sync ran in front (64 conversation rows seeded) with no publish line; leaving gave ONE `published (left the app): added [5 ids], removed [], 0 relabelled, same order; 5 of 5 present, 0 stale left`, then `dumpsys shortcut` listed five `c:` targets; a return and a second departure, no line. iPhone: no line during the first sync, ONE `published (left the app): first publish after an unknown state, 5 target(s); 5 of 5 present` on leaving, none on the two later departures. The share sheet's row was not opened. (Two earlier Mi publishes were the activity recreated by the font-scale change, a page reload, expected) |
| The top inset's one owner, iPhone 12 (entry kept, steps 1, 2, 4) | **PASS for 1, 2, 4; 3 owed** | Cold start: `WebView made edge to edge ... (top now 0 pt), offset 0.0 -> 0.0` before `safe area published to the page: bottom 0 pt, top 47 pt`, no ERROR. Header centred near 75 pt. A conversation, the camera and the new-post dialog clear the clock without doubling. A push or background launch (step 3) not taken |
| The MiConnect terms prompt in the app (P1 entry kept) | **iPhone PASS; Mi undecidable** | iPhone: the sheet showed "Conditions d'utilisation de MiConnect", `findTermsBox` ticked the box (its first live proof), back in the app signed in; the helper then missed the below-the-fold "Continue" (fixed: the terms stage now scrolls to it, 2026-11-23), tapped by hand. Mi: `login.mjs` through `miconnect-authorization` (`Canari Dev`) showed only identifier and password and ended signed in; whether `alpha` had already accepted the current version could not be read, so no verdict. The skip on a second sign-in not read |
| The CanaReel overlay, row 1 (entry kept) | **PASS for the parts read** | Both phones: a tap hides close button, tabs, rail and author with the line kept, a tap restores them. Mi: a rail tap (mute) leaves the overlay up, the next reel shows it again, a long press holds the frame 1.5 s and resumes on release. Double tap (writes a like), swipe, the iPhone long press and rows 2-4 not read |
| The admin queue badges (entry kept) | **Static counts only, Mi** | The agenda queue's `2` on its row, on the dashboard's Administration row and on the dashboard tab; no corrections or reports badge with those queues empty. Steps 1-5 need a second client filing items |
| A live viewer suspended mid-request retries, iPhone | **NOT TAKEN** | Needs a live broadcast on dev from another account; none was started |
| Exit-fortify on the Mi 9T | **NOT TAKEN** | Needs an OS-initiated finish of the activity; no gesture of the sitting produces one |
| The iOS seed mirror, a device with no push token | **NOT TAKEN** | Production readings (logs a day after the stable); out of a dev sitting |
| The production Lydia Vendeur row | **NOT TAKEN** | The owner's |

**Dev data written:** none - two drafts closed unpublished, no conversation or group created; sign-outs
and sign-ins only. **End state:** the Mi 9T on `1.7.1-alpha.3` as `alpha`, `font_scale` 0.85,
the system night mode on (the toast's dark-theme reading); the iPhone 12 on `1.7.1-alpha.3` as `gamma`.

## The phone readings of 2026-11-19, S10 (`1.7.1-alpha.3`)

The Mi 9T `fa71073b` was signed in as `alpha`, a global admin of dev. The iPhone 12 was signed in as `gamma`, also a global admin of dev. Both ran `1.7.1-alpha.3` against dev. Web seats on the rig: W1 `alpha`, W2 `beta`, W5 `delta`. Logs: the Mi WebView's console over CDP, the iPhone's syslog (`pymobiledevice3`) and its in-app log (`applog.mjs`). Screens: WDA, with MJPEG frames for the long press. Evidence is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| The top inset, step 3: the iPhone launched from a push (entry deleted, every step read) | **PASS** | `alpha` sent a message from the Mi with the iPhone app in the background. The banner was opened from the Notification Center. Syslog: `WebView made edge to edge ... (top now 0 pt), offset 0.0 -> 0.0`, then `safe area published to the page: ... top 47 pt`, with no ERROR. There was no white band. The conversation's header cleared the clock (banner y 47-103, centre 75) |
| The iPhone share sheet's Canari row (the share-targets entry, deleted in S9) | **PASS** | The share sheet listed Alpha, Delta, S7LINK addr and the two communities' "général". Leaving the app logged `publishShareTargets: 5 target(s)`. The avatars are empty grey circles (an observation, not filed) |
| A live viewer sent home mid-request retries, iPhone (entry deleted) | **PASS** | `alpha` broadcast from the Mi. The iPhone watched, then was sent home for a minute and brought back, three times over two lives. The viewer reconnected, or showed the live as ended once it was ended. It never showed "Live indisponible". The lost-body path itself was not provoked. The normal end logs W-level lines, which are noted and not filed |
| The CanaReel overlay, rows 1-4 ([entry](backlog.d/reading-owed-reel-overlay-tap-and-playback-bar.md) kept) | **Row 1 PASS; row 2 in part; row 3 NOT TAKEN; row 4 FAIL (a defect filed, `1.8.0`, not a stable blocker)** | Mi: a double tap liked the reel (then it was unliked), and a double tap, a swipe and a rail tap left the overlay as it was. iPhone: a 3 s long press kept the overlay up and froze the bar, and the bar moved again on release. With the overlay hidden, both accessibility trees expose "Afficher les commandes" and none of the hidden controls. Activating it on the Mi restores them. TalkBack and VoiceOver were not switched on. No throttled link was used. Row 4: a reel's link sent by `gamma` into its DM with `alpha` drew its card, and a tap opened `/posts/<id>` on both phones, not the viewer. The cause is the capture-phase app-link listener ([fixed](frontend/sharing.md)); in production since `1.6.9`) |
| The admin queue badges and notices, steps 1-3 ([entry](backlog.d/admin-queue-badges-and-notices-owed-on-both-phones.md) kept) | **PASS** | 1: `delta` (W5) filed a correction. Both phones got the push "Demande de correction de profil", with no name. A tap on the iPhone opened `/admin/profile-corrections`. On the Mi the bell row appeared, and the tab, the dashboard row and the queue row showed `1`. 2: `gamma` refused it from the iPhone. The Mi, open on the dashboard, dropped its badges within about 1 s with no gesture. The bell row was gone at the next load. With the Mi in the background, a second correction was filed and refused, and the badges were right on return. On the web, the badges moved live in the visible tab and were right in the hidden tab once it was shown (a hidden tab defers by design). 3: `delta` and `beta` reported the same post. Each phone showed ONE push, "Nouveau signalement", and the bell showed ONE row. Dismissing both on the Mi took the moderation badge from 2 to 1 to 0 and removed the bell row. The pushes stay on the lock screen (not recalled, by design). An open corrections page takes in a new item only on "Rafraîchir" |
| The admin queue badges and notices, steps 4-5 | **NOT TAKEN** | Steps 4-5 need an account that moderates one space and is not a global admin. `beta` and `delta` have no admin row at all, and `alpha` and `gamma` are global admins. Granting that role on dev for the reading lifts it |
| The MiConnect terms prompt on the Mi, then its skip (P1 entry (read and deleted 2026-11-22) kept) | **NOT TAKEN** | No test account is known to have the current terms unaccepted. Reading `cgu_version` on the identity provider was refused in this sitting, and clearing it would be an identity-provider write |
| A guest pays a priced public form through Lydia's sandbox (the entry proposed in #3848) | **NOT TAKEN** | Dev's Lydia is the sandbox (`LYDIA_ENV: homologation`, pinned in `docker-compose.dev.yml`), but there is no priced public form to answer. `alpha` has no forms, and publishing a priced one needs an association that can collect payments. Dev's copy carries empty provider tokens, and the dev Business still has to be relinked ([payments](frontend/modules/payments.md)). That relink, then one priced public form, lifts it |

**Harness note:** the Mi's WebView was once pointed at `https://dev.canari-emse.fr/...` over CDP instead of its bundled origin. There, `PATCH` refused with `Command plugin:http|fetch not allowed by ACL` and MLS refused to start ("built for the web and is running inside Tauri"). Both are expected outside the bundle. The dismissals were redone from `http://tauri.localhost`, by a tap.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): one DM message from `alpha` to `gamma`; two lives by `alpha`, both ended; a like and unlike by `alpha` on `gamma`'s reel; `gamma`'s reel link in its DM with `alpha`; five profile corrections by `delta`, all refused by `gamma`; two reports on `gamma`'s reel, by `delta` and `beta`, both dismissed by `alpha`. **Not reverted, from S9:** `alpha`'s dev `users.admin` set TRUE on 2026-11-18 with "revert at the end" is still TRUE. This sitting relied on it. **End state:** the Mi 9T on `1.7.1-alpha.3` as `alpha`, with the camera and microphone permissions revoked as found and the system night mode back to light; the iPhone 12 on `1.7.1-alpha.3` as `gamma`, Canari in front.

## The phone readings of 2026-11-19, S11 (`1.7.1-alpha.3`): live replays on dev

**The replays are LIVE IN PRODUCTION since the switch of 2026-11-19, and this sitting found no audience leak and no replay that
outlives its expiry.** It did find a playback defect (row 2). The readings are the eight owed in
[live-replays](live-replays.md#the-readings-owed), taken on dev only. The Mi 9T `fa71073b` was signed in as `alpha`, the iPhone 12 as
`gamma` (both global admins of dev), web seats on the rig as `beta`, `delta` and `gamma`. Hand-made API calls were made as each account
from its seat's token; `LiveEnabledGuard` answers `404` on every `/api/lives/*` route without the `x-canari-client-version` header, which
looks exactly like an audience refusal (a trap for the next reader: send the header, then read the code).

| Row | Verdict | What was read |
| --- | --- | --- |
| 1. Bytes per hour by platform | **PASS** | A 10-minute live from each phone, both ended by their broadcaster. **Mi 9T: 302 segments, 83.8 MB for 599 s = 0.50 GB/h.** **iPhone 12: 303 segments, 149.3 MB for 619 s = 0.87 GB/h.** Both are below the design ceiling (1.39 and 1.04 GB/h, [live-replays](live-replays.md)); the Mi was filming a still, dark scene, so 0.50 is a floor for that phone, not a typical value. A replay of an hour costs 0.5 to 0.9 GB at these bitrates, far from the 2.7 to 4.2 GB bound of D1 |
| 2. A replay plays end to end on both phones, across a pause and a flip, and seeks | **FAIL (a defect filed, P2, `1.7.1`)** | A live that flipped its camera once and went to the background for 20 s (a58bea76, 84 s on air). Mi: the picture froze at 16.07 s and stayed frozen for the 95 s observed, `readyState` 2 then 1, buffered `[0, 16.6] [17.4, 27.6] [45.2, 76.1]`: a 0.8 s hole at the flip and a 17.6 s hole at the background pause. A seek into a buffered range past the holes played on; a seek into a hole stalled. iPhone: the same stall, a spinner on the card until it was closed. A replay with no flip and no pause (c82c6eea, 71 s) played from 10 s to 67 s on the Mi, and a seek into unbuffered media resumed in about a second. Not read: the iPhone on that continuous replay, and playback to the very end on either. [Entry](backlog.d/replay-seek-decoupled-from-loading.md) |
| 3. A saved replay plays in the Android Gallery and in Photos, across a gap and as parts | **PASS** | From the replay of a58bea76, "Enregistrer" (the dialog announced about 18 MB). Mi: three files in `Movies/Canari` (2.4, 3.4 and 12.0 MB), the third opened in the Gallery ("Une seule fois") and played its picture. The Gallery's index shows a 2 s length (it played past `01:00` over a `00:02` total): filed with the card-length defect in the entry above. iPhone: the in-app log says `saved, 3 part(s), 0 segment(s) skipped`; Photos holds three videos of 17, 10 and 38 s, the first and the third opened and play. The first look at Photos showed only two of them: the grid was clipped under the tab bar, the third was a scroll away. The first and second parts on the Mi, and the second on the iPhone, were not opened |
| 4. Expiry on dev | **PASS** | `expiresAt` of the replay post of the 72 s live c82c6eea was set to one minute in the past by SQL at 17:40Z (a dev write, not reverted: the post is meant to be deleted). The hourly worker ran at 18:23:00: `[REEL_GC] due=2 deleted=2 failed=0` (that post, and the replay of the cut live, whose expiry the cut had already set), then at 18:23:30 the live sweep: `[LIVE_GC] c82c6eea... deleted (38 segment object(s))` and the same for the cut live (305 objects), `[LIVE_GC] ended=0 deleted=2 kept=0 replays=0 capEvicted=0 orphans=0`. At 18:24 the segment listing of the media volume held only the one replay still alive, and `posts` held one replay row. The timeline matches "an hour, then 30 s": the post and the segments were gone 43 min after the SQL write, at the first worker run after it (minute 23), the segments 30 s after the post | |
| 5. A staff deletion removes the replay and records no strike; a cut of the live records one | **PASS** | `gamma` (a global admin) deleted the replay post of one live: `200`, no `live_cuts` row, the post row gone, the replay route `404` and its segment folder gone from the media volume within 25 s. `alpha` then cut `gamma`'s other live after it ended: one `live_cuts` row, strike `1`, and the replay no longer served (`404`, its `expiresAt` in the past). The strike row was deleted after the reading, the table is back to 0 rows |
| 6. The audience: an outsider, a blocked account and a removed viewer each get `404` | **PASS** | On the replay and on the post route (`/api/posts/:id`), always `404` with `LIVE_NOT_FOUND` / `Post not found`. **Outsider:** `delta`, moved to another cursus for a minute (reverted and checked), `404` on both; back in the audience, `200`. **Blocked both ways:** `gamma` blocked `alpha`, `alpha` blocked `beta`, through the product's own route: `404` on both routes for both, the control `delta` kept `200`, the unblock gave `200` back to both. **Removed viewer:** while the live was on air `alpha` removed `beta`: the manifest answered `403 LIVE_VIEWER_REMOVED`; after the end the replay and the post were `404` for `beta` and `200` for `gamma`, `delta` and `alpha` |
| 7. The backup holds no replay byte | **NOT TAKEN (the structural half read)** | Restic and its password were not reachable from this account, and the host belongs to the school's IT department: nothing was installed or opened with another identity. The tarball of 19 Nov 03:30 predates every replay of the day, and the next backup is at 03:30 tomorrow. Read instead: `backup-objects.sh` backs up exactly three paths (`garage_data`, `garage_meta`, `media_meta`) and the compose files mount `live_segments` as its own volume, outside that list; the latest tarball contains four files and no name with `live`. **To close it**, on 2026-11-20 after 04:00: `restic ls latest` names no `live_segments` path. A replay's POST ROW is metadata in the nightly database dump, and an old dump keeps it up to 14 days after the replay is deleted (title, author, length, no video): to decide with the privacy page |
| 8. The cap on dev | **NOT TAKEN** | The cap is read once from `LIVE_REPLAY_TOTAL_MAX_GB` by `social-service` at start. Dev's `.env` is `600` and owned by the runner account, so this account cannot set it; recreating the container with another value would have meant bypassing that file with a hand-built `docker run`, and a service that deviates from its compose file is not the one that is deployed. Lifting it needs the runner's identity (the release path that writes that file), then three replays, the value at `0.01`, and the three lines the reading names |

**Harness note:** the two bench phones were driven from the rig, the iPhone by its WDA daemon (tap by label, not by `x y`; a bare pair is refused
and an `x,y` pair works) and the Mi over adb. The running iPhone app read `/api/version` at start: a replay switched on after launch did not appear
until a `terminate` and a `launch` (expected, the same as for every other mode). Photos ran the "Sort by Recents" tip on first open.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): four lives (three by `alpha` on the Mi, one by `gamma` on the iPhone),
all ended by their broadcaster; one cut with its strike row deleted afterwards; one staff deletion of a replay; two blocks and one removed viewer, the
blocks deleted after the reading; one `UPDATE` of `delta`'s cursus, reverted; one `UPDATE` of a replay's `expiresAt` for row 4. Left on the phones:
Photos holds three parts (permission to add photos was granted to Canari on the iPhone, as the dialog asks), `Movies/Canari` held three files on the Mi (removed),
and the Mi's camera and microphone grants of this sitting were revoked.

## The readings of 2026-11-19, S12 (`1.7.1-alpha.4`): replays, texts, live sound and the controls

Dev served `1.7.1-alpha.4` (`/api/version` build `dev.0b39d82`). **Builds:** the Mi 9T was updated in place with `adb install -r` of the release's
`app-universal-release.apk` (versionCode `100700104`; the Play internal track had not delivered it, and Play Protect's upload prompt was declined),
the iPhone 12 from TestFlight (`1.7.1 (100700104)`, an "Update" in the TestFlight list). Desktop Chrome was the rig's profiles driven over CDP, not the
chrome-devtools MCP (its browser holds no test session, and a login through it would have passed a password as a tool argument): W1 `alpha`, W2 `beta`, W4 `gamma`
(fake media, to publish a live without a camera). The Mi was signed in as `alpha`, the iPhone as `gamma`. Nothing was read on production.

| Row | Verdict | What was read |
| --- | --- | --- |
| 1a. Replay: repeated seeks, a seek while one loads, a seek into a hole | **PASS** | Replay of the flip-and-pause live (a58bea76, holes at 16.63-17.38 s and 27.58-45.21 s). A second seek while the first was loading: `60` then `35` 40 ms apart landed on the second (`seek 3 to 60.00 superseded - dropped`); a burst `70, 10, 50, 20` landed on 20 (23.96 s, the last), `72` then `5` landed on 5 (7.52 s). Never a jump back. A seek into the 17.6 s pause hole (`33`, and `35`) logged `in a hole - landing on 45.21` and played on from there. The 0.8 s flip hole was crossed by play alone (`at 16.60 the hole 16.63-17.38 - crossed`). **Observation:** a seek lands on the next fragment start, up to 4 s AFTER the target (10 to 13.55, 20 to 23.96, 70 to 73.84, 72 to 75.61, 5 to 7.52), never before it |
| 1a'. Play to the end | **FAIL (a defect filed, P2, `1.7.1`)** | Two replays, the one above and a continuous 54 s live of `gamma`: `currentTime` stops 0.12 s before `duration`, `readyState` 2, `ended` false, a spinner for 3+ minutes, with `loop` on or off, after `end of stream declared`. [Entry](live-replays.md#a-replay-reaches-its-end-the-engines-state-is-the-memory-of-ended-2026-11-19). **Not the known long-pause defect** (positionAhead re-fetching the segment after a hole of more than about 48 s, a fix being written): the longest hole read here is 17.6 s, and a pause above 48 s was NOT read, so that defect is neither confirmed nor excluded here. S11's stall at a flip or a pause is not reproduced on desktop; its phone reading is still owed |
| 1b. End-of-live texts and the replay verdict | **PASS** | `gamma` ended a 54 s live: the confirm says "if it lasted at least 30 seconds, its replay stays visible for 3 days", the end screen "You ended the live. Its replay will be visible for 3 days." and the replay appeared in the CanaReels viewer ("Rediffusion - encore 2 j"). A ~12 s live: "You ended the live. Nothing of it is kept." and no replay. The Mi (French, 6 min 10 s): "Vous avez terminé le live. Sa rediffusion sera visible 3 jours."; the iPhone, same text. A viewer's own text, on desktop and on the phones, is only "Le live est terminé" with "Retour au fil" (nothing about the replay: to confirm it is the design) |
| 1c. A personal live is not under "Organisations" | **FAIL (known, not built in alpha.4)** | `gamma`'s personal live ("As yourself", no association) showed as "En direct" at the top of `alpha`'s "Organisations" tab. The filter is its own entry (deleted 2026-11-22, read) (`1.7.2`) and the code still says "whatever the tab" (L5); nothing new filed |
| 2a. Broadcaster controls, Mi 9T (portrait) | **PASS** | Before going live: ONE row on the right of the top bar (screen, flip, mic, camera) with Close at the left, clear of the title sheet. On air: ONE right-edge column, End (red) first, then flip, mic, camera, share, chat toggle, identity top-left, the title chip under it, nothing under the comment bar. Landscape and the short-screen studio case were NOT read |
| 2a. Broadcaster controls, iPhone 12 (portrait) | **PASS** | Same: a row before, a right column on air with "Terminer" first (flip, mic, camera, share, chat), and "Terminer" asks "Terminer le live ? ... sa rediffusion reste visible 3 jours." before it ends. Landscape not read (no rotate control on air) |
| 2b. A/V drift, 5+ minutes, Mi 9T to desktop Chrome | **NOT TAKEN as specified; the stream-level reading is below, and the 15 fps condition did NOT occur** | No person was present to clap, and the room could not be darkened beyond the phone facing a dark surface (the preview was black). Substitute: the viewer (W2, `beta`) hooked `SourceBuffer.appendBuffer` and read every fragment's `tfdt` and sample durations for 6 min 4 s of broadcast (176 fragments): audio ends at 365.716 s, video at 365.687 s, **audio +28.6 ms at the end against +27.0 ms at the start (first audio sample 12.096 s, first video 12.069 s)**, and +24.9 ms at 129 s, +23.1 ms at 216 s, +24.5 ms at 349 s: **flat, no growth**. But the video held **29.9 fps** (10 583 samples in 353.5 s), so the camera never dropped under 15 fps: `[LIVE] viewer (ended): 176 segments played, 0 skipped, 1 seeks, 0 last frames held`. **The rule did not act (0 held), so the fix is NOT proven; only that a 30 fps live does not drift.** The phone's own clap offset is owed where the camera is starved of light (the Mi's night mode does not force it) |
| 2c. Live sound: opens with sound, reactions in a row in landscape, silent feed after close | **PASS on the Mi; PASS on the iPhone for the first two; (3) and (4) NOT TAKEN on the iPhone** | **Mi:** a live opened from the feed was audible (`muted` false, speaker icon on, no "Activer le son" button); landscape put the five reactions in one row after the comment field, no overlap; muted by hand, closed and reopened in the same session it opened muted; with the feed stored "off" (`canari-video-sound=off`) the live opened audible and, once closed, the feed's video was muted again and the setting still `off`. **iPhone:** `alpha`'s live opened with "Son des vidéos" on and no sound button; in landscape the reactions form a row after the comment field, no overlap. Not read on the iPhone: the muted-by-hand reopen and the feed after close (the only live on air was its own account's, which shows no card to its owner). **No sound was heard by a person**: all of it is the elements' state |
| 4. A video of 90 s or less becomes a CanaReel | **PASS** | `alpha` (W1) attached a 12 s horizontal 1280x720 video to a post: the composer said "Une vidéo verticale, ou de 90 secondes au plus, est un CanaReel : supprimé au bout de 1 an." and, once published, it was the first item of the CanaReels viewer. The post was deleted afterwards |
| 5. No Stripe UI anywhere | **PASS (what a reading can reach)** | Visible text of `/shop`, `/settings`, `/dashboard`, `/admin`, `/associations` holds no "stripe" and no link or frame to one; the 243 JavaScript chunks the session loaded hold none; `messages/fr.json` and `en.json` hold none. What is left in the source is the historic value `stripe` read as "online" and comments. Not walked: every association's payment tab |

**Not seen, to say plainly:** the replay of a pause above 48 s, the two phones playing a replay (S11's stall still owes them), 2a in landscape, the clap offset, any sound by ear, and the desktop reactions at 1024 and 1920 px (the window was 1384 px).

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): `gamma` accepted the live rules v3 and made four lives (three from W4, one ~40 s on the iPhone), all ended by their broadcaster; `alpha` made one live on the Mi (6 min 10 s) and one reel post, deleted. The replays of those lives expire by themselves. Left as found: the Mi's camera and microphone grants revoked, its feed sound setting restored to `on`; the Mi and the iPhone now on `1.7.1 (100700104)`. `alpha`'s dev `users.admin` from S9 is still TRUE.

## The readings of 2026-11-20, S13 (`1.7.1-alpha.5`): replays, sound under 15 fps, messages and the iPhone

Dev served `1.7.1-alpha.5` (`/api/version` build `dev.45b428c`). **Builds:** the Mi 9T was updated in place with `adb install -r` of the release's `app-universal-release.apk` (versionCode `100700105`; Play Protect's upload prompt declined, as in S12), the iPhone 12 from TestFlight (an "Update" in the TestFlight list, then `1.7.1 (100700105)` read back from the device). Desktop Chrome was the rig's profiles driven over CDP by a throwaway client reading the page's own console and network (never the chrome-devtools MCP): W1 `alpha`, W2 `beta`, W4 `gamma` (fake media, to publish a live without a camera). The Mi was signed in as `alpha`, the iPhone as `gamma`, so every live a phone watched came from another account. Nothing was read on production. **What each verdict rests on:** an element's state or a stream's timestamps, read by a script or from a screenshot; **no person heard a sound or watched a picture**.

| Row | Verdict | What was read |
| --- | --- | --- |
| 1a. A replay plays to its end | **PASS** (4 replays, desktop Chrome) | Played from 0 with `loop` turned off by the script (the viewer opens it with `loop` on, which never fires `ended`). A plain 3 min web live (duration 188.929 s): `ended` at `currentTime` 188.929, `readyState` 4, paused, no spinner in the screenshot. A web live whose "Je reviens" scene ran 80 s: `ended` at 177.309 = duration. A web live with camera and microphone off for 80 s: `ended` at 163.877. The Mi live with a 53.3 s hole: `ended` at 173.586. **A flip** (the phone's camera swap) was not read, and no replay was played on a phone |
| 1b. Seek landing, media ahead of live time | **PASS** | The 3 min replay lists 94 segments for 184.8 s of arrival time and plays 188.9 s of media (4.1 s ahead). Eight seeks, target then landing (offset = landing - target): 20.0 -> 19.6227 (**-0.377 s**, the first seek, into a segment not yet measured: it landed on that segment's own start, segment 9 by the log, and the player's next line took segments 9 and 10), 47.3 -> 47.3004 (+0.0004), 75.5 -> 75.5003 (+0.0003), 101.7 -> 101.7003 (+0.0003), 133.2 -> 133.2004, 160.4 -> 160.4005, 179.9 -> 179.9003, 9.1 -> 9.1003. Every landing was inside its target's segment (log: `seek to 20000 ms -> segment 9`, `47300 -> 23`, `75500 -> 37`, `101700 -> 50`, `133200 -> 66`, `160400 -> 79`, `179900 -> 89`, `9100 -> 4`); the old defect landed up to 4 s AFTER the target, none did here. `currentTime` was set by the script, which raises the same `seeking` event as the bar |
| 1c. A broadcaster pause longer than 60 s | **NOT TAKEN as written; read at 53.3 s instead** | **A hole above 60 s cannot be made from a live.** On the Mi, the app in the background for 76 s: the server stopped the live after 60 s and the Mi showed "Live terminé - Le live s'est arrêté pendant que la caméra était en pause" (its replay is 0:44, ending at the pause). On the web the "Je reviens" scene (80 s) and camera-and-microphone-off (80 s) keep sending ~35 KB slate segments, so they leave no hole (no `hole` line in either replay, arrival gaps at most 4 s). What was read: the Mi in the background for 52 s (the live went on), which left a **hole of 47.87-101.16 s** (53.3 s, past the 48 s of the old defect). Played from 0: `at 47.86 the hole 47.87-101.16 - crossed`, with `waiting`, `seeking`, `seeked` and `playing` at 101.16 in the same instant; **the segment after the hole (index 30) was requested ONCE**, and so was every one of the other 59 segments except the LAST one: see the next row |
| 1c'. No repeated fetch | **FAIL (a defect filed, P2, `1.7.1`)** | Counting `GET /api/media/public/live/<id>/<segment>` and the `[LiveCrypto] open` index over each full play: the Mi replay (61 segments) and the 80 s "Je reviens" replay (89) each downloaded their LAST segment **46 times in the final 12 s**, one per `timeupdate`, each with a fresh `end of stream declared at N segments`; the plain replay and the camera-off one did not (2 lines each). `ended` still fires and nothing shows on screen. [Entry](live-replays.md#a-segment-is-held-when-the-buffer-holds-its-whole-measured-extent-s13-2026-11-20). A smaller finding of the same counts: every replay opened from a feed card starts its player twice, 0.35 s apart, listing and downloading segment 0 twice ([entry, P3](live-replays.md#the-replay-page-starts-its-player-once-s13-2026-11-20)) |
| 1d. Past 2 min, then 20 s back into trimmed media | **PASS** | The 3 min replay played from 0 to 128.09 s (the buffer then held 116.76-140.91 s: what lay behind was trimmed), then `currentTime` set to 108.09 (20.0 s back, before the buffered start): `seek to 108089 ms -> segment 53`. 120 samples every 250 ms from 108.16 to 137.91 s: in no interval did `currentTime` differ from the wall clock by 0.3 s, no `waiting` or `stalled`, `readyState` 4 throughout, across 116.76 and 128 (the old trim points). **16 segment requests in the 40 s after the seek, 16 distinct**. Continuity is read from the playhead against the wall clock; the picture's burnt-in clock was not compared frame by frame |
| 2. A/V drift under 15 fps, Mi 9T to desktop Chrome | **PASS at the stream level** (the S12 method) | The viewer W2 hooked `SourceBuffer.appendBuffer` and read every fragment's `tfdt` and sample durations. **The dark surface did not starve the camera** (back camera, 29.9-30 fps for the first 8 min, 0 held), and neither did ten busy shell loops on the phone for a minute (still 30 fps; killed afterwards, none left). **Flipping to the FRONT camera in the same dark did**: 12.4-12.9 fps from media time 497 s to the end, 383.6 s (6.4 min) in all, of a 14.6 min live (876 s of media). Viewer summary line: `429 segments played, 0 skipped, 2 seeks, 191 last frames held`: **191 > 0, the rule acted**. Offset, audio end minus video end (S12's sign): **+58.6 ms at the first fragment, +78.9 ms at the first fragment under 15 fps, +62.7 ms at 537 s, +49.2 ms at 666 s, +50.3 ms at the end** (the first sample of each track differs by 57 ms): it **did not grow**, it ended lower than it began. No clap was made: this is the stream's timestamps, not a person's eye |
| 3. Messages after #3851 ("rows before ratchet") | **PASS** (iPhone 12 `alpha.5` and a web seat) | `beta` on W2 and `gamma` on the iPhone, one conversation. Three messages from the web (A1-A3) and one from the iPhone (G1) reached the other side. On W2: A2 edited ("(modifié)" on the iPhone), A3 deleted ("Ce message a été supprimé." on the iPhone), a thumbs-up on G1 (under G1 on the iPhone). **Burst:** twelve messages B01-B12 from W2, 400 ms apart; the iPhone app killed (`ios.mjs terminate`, an OS death) at 00:31:30.6Z, between B06 (30.40) and B07 (30.81); relaunched with no PIN prompt: the unread badge read 9, and the thread held **B01 to B12 once each, in order**, A2 edited, A3 deleted, the reaction there. The iPhone's log shows `[PENDING] boot pull issued - the restore seeded the conversation rows` then `Fetched 9 pending messages (9 so far)` |
| 3'. The log strings | **none seen** | `[DB] POISON ROW`, `[PENDING] A PARKED MUTATION`, `Rows of applied frames`, `[ROWS_OWED]`: **0 occurrences** in the iPhone's in-app log ring (25 481 lines, from before the sitting to 01:31:50 local, a few seconds after the relaunch: the ring is written in batches, so the minutes after that were not in it) and **0** in the consoles of the web seats from the moment each was watched (W2's covers the whole messaging window). The only WARN lines in the ring's last minute are two `[LOUDNESS]` lines about a WebKit stream not routed through Web Audio (a line that already says it is owed an iPhone 12 reading). **Not read:** the Mi 9T on this (it was the broadcaster), and a catch-up of a few dozen messages (the burst was twelve) |
| 4a. A live muted by hand reopens muted (iPhone 12) | **PASS by icon state** | `gamma` on the iPhone watched `alpha`'s live from the Mi: it opened with the speaker icon on; muted by hand (icon crossed), closed, reopened from the feed card in the same session: opened muted |
| 4b. The feed is silent again after a live closes (iPhone 12) | **PASS by icon state** | The CanaReels viewer's sound set to off (crossed icon); app killed and relaunched (so no hand-mute remembered); the live opened WITH sound (icon with waves); closed; the viewer's icon was crossed again and the setting still off. (Before the relaunch the live opened muted, because of the hand-mute of 4a: that is 4a, not a failure of 4b.) The viewer's sound was put back to on afterwards |

**Replays seen on the way:** the first seek into a segment not yet measured lands on that segment's start (up to 0.4 s early) and exactly on the target otherwise; the duration the bar shows grows from the listed 184.8 s to the measured 188.9 s once the end is reached, as arrival time and media time differ. **Rig note:** after "End the live" on the web the broadcaster overlay stays on a pre-live screen whose start button never enables (entry, P3), so two of my first three web lives never started and their rows were retaken; a rig that sends a second live must close the overlay first. (Re-measured the same day: the end alone settles on "Live termine"; the stuck sheet is the script's second "En direct" past the still-open screen, fixed by #3905.)

**Not seen, to say plainly:** a replay played on either phone (S11's stall at a flip still owes both), a camera flip in a replay, seek landing on the Mi's replay, any sound by ear, a clap offset, messaging on the Mi 9T, a catch-up of more than twelve messages, and the desktop reactions at 1024 and 1920 px.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): `gamma` made three web lives (3 min plain; 2 min 58 s with the "Je reviens" scene; 2 min 41 s with camera and microphone off), all ended by their broadcaster, and sent the messages above (A and B from `beta`, G1 from `gamma`; one edit, one delete, one reaction); `alpha` made three lives on the Mi (14.6 min; one stopped by the server after 60 s away; 2 min 48 s). The replays expire by themselves. Left as found: the Mi's camera and microphone grants revoked (its feed sound setting untouched, `on`), the iPhone's viewer sound back on, the Mi and the iPhone now on `1.7.1 (100700105)`.

## The readings of 2026-11-20, S14 (`1.7.1-alpha.6`): replays on both phones, messages on the Mi 9T, the reactions at two widths

Dev served `1.7.1-alpha.6` (`/api/version` build `dev.0c20913`). **Builds:** the iPhone 12 from TestFlight (the "Update" button, `1.7.1 (100700106)` read back from the device). The Mi 9T had not received the Play internal build (it still read `100700105`), so it was updated in place with `adb install -r` of the release's `app-universal-release.apk` (Play Protect's upload prompt declined, as in S12 and S13), then `100700106` read back. Desktop Chrome was the rig's profiles driven over CDP by throwaway scripts that read the page's own console and network (never the chrome-devtools MCP): W1 `alpha`, W2 `beta`, W4 `gamma` (fake media). The Mi was signed in as `alpha`, the iPhone as `gamma`. Nothing was read on production. **What each verdict rests on:** an element's state, the player's own log lines or the request log; **no person heard a sound or watched a picture**.

| Row | Verdict | What was read |
| --- | --- | --- |
| 1a. A replay plays to its end | **PASS** (desktop Chrome and the Mi 9T); **PASS by progress bar** (iPhone 12) | Played from the start with `loop` turned off by the script. Web: a 40.5 s live, `ended` at 46.56 = duration; a live with an 80 s "Je reviens" scene (the S13 failing shape), `ended` at 118.08 = duration, `readyState` 4. Mi 9T: its own live (four camera flips), `ended` at 90.85 = duration. iPhone 12: a Mi live of `alpha` played by `gamma` in the CanaReels viewer (loop on): the bar read 89% then 7% twenty seconds later, so it reached its end and wrapped; the picture is a dark still, so it proves nothing by itself |
| 1b. Seek forward and back lands where aimed | **PASS** (web, Mi); **forward PASS, backward NOT CONFIRMED** (iPhone) | Web, a 118 s replay, six seeks `80, 20, 55, 100, 8, 108`: each landed inside its target's segment (offsets -0.52 to -0.04 s, the earlier ones on the segment's own start: `seek to 20000 ms -> segment 9`, `seek to 19.60: buffered`), never after the target. Mi, a 90.8 s replay, `60, 15, 45, 80, 5, 85`: offsets -0.18 to -0.03 s. **Two seeks 40 ms apart, on the Mi** (`70` then `35`, `10` then `60`, `80` then `5`, `45` then `20`): each landed on the SECOND target (37.36, 62.60, 8.33, 22.98 after 3.5 s of play), never the first. iPhone: five forward drags of the bar (to 51%, 64%, 80%, 90%) each landed within 2 points of the drag's end plus the wait. **Four backward drags did not move the playhead** (it kept running from where it was), while the same gesture tool did the forward drags. The WDA drag may not be what the bar's handler wants, and no log line records a seek on the iPhone, so this is NOT filed as a defect: it is a reading still owed with another gesture |
| 1c. The last segment downloaded at most once (#3872) | **PASS** (web, Mi); **NOT TAKEN on the iPhone** | Counting `GET /api/media/public/live/<id>/<segment>` over a full play from the page's own network log: the 118 s "Je reviens" web replay (S13: 46 downloads of the last segment on the same shape), **59 segments, 59 requests, none twice**; a seek to 108 s then the end: the last six segments once each. The Mi replay: **47 segments, 47 requests, none twice**. The plain 40 s replay: 24 segments, the last one once; seven segments near its start were requested twice, the ones my own seek to 0 made after the viewer had trimmed them, not the last. **The iPhone's in-app log ring records `[API]` lines and warnings only (the player's lines are at debug) and holds no segment download: nothing could be counted there** |
| 1d. Opening a replay starts the player once (#3873) | **PASS** (web, Mi); iPhone consistent | From the CanaReels viewer (no `[data-replay-card]` was drawn in the feed of the web seats during this sitting, so S13's "feed card" path itself was not exercised): one `[LIVE_REPLAY] player start` and one listing (`24 segments listed`) on the web, the same on the Mi. The iPhone's ring shows ONE `GET /api/lives/<id>/replay` per open |
| 1e. The S11 camera-flip stall | **PASS** (Mi); iPhone by progress | `alpha` on the Mi flipped the camera four times in an 80 s live (`switching the lens on air (#1..#4)`); its replay played on the Mi from 2.7 s to the end with `at 23.02 the hole 23.06-23.80 - crossed`, `at 32.19 ... 32.22-32.97`, `at 41.31 ... 41.34-42.05`, `at 50.48 ... 50.50-52.30`: four holes of 0.7 to 1.8 s, each followed by `playing`, no stall. The iPhone played the same replay to its wrap; its hole lines are not recorded. A hole above 60 s cannot exist (S13) |
| 2. Messages on the Mi 9T (#3851) | **PASS** | `alpha` on the Mi 9T, `beta` on W2, one DM. One message from the Mi (M1), three from the web (A1-A3). On the Mi: A2 edited ("S14-A2 edited", "(modifié)"), A3 deleted ("Ce message a été supprimé."), the thumbs-up on M1 shown under it. **Burst:** fourteen messages B01-B14 from W2 about 570 ms apart; the Mi app force-stopped (`am force-stop`; `pidof` empty) at 02:36:29.39Z between B07 and B08, relaunched: the thread held **B01 to B14 once each, in order**, with the edit, the delete and the reaction. The boot read `[PENDING] boot pull issued - the restore seeded the conversation rows`, then `Fetched 8 pending messages`. **Catch-up:** the Mi's Wi-Fi and data off (`Network is unreachable`), 36 messages C01-C36 sent from W2 (300 ms apart), connectivity back: after 25 s the thread held **C01 to C36 once each, in order**, from ONE `[PENDING] Fetched 36 pending messages (36 so far)` |
| 2'. The log strings | **none of `[DB] POISON ROW`, `[PENDING] A PARKED MUTATION`, `Rows of applied frames`; `[ROWS_OWED]` seen 6 times at log level; two WARN sources** | **`[ROWS_OWED] A decrypt waits for 1 checkpoint(s) to take their export first`: 6 lines, three while the three web messages arrived and three during the live part of the burst**, at the `log` level the design gives it ("once per wait"), each followed by the message arriving: no stall, nothing lost. The entry says "rare": three of three arrivals in a row is a rate to keep an eye on, not a failure. **WARN:** `[threadGrowth] glide of 420.6px skipped: the motion tokens did not resolve`, four lines as messages arrived into the open thread on the Mi and **28 such lines across the web seats' consoles**: a defect, fixed in `1.7.2` (`motionMs` reads the `.22s` form). `[RESTORE] register skipped: this estate refused this build (1.7.1-alpha.6) under origins ...` at each boot of the sideloaded APK: the documented case of a build whose signing certificate the origins do not name ([account-restore](account-restore.md)), expected for this install. The only other WARN in the offline window was `[WS] 4 pings without server response - closing zombie connection`, which is the cut itself |
| 3. Desktop reactions at 1024 and 1920 px | **PASS** | A live of `gamma` (W4, fake media) opened by `beta` (W2) from the feed card; the window resized over CDP (`Browser.setWindowBounds`) until `innerWidth` read 1920, then 1024 (height 905). The five reaction buttons (`like, laugh, clap, fire, canari`): one row (`y` 855 for all five), 38 x 38 px at x 468, 514, 560, 606, 652, **no overlap**, all to the right of the comment field (its right edge at 413 px), nothing off screen, **the same geometry at both widths** (the viewer's controls sit on a fixed stage, so the row does not move). The 1920 px screenshot, taken from the page and not the screen, shows the row after the "Commenter..." field with the send button inside it |
| 4. Live sound by ear | **NOT TAKEN** | No person was present: nothing was heard. The element-state readings of S12 and S13 stand |

**Seen on the way:** `Live poster <id>: 429 - -> rate-limited` WARN lines at the load of the feed on W1 (7), W4 (6) and on the iPhone at its launch (4). They appeared on a first reload of three seats at once and again on the iPhone alone, so the burst of three reloads is not the whole cause; dev holds about thirty replays of three days. Filed in an entry deleted 2026-11-22, read, as a question, not a diagnosis.

**Defects filed:** the thread glide never plays on Chromium, and warns at every arrival (P2, present since #3490, so not a regression of `1.7.1`; fixed in `1.7.2`, `motionMs` reads the `.22s` form); the feed's live posters hit 429 at load (entry deleted 2026-11-22, read) (P3, `1.7.2`).

**Not seen, to say plainly:** a backward seek and a double seek on the iPhone, the per-segment count on the iPhone, a replay card in the feed, the clap offset and any sound by ear, and a camera flip in a replay played on the iPhone with its hole lines.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): `gamma` made three web lives (46 s plain, 2 min with the "Je reviens" scene, a short one for the reactions), all ended by their broadcaster; `alpha` made one Mi live of about 80 s with four camera flips; `alpha` sent M1 and `beta` sent A1-A3, B01-B14 and C01-C36 to their DM, with one edit, one delete and one reaction. The replays expire by themselves. Left as found: the Mi's camera and microphone grants revoked, its Wi-Fi and data back on, the W2 window back to about 1400 px, the Mi and the iPhone now on `1.7.1 (100700106)`.

## The readings of 2026-11-20, S15 (`1.7.1-alpha.7`): content-free push on the Mi 9T, the MiConnect terms stage, the admission card not reached

Dev served `1.7.1-alpha.7` (`/api/version` build `dev.a011fe3`). **Builds:** the Mi 9T on `1.7.0` build `100700106` (Canari Dev). The web seats were the rig's (`alpha` on the Mi, `beta` on W2, `gamma` on W4, `delta` on W5). Dev's `push_mode` was set to `wake` for the sitting and read back as `full` afterwards (`/api/version` does not report it, so both reads were from `platform_config`).

| Row | Verdict | What was read |
| --- | --- | --- |
| R1a. A 1:1 text, app killed, `push_mode = wake` | **PASS** | `am kill`, then one text from `beta`. Banner "Canari Test Beta / S15-R1-DM text 1:1"; `adb logcat -s CanariFCM` read `onMessageReceived type=wake`, `[PUSH_WAKE] fetched ... dispatched as the full push`, then `decryptProto: success`. Server: `[PUSH_SEND] FCM sent batch pushed=1 ... mode=wake:1` and one `[PUSH_WAKE] served` |
| R1b. A group text | **PASS** | Same shape, banner titled with the group name and `Canari Test Beta`, text S15-R1-GRP |
| R1c. A salon text | **PASS** | Banner "Campus - #soirees : Canari Test Beta". Server: `[SOCIAL_PUSH] sent ... platform=android mode=full kind=channel`, never `mode=wake` on a SOCIAL_PUSH line. The salon's first message is accompanied by a silent MLS seed frame, which is sent `mode=wake` and read `[PUSH_WAKE] served silent=true`: that is the step-1 wake, not a salon push. A first salon message in a community `alpha` is not a member of pushed 0, as it should |
| R1d. The phone offline right after a send | **PASS** (4th attempt) | Airplane mode enabled 706 ms after the fire. Log: `onMessageReceived type=wake`, `[PUSH_WAKE] no response (phase=awaiting-response): SocketException`, `[PUSH_WAKE] fetch FAILED ... stage=transport ... drawn as not loaded`, `not-loaded notification posted notifId=9995`. Notification text "Un message n'a pas pu etre charge. Ouvrez Canari pour le lire." (with its accents). Three earlier attempts missed the window (airplane toggled before the push, or after the fetch) and their messages were delivered normally after reconnect: they are rig timing, not readings |
| R1e. Read-only counts | **PASS** | The Mi's `push_token` row reads `wakeVersion = 1`, `wakeCapable` true; the two iOS rows read `wakeVersion = 0`. `SELECT count(*) FROM push_envelope` = 0. No `[PUSH_ENVELOPE]` line and no `register sweep FAILED` |
| R1f. CFP-W3 step 1 | **MOOT** | Step 1 needs the Mi to be messaged BEFORE its first start after migration 046 deployed; 046 has been live for days and the app has been opened since, so the condition can no longer be produced. Steps 2 and 3 are read by R1e and R1a-R1c |
| R3. The MiConnect terms stage, Mi half (entry (read and deleted 2026-11-22)) | **PASS** | One new LOCAL test account (label `fifth` in the harness's account file) made through the identity provider's documented admin route, with no `cgu_version`. On the Mi 9T, signed in through Canari Dev: after the password stage the page "Conditions d'utilisation de MiConnect" appeared with its checkbox and "Continuer" (read by a screenshot taken from the phone over adb). Ticked and continued: the app landed signed in. Afterwards the account's `cgu_version` read `2026-10-16` with a `cgu_accepted_at` stamp. A second sign-in went uid, password, then straight to `authorize_application`, no terms page (the identity provider's events: `login` then `authorize_application`, one second apart) |
| R2. The admission card, Refuser then Accepter (#3850 step 2) | **NOT TAKEN** (taken 2026-11-26 on a built state, PASS: [slice 2's reading](protocols/admission-fix-forward.md#slice-2s-reading-on-a-built-state-2026-11-26)) | Three runs on two groups (`beta` creator, `delta` and `gamma` members) revoked the member's devices and enrolled a new one; every time the device came back WITHOUT a card, either added by an online member's sweep as a further device or by its own external commit. A SQL-made revocation (a `revoked_device` row and the membership rows deleted) with a fault refusing the new device's POSTs to `/api/mls/send`, `/commit` and `/welcome-request` also raised no card on W2 (no `JOIN` or ask line in its console). The two halves (the external commit refused, Accepter bringing the member back) were therefore not reachable |

**Seen on the way:** the Mi's sign-out is reachable only through a header button hidden on mobile (clicked by `aria-label` from the rig), which opens the PIN gate; the authorization redirect of a Mi sign-in stalls while the phone browser is not in the foreground (the rig must bring it forward after the password submit, otherwise the run times out while the identity provider logged the sign-in). Neither is a product defect.

**Defects filed:** none. R2's observation is written on [the admission entry](backlog.d/p1-the-admission-rule-fix-forward.md): the card's precondition (a person with no leaf AND no automatic add) is hard to produce through the product's own revoke path, which is consistent with the rule but means the card needs a constructed state to be read.

**Not seen, to say plainly:** the card itself, Refuser's seat removal and the refused external commit, Accepter, any iPhone row, and any content-free push on iOS (its rows are `wakeVersion = 0`).

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): one MiConnect test account; groups S15R2A and S15R2B; many devices of `delta` enrolled and revoked on W5, and two revoked by SQL; the sitting's messages from `beta`; one salon message in a community `alpha` is not a member of.

**Left as found:** `push_mode = full`; `delta`'s W5 seat re-enrolled; the iPhone app relaunched; the Mi signed back in as `alpha` (it was signed in as the new account for R3); the CDP fault disarmed; the rig's name map restored.

## The production reading of 2026-11-20, the `1.7.1` stable deploy

No phone and no write. Production's own logs from the deploy (media-service recreated at 03:59:36Z, social-service at 04:00:08Z, the identity provider's apply at 04:01:53Z-04:02:05Z) to about 04:35Z, a read-only Postgres session (`default_transaction_read_only=on`) answering counts and `GROUP BY` only, and the files of the backup account that a deploy account may read. No id, no name, no message. A container's log dies with its container, so only the 35 minutes of the `1.7.1` containers could be read; the readings that name a DAY are marked.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| Media-service holds the retention durations after the deploy | **`PASS`, in the cleaner order** | This time media-service booted BESIDE the old social-service, which still answered the relay: 03:59:38Z `[RETENTION] read (boot): chat reels 30 days, idle files 90 days`, no ERROR and no refusal window (on `1.7.0` the retiring one answered 404 and the hold waited 33 s). 04:00:11Z the new social-service's boot notice: `[RETENTION] read (notice): ...` on media-service and `media-service holds the retention durations at this boot (handed chat reels 30 days, idle files 90 days)` on social-service, the same second. Neither service wrote a `[RETENTION]` line at WARN or above. The backfills of the same boot: `Media retention backfill: 368 referenced object(s), 0 newly classified`, `Vault retention backfill: 8 document(s), 0 newly classified` |
| The idle stamp of a moved object ([entry](backlog.d/p3-an-object-moved-onto-the-idle-window-carries-no-idle-stamp.md)) | **unchanged, nothing new to read** | Index of 1520 live entries, the `ephemeral` ones by creation: before the `1.7.0` deploy 615 unstamped; since it 27 stamped (conversation files) and 7 unstamped (released post media, the entry's seven); since the `1.7.1` deploy none of either (35 minutes) |
| Live replays, WP-R3 readings 3 and 5 on production ([entry](backlog.d/live-replays-kept-three-days-as-canareels.md)) | **`PASS`, the Garage half read through the app's own boot listing** | `[LIVE_STORE] live segments are stored under /app/live_segments (not backed up)`, then `object store drained of old live segments: drained=0 leftAlone=0` (the boot listing of Garage's `live/` prefix found no key; an unknown key would have been named at WARN). The `live_segments` volume holds 666 files in one live folder, 410 MiB, and `[LIVE_GC] 1 live folder(s) in the store` every 30 s. It is also the first production boot read for the [removal condition](legacy-compatibility.md#removal-once-both-estates-log-drained0---live-segments-an-older-release-left-in-garage-2026-11-09) |
| The backup holds no replay byte (replay reading 7) | **HALF READ: `restic ls latest` REFUSED** | The restic repository is mode `0700` for the backup account and its password is that account's own file; a deploy account cannot list a snapshot, and nothing was done to get round it. What it may read says: the snapshot of 2026-11-20 03:00:12Z exists (`objects`, 1.923 GiB, 28 snapshots, `restic check` reports `no errors were found`, offsite mirror complete; the day before 1.893 GiB), `backup-objects.sh` on the host mounts `garage_data`, `garage_meta` and `media_meta` only, no backup script names `live_segments`, and the run's log holds no `live_segments`. A 410 MiB replay volume inside the snapshot would have moved its size by that much. **Owed: the backup account runs `restic ls latest` once** |
| A native device with no push token row (entry deleted 2026-11-22, read) | **NOT CLOSED: not 0, and the tally does not name the branch** | The daily line at 04:00:14Z: `os=ios build=1.7.0 without=15/142 last: unstated=15` and `os=android build=1.7.0 without=12/118 last: unstated=11 in-progress:os-token=1`; no other build WARNs. The same predicate grouped by the stated outcome: `1.7.0` `registered` 105 Android and 125 iOS (every one holds its row), `in-progress:sending` 1 and 4 (row held), and the 26 without a row are the `unstated` ones plus the one `in-progress:os-token`. Against the `1.6.12` reading of 2026-11-17 (15 of 75 and 12 of 59, about 20 %) the rate is halved (about 10 %), and the shape is the same: of the 26, 11 hold a session born in the last 24 h and 7 were used for under two minutes. The fix is not named, because `unstated` means the last write of the device's key package carried no outcome (`upsertDeviceKeyPackage` overwrites `pushOutcome` with null when a caller omits it and keeps the version), so the report cannot separate "never sent a registration" from "a write that did not carry it". Narrowed in the entry |
| The iPhone's seed mirror, the `[PUSH_BLIND]` count by platform (entry deleted 2026-11-22, read) | **NOT READABLE TODAY** | The reading names the stable's DAY; the `1.7.0` containers' logs went with them (a deploy recreates the container, and the archive a deploy keeps belongs to the runner account, which this account does not reach). The `1.7.1` chat-delivery log, 35 minutes, holds no `[PUSH_BLIND]`, which proves nothing. **To read from the live container at or after 2026-11-21 04:00Z**, before the next recreate |
| The MiConnect terms stage, a production read (entry (read and deleted 2026-11-22)) | **`PASS` for the stable's apply, no binding touched** | Providers and their authorization flow, read after the apply that the identity provider's event log dates at 04:01:53Z (100 `model_updated` events from the shell, none after): `miconnect-canari-dev` and `miconnect-canari-local` on `miconnect-authorization`, production's `miconnect-canari` and the six other services on `default-provider-authorization-implicit-consent`. So the blueprint of 2026-11-18 holds across a stable's apply, which the `1.7.0` one reset. Accepted terms: of 691 external accounts, 6 carry `cgu_version` `2026-10-16` (4 of them the bench-named accounts, 2 others) and 685 none; no internal or service account carries one. **That is why S9 and S10 found no Mi prompt: every bench account has already accepted.** Clearing the attribute is an identity-provider write, so the Mi half needs an account created for it, or the owner's yes to clear one |
| Every `1.7.1` service, error and warn lines | **expected or known, plus one NEW** | Expected or known: the deploy probe's `401` on `/api/media/touch`; two `[AGENDA_LEGACY_LINK]`; the daily `[PUSH_COVERAGE]`, `reportQueueDepth` (one web device, 3907 queued) and `reclaimExpiredKeyPackages` (11 devices); two `Refresh refused for the NATIVE app ... x-canari-refresh=absent` from iPhones on `1.6.12` and `1.7.0` ([entry](backlog.d/p3-a-native-app-asks-a-refresh-with-no-credential-to-carry.md)). NEW: one `ERROR [HANDOFF_ACCESS] site=sky ... MiConnect read unreachable: /api/v3/policies/bindings/: TimeoutError` at 03:59:42Z, core-service's boot, while the two other sites read fine at 03:59:30Z; it precedes the apply by two minutes, so it is not the apply ([filed](backlog.d/p3-the-sky-handoff-access-boot-read-times-out.md)). Nothing from chat-gateway, the front ends or call-service |

**Not taken, to say plainly:** the Lydia Vendeur add-and-remove on production (a write and a signed-in account), every phone row, `restic ls latest` (refused), Garage's own `live/` listing (it needs its keys; the boot's drain is the read that stood in), and the edge's status counts (its access log is not in the container's stream).

## The readings of 2026-11-20, S16 (`1.7.2-alpha.1`): the birthday ring, the composer gap, the PIN gate, the iOS backup pass, the Rediffusion switch, the web image drop, MiConnect

Dev served `1.7.2-alpha.1` (`/api/version` build `dev.21469a9`). **Builds:** the Mi 9T from the release's `app-universal-release.apk` (`adb install -r`, versionCode `100700201`; its install carries no installer, so Play would not have updated it), Settings > A propos reading "Version de Canari 1.7.2-alpha.1"; the iPhone 12 from TestFlight ("Update", offered after a pull to refresh about 25 min after the upload), `CFBundleVersion` `100700201` read back with `pymobiledevice3 apps query`, Settings > A propos reading the same line. The Mi was `alpha`, the iPhone `gamma`, the web seat W2 `beta`. Consoles: CDP on the Mi's WebView and on W2, the iPhone's accessibility tree (WDA) and its Rust log file (`Library/Application Support/fr.emse.canari/logs/Canari.log`, pulled over `house_arrest`), dev's `social-service` and `media-service` logs (read-only). Evidence (screenshots, logs) is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| a. The birthday ring (#3894), Mi 9T | **PASS** | `delta` given today's birthday on dev (a row written by hand, deleted at the end). Chat list: `.avatar-wrap[data-birthday=today]`, the face 56 px, the ring 62.7 px, `inset: -3.36px` (6 % of the size, OUTSIDE the face, flush), the wrapper and its parent `overflow: visible`; 12 confetti pieces, their centres 7.9 to 13.3 px beyond the face's edge. Profile: face 96 px, ring 5.76 px outside, 12 pieces 14 to 22.8 px out, "C'est son anniversaire aujourd'hui". The screenshots show a thin four-colour ring against the photo and confetti spilling past it; the presence dot sits over the ring's corner, as designed |
| a. The birthday ring, iPhone 12 | **PASS (by eye)** | The same row, `gamma`'s chat list: a thin ring flush with `delta`'s photo and confetti round it, outside the frame. A store build has no inspector, so no geometry was measured |
| b. The composer gap (#3892), Mi 9T | **PASS** | A group thread, `.chat-composer-panel` `gap: 6px` at 436 px wide; controls at 4-44 ("Ajouter"), 50-94 (the voice recorder), the field 100-386.4, "Envoyer le message" 392.4-432.4: three 6.0 px gaps; the screenshot shows the "+" disk, the microphone, the field and the send disk apart. Seen on the way: the voice button's box is 44 px, not the 40 px the CSS comment states for phone controls |
| b. The composer gap, iPhone 12 | **NOT TAKEN** | Not measured on the iPhone (no inspector on a store build), and no screenshot of an open thread was taken |
| c. A phone whose key is gone restarts as a new device (#3891) | **NOT TAKEN, both phones** | No documented safe way exists: the wiki describes deleting the Keystore entry or restoring the app's data onto the other bench phone. A release APK is not debuggable (no `run-as`), so neither its SharedPreferences nor its Keystore alias can be touched from adb; the only other Android phone is the owner's personal phone, never a test device; the iPhone's Keychain item cannot be removed from outside the app. Entry deleted 2026-11-22, read |
| c'. The wrong-PIN text | **PASS** (web seat W2, French; iPhone 12, English) | The phones' gate does not show while their hardware key opens the data, so W2 was used: "Rester connecté" off, the session copy cleared, one wrong PIN: `PIN incorrect. Réessayez, ou touchez "PIN oublié ?".`, the controls "Se déconnecter" and "PIN oublié ?" only (no old-PIN link). On the iPhone after its reinstall (row g, the app in the phone's English): `Wrong PIN. Try again, or tap "Forgot your PIN?".` |
| d. iOS: every store out of backups (#3893), iPhone 12 | **FAIL** | The launch line was caught by polling the Rust log during three launches (the log plugin's rotation drops it within seconds otherwise): `[BACKUP_EXCLUSION] AppGroup(group.fr.emse.canari) not excluded from backups: setResourceValue refused`, then `[BACKUP_EXCLUSION] 5/6 directories excluded - NOT excluded: AppGroup(group.fr.emse.canari)`, the same at each launch. A full `backup2` (unencrypted, about 30 s, deleted after the read) confirms it: `AppDomain-fr.emse.canari` holds 16 files, all under `Documents/` (PASS for the app container), while `AppDomainGroup-group.fr.emse.canari` holds **35 files**, among them `mls.bin`, `push_secret.txt`, `push_context.json`, `display_names.json`, `conversation_nicknames.json`, avatars and `device_notices/`. Filed (entry deleted 2026-11-22, read) (the fix's reading) |
| e. The Rediffusion switch (#3896), the pre-live sheet | **PASS, with a defect** | Both phones: "Rediffusion" with its hint, ON by default (the Mi's checkbox `checked=true`, the iPhone's switch value `1`). **The label is near-black (`rgb(5, 5, 5)`) and the hint grey on the dark camera sheet, where every other text is white: barely readable on both phones** (fixed in `1.7.2`: `Toggle` `tone="on-media"`) |
| e. Switched off ON AIR, then ended (Mi 9T broadcasting) | **PASS** | "Désactiver la rediffusion" on air, the confirm "Désactiver la rediffusion ? Ce qui a été gardé est supprimé et plus rien ne sera conservé. C'est irréversible." with "Garder la rediffusion" / "Désactiver et supprimer"; the button then gone, the live going on. Server: `switch off asked by <alpha>`, `switched OFF by its organiser (on air, replay post not published)`, `trimmed 10 segment(s) behind the window (0..9)`, `the switched-off replay's trim is done (10 segment(s) deleted)`, then one segment per arrival. The end screen: "Vous avez terminé le live. Rien n'en est gardé."; `ended by its broadcaster, duration=96s segments=48 ... replay=none`, the next sweep `deleted=1 ... replays=0` |
| e. Left ON, ended (iPhone 12 broadcasting) | **PASS** | A 51 s live; the end confirm names the 3-day replay, the end screen "Sa rediffusion sera visible 3 jours." with "Désactiver la rediffusion". Server: `replay=kept`, then once the Mi's seat left `[LIVE_REPLAY] ... published as post ..., 48s, expires 2026-11-23T11:11:10Z`. On the Mi, the CanaReels viewer opened on it first: "Rediffusion · encore 2 j", `gamma`, the live's title |
| e. The viewer is told nothing | **PASS, both phones** | The iPhone watching the Mi's live: no element of the accessibility tree mentions "rediffusion", no switch but the sound and chat ones; at the end "Le live est terminé" / "Retour au fil". The Mi watching the iPhone's live: `[data-live-viewer]` holds no "rediffusion" text and no checkbox, playing, then ended the same way |
| e. Started with the switch OFF; off from the end screen after publication | **NOT TAKEN** | Rows 1 and 3 of the entry were not run in this sitting |
| f. A web image dropped from another site (#3897), desktop Chrome | **PASS** | On W2, a rig Chrome profile driven over CDP: the chrome-devtools MCP's browser holds no dev session, and signing it in would have put a password in a tool argument. A trusted `Input.dispatchDragEvent` (enter, over, drop) carrying `text/uri-list`, `text/html` and `text/plain` of an image on a Wikimedia host onto the conversation composer: the toast "Ce site ne laisse pas d'autres sites lire son image. Enregistrez l'image, puis joignez le fichier.", no request in the page's network log, no warning or error (one `debug` line: `[COMPOSER] drop carried 1 web image address(es) outside connect-src (upload.wikimedia.org) - refused before any request`), nothing inserted. A first try on a tab still holding the bundle from before the deploy showed the old behaviour (a fetch the CSP refused, a `[COMPOSER]` WARN and two CSP errors); after a reload, the result above |
| g. MiConnect LOCAL sign-in on dev, Mi 9T | **PASS** | Signed out through the header handler, then `login.mjs --android` (the "Connexion externe (service-account)" flow): identifier and password stages, session written 0.8 s after the submit, the feed, no PIN asked (the hardware key opened the data) |
| g. MiConnect LOCAL sign-in on dev, iPhone 12 | **PASS** | A store build offers no reachable sign-out, so the app was uninstalled and reinstalled from TestFlight (`gamma`'s iPhone is now a new device). "External login (service account)", the system consent "Canari Wants to Use ... to Sign In", the identifier and password stages answered in the sheet by WDA, then the app's PIN gate and the feed |

**Defects filed:** the iOS App Group root refuses the backup flag (P2, `1.7.2`, fixed by the App Group store: its reading (entry deleted 2026-11-22, read), the Rediffusion switch's label unreadable on the live sheet (P2, fixed in `1.7.2`).

**Seen on the way:** W2's local state was sealed under an older key (`local_state_sealed_under_old_pin`, "Vos messages enregistrés ici sont verrouillés par votre ancien PIN") once its vault copy was dropped for row c': the seat had kept working only through that copy. Its origin was wiped and `beta` re-enrolled on W2 as a new device, as the 2026-11-16 seats were. Not a defect of `1.7.2`; a rig seat's history.

**Not seen, to say plainly:** the key-loss restart on either phone, the composer gap on the iPhone, the Rediffusion rows started OFF and switched off after publication.

**Dev data written** (all in the harness's `WRITTEN-IDS.txt`): `delta`'s birthday row (deleted); two lives (`alpha` from the Mi, kept nothing; `gamma` from the iPhone, a replay that expires by itself on 2026-11-23); the Mi signed out and in as `alpha`; W2 re-enrolled as a new device of `beta`; the iPhone reinstalled and `gamma` enrolled as a new device; one wrong PIN on W2 and one on the iPhone.

**Left as found:** the Mi 9T on `1.7.2-alpha.1` as `alpha` (camera and microphone granted for the live), the iPhone 12 on `1.7.2-alpha.1` as `gamma` (its app now in English, the phone's language), W2 unlocked with "Rester connecté" on.

## The audio/video drift fix (1.7.1), read on 2026-11-20

The confirmation owed by the owner's decision 17 ([decisions](decisions/owner-decisions-of-2026-11-20.md)), run by the lead alone: a live in a dark room from the Mi 9T on dev, its replay watched in a desktop browser, once with the fix and once as a control without it. **PASS.** At 12.4 fps the replay's slope of picture-against-sound offset is **+0.21 ms/s** with the fix, against **-38.6 ms/s** for the control without it (the offset moving by about 2.3 s a minute). The stream-level method is the one of S12 and S13 ([S13](#the-readings-of-2026-11-20-s13-171-alpha5-replays-sound-under-15-fps-messages-and-the-iphone)); this reading adds the control. Nothing in the backlog was owed to it any more: decision 44 of 2026-11-19 is carried out.

## The readings of 2026-11-20, S18 (`1.7.2-alpha.3`): notice previews, launcher shortcuts, the capture line, live screens and the backup domains

The Mi 9T by sideload (versionCode `100700203`) and the iPhone 12 from TestFlight (`CFBundleVersion` `100700203`). Sitting S17 (on `1.7.2-alpha.2`) left no section of its own: its findings are the ten entries that name it (`git grep "sitting S17" docs/wiki/backlog.d`).

| Row | Verdict | What was read |
| --- | --- | --- |
| #3907 typed previews in Android notifications, Mi 9T | **PASS** | "📷 Photo", "🌀 GIF", "🎥 Vidéo", "📎 Fichier : rapport.pdf", "🎵 Fichier audio" and, with a caption, "📷 Photo : legende test"; the chat list "📷 Photo"; the web list "🎤 Message vocal" (entry deleted 2026-11-22, read) |
| #3907 killed-app banners, iPhone 12 | **PASS (three kinds)** | "Photo", "Photo: caption" and "Audio file". GIF, video and file **NOT TAKEN** |
| #3908 launcher shortcuts carry pictures, Mi 9T | **PASS** | `bitmapPath` set on the published shortcuts. The share sheet's row **NOT TAKEN**, read later, see [the readings of 2026-11-23, `1.8.0-alpha.3`](#the-readings-of-2026-11-23-180-alpha3-the-form-booking-and-event-pushes-the-restore-on-the-upload-key-the-share-logos) |
| #3910 one capture line per voice note, Mi 9T | **PASS** | `capture: echo=true noise=true agc=true rate=48000Hz ch=1 mime=audio/mp4 bps=128000`, once per note ([entry](frontend/sounds.md#a-voice-note-is-a-recording-not-a-call-owner-2026-11-20)) |
| #3905 a second live after an ended live, phones | **PASS** | A fresh pre-live sheet opens (entry) |
| #3904 a personal live card by tab | **PASS (personal)** | Under "Pour toi" and "Campus", not under "Organisations". An association's live **NOT TAKEN** (entry deleted 2026-11-22, read) |
| #3902 a comment on an unpublished post | **PASS (server)** | `409 COMMENT_POST_NOT_PUBLISHED`; the card's UI **NOT TAKEN** |
| #3906 the PIN states | **NOT TAKEN** | Cannot be induced on the bench (every row since read or closed on a test, [the readings of 2026-11-23](#the-readings-of-2026-11-23-180-alpha2-the-resume-with-salons-the-share-shortcuts-the-keyboard-on-a-photo-dm-the-inactive-iphone)) |
| iOS `backup2`, iPhone 12 | **PASS (two domains)** | `AppDomain-fr.emse.canari` and `AppDomainGroup-group.fr.emse.canari` hold 0 files (35 on `1.7.2-alpha.1`). The extensions' domains were not examined (entry deleted 2026-11-22, read) |
| A killed-app push decrypts, iPhone 12 | **PASS** | |
| The Rediffusion label, Mi 9T | **PASS** | Readable on the dark sheet (entry) |
| A fresh MiConnect sign-in | **NOT TAKEN** | |

## The readings of 2026-11-20, S19 (`1.7.2-alpha.4`): the last sitting before the stable

`1.7.2-alpha.4` differs from `alpha.3` by the libxml2 CVE-2026-86144 image fix (#3915) and version numbers. **PASS, all rows:** the dev web loads, its console holding only the known Cloudflare CSP inline-script error ([entry](backlog.d/p3-dev-logs-a-csp-inline-script-error-on-every-page-load.md)); the Mi 9T (`100700204`) sends and receives in the foreground and receives a killed-app push; the iPhone 12 (`100700204`) the same; the Mi's photo push reads "📷 Photo".

## The production reading of 2026-11-20, the `1.7.2` stable deploy

`/api/version` answers `1.7.2`. The release run (the stable on the commit of `1.7.2-alpha.4`) is green: Google Play, the App Store, the deploy and "Did it reach production".

## The iPhone readings of 2026-11-21, `1.7.3-alpha.3`: the invite link fragment and a banner reply

Dev served `1.7.3-alpha.3` (`/api/version` build `dev.0d2bc4b`). The iPhone 12 (iOS 27.0.1) went from `1.7.3 (100700301)` to `(100700303)` through TestFlight (the list offered `...302` first; `...303` appeared about 4 minutes after the release's iOS job ended). Signed in as `gamma`; the peer was web seat W1 (`alpha`) driven by the rig's `send.mjs`. The Mi 9T and the web rows were read by another agent.

| Row | Verdict | What was read |
| --- | --- | --- |
| #3926 invite link carries the name in its fragment: link made on the phone | **PASS** | Group settings, `Generate link`: the field read `https://dev.canari-emse.fr/g/join/<token>#name=<name>` |
| #3926 in-chat card | **PASS** | Pasted and sent: the card names the group. A forged `#name=Forged+Fragment+Name` makes the card read the forged name (fragment wins); the same token without fragment names the real group (legacy branch) |
| #3926 join page in the app | **PASS** | Tapping the forged card opened `/g/join/<token>` showing "Forged Fragment Name" |
| #3926 link opened on a second phone / sign-in survival / old links "a group" / `[LEGACY]` line | **OWED** | One bench phone; the app claims only production hosts; sign-in survival is the web rig's; the ring was not flushed; old-link rendering waits for the server-side part |
| #3927 iOS side of the quick reply | **PASS (partial)** | Banner reply taken with the app suspended: `[QuickReply] the native side says a reply waits: 1 native reply(ies) taken`, sent once, delivered; the banner left the list; no loss WARN. The acknowledgement boolean's own line and a reply over the app in front were not read |
| Push with the app suspended / killed | **PASS** | Banner text readable in both; `[NSE_OUTCOME] decrypted` for the suspended ones |
| First launch after an update (App Group move) | **OWED** | The previous build already held `store/`; needs a pre-store install |
| Share extension | **OWED** | The system sheet lists Canari and conversation shortcuts; a WDA tap on a cell closed the sheet with no extension screen and nothing sent. No verdict |
| `6/6` launch line on `alpha.3` | **OWED** | The Rust log had rotated when polled |

**Rig notes.** A banner is gone in about 5 s: wake, hold and tap inside ONE process (the harness send takes 5 s itself, so send first and reach Notification Center after). In the expanded reply field the Send button MOVES when the text wraps: read its rect after typing. `pymobiledevice3 apps pull` needs `MSYS_NO_PATHCONV=1` under Git Bash. **Dev data written:** one group invite token for the group `S4ADDRzhx7`, link and text messages from `gamma` and from W1, one banner reply (all in `WRITTEN-IDS.txt`). The other agent's group `R173B sealed` in `alpha`'s list is not a defect.

## The production reading of 2026-11-22, the `1.7.2` stable, 26 hours on

No phone and no write. Production's `1.7.2` containers (all recreated 2026-11-20 22:18Z, none since), read-only Postgres sessions on the application database and on the identity provider's (`default_transaction_read_only=on`, verified `on` first), counts and `GROUP BY` only. No id, no name, no message.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| `[PUSH_BLIND]` by platform (entry deleted 2026-11-22, read) | **`PASS`, zero lines** | None in chat-delivery from the window's opening (2026-11-21 04:00Z) to its last line (2026-11-22 00:01Z), none in chat-gateway, core-service or social-service; 3140 push lines carried in the window. So no iOS `missing=seed refused=none`, no Android `held=true`. The `[GRAINE_MIRROR]` once-and-never half still has no instrument on a store build |
| The daily `[PUSH_COVERAGE]` line (entry deleted 2026-11-22, read) | **`FAIL`: not 0, and worse on `1.7.2`** | 2026-11-21 22:18Z: 250 native devices ran, 43 without a registration; `android build=1.7.2 without=18/29 last: unstated=18`, `ios build=1.7.2 without=25/26 last: unstated=25`; no `1.7.0` or `1.7.1` WARN. By stated outcome every `1.7.0`/`1.7.1` device holds its row; of the `1.7.2` ones 19 Android and 26 iOS hold none, against 11 and 1. About 80 % against about 0 % before: a candidate regression of `1.7.2` (the build carrying #3891), to be filed as a P1 with this tally |
| Migration 176, the aftermath (held, now deleted; [reels](services/reels.md#migration-176-the-videos-already-posted-became-reels-read-in-production-2026-11-22)) | **`PASS`** | 47 converted rows, 0 due, earliest expiry 2027-10-05, no `[REEL_GC]` deletion, `Reel backfill: 62 live reel blob(s), 0 refused, 0 not reached`. The first boot's own line went with its container; the `1.7.2` boot's covers every live reel |
| The MiConnect terms stage, the production read (deleted; [authentik](infrastructure/authentik.md#the-terms-of-use-are-a-stage-of-the-authorization-flow-2026-10-16)) | **`PASS`** | All eight providers on `miconnect-authorization`; 83 accounts carry `cgu_version` `2026-11-20`, so real people saw the page and accepted it; no `policy_exception` from a consent policy (two from `miconnect-password-superuser`, another flow) |
| Replay bytes, the first week ([entry](backlog.d/live-replays-kept-three-days-as-canareels.md)) | **`PARTIAL`** | One replay, 0.37 h; `live_segments` 666 files 411 MiB (about 1.1 GB per hour of live, inside the forecast), disk 39 % used. The week ends 2026-11-26 |
| The Sky handoff boot line ([entry](backlog.d/p3-the-sky-handoff-access-boot-read-times-out.md)) | **`PARTIAL`, one clean boot of two** | The `1.7.2` boot read `migallery`, `le-cercle` and `sky` at LOG within 3 s, no timeout |

## The web and rig readings of 2026-11-22 (`1.7.3-alpha.5`, dev): the live studio, the Rediffusion switch, the live card, the salon notice, the PIN gate offline

Web seats W3 (owner), W7 (peer) and W8 (third account), `--fake-media` on W3, dev `1.7.3-alpha.5`.

| Reading | Verdict | Evidence |
| --- | --- | --- |
| A salon invitation's notice carries ids | **PASS** | An admin invited a fourth account into a community from the member panel; the third account, set to English while the admin read French, drew "... added ... to the group" live, centred, with live names, and again after a reload; the admin drew the French sentence; no unread mark on the community or the salon; no raw `{"newUsers"` text |
| Rediffusion row 1, switch OFF at the start | **PASS** | The end screen reads "Rien n'en est gardé", the server logs `replay none` at the start and no `[LIVE_REPLAY] ... published`, the feed gains no replay |
| Rediffusion row 3, switched off from the end screen | **PASS** | A 7 min 38 s live published its replay (`published as post`, the feed card "Rediffusion", "encore 2 j"); "Désactiver la rediffusion" asks a confirm, then the end screen reads "Rien n'en est gardé" and the button is gone; a refreshed feed holds no card; the next sweep logged `[LIVE_GC] ... deleted=233 failed=0 remaining=0` |
| Web live studio, console half | **PASS** | With the ended screen mounted, "Publier" then "En direct" logged `[POSTS] going live while a live screen is open: that screen stays, no second one`, no `[LIVE-BROADCAST] screen for` line in 30 s, the overlay kept on "Live terminé"; after "Fermer" a fresh "En direct" read `limits`, `standing` and `rules` and enabled Start |
| Live card, an association live under every tab | **PASS** | A peer saw the "En direct" card under "Organisations", "Pour toi" and "Campus" |
| Live card, covers without a 429 | **half read** | Dev holds 17 replays, not about 30: a cold reload of "Campus" made 34 poster requests, all 200, no 429, no `Live poster` WARN. The 30-replay population is still owed |
| PIN gate, link cut after the keypad is drawn (DevTools offline) | **PASS** | "Déverrouiller" answered "Serveur injoignable : votre PIN n'a pas pu être vérifié. Réessayez." in 1.1 s; back online the same PIN unlocked in 1 s |
| PIN gate, the sign-in page's "Se connecter avec un mot de passe" | **PASS** | Seen on the sign-in page of a seat that came back signed out |
| TAB-3b on W3 + W7 (not W1/W2) | **partial, not a verdict** | Three cold starts after a process kill: each outage message arrived exactly once, catch-up 64-70 s, queue-dominated. The fourth start came back SIGNED OUT (a login page, not the PIN gate), which stopped the runner before it recorded; the console was not scanned for `never read here`. The two seats hold few frames, which the entry already says cannot replace W1 and W2 |
| `video-switch` / `video-off-on` rows | **FAIL, variable** | Same build, same host, three runs: `video-switch` 27.7 then 16.2 fps, `video-off-on` 16.2 then 12.1 fps with freezes. A run at the commit of #2176 could not be taken (its page never answered `rig.setup` under today's Chrome 158), so regression versus Chrome shift is not separated |
| Lydia Responsable hand-over against homologation | **UNREAD** | `LYDIA_RESPONSABLE_HANDOVER_ENABLED` is `false` on main and on dev; the flip's pull request is not merged |

## The iPhone 12 readings of 2026-11-22 (`1.7.3-alpha.5`): the backup domains, the banners, the reactions, the replay bar, the outage drill

TestFlight offered `1.7.3 (100700305)` about 3 h after the release run was green (the phone held `100700304`); "Update" in the TestFlight app installed it, read back with `pymobiledevice3 apps list`. `gamma` on dev, English UI; `delta` on the harness seat W5 was the sender (W2 and W3/W7/W8 were in use by the other sittings). Driven over WDA (`tools/ios-device`); the Rust log read with a `house_arrest` poll at 50 ms (`apps pull` takes 4 s per call and the log plugin rotates the launch line away first). Evidence is outside the repository.

| Row | Verdict | What was read |
| --- | --- | --- |
| (a) the launch line, the iOS backup pass | **PASS** | Three cold launches: `[BACKUP_EXCLUSION] 6/6 directories excluded from backups, flag read back: Library/Application Support, Library/WebKit, Library/Preferences, Library/Cookies, Library/HTTPStorages, AppGroup(group.fr.emse.canari)/store`, no line at ERROR. The extension's own line, in `syslog live`: `[CanariNSE] [BACKUP_EXCLUSION] AppGroup(group.fr.emse.canari)/store opened, flag set; root: 0 moved, 0 absent, 0 came back from an older build, 0 refused, 0 unknown`. A full `backup2` (encryption off): `AppDomain-fr.emse.canari`, `AppDomainGroup-group.fr.emse.canari`, `AppDomainPlugin-fr.emse.canari.notifications` and `AppDomainPlugin-fr.emse.canari.share` hold directory rows only, 0 files (35 on `1.7.2-alpha.1`). The only canari-named file in the whole manifest is the bench driver's own `fr.emse.canari.wda.xctrunner` plist. A killed-app push decrypted (`[CanariNSE]` lines) and the share extension's path ran as before (Safari, Share, "Canari": card "Ready. Tap Canari's notification to choose the conversation.", the notice, and the "Send to..." picker). **Not read:** the downgrade path (step 5, optional) |
| (b) media-preview wording, iPhone half | **PASS** | App killed, `delta` sending: banners "GIF", "GIF: a5 gif", "Video: a5 vid", "File: msg4-doc.pdf" (no caption) and "Attachment: a5 file" (a file with a caption drops its name, by design); the conversation list row "File: msg4-doc.pdf" and "Photo"; a reply to a photo: the strip "Photo" and the stored quote "Photo" above the reply. English wording; French was read on the Mi |
| (b) a second reaction to one message | **PASS for one reactor; another seat NOT read** | `delta` reacted heart then laugh, the phone locked and the app killed: ONE Notification Center row, "reacted laugh to your message". Again thumbs-up then wow with the app killed and unlocked: ONE row, wow. No second reactor seat was free |
| (b) the share notice re-showing a banner | **REPRODUCED (not specific to the share notice)** | See the entry: any cold launch re-raises the banner of a message the extension already showed |
| (b) voice notes, the capture line | **READ, iPhone line** | `[VoiceRecorder] capture: echo=false noise=undefined agc=undefined rate=48000Hz ch=? device=builtin-or-other mime=audio/mp4 bps=192000` (also on `alpha.4`). WebKit does not report two of the three flags, so the line cannot show cause 1 on the iPhone |
| (c) a replay's bar, backward and quick drags | **FAIL (backward drag ignored)** | See [the entry](backlog.d/replay-seek-decoupled-from-loading.md) |
| (c) rotation, lightbox, reel pager, the landscape close circle | **UNREAD** | WDA answers "Unable To Rotate Device" and Control Center is not reachable over WDA: the orientation cannot be turned from the bench |
| (d) an institution post, change and save | **UNREAD** | `gamma` is a platform admin (pin items) and no other institution manager account is free of the Mi's session |
| (e) campus trends | **SKIPPED** | Before 2026-11-23 in Paris |
| (f) upload resume, the Wi-Fi cut mid-upload | **UNREAD** | No cut that lands inside the 15 s of a 47 MB upload; the file picker was not driven |
| (g) outage drill, salon texts out of order | **FAIL (reproduced)** | See [the entry](backlog.d/p3-salon-texts-held-by-a-502-are-posted-out-of-order.md) |

**Dev data written** (in the harness's `WRITTEN-IDS.txt`): texts, a GIF, a video, two PDFs and a photo from `delta` to `gamma`; four reactions of `delta` on one `gamma` message; `gamma`'s reply to the photo; eight texts `a5g T1..T8` in a community's `general`; dev's `social-service` stopped from 07:28:38 to 07:30:01 and started again (verified Up and healthy). A voice recording started twice by a stray tap was discarded by terminating the app, nothing sent.

## The web and production readings of 2026-11-22 (1.8.0-alpha.1)

Taken on `1.8.0-alpha.1` (dev, web seats) and read-only on production (`1.7.3`, up since the afternoon), under the readings rule of the same day. Dev data written is in the harness's `WRITTEN-IDS.txt`.

| Reading | Verdict | Evidence |
| --- | --- | --- |
| A device with no push token row, the daily `[PUSH_COVERAGE]` after the `1.7.3` server deploy | **PASS** | 17:00Z line: 192 installed-app devices ran in 24 h, 0 without a registration, 0 given no token by their OS, 0 registered but refused by the OS; 18 members reachable only through a mobile browser, information only. The `web-` ids that made the earlier tally were the cause, and the predicate now asks about native ids. |
| Push delivery records (migration 054) on production | **PASS** | `push_delivery_daily`: `message` 380 accepted, `social` 34, `ring` 2, `ring_end` 4, `welcome_request` 5. The `[PUSH_RECORD]` lines of the same container sum to exactly 380 and 34. `last_sent` is stamped on 149 of 363 token rows and `last_fetched` on 42; no `[PUSH_RECORD]` WARN. The dev half (a shut bench phone) is replaced by this production evidence. |
| `[PUSH_BLIND]` by platform, `1.7.3` window | **PASS, zero lines** | None in chat-delivery, chat-gateway, core-service or social-service. The once-and-never `[GRAINE_MIRROR]` fold line is closed: the fold was retired by the `1.7.0` floor and the old copy is deleted unread. |
| Old WebView update screen, rows 1 and 7 | **PASS** | Web seat, user-agent override, an observer recording the screen before the app mounted: `Chrome/67 ... wv` drew it ("Version detectee : 67") and the app removed it on mount, logging `[webview-guard] ... screen removed`; `Chrome/120 ... wv`, a desktop agent and `Chrome/67` without `wv` drew nothing. |
| Text and image blocks, web half | **PASS** | See the entry: public page, answer, manager's list, export, reorder and delete. |
| A respondent sees their own answer | **PASS** | A named form with the edit switch off: the answer shows read-only (disabled field, "Sent"). A form taking several answers: two answers listed, each opens read-only ("Your answer of ..., read-only") with "Close". An anonymous form already answered: "You have already answered" and no empty question. |
| An anonymous form joins the cursus, editor row | **PASS** | Ticking "Promo et formation lues sur le compte" ticks "Promo et formation"; unticking the chip unticks both; the saved draft holds `anonymous: true`, `guestFields: [cursus]`, `respondentFields: [cursus]`. |
| The live card, covers on a feed of about thirty replays | **CLOSED by test** | `livePosterView.test.ts` ("never has more than LIVE_POSTER_MAX_CONCURRENT fetches out, and drains all of them"); dev holds 17 replays and the earlier web reading was clean. |
| The outbox nudge leaves with the delivered reply (Mi 9T) | **PASS** | Read 2026-11-21 on `1.7.3-alpha.2`; `1.7.3` shipped. |
| The PIN gate, row 3 on the web | **NOT READABLE** | A seat that keeps its device key never shows the gate, even after the browser is closed and restarted; the reading moves to a phone. |


## The readings of 2026-11-23 (`1.8.0-alpha.2`): the resume with salons, the share shortcuts, the keyboard on a photo DM, the inactive iPhone

Read on dev, on the Mi 9T (installed over the previous build, data kept) and the iPhone 12 (TestFlight, Settings read `1.8.0-alpha.2` first), with web seats as the peers. Evidence stays outside the repository. **The rule applied (owner, 2026-11-23): a reading the bench cannot take is CLOSED with its reason and the test that covers it, never queued for the owner.**

| Reading | Verdict | Evidence or reason |
| --- | --- | --- |
| A resume reads the key group only of a changed community, salons included (#3983, Mi 9T, 27 communities and 3 private salons) | **PASS** | Ten resumes: one `key-group-versions` request each, zero `distribution-group`, zero `members`, every community and every salon `roster pass skipped (no read owed)`: about 10 requests per resume against 38.5 on `1.7.1` and 14 on `alpha.1`. A salon granted to the account while the phone sat in the background: the next resume ran THAT salon alone and the other 29 skipped. Cold starts 2.4 to 6.7 s, within the usual band but for one 6.7 s outlier that the next two starts did not reproduce. Entry deleted |
| Share shortcuts carry the picture (#3982, Mi 9T) | **PARTIAL** | Launcher long-press and the share sheet's direct row show the peers' real photos, whole faces, round, with the Canari badge. Group and community logos UNREAD: dev has none set. Entry kept, triaged |
| A DM ending in photos keeps its end when the keyboard opens (#3984, iPhone 12) | **PASS, 3 of 3** | Keyboard up: the last photo sits 31 pt above the composer, the arrow never shows, and after the keyboard fell the thread is at its end again. The Pixel 6a is the owner's personal phone and never a test device, so the original report's phone is closed on these two readings, and the variant opened before the last photo leaves its placeholder (unread) on the pane's own tests. Each opening logs exactly one `left the bottom with no finger on the pane ... put back at the end` INFO line (put-back 1, 2, 3 of the pane, keyboard transitions 1, 3, 5) and no DEBUG `the flag falls` line: the registration order holds. Entry deleted |
| The same DM on Android (regression watch, Mi 9T) | **PASS** | Three keyboard raises: `fromBottom` 1 then 0, no arrow, no put-back line |
| The same DM under VoiceOver | **CLOSED, not takeable** | WebDriverAgent's three-finger swipe is ignored by VoiceOver (thread unchanged, no log line), so a scroll by VoiceOver cannot be made from the bench. Covered by the assistive case of `ChatArea.scrollAnchor.svelte.test.ts` and the assistive case of `threadGrowthObserver.test.ts` |
| An inactive iPhone announces what it ACKs (#3985): home gesture then two messages; Notification Center over an open conversation; the camera permission alert | **PASS** | Two banners each time, never zero or four. Over an open conversation (a partial pull held, no foreground edge) the page logged `while the app is no longer active ... asking` then `Raised`, and marked the message read only when the app became active again. With the permission alert up: the same, read the moment it was answered. With the three rows closed below, every row of the entry is read or closed: deleted |
| A reaction against a message in the same place | **PASS in three places** | Conversation open: neither raises. Conversation left with Back: neither raises. A salon left with Back to the community list: both raise, both in Notification Center |
| The app switcher held | **CLOSED, not takeable** | WDA cannot open the app switcher. The inactive-but-front state it stands for is the partial-pull row above; the page's reading of it is `useNotifications.iosAnnounced.svelte.test.ts` and `appForeground.test.ts` |
| Face ID at launch | **CLOSED, not takeable** | No Face ID unlock on the bench. The decision does not depend on how the app is unlocked: the active pair is the shell's own fact, pinned by `appForeground.contract.test.ts` |
| The late post (the reader comes back before the banner is posted) | **CLOSED, not takeable** | The window between the decision and the post is 8 to 17 ms; seven timed attempts landed the return from 51 ms before the decision to 2 s after it. Covered by `useMessaging.latePost.svelte.test.ts` (back in front before the post, the lost post, the stale banner, a reaction, both directions) |
| A salon reaction whose target is unreadable until its seed arrives (Mi 9T) | **PASS on the outcome; the parked line never appeared, CLOSED on the test** | After two epoch moves, a reaction to a line the Mi wrote raised ONE `canari_reactions_v2` notification and none with the salon open. The reaction was raised from its frame at once: the seed arrived 130 ms later, so no row was parked. The park-then-raise path is `useConversations.owedLiveReaction.svelte.test.ts` (the parked row is handed its reaction once, with what applying it changed; a replay changes nothing; a search that opens the row first owes it; another salon owes nothing) with `channelEventHandler.reaction.test.ts` for the parking |
| The PIN gate for a removed device (Mi 9T) | **CLOSED, not takeable** | The Mi unlocks on its hardware-held key, so it never sits at the gate, and no second session of the bench account could remove it. Covered by `PinModal.confirm.svelte.test.ts` (a removed device sees the notice and none of the PIN exits), `pinSessionRefusal.test.ts` (a 401 from the salt or the check becomes the removed state, any other dead session signs out, a transport failure stays unreachable) and `pinThrottle.test.ts` (the 429 wording). With the web readings of 2026-11-22 for the offline and sign-in rows, every row of the entry is read or closed: deleted |
| iOS banners, row 4 (a call ring alert still goes when the app is brought up) | **CLOSED, not takeable** | An incoming call rings through CallKit and leaves no user notification carrying a call id to retire. Pinned from source by `iosBannersGoWithTheirConversation.test.ts` (activation removes only a call ring alert) |
| iOS banners, row 5 (the pending-sync notice goes on activation) | **CLOSED, not takeable** | The bench cannot produce a pending-sync notice. Same test: the activation retires it |
| Voice, row 7, a release that sends (iPhone 12) | **CLOSED, not takeable** | WDA cannot make a hold-and-release that sends: a 4 s hold ends as `pointer capture lost: discarded`. The send on release is `VoiceRecorder.gesture.svelte.test.ts` (sends on a plain release once the hold is long enough; a press too short, a bin, a pointer cancel and a focus lost while holding send nothing) |
| A text block in a form, in the app (iPhone 12) | **PASS** | The heading, the bold word and the two-item list drawn in place from the chat link card, the block carrying no number, the counter reading 0 of 1 |
| A form opening, the server half and the Android push | **server PASS, Android push FAIL, fixed by #3989** | The publish was refused with the asker count until confirmed, then published; the bell row carried the association's name and logo. The Android push said only "Formulaire ouvert !" with no association, logo or form title. Re-read on the next alpha |

**Noise found on the way.** Every cold start of a build installed over adb logs a warning that the estate refused this build for the restore registration. Fixed by #3990; the phone check is the entry `p2-restore-signing-origin-read-on-a-phone`.
**Seen once and not chased:** the iPhone, resumed from iOS Settings with a DM open, showed the thread above its end (a [new entry](frontend/modules/chat.md#the-keyboard-comes-back-with-the-app-2026-11-23)).

## The readings of 2026-11-23 (`1.8.0-alpha.3`): the form, booking and event pushes, the restore on the upload key, the share logos

Read on dev (`1.8.0-alpha.3`, build `dev.1ab8411`) on the Mi 9T, with the release APK installed over the previous build with `adb` (no store, upload-key signed) and web seats as the organiser. Evidence stays outside the repository; dev data written is in the harness's `WRITTEN-IDS.txt`.

| Reading | Verdict | Evidence or reason |
| --- | --- | --- |
| A form opening's push names the association, shows its logo and quotes the form (#3989, Mi 9T) | **PASS** | A public form of the association "Club photo" opening in 9 minutes, its bell pressed on the Mi, the app in the background. The heads-up arrived at the five-minute mark titled "Club photo : formulaire bientôt ouvert", body "« ... » ouvre dans 5 minutes !", and the opening at the hour titled "Club photo : formulaire ouvert !", body "« ... » est disponible - dépêchez-vous, les places sont limitées !", both on `canari_forms` with a large icon, which in the shade is the association's logo (not the app bird, not initials). Entry deleted |
| A booking space's opening push (Mi 9T, a follower) | **PASS** | A space of the same association opening in 3 minutes: "Club photo ouvre les réservations", body the space's name, `canari_social`, `fetchPublicMediaIcon` for the association's logo, the logo drawn in the shade |
| An event's opening push (Mi 9T, a follower) | **PASS** | An agenda event validated from the Mi (a validator of the space): "Club photo publie un événement", body the event's title, the association's logo, `largeIcon=true` |
| The restore registers on dev with the Android upload key (#3999, Mi 9T) | **PASS** | See the [entry](backlog.d/p2-restore-signing-origin-read-on-a-phone.md): `register OK (cloudBackup=true)` after a 200 on `/api/auth/restore/registration`, no `register skipped`; the production half stays |
| Share shortcuts carry the group image and the community logo (#3982, Mi 9T) | **PASS** | A dev group and a dev community given a public image (a blue disc, a red disc): the launcher long-press and the share sheet's direct row draw the group's image and the launcher the community's logo, round, whole, never the initials; the conversation list tile of the group follows. The cached-later upgrade ran live (`publish: 1 picture(s) to fetch after the publish`, then `upgradeIcons: 1 of 1 picture(s) set`). The community logo was read in the launcher menu, not in the share sheet's three-slot direct row. Entry deleted |
| Text and image blocks in a form, in the app (Mi 9T) | **PASS** | The editor's arrows in a browser read on dev 2026-11-30 (1.8.4-alpha.6): the block moves one row down, the published form follows; the reading is closed |
| A reaction notifies while the app is open and goes with its conversation (Mi 9T, row 1) | **PASS** | Row 4 on the iPhone read in [the iPhone sitting](#the-readings-of-2026-11-23-180-alpha3-iphone-12-the-resume-from-settings-the-pushes-name-and-logo-the-banners-the-share-logos-the-ios-27-launch); every row read or closed, entry deleted |
| `logWebViewVersion` once per start, no update screen (Mi 9T, row 2) | **PASS** | See the [entry](backlog.d/reading-owed-old-webview-update-screen.md) |
| Voice notes are recorded, not called (Mi 9T, rows 1 and 2) | **PASS** | See the [entry](backlog.d/reading-owed-voice-notes-are-recorded-not-called.md) |
| A phone with notifications switched off states it (Mi 9T) | **PARTIAL** | The client reads "off"; the server row is not readable from the bench. See the [entry](backlog.d/reading-owed-a-phone-with-notifications-off-says-so-to-the-server.md) |
| The three Lydia notices (cashier added, payments active and paused, payment over capacity) | **NOT TAKEN** | Each needs a dev association whose Lydia sandbox Business is linked, a platform admin's validation or refusal, and for the last a payment confirmed by Lydia; the Mi 9T and the web rig alone cannot cause the transition. Entries unchanged |
| The broadcaster's control column: a long title, the keyboard up, the studio on a short screen (Mi 9T) | **NOT TAKEN** | Needs a live started from the Mi with the studio on; not reached in this sitting. Entry unchanged |

**Seen on the way, not chased:** the "Événement à valider" notice names a member and draws no picture in the shade (an empty avatar slot), where every association-actor notice draws the logo; that is the documented split ([engagement](engagement.md), L30: the agenda's `event_*` notices name a member), noted only because the blank slot is visible.

## The readings of 2026-11-23 (`1.8.0-alpha.3`, iPhone 12): the resume from Settings, the pushes' name and logo, the banners, the share logos, the iOS 27 launch

Read on dev (`1.8.0-alpha.3`, build `dev.1ab8411`) on the bench iPhone 12 (iOS 27.0.1, build 24A446), the TestFlight build `1.8.0 (100800003)` taken from the TestFlight app, account `gamma`; the peers were web seats (`beta` organiser of the association "Club photo", `delta` for the chats), and the Mi 9T session ran in parallel against the same association (its own pushes reached the iPhone too). Evidence stays outside the repository; dev data written is in the harness's `WRITTEN-IDS.txt`.

| Reading | Verdict | Evidence or reason |
| --- | --- | --- |
| The alpha.3 build launches and runs normally on iOS 27 (built with the iOS 27 SDK since `1.7.1`) | **PASS** | `pymobiledevice3 apps query` read `1.8.0 (100800003)` after the TestFlight update; the app launched signed in, drew the feed, the community list, the chat list and a DM, resumed from Settings and the home screen thirteen times, ran forms, pushes and the share sheet. No crash and no return to the login page in about two hours of use |
| A DM thread keeps its end after a resume from iOS Settings (the DM ends in three photos) | **FAIL, once in 13 resumes** | Five resumes from Settings (three with no keyboard, two with the keyboard up) and a 25 s stay: the thread sat at its end each time, the arrow never showed, and the two keyboard resumes logged the pane's put-back line. Then a **home-button leave with the keyboard up and a return a few seconds later left the thread above its end with the "Scroll to bottom" arrow showing, and no `left the bottom with no finger on the pane` line at that resume** (the lifecycle lines were there, the pane's put-back was not); the state persisted across a relaunch until a tap. Six more keyboard-up home-button cycles (2 to 12 s away) did not reproduce it. Entry kept with the evidence: [the entry](frontend/modules/chat.md#the-keyboard-comes-back-with-the-app-2026-11-23) |
| A form opening's push names the association, shows its logo and quotes the form (#3989) | **PASS** | A public form of the association "Club photo" opening in 7 minutes, its reminder asked from the iPhone (the form opened from a chat link card, "Remind me" turned to "Reminder set"), the app in the background: at the hour a banner "Club photo: form now open!" with the body `"..." is available - hurry, spots are limited!` (the form's title quoted) and the association's logo (the purple camera disc) as the attachment on the right. The five-minute heads-up did not show in Notification Center: the ask was made two minutes before it would be due |
| A booking space's opening push (a follower, #3989) | **PASS** | A space of the same association opening in 2 minutes: "Club photo opened bookings", body the space's name, the logo as the right-hand attachment (the extension logged `type=social`, `outcome=server-content stage=attach`). The Mi session's earlier space and event, pushed about 20 minutes before, showed the name and NO logo: they were sent before the logo reached the pushes, so the first read after the fix is the one above |
| An event's opening push on the iPhone | **NOT TAKEN** | The event is announced when a validator validates it, and the validator is not told of its own validation: the iPhone account validated the event and got nothing. The Mi 9T read it (same association, a follower) in [the entry above](#the-readings-of-2026-11-23-180-alpha3-the-form-booking-and-event-pushes-the-restore-on-the-upload-key-the-share-logos); the iOS composer is the one that drew the booking and the form |
| iOS banners, row 1: a message banner delivered in the background STAYS when the app is brought up on another screen | **PASS** | Two messages from `delta` while the app was backgrounded: the stack of two banners sat in Notification Center after the app was brought up on the chat list four minutes later, with the other conversation's banner and the form banner beside it. The home-screen icon badge was not read (the driver cannot reach that page reliably); the page's own unread count fell from 97 to 95 on the next row |
| iOS banners, row 2: opening THAT conversation from inside the app removes its banner, another's stays | **PASS** | The DM opened from the chat list: both its banners left Notification Center, the group's banner and the form banner stayed |
| iOS banners, row 3: a conversation deleted by its peer takes its banner with it | **PASS** | A throwaway group created by `delta` with the iPhone account in it, a message sent while the app was away (a banner), the app brought up (the banner stayed), the group deleted by `delta`: the message banner left Notification Center, replaced by the deletion notice "deleted the conversation". With the two rows closed on [alpha.2](#the-readings-of-2026-11-23-180-alpha2-the-resume-with-salons-the-share-shortcuts-the-keyboard-on-a-photo-dm-the-inactive-iphone) every row of the entry is read or closed: deleted |
| A reaction's notification raised while the app is open on the feed goes when its conversation is opened from inside the app (iPhone, row 4) | **PASS** | App on the feed, `delta` reacted to a message of the iPhone account in the DM: a "reacted ... to your message" row in Notification Center, logged `while the app is open on /posts showing the list - asking`. The DM opened from the chat list: the row left, logged `1 reaction notification(s) of ... taken down - its reader opened it`. A first try opened another conversation by a stale row position (the chat list had reordered under the tap) and read nothing. With the Mi 9T's rows every row of the entry is read or closed: deleted |
| The in-app log reports no false unclean end on the iPhone | **PASS** | The app sent to the background for 8 s, ended with `ios.mjs terminate`, relaunched, exported: no new `the previous session ended while on screen` line (the two in the log are of the `alpha.2` sitting's kills). Then ended while on screen: exactly ONE such line, its last written line 1.5 min earlier because the ring is written in batches and little was logged in between. The app switcher's swipe is not available to the driver, so a terminate stands for the kill. Entry deleted |
| The share sheet's suggestions carry a face or a logo (iOS, [the entry](backlog.d/p3-ios-share-suggestions-carry-no-photo.md)) | **MEASURED: no image at all** | Photos > Share on the iPhone: the suggestion row listed four Canari conversations (the DM, a group, a salon channel, a private community channel) as EMPTY grey circles with the Canari badge, the person who has a photo as the groups, no glyph either. `[ShareSuggestions] publish: 5 of 5 donated` at every launch. The sheet draws what the donation gives it and the donation gives no `INImage`: the build the entry describes is still to do |
| Communication banners (rows 3 and 4 of [the entry](backlog.d/ios-communication-notifications.md)) | **PASS in part** | A group banner drew the sender's photo on the left with the Canari badge, the sender as the title and the group's name as the subtitle, no second copy of the photo as an attachment; the extension logged `communication style applied isGroup=true`. Not read: a DM banner's face, the group @-mention (row 5), the Focus rows (1 and 2: Focus is set in another process the driver cannot reach), the sign-out rows (6 and 7: they sign the bench account out). **One fallback seen:** the FIRST message of a group created seconds before, arriving while the app was away, logged `outcome=fallback cause=group-absent;direct=mls-refused` (the banner was drawn from the server's content); the second message decrypted. Expected for a group the device has not been welcomed to yet, noted for its rate |
| A text and an image block in a form, in the app (iPhone) | **PASS** | The text block passed on `alpha.2`; here a form with an image block and two questions: the poster whole with its caption, the questions numbered 1 and 2 with no number on the block, the counter reading 0 of 2 |
| A phone with notifications switched off states it (iPhone, rows 2 and 5) | **NOT TAKEN** | The proof is the device's row on the dev database (`notificationState`), which the bench cannot read; the in-app log carries no line of it. Entry unchanged |
| The broadcaster's control column, the Lydia notices, the old-WebView screen, the voice notes | **NOT TAKEN** | Android or Lydia-sandbox readings, or a live studio not started in this sitting; entries unchanged |

**Dev data written** (all in `WRITTEN-IDS.txt`): a form, a booking space and an event of "Club photo" (the event validated from the iPhone), a throwaway group deleted by its creator twice over, the messages and reactions of `delta` in the DM with the iPhone account.

## The readings of 2026-11-23 (`1.8.0-alpha.4`, Mi 9T): the live sheet's camera sentence, the switch, the bell, the mute, the group-creation log

Release APK `1.8.0-alpha.4` over the alpha.3 install, dev serving the same version (`/api/version`). Harness seats: the Mi on the `alpha` account, the web seat `w2` as `beta`.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| #3998 live sheet with the camera permission DENIED: "Passer en direct" names the refusal and offers the settings | **PASS** | From the composer's "En direct" with the Android camera permission denied, the sheet states the permission refusal (not "another app uses the camera") and "Ouvrir les reglages" opens the system settings. The camera tab and the composer were read in the same state; the permission was restored afterwards |
| #3998 the Rediffusion switch on the dark pre-live sheet | **PASS** | OFF and ON are both distinguishable on the dark sheet |
| #3998 the bell after "Rien", "Ne plus suivre", "Suivre" | **PASS** | After the re-follow the bell reads "Publications et lives" at once, with no second tap |
| #4000 a muted account: poll options refused, comment heart disabled with the reason, un-like allowed | **PASS** | The mute was made from a report in Admin > Posts signales ("Muter l'auteur") on the `beta` account; the poll refused its vote, the heart was disabled with its reason, and an existing like could still be taken back. The account was unmuted afterwards |
| #4005 one log line at group creation | **PASS** | The in-app log exported from the phone (Settings > A propos > Enregistrer le journal) holds the creation line of the new group once |
| #4005 the salon "member added" notice | **NOT TAKEN** | The restricted salon was made, but the "Ajouter un utilisateur" field offered no result for the second account (the "Ajouter" button stayed disabled), so no member was added and no notice written. The invite path is covered by the server spec; the reading is closed as not readable from this seat |
| The Lydia notices (cashier added, payments active and paused), the organiser alert, the Responsable hand-over | **CLOSED, cannot be read** | Each needs a Lydia sandbox transition or real money; the owner's rule of 2026-11-23 closes a reading nobody can take. The entries are deleted; a defect in these paths comes back as a bug report |

**Dev data written** (all in `WRITTEN-IDS.txt`): a poll post with a comment and a follow and unfollow, a report with the mute and unmute of `beta`, a group made for the creation-log reading, and a private salon in the BancOuverture-1 community with no second member.

**Left open, not read in this sitting:** the broadcaster's control column (long title, keyboard up, studio on a short screen) and the form blocks; both stay in the plan.

## The readings of 2026-11-23 (`1.8.0-alpha.4`, iPhone 12): the bell after a re-follow, the DM thread, the communication banners, the Focus rows, the voice note, the composer

Read on dev (`1.8.0-alpha.4`, `/api/version` build `dev.81a3efa`) on the bench iPhone 12 (iOS 27.0.1), the TestFlight build `1.8.0 (100800004)` taken from the TestFlight app over `100800003`, account `gamma`; the peer was the web seat `delta` (slot W5, closed afterwards). The Mi 9T session ran in parallel and was not touched. The interface read in English. Evidence (screen shots, the in-app logs, the extension's syslog lines, the ten cycles, the fetched voice note) is outside the repository, in the harness's `r180a4-iphone`; dev data written is in `WRITTEN-IDS.txt`.

| Reading | Verdict | Evidence or reason |
| --- | --- | --- |
| #3998 the bell after "Rien", "Ne plus suivre", "Suivre" | **PASS** | On the association "Club d'Echecs Fictif": the bell set to Nothing, Unfollow, Follow; at the first tree read after the tap (under a second) the bell read "Notifications - Posts and lives", with no second tap. It had been "Notifications - Nothing" through the unfollowed state |
| #4000 a muted account: poll options refused, comment heart disabled, un-like allowed | **NOT TAKEN** | The Mi session muted and unmuted `beta` for its own half ([Mi readings](#the-readings-of-2026-11-23-180-alpha4-mi-9t-the-live-sheets-camera-sentence-the-switch-the-bell-the-mute-the-group-creation-log), PASS); `WRITTEN-IDS.txt` names no account left muted, so the iPhone half was skipped as instructed. The refusals are server-side (`assertNotMuted`), so the Android pass covers the routes; the iPhone half is only the heart's disabled look |
| A DM thread keeps its end after a home-button leave with the keyboard up | **FAIL, 4 of 10** | The exact gesture of the `alpha.3` failure, 3 to 10 s away, ten counted returns: failed at 4, 4, 10 and 3 s, passed at 4, 3, 5, 8, 5 and 7 s. Failing returns have the web view at 390 x 543 pt like the passing ones, the "Scroll to bottom" button at (330, 339) and the last photo 65 to 87 pt under the composer; the in-app log has no pane line and no `[CHAT_VIEW]` line at any of the ten returns. A plain keyboard rise ended above the end once. The entry is now a P2 defect: [the entry](frontend/modules/chat.md#the-keyboard-comes-back-with-the-app-2026-11-23) |
| Communication banners, row 3: a DM banner's face | **PASS** | A DM from `delta` with the app in the background: the sender's photo on the left with the Canari badge, the sender as the title, the text under it, no attachment copy of the photo; the stack counted 2. `communication style: donating isGroup=false source=avatar`, then `applied isGroup=false` |
| Communication banners, row 5: a group @-mention keeps the group's name | **PASS, one observation** | A message from `delta` mentioning `gamma` (the chip picked in the composer) in the group "S15R2B": "Mentioned you - S15R2B" as the subtitle, `message shape isGroup=true declared=Optional(true)`, `communication style applied isGroup=true`. **Observation:** the banner carries the TIME SENSITIVE label and the plain app icon, no face, although the style was logged applied; the row asks only for the name |
| Communication banners, row 2: a Focus without Canari holds a DM back | **PASS** | Do Not Disturb turned on from Control Center (Apps allowed: none): a DM from `delta` ran the extension (`outcome=decrypted ... [ANNOUNCED]`) and raised nothing on the lock screen or as a banner; the lock screen listed only the earlier mention |
| Communication banners, row 1: a Focus with Canari allowed lets a DM through | **PASS** | Canari added to the allowed apps of Do Not Disturb (Settings > Focus), the next DM came through as a banner at once, with the sender's face, the moon in the status bar. Do Not Disturb was turned off and Canari removed from the allowed apps afterwards |
| Communication banners, row 7: signed out in flight mode and swiped away at once | **CLOSED, cannot be read** | It needs the app swiped away in the app switcher; the driver has no such gesture (the `terminate` stands for a kill, not for a user swipe). A defect here comes back as a bug report |
| Communication banners, row 6: after a sign-out, a plain banner and no old senders in the share sheet | **NOT TAKEN** | It signs the bench account out and back in through MiConnect LOCAL and re-enrols the device; no time was left in this sitting. Stays owed |
| Voice notes, row 1: the capture line on the iPhone | **PASS** | `capture as recording (call phase none)`, `capture: echo=false noise=unsupported agc=unsupported rate=48000 size=unreported ch=unsupported rec=mono-downmix device=builtin-or-other mime=audio/mp4 bps=192000`, `recorded through a one-channel downmix at 48000 Hz, context suspended` then `downmix context running`; no `undefined`, no `did not start`. `size` reads `unreported`, not the 16 the entry expected |
| Voice notes, row 3: the file is mono | **PASS (container); sound unread** | The note, recorded through the lock gesture (22 s), fetched decrypted from the web peer: AAC, 48 kHz, 1 channel, 187 kb/s. Two channels on `1.7.3-alpha.4`. The room was silent (peak -48.7 dBFS, -68.7 LUFS), so the cutoff and the loudness are unread |
| Voice notes, rows 6 and 7 on the iPhone | **CLOSED, cannot be read** | Row 6 needs the microphone permission reset, which only a reinstall gives and costs the bench account its enrolled device; row 7 needs a finger held down while a banner arrives and released to send, which the driver cannot do |
| The composer stands still while the keyboard rises | **STILL PRESENT** | The driver's screen stream (about 10 frames per second), four rises in a DM: in two the native "+" is raised with the web composer missing or a row lower for one frame, in the two others the "+" and the field are level in every frame |
| A phone with notifications switched off states it | **CLOSED, cannot be read** | The proof is a row of the dev database the bench cannot read (`notificationState`); the in-app log carries no line of it. The same reason as on `alpha.3`; the server half is covered by its integration spec |

**Not taken here:** the broadcaster's control column (it needs a live started from the iPhone), the Lydia entries (closed by [the Mi sitting](#the-readings-of-2026-11-23-180-alpha4-mi-9t-the-live-sheets-camera-sentence-the-switch-the-bell-the-mute-the-group-creation-log)), the Android-only entries, the institution reach and the campus trends (a staged non-student reader is not available).

**Dev data written** (all in `WRITTEN-IDS.txt`): the bell and follow of one association by `gamma`, six messages and one mention from `delta`, a voice note from `gamma`, and Do Not Disturb on the bench phone, turned on and off again.

## The readings of 2026-11-24 (`1.8.0-alpha.6`, iPhone 12): the DM thread again, the composer, the iOS 27 SDK build, the broadcaster's column, the voice note, the sign-out row

Read on dev (`/api/version` `1.8.0-alpha.6`, build `dev.a3ec66c`) on the bench iPhone 12 (iOS 27.0.1). The TestFlight build was `1.8.0 (100800004)` (alpha.4) when the sitting began and was updated from the TestFlight app to **`1.8.0 (100800006)`**, read from the app's details page and from `pymobiledevice3 apps list` (`CFBundleShortVersionString 1.8.0`, `CFBundleVersion 100800006`). Account `gamma`; the peer was the web seat `delta` (W5, closed afterwards). The Mi 9T sitting ran in parallel and was not touched. The interface read in English. Evidence (the in-app log exports, the syslog, the cycle table, the stream frames, the screen shots) is outside the repository, in the harness's `r180a6-iphone`; dev data written is in `WRITTEN-IDS.txt`.

| Reading | Verdict | Evidence or reason |
| --- | --- | --- |
| A DM thread keeps its end after a Home-button return with the keyboard up (#4023, ten returns) | **FAIL, 5 of 11** | The `alpha.4` gesture, keyboard up at the end of the thread, Home, 3 to 10 s away, relaunch: eleven counted returns, **failed at 8, 4, 7, 4 and 5 s** (the "Scroll to bottom" arrow showing, the last photo 65 to 87 pt under the composer), passed at 4, 3, 10, 5, 3 and 6 s. Every failing return logs the new line `left the bottom with no finger on the pane: scrollTop 5482 (last placed 6394), 912 px from the end - not a keyboard move of the engine, the flag falls (keyboard transition #N at rest)`, with the transition at rest 36 to 45 ms BEFORE the line (for example #26: starts 08:57:47.714, at rest .750, the fall .795). The returns that pass log the same move as `the engine's keyboard move, put back at the end (put-back N of this pane, keyboard transition #T)` while the transition is still moving. The did-show reveal therefore lands after the transition the shell's will-show started has already been rested, on 5 of 11 returns: fixed by the two-fact rest and read 11 of 11 on `1.8.1-alpha.2` ([chat](frontend/modules/chat.md#the-keyboard-comes-back-with-the-app-2026-11-23)) |
| The composer stands still while the keyboard rises | **STILL PRESENT, and a worse state seen** | The driver's stream (about 10 frames per second), one clean rise: three consecutive frames (about 300 ms) show the native "+" raised to the middle of the screen with the web layer unpainted (black), then the keyboard and composer settled. In the same sitting the page twice read a DOUBLED keyboard inset (`keyboard open 602px ... clientHeight 195`, transitions #28 and #38, against `keyboard open 301px ... clientHeight 496` everywhere else) and stayed that way, with the web view blank, the native "+" stranded at y 188 pt and the page's accessibility tree present, until the keyboard was hidden (#39, minutes later): [the entry](backlog.d/p2-the-iphone-page-reads-a-doubled-keyboard-inset-and-stops-painting.md). Three further rises could not be streamed: the keyboard would not go down between them |
| The iOS 27 SDK build read on the iPhone 12 | **PASS (partial, entry stays for the rest)** | The build installed from TestFlight and launched; the glass tab bar is drawn (screen shot) and was switched between places many times with its unread dots; the MLS key unlocked on a relaunch with no PIN prompt (keystore plugin); a MiConnect sign-in opened the identity provider in the in-app browser and returned to the app (customtabs plugin); the share sheet lists Canari (share extension present). Not taken here: Face ID unlock, a push decrypted with the app killed, CallKit, the file picker and save sheet, a photo saved to the Photos library, an ecosystem site opened in Safari |
| An upload without ITMS-90725 | **PASS** | `release.yml` run 45347022816 (`v1.8.0-alpha.6`), job "App Store / Build iOS IPA": Xcode 27.2, SDK `iPhoneOS27.2.sdk`, build number 100800006, `altool`: `UPLOAD SUCCEEDED with no errors`, Delivery UUID recorded, no `ITMS-90725` line in the log (the only `ITMS-` text is the workflow's own comment about ITMS-4238). Apple's warning travels on the upload receipt, so none in the log plus a build accepted into TestFlight is the reading |
| The broadcaster's control column: a long title and the keyboard up, iPhone half | **PASS** | A live started from the iPhone as `gamma` (replay off, title of 79 characters): one right-edge column, End first and red, flip, microphone, camera, share, chat toggle, nothing wrapped; the title is cut with an ellipsis at x 268 pt, clear of the column (x 330); with the keyboard up (web view 390 x 543) the column is where it was and the comment bar sits below the chat toggle; End asks "End the live? It disappears for every viewer." before ending, then "Live ended - You ended the live. Nothing of it is kept." `[LIVE-BROADCAST] on air (recorder 1)`, 68 segments, 0 dropped, ended after 139 s. Landscape is covered by the owner's validation of the rotation and the studio on a short screen was closed as unreadable by the Mi sitting, so the entry is fully read and deleted |
| Voice notes, row 1: the capture line on the iPhone | **PASS** | A note of about 14 s through the lock gesture: `capture as recording (call phase none)`, then `capture: echo=false noise=unsupported agc=unsupported rate=48000 size=unreported ch=unsupported rec=mono-downmix ... mime=audio/mp4 bps=192000`, `recorded through a one-channel downmix at 48000 Hz, context suspended`, `downmix context running`. Nothing else on the iPhone is takeable (rows 3, 6 and 7 were read or closed on `alpha.4`) |
| Communication banners, row 6: after a sign-out | **FAIL (second half), first half not producible** | Signed out from the dashboard: `[Push] sign-out ended this device's push registration (ios)`, so a DM sent by `delta` afterwards raised NO banner and ran no extension (no `CanariNSE` line): a push "still delivered" after a sign-out cannot be made online, row 7's offline gesture is the one that makes it. **The share sheet** (Photos > Share) still lists "Canari Test Delta" as a person suggestion 90 s and again 3 min after the sign-out, the previous account's sender: [the entry](backlog.d/p2-the-share-sheet-still-offers-the-previous-account-s-sender-after-a-sign-out.md). The erase's own line is DEBUG and the exported log keeps none, so whether it ran is unread. Signed in again through the local MiConnect login afterwards |
| The form blocks, iPhone half | **ALREADY READ** | The iPhone half passed on `alpha.2` and `alpha.3`; nothing left on the iPhone |
| The other entries of the checklist | **NOT TAKEN** | The reel overlay rows 2-4 and the admin queue notices were not reached in this sitting (the time went on the DM cycles, the composer streams and the sign-out); the old WebView screen and the restore signing origin are Android only; the notification state is a row of the dev database the bench cannot read (closed on `alpha.4`); the entries that need a staged non-student reader are not takeable from this bench |

**Dev data written** (all in `WRITTEN-IDS.txt`): two DM messages from `delta` (one the banner probe after the sign-out), a voice note from `gamma`, one live started and ended by `gamma` (replay off, nothing kept), and one sign-out and sign-in of `gamma` on the bench phone.

## The readings of 2026-11-23 (`1.8.0-alpha.4`, Mi 9T, second group): the salon access search, the broadcaster's column, the form blocks

Same install as [the first group](#the-readings-of-2026-11-23-180-alpha4-mi-9t-the-live-sheets-camera-sentence-the-switch-the-bell-the-mute-the-group-creation-log).

| Reading | Verdict | What was seen |
| --- | --- | --- |
| The restricted salon's "Ajouter un utilisateur" returned no result for the second account (first group) | **NOT A DEFECT** | The field offers the members of the salon's COMMUNITY only (`filterUserIds` is the community's member list, `ChannelSettingsPanel.svelte`). The test community held one member (the creator), and the second account's own community list does not show it. The community's own "Membres" search is global: it found the account, "Generer une invitation" made it a member at once ("2 membres"), and the salon field then listed it, "Ajouter" put it in "Membres autorises" |
| #4005 the salon's "member added" notice | **NOT TAKEN, narrowed** | After the add, the salon's timeline on the creator's phone stayed empty, and the second account's discussion list showed one row "Canari Test Alpha vous a invite a rejoindre BancOuverture-1" (no duplicate), but it was stamped "2 h" and was not proven to be the notice written by this add. The minted-id path is `inviteMemberToChannel` (the community invitation card), which the access-list add does not call. Entry for the unit test unchanged; no phone reading can separate the two on this rig |
| The broadcaster's column, a LONG title | **PASS** | A 67-character title on air is cut with an ellipsis at about 60 % of the width, well clear of the right-edge column |
| The broadcaster's column, the KEYBOARD up in portrait | **PASS** | With the comment box focused the column keeps its place (End first, then flip, mic, camera, share, chat) and the comment bar rises under it, no control overlaps |
| The broadcaster's column, the studio on a SHORT screen | **CLOSED, cannot be read** | No studio control is offered on this phone's pre-live or on-air screen, and the live screen did not rotate when the system rotation was forced (landscape is covered by the owner's validation of the live-screen rotation). The rotation setting was restored |
| Form text and image blocks (Mi 9T) | **NO MI PART OWED** | The Mi half passed on `alpha.3`; what is left is the editor's arrows in a browser |

**Dev data written** (all in `WRITTEN-IDS.txt`): the second account made a member of the test community, added to the private salon, and one live with its replay OFF (ended; "Rien n'en est garde").

## The readings of 2026-11-24 (`1.8.0-alpha.5`, Mi 9T): sign-out and sign-in, the comment push, the hidden tab, the notification state, the keyboard GIF, the voice note under a banner

Release APK `1.8.0-alpha.5` (versionCode `100800005`, the release's `app-universal-release.apk`) installed over the alpha.4 install with `adb install -r` (data kept, signed in as `alpha`); dev serving the same version. Settings > A propos read "Version de Canari 1.8.0-alpha.5". Harness seats: the Mi as `alpha`, the web seat W2 as `beta`. Logcat captured continuously; evidence stays outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| #4012 a Canari call started during a cellular call is held, and the mic comes back by itself when the cellular call ends | **CLOSED, not takeable** | The bench Mi 9T has no SIM (`gsm.sim.state` ABSENT, voice out of service), so no cellular call can be placed to it or from it, and a media player is not the call stack's focus path. Covered by `CallFocusHoldTest.kt` (a refused or delayed focus at the call's start holds the microphone, every GAIN code releases the hold with no tap) and the calls page of the wiki |
| #4012 sign out then sign in again: no "Keystore lost" line | **PASS** | Sign-out from the dashboard: `PushSecretKeystore: markErasedBySignOut`, then `CanariApp: checkKeystoreHealth: no push secret - erased by the sign-out, none stored since` at INFO (three times while signed out), never an ERROR. Signed in again through the MiConnect local login (`login.mjs --android`): `processPendingPushSecret: secret stored in the Keystore`, and a fresh start reads `checkKeystoreHealth: Keystore operational`. The string "Keystore lost" appears nowhere in 21,788 logcat lines of the sitting |
| #4016 a failed push is one explained WARN | **CLOSED, not provokable on dev** | A push failure needs chat-delivery to time out or refuse, which cannot be caused on the shared dev estate without stopping its service. Two comment pushes and the sign-in/out registrations in the window were all `sent=1 failed=0` and social-service logged no WARN in three hours, so no stray line was printed. The one-line form is `push.service.spec.ts` (`describePushFailure`, the timeout naming its budget) and `post-notifications.batch.spec.ts` for the no-logo silence |
| #4010 a comment push for a post already open opens the comment sheet and rings the comment | **PASS, twice** | `beta` commented under an `alpha` post from W2. Logcat: `showSimpleNotification: type=social ... deepLink=fr.emse.canari://post/<id>?comment=<id>`; the shade row read "Canari Test Beta a commente"; its tap opened the post page with the "Commentaires" sheet and the new comment ringed. Sheet closed, post page left mounted, a second comment and its tap: the sheet reopened and rang the second comment (not the first) |
| #4010 the moderation "Posts masques" tab names the association | **PASS** | Admin > Posts signales > Posts masques (14): every association post reads institution (logo, name) first and the author second ("Club d'Echecs Fictif", "Club randonnee", "Bureau des eleves", "Ecole Fictive"...); a personal post shows its author alone |
| #4010 the reaction buttons are reachable | **PASS** | Measured in the WebView: the feed's "Ajouter une reaction" is a 44 x 44 named button on all 20 cards; the long-press strip in a conversation is a group named "Reagir" of six "Reagir avec ..." buttons plus "Plus de reactions", each 44 x 44 |
| A phone with notifications switched off states it (row 1 and row 5) | **PASS, Mi half** | Device row on dev before: `on`, `messages=high posts=default`. `POST_NOTIFICATIONS` revoked, app reopened: `off` within 12 s of the foreground (no unlock). Granted back: `on` within 12 s, no unlock. The messages channel switched off in the system channel settings: `channel-off`, `messages=none posts=default`. Switched back on: `on`, `messages=high`. Row 3 (the daily `[PUSH_COVERAGE]` / `[PUSH_PERMISSION_OFF]` count) is read at the next daily line, and the iPhone half is still owed |
| A Gboard GIF committed in a DM (#3864 line) | **PASS in a DM** | Gboard's GIF tab did not say "GIF non disponibles ici". Logcat: `KeyboardMedia: input connection wrapped`, `keyboard committed 1 item(s)`, `dispatching keyboard media: 102446 bytes`; the GIF queued as "1 fichier en attente", sent, and the web seat received `tenor_gif....gif` as an animated image. Comment box, post composer and the refusing field (message edit) were not taken |
| Voice note, rows 1 and 2 again on alpha.5 | **PASS** | `capture as recording (call phase none)` then `capture: echo=false noise=false agc=false rate=48000 size=16 ch=1 rec=as-granted ...`; `dumpsys audio` while holding: `Requested mode = MODE_NORMAL`, `Actual mode = MODE_NORMAL`, record client `source client=CAMCORDER` |
| Voice note, row 7: a banner does not end a hold (Mi 9T) | **PASS** | A 10 s hold in Mes notes; at about 3 s a message from `beta` dropped a heads-up banner over the app. The recorder stayed in the holding state (clock 0:06 with the banner on screen) and the release sent a 9 s note |
| Old WebView update screen, row 2 again | **PASS** | Cold start: `logWebViewVersion: com.android.webview 152.0.7977.64` once, no update screen |

**Dev data written** (all in `WRITTEN-IDS.txt`): two comments by `beta` under an `alpha` post, a GIF in the `alpha`/`beta` DM, one local note and two voice notes in Mes notes (device only). The notification permission and the messages channel were restored; the keyboard was put back on the ADB keyboard.

**Not read in this sitting, entries kept:** the iPhone halves, the keyboard GIF in a comment box, the composer and a refusing field, the voice-note permission prompt (row 6), and the daily coverage line.

## The readings of 2026-11-24 (`1.8.0-alpha.6`, Mi 9T): the replace-call handover, the voice-note permission prompt, the keyboard GIF in the comment box, the composer and a refusing field

Release APK `1.8.0-alpha.6` (versionCode `100800006`, `dumpsys package` read `versionName=1.8.0`, the release's `app-universal-release.apk`) installed over the alpha.5 install with `adb install -r` (data kept, signed in as `alpha` on dev). Evidence (logcat, the in-app log read from `CanariDBLog` over CDP) stays outside the repository.

| Reading | Verdict | What was seen |
| --- | --- | --- |
| #4024 a call replacing another in the Android call service takes its audio over ([calls](frontend/modules/calls.md)) | **PASS** | The page's own bridge (`window.canariCall.start`, over CDP) was sent two `start` commands with different call ids, the first one not stopped: no peer, no headset, no cellular call. `CallFgService: a start for call readF000 while call readE000 held the foreground - the earlier call's stop never arrived` at error, then `audio hands over from call=readE000 to call=readF000 - mode, output and focus kept`; no `CallAudio: released:` line between. One second after the handover `dumpsys audio` read `Actual mode = MODE_IN_COMMUNICATION` and the focus stack held ONE entry for the app (`USAGE_VOICE_COMMUNICATION`). The stop of the second call logged `audio of call=readF000 closes` once, `CallAudio: released: output cleared, mode left to its owner`, and the focus entry count went to 0. A first attempt read `MODE_NORMAL` three seconds after the replace; the same value is read ten seconds after a plain single start (the OS drops an unused communication mode, `Active: false` in the mode-owner stack), so it is not the handover's |
| Voice note, row 6: the first press through the permission prompt (Mi 9T) | **PASS** (the log reason differs from the entry's text) | `RECORD_AUDIO` revoked with `pm revoke` (the app restarted), a 3 s press on the microphone in Mes notes: the system prompt appeared, "Lorsque vous utilisez l'appli" answered. The recorder did NOT stay in `holding`: the bar was back with no clock and the status-bar microphone indicator was gone within seconds. In-app log: `capture as recording (call phase none)` then `the press was interrupted while arming (page hidden): nothing recorded`. **The reason reads `page hidden`, not `window lost focus` or `pointer capture lost` as the entry says**: the prompt hides the page first on this WebView, so that line is the Android one. The second press (4 s) recorded and sent: `microphone held by voice-note#2`, `capture: echo=false noise=false agc=false ... ch=1 rec=as-granted`, `microphone released ... 0 still held`, `[SEND] handleSendChat ... files=1`, a 3 s note |
| A Gboard GIF in a post's comment box (its entry is deleted, the three parts having passed) | **PASS** | Gboard emoji tab > GIF > a recent GIF in the comment sheet: `KeyboardMedia: keyboard committed 1 item(s)`, `dispatching keyboard media: 102446 bytes`, and the GIF shown as a pending attachment above the field. Not sent (no dev write) |
| A Gboard GIF in the post composer | **PASS** | The same lines; the composer read "1/10 pieces jointes" with the GIF as a thumbnail and "Legende". Discarded unpublished |
| A Gboard GIF in a field that refuses (a message being edited) | **PASS** | In Mes notes, "Modifier le message" on a text note: the toast "Les GIF ne peuvent pas etre ajoutes ici." and, in the in-app log, `W [KeyboardMedia] refused on chat-edit (image/gif)`. Edit cancelled, nothing changed |

**Dev data written** (in `WRITTEN-IDS.txt`): one 3 s voice note in Mes notes (device only). No post, comment or message was published. The microphone permission was granted back through the prompt; the keyboard was put back on the ADB keyboard.

**Not retaken, entries kept:** the broadcaster's control column and the form blocks have nothing left for the Mi 9T (their entries wait for the iPhone and a browser); the notification-state entry still owes the daily `[PUSH_COVERAGE]` line (no dev log access from the bench), its old-build row (an older APK cannot be installed over this one without an uninstall, which costs the bench account its enrolled device) and the iPhone; the restore signing origin was not re-read (the key is already registered on this install, so a cold start sends only the options request, `200`; the dev half passed on `alpha.3` and only the production count after the stable remains); the long-ring candidates reading needs a web peer that can answer a call (the seat has no fake media device).
