## Reading owed - empty and invitation-only conversations sort last, on a new device (2026-12-01)

target: 1.8.6

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built 2026-12-01 ([chat](../frontend/modules/chat.md), `conversationHasActivity`). Unit tests prove the order on fixtures; the reading is the real list.

**What to read**: add a new device (or use the bench phone after a fresh sign-in) holding at least one empty conversation and one that holds only a community invitation.

1. After the restore, every conversation with a real message is above every empty or invitation-only one, on the sidebar and on the home panel.
2. A conversation with real history that has not restored yet is NOT at the bottom once the connection sweep has run.
3. A conversation you create stays below the active ones until its first message, then rises.

**What closes it**: items 1 to 3 pass on a phone and on the web. A failure names the item.

**2026-12-01, `1.8.5-alpha.1`, a fresh web device (W3): item 1 PASS on the sidebar** (every row with a real last message above the 12 membership-notice-only rows, [sitting](../device-verification.md)). **Still owed:** the home panel, items 2 and 3, and a phone.

**2026-12-01, `1.8.5-alpha.3`, the Mi 9T (an existing device, not a new one): item 1 PASS on a small list** - of three rows, the two with a message (4 h and 1 day ago) are above the notes conversation, which holds none. Still owed: the home panel, items 2 and 3, a new device, the iPhone.
