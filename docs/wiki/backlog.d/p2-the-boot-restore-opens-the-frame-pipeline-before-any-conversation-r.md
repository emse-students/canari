## Reading owed - the boot restore opens the frame pipeline before any conversation row exists (web half)

target: 1.9.0

Built and read: the order is fixed (#3073, from `1.6.5`), the leftover per-group re-fetch closed on 2026-12-06, and the Mi 9T and the iPhone 12 read PASS on `1.9.0-alpha.5` (seeded, then one boot pull, 0 `absent-conversation`, 0 re-fetching, 0 refusals INSIDE the hold; [sitting](../device-verification.md#the-readings-of-2026-12-06-190-alpha5-100900005-native-sqlite-354-the-boot-pull-the-mention-list-a-swipe-from-recents-the-media-sessions)). The mechanism and its tests are in [auth](../frontend/modules/auth.md#and-since-2026-11-06-nothing-is-handled-before-the-conversation-rows-exist).

**Owed (lead):** the WEB half only - one cold start with a backlog waiting, with the same four counts (0 absent-conversation, 0 re-fetching, 1 boot pull, 0 INSIDE the hold). Then delete this entry.
