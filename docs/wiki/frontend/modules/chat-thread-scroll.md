# Chat thread scroll: anchoring, render window, keyboard, landing

Purpose: how the open conversation's message pane decides where it stands - stuck to the newest message, kept on a
row in history, or landing on an entry - and which code is allowed to move it. It is not the pane's chrome and gestures
([chat-thread-gestures.md](chat-thread-gestures.md)), nor the keyboard's layout and motion
([keyboard-and-send-motion](../keyboard-and-send-motion.md)).

What this is / where the code is: the pane is `ChatArea.svelte`; its judgements are pure functions in `threadAnchor.ts`; its
layout observers and glide are in `threadGrowthObserver.ts`; the window is `renderWindow.ts`; keyboard facts come from
`keyboardTransition.ts` and the iOS shell.

## Where it lives

| What | Where |
| --- | --- |
| The pane, its flag, the entry, the window, the effects | `frontend/src/lib/components/chat/ChatArea.svelte` (`isNearBottom`, `measureScroll`, `fillViewportThenPin`, `widenEntryWindow`, `loadOlderGroups`, the message effect, the keyboard effect) |
| Pure judgements (flag, growth answer, new-message answer, glide size, log lines) | `frontend/src/lib/utils/chat/threadAnchor.ts` |
| Growth observer, glide, the pane's only end-pin | `frontend/src/lib/utils/chat/threadGrowthObserver.ts` (`observeThreadGrowth`, `pinThreadToEnd`, `createThreadGlide`) |
| Render window arithmetic | `frontend/src/lib/utils/chat/renderWindow.ts` |
| Reader input | `frontend/src/lib/utils/chat/readerInput.ts` |
| Keyboard transitions | `frontend/src/lib/stores/keyboardTransition.ts` |
| Keyboard viewport numbers | `frontend/src/lib/stores/keyboardViewport.svelte.ts` |
| iOS shell keyboard facts | `frontend/src-tauri/gen/apple/Sources/canari/canari_ios.mm` |
| Last-visible-row measure | `frontend/src/lib/utils/chat/visibleRow.ts` (`lastRowAbove`, `BoxlessLedger`) |
| Short-thread layout | `frontend/src/app.css` (`.chat-messages-scroll > :first-child`) |
| What a drain window holds | `frontend/src/lib/utils/chat/bulkIngestAdmission.ts` (`bulkWindowHolds`) |

## How it works today

### One boolean says whether the thread sticks to its bottom

`isNearBottom` (`ChatArea.svelte`) is true while the reader is at the live end, false once they went up to read.

- It is the only input to every position decision: whether an arrival scrolls the pane or raises the unread pill
  (`unreadBelowCount`), whether growth below is followed, whether the keyboard moves the thread.
- "Pinned" is measured, never remembered: `isPinnedToBottom` (distance from the end under `THREAD_BOTTOM_SLACK_PX`, 120, about one
  message: a statement about intent, not jitter).
- Writers of the flag: `measureScroll` (once per animation frame from the scroll event via `handleScroll`, and once at a glide's
  end), the entry (true; false for a restored position) and `jumpToLatest` (true).

### What grows the pane, and the one answer

Four triggers feed one `follow()` closure in `observeThreadGrowth`, each the change itself: a `MutationObserver` on the scroller,
a `ResizeObserver` on every child (a medium settling is not a mutation), one on the scroller's own box (soft keyboard, resize,
side panel) and one on the composer band (its measured height is the scroller's `padding-bottom`, and `scrollHeight` includes
it, so composer growth and content growth are one number).

The quantity is the **reach**, `scrollHeight - clientHeight` (`threadReach`): a row, a reaction, a typing bubble, the composer
padding and the pane's box all move it. `threadGrowthResponse` answers:

| Answer | When | Effect |
| --- | --- | --- |
| `follow-bottom` | reader at the bottom (or entering), reach changed, growth or shrink | pin to the layout end |
| `hold-bottom` | reader at the bottom, reach unchanged | nothing, no anchor compensation |
| `keep-row` | reader in history, or an older page being prepended | keep the row at the top of the viewport in place (`anchorShift`, signed) |

While `isLoadingOlder` the answer is `keep-row`, except a box change under a reader at the bottom (`follow-bottom`). An entry
follows the bottom whatever the flag says. The observer sets `overflow-anchor: none`: one anchor mechanism, identical in every
engine. The anchor row is found among `[id^="msg-"]` by binary search (`firstRowBelow`). A reader in history is never moved by an
arrival; the pill counts rows below the last visible row (`lastVisibleAnchor`, `countUnreadBelow`).

