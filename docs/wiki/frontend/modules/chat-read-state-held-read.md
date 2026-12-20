# Chat read state - a read made before any server time is known

## Purpose

How the receipt effect and the boot restore treat a reading made while the account's server clock is
still 0. The rest of the read model is in [chat-read-state](chat-read-state.md).

## How it works today

On a first boot with no network `serverTimeSeen` is 0 and `serverMarkCeiling` answers 0 ("nothing known,
nothing moved"), so the receipt effect of `MainChatPage.svelte` could not raise the mark: opening the
conversation cleared its badge in memory only, and the boot restore (`publishBootCount`) then derived the
count again from the marks held and put the badge back. Found through the `chat-open` visual diff flake
([demo-mode](../demo-mode.md#the-demo-states-a-server-time-or-a-read-can-never-stick-2026-12-20)).

- **The reading is held** (`serverClock.ts`: `holdReadForServerTime`, per account and conversation, memory
  only) when `readBlockedByMissingServerTime` says the mark is blocked by the missing clock and by nothing
  else. The effect registers ONE `onFirstServerTime` wake-up; the first `noteServerTime` from 0 runs it, the
  effect runs again and marks as it always does. No second path to the mark exists.
- **The restore leaves the badge down** while the hold stands: `publishBootCount` keeps the row's in-memory
  count and says so at debug (`readHeldForServerTime`).
- **The hold ends** when the mark moves or the read is no longer blocked (the effect's next run, which also cancels
  the pending wake-up), when the reader leaves the conversation, or when the account signs out or switches. The
  release goes under the account that TOOK the hold (`heldReadController.ts`), never the current session's, so
  an account coming back in the same page life finds no stale hold.
- **The early returns keep the hold.** The effect returns before the hold when the window is `away`, when a
  foreground hold names another opening, or when the conversation is not active: an existing hold then stays
  until the next run or the leave, and none is taken on those runs.
- A reader who leaves before any server time arrives drops the hold; a later restore then counts as before
  (the stated limit: the first frame or response states a time within seconds of a connection).
- Pinned by `serverClock.test.ts` (hold, one wake, cancel, a throwing waiter, blocked then moves), `heldReadController.test.ts` (a hold taken as A and left after a switch or sign-out, leave, unblocked cancels the wake) and
  `restoreUnreadCount.test.ts` (a held read is not re-badged; released, it is; another conversation is not
  held).

## See also

- [chat-read-state](chat-read-state.md), [demo-mode](../demo-mode.md#the-demo-states-a-server-time-or-a-read-can-never-stick-2026-12-20)
