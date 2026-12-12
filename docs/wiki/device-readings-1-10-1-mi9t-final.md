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
- **Follow-up reading of the rows marked READ below:** these wrote dev fixtures (DM photos, clips, a
  reply, four tagged image files), all deleted in the app and read back; the webview console was read
  over a debugging socket for the log lines. The "Mes notes" and admin queue rows were not taken in
  this follow-up and stay under rule (a).

## Closed by rule (a): the entry is deleted

| Entry (deleted) | Why it counts as done |
| --- | --- |
| A call that never paired, and a ring for a call already hung up | rare timing: a zombie socket and a call inside 60 s, three times |
| The admin queue badges and notices | a temporary global admin grant on a bench account (a production-like write) and a second reporter fixture; the iPhone dashboard half is dropped by rule (b) |
| A group call dialled behind an add rings the added member | a rare race between a web re-add and the foreground; the dial itself passed 16 of 16 on alpha.3 |
| An animated WebP and an APNG leave clean | READ, PASS: four tagged files (animated WebP, APNG, still PNG, still WebP; EXIF, GPS and XMP written) sent from the phone to a web seat; the copies received hold no EXIF, XMP or GPS, the animated WebP keeps its 15 frames and the APNG its 15 frames, both at 320x240, the stills were re-encoded to WebP, none refused |
| The new-device alert posted once | needs a next-alpha build staged by `adb install -r` before the first open |
| The sync notice is not raised by a deferral | a refused push frame while a peer commits: a rare event no fixture provokes |
| A photo sent as a reply has no frame | READ, PASS for the photo quote: a photo replied to from the Mi 9T drew its header and thumbnail, still there after a force-stop and cold launch, and the web peer drew the quote with its thumbnail; the video, reel, file and voice-note quote kinds were not read (rule a for those, the iPhone half by rule b) |
| "Mes notes" and the notepad move | the iPhone halves are dropped by rule (b); item 1 was seen on the phone, the rest repeat a web screen |
| Media load priority | READ, partial: after a force-stop, a DM with three small clips and one 8 MB clip drew the photo stack and the small clips at once and the 8 MB clip as a grey tile with its size and a play button (log: "big video waits for a tap"); the strict one-body-at-a-time order and the far-scroll "abandoned by its last holder" line were NOT shown, since the small clips load in under a second and nothing was in flight to abandon (rule a for those two claims; the iPhone half by rule b) |
| Media redraw when the link returns | READ, PASS for the shared-media panel: opened offline (airplane mode, cold launch) it showed broken tiles; with the link back and nothing touched the pictures drew within about 10 s, one "MEDIA_RETRY link back: drawing 4 waiting media again" line in the webview console; the reel and the comment thread were not read (rule a for those) |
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
