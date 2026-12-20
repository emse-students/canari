## P3 - a read made before any server time is known is dropped, and a later restore re-badges the conversation

target: 1.12.2

Found 2026-12-20 through the visual diff flake of `chat-open` ([demo-mode](../frontend/demo-mode.md#the-demo-states-a-server-time-or-a-read-can-never-stick-2026-12-20)); the demo is fixed, the app is not.

**Mechanism.** On a real first boot with no network, `serverTimeSeen` is 0. `serverMarkCeiling` (`frontend/src/lib/utils/chat/readState.ts:693`) then answers 0 ("nothing known, nothing moved"), so `readMarkTarget` cannot raise the mark and the receipt effect of `MainChatPage.svelte` returns at `target <= held`. Opening the conversation clears its badge only in memory. A boot restore still running then calls `publishBootCount` (`frontend/src/lib/utils/chat/conversations.ts:1973`), which derives the count again from the marks held (`read point: own`) and puts the badge back; no later gesture re-runs the mark, because nothing it reads changed.

**Question to settle.** Should a read made before any server time is known be held as a pending mark and applied once the clock is known (`noteServerTime`), instead of being dropped? The alternative is to keep the badge honest, never clearing it in memory while the mark cannot move. Either way the open conversation must not be re-badged by `publishBootCount` while it is being read. A test per branch: read before the clock, clock arrives, count stays 0 after a restore.
