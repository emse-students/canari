## P2 - Reading owed - A renamed group's push is titled with the sender's name

target: 1.10.2
reading-bucket: D
reading-also: E
reading-when: next-alpha
reading-fixtures: the Mi 9T signed in on dev, a second dev test account in a test group with the first, the phone's app killed
reading-procedure: Android only, Mi 9T: with the app killed, create a NEW group from the other account (web) that invites the phone, then send a message; PASS = the join banner and the next message are titled with the group's name and `[GROUP_NAME_LEARN] ... lesson=learned` is logged on the `memberAdded` frame. The visible-rename half PASSED on 1.10.2-alpha.1 (2026-12-13, [record](../device-verification.md#the-mi-9t-readings-of-2026-12-13-1102-alpha1-a-renamed-groups-push-the-natively-published-insets)); the iPhone half is not taken.

**Reading of 2026-12-13 (`1.10.2-alpha.1`, Mi 9T): the visible-rename half PASSED, the silent half FAILED** ([record](../device-verification.md#the-mi-9t-readings-of-2026-12-13-1102-alpha1-a-renamed-groups-push-the-natively-published-insets)). A new group created from the web seat while the app was killed: the phone joined it by Welcome, and the next banners were titled by the members' first names (`[GROUP_LABEL] ... titled by its members' first names`), with no `[GROUP_NAME_LEARN]` line and no `plaintext-not-renderable` decrypt.

**Root cause of that failure, found by reading the code (2026-12-13): the name never reached the phone's epoch.** The silent half closed on 2026-12-12 (link 3 below) was incomplete, in three links:

1. The creator states the name by a silent `groupNamed` frame in the FIRST epoch, before the other members are invited. A member invited afterwards joins at the epoch after its Add and cannot decrypt it.
2. The inviter's join push (`sendFullHistoryBundle`, which restates `groupName`) is an addressed frame, sent only to a device online or declared at the Welcome. A phone with its app killed is ordinary "offline", so it only asks at its next app open.
3. Android's `handleMlsFrame` returns early for ANY silent push ("its plaintext has no consumer; not decrypting"), so a closed app never reads a silent `groupNamed` and `learnSilentGroupName` is unreachable for it. A server cannot tell a statement from a receipt, and a cleartext hint would leak metadata.

**The missing link, and the fix (2026-12-13).** The one frame the dead newcomer DOES decrypt in its own epoch is the visible `memberAdded` system frame, and it carried no name. It now carries `groupName`, the group's name as a string (`memberAddedNameField` in `groupName.ts`, read from the row after the add, sent by `attemptBulkAddition`), and the native `name_statement_of` (`proto_fields.rs`) hands it over as a PROVISIONAL RELAY (`groupNameRelayed`), not a statement: every member's phone reads this frame and any member can send one. `learn_group_name` takes it only when `newUsers` names this device's user and the copy holds no entry (or a provisional one), with no date or rank, only for a group the WebView has never seen (the WebView sends the ids of all its groups, named or not, and the copy keeps a known-unnamed marker for each unnamed one: a forged relay naming existing members gets `already-held`), and any other word overrides it (a real statement, the WebView's undated name, a later relay); a restatement drops a relayed entry the WebView does not confirm, and a copy written before these markers (no format marker) takes no relay until its first restatement (`copy-predates-markers`); `name_supersedes` is untouched. The existing path then teaches `group_names.json` before the banner is titled (Android `decrypted.nameStatementJson`, iOS through the same Rust decrypt answer). No MLS key handling changes; the name rides inside the MLS frame, so the server still never sees it. Tests: `groupCreation.memberAddedName.test.ts` (fails without the field), the Rust `a_member_added_frame_carrying_the_name_hands_it_over_as_a_relay`, and in `group_names.rs` the empty-copy relay then WebView override, a real statement over a provisional, a second relay over a provisional, a forged relay onto a WebView-written undated entry (`already-held`, fails without the guard), a relay for a viewer not in `newUsers` (`not-newcomer`, fails without the check) the empty-name refusal, `a_relay_never_names_a_group_the_webview_knows_unnamed` and `a_restatement_drops_a_relayed_name_the_webview_does_not_confirm` (the known-unnamed marker and the restatement drop), `a_copy_predating_the_markers_takes_no_relay_until_it_is_restated` (`copy-predates-markers`, fails without the format marker), and in `groupNameMirror.test.ts` `unnamedGroupIds` and the rewrite when only the unnamed set changes (`unnamed` is a required argument of `mirrorGroupNames`).

**Still owed: the reading above on the Mi 9T.** iOS shares the Rust decrypt answer, so a group joined by Welcome while the app is closed should now be titled there too, from the visible `memberAdded`; that is unverified (Swift and Objective-C compile only on the release runner) and the iPhone half is not taken. A group a phone was already in when it was created or answered silently stays named from the first visible rename or the next app open.

**Earlier root cause (2026-12-12, closed).** The title of a dead-app push comes from the device's own
sealed copy of the names (`group_names.json`); the server never knows a name
([sealed names](../protocols/sealed-names.md)). With no entry in the copy, a group is titled by its
members' label, which for a group whose only other member is the sender is the sender's name.

1. The kind: a push declaring no `isGroup` is a group when the device holds its name; every native
   composer asks the device first and says `[GROUP_KIND]` when neither is known (built 2026-12-08).
2. The copy was written only by the WebView, so a name set or changed while the app was closed left a
   missing or stale entry. The native push decrypt now learns a VISIBLE `groupRenamed` from the
   plaintext it already holds (built 2026-12-09).
3. A silent `groupNamed` decrypted by a LIVE app or a held-frame replay now teaches the copy (`learnSilentGroupName`, `push/NameLesson.kt`). A closed app never reaches it (see above).

Seen on the Mi 9T reading of `1.8.6-alpha.1` (2026-12-03): the push of a message in a renamed group carried the SENDER's name as its title.

Swift, Objective-C and Kotlin compile only on the release runner, so the reading is the proof.
