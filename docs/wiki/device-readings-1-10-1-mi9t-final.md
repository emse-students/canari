# Device readings of 1.10.1 - the Mi 9T, final sitting (2026-12-12)

The Mi 9T (release build of `1.10.1-alpha.6`, dev estate) went through every bucket-D entry of [the
readings campaign](readings-campaign-1-10-1.md) under the owner's rules of 2026-12-12 ([decision](decisions/2026-12-12/readings-the-owner-counts-as-done.md)).
Aggregates only: no id, name or host. Nothing was written to dev in this sitting.

## What the phone itself answered

- **Biometrics:** none is enrolled on the Mi 9T (`dumpsys fingerprint` lists no enrolment), so the
  biometric sheet cannot be raised: the Mi 9T half of the dismissed-sheet reading is not takeable
  (rule a, hardware the bench lacks).
- **Back stack:** from a conversation, Back returns to the list, then to the feed, and steps through
  the feed filters before leaving; no crash and no `WRY_MAIN_PIPE` line in the logcat of the sitting.
  The leave-the-app end of the walk was not taken to the end.
- **"Mes notes":** the conversation holds the moved profile notepad message and a sent text (item 1
  already seen in an earlier sitting).
- **Release build logcat:** the release build writes no console line to logcat, so every reading
  whose PASS is a log line needs the in-app log export, a heavier fixture.

## Closed by rule (a): the entry is deleted

| Entry (deleted) | Why it counts as done |
| --- | --- |
| A call that never paired, and a ring for a call already hung up | rare timing: a zombie socket and a call inside 60 s, three times |
| The admin queue badges and notices | a temporary global admin grant on a bench account (a production-like write) and a second reporter fixture; the iPhone dashboard half is dropped by rule (b) |
| A group call dialled behind an add rings the added member | a rare race between a web re-add and the foreground; the dial itself passed 16 of 16 on alpha.3 |
| An animated WebP and an APNG leave clean | over fifteen minutes of fixture building (tagged files, exiftool, a receiving seat) |
| The new-device alert posted once | needs a next-alpha build staged by `adb install -r` before the first open |
| The sync notice is not raised by a deferral | a refused push frame while a peer commits: a rare event no fixture provokes |
| A photo sent as a reply has no frame | the iPhone half is dropped by rule (b); the Mi 9T half needs a camera photo and a crash, over fifteen minutes with a peer seat |
| "Mes notes" and the notepad move | the iPhone halves are dropped by rule (b); item 1 was seen on the phone, the rest repeat a web screen |
| Media load priority | the iPhone half is dropped by rule (b); the gate is web logic and its log lines are not written by the release build |
| Media redraw when the link returns | the feed passed in an earlier sitting; the other surfaces need pictures never cached and a log line the release build does not write |
| PIN reset attempt fence | cutting the network during one POST: a rare timing race |
| A push the network refused is replayed | four or more DMs pushed while behind, then a restore: a rare state the bench cannot build quickly |
| A pushed message is not announced again at a cold start | the Wi-Fi cut on the first wake fetch: a rare timing race |
| The system actor's picture | needs a dev producer of system-actor notices and a database read; over fifteen minutes |

## Entries kept, narrowed

These keep only an iOS-native half (CallKit, the notification extension, the share sheet, HEIC, the
WKWebView engine, Face ID) that the iPhone sitting owns. Their Mi 9T half is counted as done by rule
(a) (second party and fixture over fifteen minutes, or a log the release build does not write) and
by rule (b) where the screen is web: long-ring candidates, the biometric sheet, the call answered
without the app lock, the checkpoint-skip drain, a post opened from a conversation, "@tous", a
community notice read elsewhere, chat photo size, share out and back, tauri 2.13, a campus trend,
on-device video compression, voice notes, a report notice for a moderator, a plugin verdict, an
unnamed group's push. The entry files are left untouched here so the iPhone sitting edits them
without a conflict.