### The glide, and the one writer of the end

An arrival under a reader at the bottom plays a glide: the pin is an instant `scrollTop` write, then the rows animate as a
transform from where they were to where they are (`--motion-thread-glide`), so the position is final from the first frame.
`appendGlidePx` returns the travel, or 0 for a plain jump:

- only a `rows` cause glides (not a box change, not an entry), never under reduced motion;
- only what grew **below the reader's top row** glides: travel = the pin's jump minus how far that top row moved in layout
  (`anchorMovedPx`). A prepend, a widen step or a row settling above the fold is a plain pin; a top row that left the document
  cannot be placed and jumps;
- a travel above half the pane (`GLIDE_MAX_SHARE_OF_PANE`) is a batch and jumps; one within `ANCHOR_ROUNDING_PX` (1) is rounding;
- a second arrival inside a glide starts from where the rows are drawn (`glideTravel`); one during a keyboard ride takes the ride
  off the rows and glides from its offset.

A transformed row counts in the scroller's overflow, so a pin made with a glide running would overshoot. Therefore
**`pinThreadToEnd(scroller, writer)` is the pane's only way to write its end**: it suspends the glide, writes the layout end, and
replays the glide at the same time and distance (or ends it once if the replay is refused). `ChatArea.scrollToBottom()` is
`placedAt(pinThreadToEnd(...))`; a pane no observer follows gets the bare write and a `Log.w`.

Every end of a glide (its `finish`, a suspend finding it past its end, the keyboard ride taking it off, a refused replay) tells
`onGlideEnd` once, from a microtask dropped if a new glide started. `ChatArea` answers with `measureScroll('glide-end')`: it revises
the flag and the day pill and never asks for older history, raises a pill, or writes `scrollTop`.



### How the flag is revised: only the reader leaves the bottom

`measureScroll` calls `scrollMeasurementResponse`, which returns `at-end`, `in-history` or `put-back`:

- A pinned pane keeps `true`. Otherwise a reader leaves the bottom only by moving **up from where the pane was last put, by
  anyone** (`stickToBottomAfterScroll`): the baseline is `lastMeasuredScrollTop`, which `placedAt` updates after every page write
 .
- **The engine's keyboard move is put back, and only it.** On iOS, WKWebView scrolls the pane to reveal the focused field with no
  finger on it. `put-back` needs three facts together: no reader input since the last placement (`trackReaderInput`: `touchstart`,
  `pointerdown`, `wheel`, `keydown`, a scrolling key with focus on the page, or `declare()` for a jump the reader asked for; lowered
  by `placed()` with no finger down, so a fling stays the reader's), a keyboard transition still moving and unspent, and the reach
  unchanged. A put-back spends its transition. Any other move up (VoiceOver, TalkBack, find-in-page, a key) lowers the flag.
- Both outcomes log once at INFO: `left the bottom with no finger on the pane: ...`, ending `the engine's keyboard move, put back at
  the end (put-back N of this pane, keyboard transition #T)` or `not a keyboard move of the engine, the flag falls (keyboard
  transition #T moving|at rest)`.

### Keyboard transitions: facts, never clocks

A transition starts once per keyboard open or close (iOS shell: also per height change while open), written only by
`keyboardViewport.svelte.ts`. It rests by a fact: in the Android shell and a browser, in the update that started it; in the iOS
shell, on `window.canariKeyboardAtRest`.

iOS shell contract (`canari_ios.mm`):

1. A show rests on `UIKeyboardDidShow`, a hide on `UIKeyboardDidHide`; `DidChangeFrame` rests only a height change while open. The
   observers register after WebKit's own, so WebKit's reveal has started when ours runs.
2. The rest is told after a screen-update proof, so the page hears it after it measured the reveal's scroll; a newer change drops a
   rest still waiting (`g_keyboardChangeSeq`, `g_keyboardShowSeq`).
3. `UIKeyboardWillShow` starts a transition (`window.canariKeyboardShows`) even with no WebView resize (the app returning with the
   keyboard up), so the return's reveal is classified.
4. A rest needs two facts: the keyboard at rest AND the WebView's frame for it landed (`noteKeyboardFrameAwaited`,
   `noteKeyboardFrameLanded`); a rest heard first is held, with a WARN.



### Keyboard effects on the thread

