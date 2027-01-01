## P2 - Salon reactions: notify through their own row, with no emoji at the server

target: 1.12.7

A private conversation's reaction notifies through its frame ([emoji section](../protocols/content-free-push-2026-12.md#the-server-no-longer-reads-a-reactions-emoji-2026-12-30)); a salon reaction still calls `notify-reaction`, so its notification has no emoji ("X a reagi a ton message"). Owner, 2026-12-30 ([decision](../decisions/2026-12-30/owner-server-sees-less.md), item 1).

**Mechanism decided.** The salon row of a reaction (an encrypted SILENT channel row) carries the same clear `notifyUserId` hint; social-service wakes that account's devices visibly through the Graine push path (the device decrypts with its seed mirror and composes "X a reagi <emoji>"), applying the `reactions` category and the member's salon level. Then `notify-reaction` and its `emoji` field are removed with the legacy entry.

**Done when** a salon reaction notifies with its emoji, the server holds none, and the [legacy entry](../legacy-compatibility.md#notify-reaction-still-accepts-an-emoji-it-ignores-2026-12-30-removal-condition) is retired.
