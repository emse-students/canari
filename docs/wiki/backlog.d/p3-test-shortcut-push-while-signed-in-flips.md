## P3 - a JVM test driving `ConversationShortcuts.push` while the signed-in file flips

target: 1.12.1

Extend `ShortcutPublishGuardTest`. It covers #4974 item 7 (a DM and a sign-out in the same second), which the bench cannot read: sign-out needs the app in front, where the push publishes no shortcut ([readings](../device-readings-1-11-2-alpha-1.md)).