- Focusing the composer goes to the end from any distance (the `_composerFocused` effect, which also calls `readerInput.placed()`).
- `keyboardChangeResponse` answers `follow-bottom` for a keyboard **rising** for a focused composer when the reader is above the
  bottom (an Android WebView keeps the field focused after Back, so the next tap raises the keyboard with no focus event). A reader
  at the bottom belongs to the observer alone, and a falling keyboard moves only a reader at the bottom: also the observer's.
- Viewport numbers (`keyboardViewport.svelte.ts`): `isDoubleReport` reads an Android report whose visual viewport stands below the
  layout viewport by exactly what the layout gave up (a shape, not a height) as the layout height; `keyboardSafeAreaBottomOverride`
  pins `--safe-area-inset-bottom` to `0px` while an iOS keyboard is open; `keyboardFreeViewportHeight` writes
  `--keyboard-free-viewport-height` only while a keyboard shrank the layout viewport, and `app.css` derives `--media-max-height` from
  it (60 percent), so a chat photo keeps its height when the keyboard opens. The Android app does not resize the WebView: absent there.

### The render window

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
  bottom (backlog `boot-render-and-load-performance`). Reading owed on a device (Safari).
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

### A short thread sits against the composer and asks for its past at entry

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

### What an arrival does

`respondToNewMessage` is the only decision; the effect carries it out:

| State | Answer |
| --- | --- |
| entering | `repin-entry` |
| catch-up running (`isLoadingHistory` or `isCatchingUpMessages`) | `repin-entry` if `isNearBottom` or own message added, else `stay` |
| otherwise | `follow-bottom` if `isNearBottom` or own message added, else `stay` |

- A restore in flight is always `stay`.
- The window moves with the pane (`windowStart` before the pin), else the pin scrolls to the bottom of a slice without the arrival.
- `ownMessageAppended` means **composed here**: the newest message is own, carries a send `status` (set from the moment it is drawn;
  an arrival from this account's other device has none) and its id differs from the previous newest (an older page prepended is not an
  append).
- The new-message pin stays though the observer pins too: while an older page loads the observer answers `keep-row` and writes nothing.

A drain lands in the open thread once:

- The bulk-ingest window holds every arrival except a message this device composed (no frame) or a `soleWriter` notice
  (`bulkWindowHolds`), so an own message decrypted from a frame and an upgrade of a shown push preview wait for the close.
- The close changes the conversation's row once: one anchor decision per drain.
- Buffering and the banner: [chat-inbound-pipeline.md](chat-inbound-pipeline.md).

### Reading the logs: ADD_MSG selected against CHAT_VIEW

| Line | Meaning |
| --- | --- |
| `[ADD_MSG] Batch into "<id>": N added, M upgraded, selected=<bool>` (exported) | `selected` is whether it was the selected conversation at flush time (`ctx.selectedNow()`); `... Message upgraded: id=<id> selected=<bool>` is a shown row upgraded in place |
| `[CHAT_VIEW] <id8> messages N (hasNewMessage=.., response=..)` (debug, not exported) | once per change of the displayed count, `n/a` for a shrink, none on a switch |
| `[CHAT_VIEW] <id8> entry settled: pinned= isNearBottom= newestVisible= rows= fromBottom=` (INFO) | one per entry, after reveal and end of catch-up (`chatViewEntryLine`) |
| `[CHAT_VIEW] <id8> <edge>: scrollTop .. fromEnd .. pinned= isNearBottom= keyboard .. transition #T` (INFO) | one per edge: page hidden or shown, keyboard transition start or rest (`paneGeometryLine`) |

Reading: `selected=true` with no following count N+1 means the map-to-prop chain broke; N+1 with the row missing means rendering or
scroll (`windowStart`, the pin), not data flow; `selected=false` while the pane is open means selection and pane disagree.
line, `newestVisible=false` with `pinned=true` is a window defect; `pinned=false` with `isNearBottom=true` is a change the follow did
not answer.

## Rules in force

- **Never let a second code path write the pane's end.** Because a glide's transforms inflate `scrollHeight`, so a plain
  `scrollTop = scrollHeight` overshoots and the engine's clamp then reads as the reader leaving. Owner: `pinThreadToEnd`;
  `threadGlide.test.ts`, `ChatArea.scrollAnchor.svelte.test.ts`.
- **Never write `scrollTop` for a prepend (window step, widen, store page).** Because the observer's row anchor (or pin) is its one
  writer; a copy computed from pre-await heights undid a keyboard rise. `ChatArea.entryWindow.svelte.test.ts`,
  `threadGrowthObserver.test.ts` ("an older page prepended").
