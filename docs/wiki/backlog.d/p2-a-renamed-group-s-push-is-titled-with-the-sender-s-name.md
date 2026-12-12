## P2 - Reading owed - A renamed group's push is titled with the sender's name

target: 1.10.2
reading-bucket: D
reading-also: E
reading-when: next-alpha
reading-fixtures: the Mi 9T and the iPhone 12 signed in on dev, a second dev test account in a test group with the first, both phones' apps killed
reading-procedure: With the app killed on the phone, rename the group from the other account, then send a message in it. PASS = the rename banner AND the next message's banner are titled with the NEW name, never the sender's, and `adb logcat` (Mi 9T) or the syslog (iPhone) shows `[GROUP_NAME_LEARN] ... lesson=learned` and no `[GROUP_KIND]` error. Android only: with the app killed, create a NEW group from the other account (silent `groupNamed` frame), send a message; PASS = the banner is titled with the group's name and `lesson=learned` is logged for the silent frame.

_2026-12-12: the structural gaps are closed and the reading is what remains, targeted at the earliest version, as a reading must be._

Seen on the Mi 9T reading of `1.8.6-alpha.1` (2026-12-03): after a test group was renamed, the push
notification of a message in it carried the SENDER's name as its title instead of the group's name.
That build predates every fix below, so the reading proves them, it is not a proven match for that
observation.

**Root cause, in three links (all closed).** The title of a dead-app push comes from the device's own
sealed copy of the names (`group_names.json`); the server never knows a name
([sealed names](../protocols/sealed-names.md)). With no entry in the copy, a group is titled by its
members' label, which for a group whose only other member is the sender is the sender's name.

1. The kind: a push declaring no `isGroup` is a group when the device holds its name; every native
   composer asks the device first and says `[GROUP_KIND]` when neither is known (built 2026-12-08).
2. The copy was written only by the WebView, so a name set or changed while the app was closed left a
   missing or stale entry. The native push decrypt now learns a VISIBLE `groupRenamed` from the
   plaintext it already holds (built 2026-12-09).
3. **Closed here (2026-12-12): a SILENT `groupNamed` (a group created or answered while the app is
   closed) decrypts to `plaintext-not-renderable` with its statement attached, and the Android parser
   dropped the answer before reading it.** `PushDecrypt.NothingToRender` now carries the statement,
   and `presentFrame` (the live push) and the held-frame replay teach the copy through the same Rust
   call (`learnSilentGroupName`, one decision in `push/NameLesson.kt`, JVM-tested). iOS cannot take
   this step by construction: a silent peer frame is decrypted by neither the extension (which only
   runs for alert pushes) nor the app's background handler (`CanariHandleBackgroundFrame`, "silent
   message from a peer - nothing to dismiss"); teaching it would put an MLS decrypt in that handler,
   which this entry does not do. On iOS a group created while the app is closed is therefore named
   from the first visible rename, or the next app open.

Swift, Objective-C and Kotlin compile only on the release runner, so the reading above is the proof.
