## P2 - The native names copy learns a group's name and renames while the app is closed

target: 1.10.0

Owner, 2026-12-09 ([decisions](../decisions/owner-decisions-of-2026-12-09.md), item 2): the sealed
`group_names.json` that titles a dead-app push was written only by the WebView (`store_group_names`),
so a group named or renamed while the app is closed left a missing or stale copy. **Built:** the
native push decrypt path writes the copy when the plaintext it already decrypted is a name statement
(`groupRenamed`, `groupNamed`); the mechanism, the rule shared with the app and the lock are in
[sealed-names](../protocols/sealed-names.md#the-native-copy-learns-a-name-while-the-app-is-closed-2026-12-09).

**What remains (this entry stays open until it is read and closed):**

- **Android decrypts only VISIBLE frames**, so a silent `groupNamed` statement (a group created or
  answered while the app is closed) is not learned there; only a visible `groupRenamed` is. iOS
  decrypts both. Follow-up: the Android silent path decrypts for the name only (no state advance is
  new: the decrypt already runs), then writes the copy.
- **Reading owed on both bench phones** (the Mi 9T and the iPhone): kill the app, rename a group from
  another account, see the banner carry the NEW name; the logs say `[GROUP_NAME_LEARN] learned`.
  Swift, Objective-C and Kotlin compile only on the release runner (not built locally).
