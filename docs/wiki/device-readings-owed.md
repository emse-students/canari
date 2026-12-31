# Readings owed, and what the bench can never settle

Purpose: where "what is still unread on a device" is recorded, and the checks last left unread on hardware.

## Where the truth is

- The list that gates a release is [plan](plan.md#readings-owed) (generated), fed by the `Reading owed - ` entries of
  [backlog.d](backlog.d/README.md). A stable is refused while one targets its version (gate 9, [cicd](cicd.md)). The plan
  is the only list: read it, never a count copied here.
- A reading the lead can take on the bench is taken the day its pre-release is installed, never left owed. What follows is the set of checks
  whose last recorded state was "not yet run on that hardware": run the ones whose area a release changes, and write the result in the plan
  entry of that area. Each check is in its page; the device named is where it was last unread.

## Checks last recorded as unread on hardware

| Check | Page | Where |
| --- | --- | --- |
| B-bis dismissed notification does not return | [push](device-checks-push.md) | Android |
| B-reel salon, captioned and English reels; killed just after a DM | [push](device-checks-push.md) | both phones, iPhone |
| C row carries the group name, K quick reply (step 5, K2, backgrounded re-measure) | [push](device-checks-push.md) | both phones |
| H deep link from a killed app | [push](device-checks-push.md) | Android |
| S push token of an iPhone after the delegate-proxy fix | [wake and lifecycle](device-checks-wake-and-lifecycle.md) | iPhone |
| WP-W4 envelope wake (Android declares wake version 2) | [wake and lifecycle](device-checks-wake-and-lifecycle.md) | Mi 9T |
| Seed mirror labelled by account, step 5 | [wake and lifecycle](device-checks-wake-and-lifecycle.md) | one-account phone |
| MAIL-N a new school mail is notified once, and the battery cost | [native](device-checks-native.md) | both phones (needs a school mailbox: owner-hand rule) |
| WMP wry main pipe after an activity destroy, plus the Play-vitals field reading | [native](device-checks-native.md) | Mi 9T |
| Android Back with overlays (Kotlin half never run) | [native](device-checks-native.md) | Mi 9T |
| LA read state follows the iPhone leaving and returning; LF leave flush | [native](device-checks-native.md) | iPhone 12 (blocks a stable carrying the fix) |
| AS two accounts on one iPhone install | [auth](device-checks-auth.md) | iPhone 12 (blocks a stable carrying the per-account slot) |
| L revoked device coming back, N offline unlock, P refresh cookie after a kill, T iOS redirect URI, U biometric cadence | [auth](device-checks-auth.md) | per check |
| CKS checkpoint-skip switch | [release](device-checks-release.md) | both phones, before production is flipped |
| O update target and version gate, R shrunk release APK (step 2) | [release](device-checks-release.md) | Android |
| Emoji picker (iPhone) and emoji setting (both), I light-theme enrolment sheet, X scroll after edge swipe, W composer stands still (iPhone step 3, Mi 9T 4-5), DT double tap like | [UI](device-checks-ui.md) | per check |
| CR, RV, RR CanaReels camera, rule and rail; M PDF in a post, M-bis several documents; VoIP ring as video; Y watching a live; VQ call video ladder; LIVE-B1; CALL-L1 | [media and calls](device-checks-media-calls.md) | both phones |

Two entries of [backlog.d](backlog.d/README.md) carry their own owed readings: the share-suggestion photos, live theme and sender on the iPhone
([reading-owed-ios-share-photo-live-theme-and-sender](backlog.d/reading-owed-ios-share-photo-live-theme-and-sender.md)) and the media fan, save and information
buttons plus the card zone on both phones ([social-spaces-audience-and-communities](backlog.d/social-spaces-audience-and-communities.md)).

## What the bench can never settle (closed with a reason, a test named)

- Rotation of a real phone with a real tilt, rotation with the keyboard up, fast focus-then-blur (WDA cannot rotate or raise a keyboard).
- A physical finger or face for the biometric cadence; a person's ear for sound, loudness or a clap offset.
- A cellular call (no SIM); a school mailbox reading (owner-hand rule); the owner's own account, console or dashboard clicks.
- An iPad (rotation from another app, Split View), iOS 16, Android 9-12, a second Android 13+ maker, a `user`-build Android for the devtools
  socket probe, an iPhone with the system text size honoured.
- A production write (the universal link on the real host needs one).
- Hardware-only parts of calls: a tilted phone as broadcaster, the iPhone rear lens letterbox with the phone held up.

## Observations seen once and not reproduced (on a second sighting, record the evidence named)

- A stale chat-list preview on the Mi 9T ("Canal E2E etabli." while newer messages existed): note the row's conversation id, whether opening it or a
  restart refreshed it, and the log around the newer messages.
- A video picked from the gallery on `/camera` (Android) dropped silently: the `<input type="file">` sits inside `{#snippet controls()}` of
  `ReelCapture.svelte`, so the file can come back to a detached input and `onPicked` never runs. Verify on a device that the pick reaches the review.
- `[TAURI] Couldn't find callback id N` repeating after a reload (cause not proven, see [Android](device-traps-android.md)): with the warning live, read
  `adb logcat` for the websocket plugin and the gateway's connection count for the account (two sockets after a reload would confirm).
- The Custom Tab provider on a phone whose default browser is not Chrome (see [Android](device-traps-android.md)); `/calendar` at 200 % text (a button
  spilling out of its card, a day number overrunning its fixed circle; re-read at `font_scale 2.0`).
- The first PIN attempt after a sign-in refused twice on an iPhone (a digit lost by the driver was not ruled out): take it on an inspectable bench
  build, count the dots and read the PIN check's request and answer.