- **Only what grew below the reader's top row glides.** Because a change above the fold moves the reach like an arrival, and gliding
  it drew history crossing the screen. Owner: `appendGlidePx`; `threadAppendGlide.test.ts`.
- **A reader at the bottom is anchored to the bottom in both directions.** Because a shrink (a `svh`-capped photo under a keyboard)
  fell through to the row anchor and scrolled the pane up. Owner: `threadGrowthResponse`; `threadAnchor.test.ts`.
- **The flag falls only on a move up from where the pane was last put.** Because a shrink then regrowth in consecutive frames, measured
  before the observer's pin, read as the reader leaving. Owner: `stickToBottomAfterScroll`, `placedAt`;
  `threadGrowthObserver.test.ts` ("shrinks then grows back").
- **Put back the engine's keyboard move only when all three facts hold, once per transition.** Because "any move with no finger"
  would trap assistive scrolling and a repeating engine would loop. Owner: `scrollMeasurementResponse`;
  `threadGrowthObserver.test.ts` ("the engine keyboard move").
- **A keyboard transition starts and ends on facts, and an iOS rest needs the frame landed.** Because a transition left moving
  would put back a later assistive move, and an un-animated did-show precedes the WebView's resize. Owner: `keyboardTransition.ts`,
  `canari_ios.mm`; `keyboardTransition.test.ts`, `keyboardViewport.appReturn.test.ts`, `iosKeyboardRiseHandoff.test.ts`.
- **A glide's end re-measures and never raises a pill, asks for history or writes.** Because an end fires no `scroll` and mid-glide
  numbers are inflated. Owner: `onGlideEnd`; `ChatArea.scrollAnchor.svelte.test.ts`.
- **The read side clamps the window start.** Because a replaced shorter list left `windowStart` past the end and `slice` rendered
  nothing, silently. Owner: `clampWindowStart`; `renderWindow.test.ts`.
- **Until the entry effect runs, the window is the entry frame.** Because the first render otherwise mounts every group. Owner:
  `awaitingEntry`; `ChatArea.entryWindow.svelte.test.ts`.
- **"Mine" means composed here.** Because an own message from another device arriving in a flush pulled a reader in history to the
  bottom. Owner: `ownMessageAppended`; `ChatArea.scrollAnchor.svelte.test.ts`.
- **The entry fill is state-driven, silent, and stops on facts.** Because a count or clock is a guess, and a throwing or
  cursor-stuck store would be re-asked forever. Owner: `continueShortThreadFill`; `ChatArea.entryWindow.svelte.test.ts` ("short thread fill").
- **A row with no element must not steer the last-visible search.** Because a boxless row read as "below" hid every row after it.
  Owner: `lastRowAbove`, `BoxlessLedger` (every row root carries `msg-<id>`); `visibleRow.test.ts`.
- **`scrollToBottom` is instant, never smooth.** Because a smooth scroll's `scroll` events drop the flag mid-way.

## How to verify

- From `frontend/`: `bun run test` on `src/lib/utils/chat/` (`threadAnchor`, `threadGrowthObserver`, `threadGlide`,
  `threadAppendGlide`, `renderWindow`, `readerInput`, `visibleRow`), `src/lib/stores/` (`keyboardTransition`, `keyboardViewport*`),
  `src/lib/mobile/iosKeyboardRiseHandoff.test.ts`, and the component tests `ChatArea.scrollAnchor`, `ChatArea.entryWindow`,
  `ChatArea.messageJump`. Catch-up: `useMessaging.bulkIngest.svelte.test.ts`, `bulkIngestAdmission.test.ts`.
- happy-dom lays nothing out: these prove decisions, not frames; frames are read on a phone
  ([device-checks-ui](../../device-checks-ui.md)): a DM ending in photos with the keyboard up and down, a return from Home with the
  keyboard up, a short DM, an image arriving at the bottom. In the exported log expect one `entry settled` line with `pinned=true` per
  open and no `left the bottom with no finger` line during a keyboard rise.

## See also

[chat.md](chat.md) (index), [chat-thread-gestures.md](chat-thread-gestures.md) (day pill, jump, swipes),
[chat-inbound-pipeline.md](chat-inbound-pipeline.md), [chat-composer.md](chat-composer.md),
[keyboard-and-send-motion](../keyboard-and-send-motion.md), [media-frame](../media-frame.md), [mobile](../mobile.md),
[device-checks-ui](../../device-checks-ui.md).
