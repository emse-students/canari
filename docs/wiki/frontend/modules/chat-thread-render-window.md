# Chat thread render window: entry, widen, return, short-thread fill

Purpose: how many message groups the open conversation mounts, and which code moves the window. The pane's scroll
anchoring, glide and keyboard rules are in [chat-thread-scroll.md](chat-thread-scroll.md); the window arithmetic is
`frontend/src/lib/utils/chat/renderWindow.ts`, its caller is `ChatArea.svelte`.

## The render window

`ChatArea` renders `messageGroups.slice(start, end)`, never the whole thread. Constants: `INITIAL_RENDER_GROUPS` 60,
`RENDER_GROUPS_STEP` 140 (a page toward older), `ENTRY_FIRST_FRAME_GROUPS` 20, `ENTRY_MIN_FILL_STEP` 4, `ENTRY_WIDEN_STEP` 10,
`NAVIGATE_CONTEXT_GROUPS` (60 + 2 x 140, history opened above a jumped-to message).

- `windowStart` is state that pagination writes; the read side clamps it against the current group count on every render
  (`clampWindowStart`, via `resolveRenderWindow`). **A non-empty list always yields a non-empty window.**
- **The end of the window is the end of the list.** The window only grows upward (`stepWindowOlder`), so the newest row is mounted at
  every instant and nothing removed needs a scroll correction.
- **The window gives its rows back at the live end** (`returnedWindowStart`, called from `measureScroll`): when a scroll leaves the
  pane pinned to the end and the window is wider than the entry size (60), `windowStart` returns to the entry start. **Invariant: rows
  are released only while the rows that stay still span the pane plus `ENTRY_OVERFLOW_PX`** (`measureKeptContentPx`, the rows' own
  rects as `fillStart` measures). After a release the short-thread fill's predicate (`scrollHeight <= clientHeight`) is false, so
  the fill and the return can never both act (no widen/shrink ping-pong on a tall pane, a large font or one-line rows, where
  nothing is released), and the viewport lies wholly inside the kept rows. Only rows ABOVE the viewport go and the pane is pinned, so
  the growth observer follows and no `scrollTop` is compensated; the end never moves. Never during `entering`, `entryWidening` or an
  older load. Bound: a reader who came back holds at most 60 groups whatever the thread length. Pinned by `renderWindow.test.ts`
  (including the fill predicate) and `ChatArea.entryWindow.svelte.test.ts`. Not done: shrinking while the reader stays above the
  bottom ([backlog](../../backlog.d/chat-thread-window-reader-far-up.md), 1.12.7). Reading owed on a device (Safari).
- **An entry mounts 20 groups, then widens**, in this order:
  1. `awaitingEntry` (entry key differs from `lastConversationKey`) makes the window the entry frame from the first render of a mount or
     switch, before the entry effect has run. The list stays hidden (`hideDuringEntry`) until pinned.
  2. `fillViewportThenPin` (up to 4 passes) widens only by the rows the measure says are missing (`fillStart`, aiming `ENTRY_OVERFLOW_PX`
     = `OLDER_TRIGGER_PX` 80 + 40 of overflow, so the reveal's own scroll does not paginate); the 4th pass takes the full 60.
  3. It pins (`scrollToBottomSettled`), then in ONE flush sets `entryWidening = true` and `entering = false`.
  4. `widenEntryWindow` completes the 60 after the first frame, 10 groups per task with a yield between, waiting out a finger on the pane.
  While `entering || entryWidening` the window floor stays 20. `entryEpoch` lets only the latest entry's fill and widen go on.
- Late content is followed, not waited for: there are no timed re-pins. Growth while `entering` or a catch-up runs re-runs the entry
  pin (`repin-entry`), which only ever lowers the start.
-
  same hidden frame and widen.

## A short thread sits against the composer and asks for its past at entry

- Layout: `app.css` gives the scroller's first child `margin-top: auto`, so free space goes above a short thread and is zero once it
  overflows.
- Why a fill: a pane its thread does not fill cannot scroll, so the older trigger in `measureScroll` (`scrollTop < OLDER_TRIGGER_PX`
  with `scrollHeight > clientHeight`) never fires.
- After the widen, `armShortThreadFill` arms an effect that asks `loadOlderGroups('fill')` for one more page whenever the state it
  reads moves (a load ending, `storePagesRead`, `paneHeight`, the window stepping, `scrollbackState` back to `idle`) while the pane is
  short and a source can bring something.
- It ends because nothing moves, never on a count or clock; a pane with no height is never paged. Two facts stop it for the entry: the
  store throws (WARN), or answers "more" without moving its cursor.
- The fill is silent: spinner and scrollback banners show only for a load the reader asked (`olderAskedBy`). `loadOlderGroups` writes no
  `scrollTop`: the row anchor keeps the reader's place.
