## P2 - Reading owed - A renamed group's push is titled with the sender's name

target: 1.10.2
reading-bucket: D
reading-also: E
reading-when: next-alpha
reading-fixtures: the Mi 9T and the iPhone 12 signed in on dev, a second dev test account in a test group with the first, both phones' apps killed
reading-procedure: Android only, Mi 9T: with the app killed, create a NEW group from the other account (silent `groupNamed` frame), send a message; PASS = the banner is titled with the group's name and `lesson=learned` is logged for the silent frame. The visible-rename half PASSED on 1.10.2-alpha.1 (2026-12-13, [record](../device-verification.md#the-mi-9t-readings-of-2026-12-13-1102-alpha1-a-renamed-groups-push-the-natively-published-insets)); the iPhone half is not taken.

**Reading of 2026-12-13 (`1.10.2-alpha.1`, Mi 9T): the visible-rename half PASSED, the silent half FAILED** ([record](../device-verification.md#the-mi-9t-readings-of-2026-12-13-1102-alpha1-a-renamed-groups-push-the-natively-published-insets)). A new group created from the web seat while the app was killed: the phone joined it by Welcome, and the next banners were titled by the members' first names (`[GROUP_LABEL] ... titled by its members' first names`), with no `[GROUP_NAME_LEARN]` line and no `plaintext-not-renderable` decrypt. Next step: find out whether the creating client sends a silent `groupNamed` frame to the joining device at all, then re-read.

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
