# Chat search

Purpose: how searching inside a conversation works (the search bar, what a hit is, how the text is folded and highlighted), plus how a tap in the attachments tab reaches its message and how the connection pass keeps its log short. It is not the sidebar's universal search (see [universal-search](../universal-search.md)) and not the thread scroll machinery (see [chat-thread-scroll](chat-thread-scroll.md)).

## What this is / where the code is

| What | Where |
| --- | --- |
| The search bar, matcher, match list, jump | `frontend/src/lib/components/chat/ChatArea.svelte` (`openSearch`, `closeSearch`, `refreshSearchMatches`, `jumpSearch`, `onSearchKeydown`, `inMemoryMatches`) |
| The search toggle and its focus return | `frontend/src/lib/components/chat/ChatHeader.svelte` (`focusSearchToggle`) |
| The ONE hit predicate | `frontend/src/lib/utils/chat/threadSearch.ts` (`isSearchHit`, `channelSearchMatches`) |
| Stored-history search of a group or DM | `MainChatPage.svelte` (`searchConversation`, passed to the thread as `onSearchAll`) |
| Channel history search | `frontend/src/lib/composables/useConversations.svelte.ts` (through `channelSearchMatches`) |
| The one fold, the highlighter map, the slug | `frontend/src/lib/utils/textFold.ts` (`foldForSearch`, `foldWithIndex`, `slugify`) |
| The highlighter | `frontend/src/lib/utils/chat/messageDisplay.ts` (`splitWithHighlight`), drawn by `frontend/src/lib/components/messages/MessageTextBody.svelte` |
| Sidebar search (ranking, message index) | `frontend/src/lib/search/` (`rank.ts`, `localMessageIndex.ts`) |
| Attachments tab | `ConversationMediaPanel`, `MainChatPage.openMessageFromPanel`, `ChatArea.jumpToMessage` |
| The connection pass | `frontend/src/lib/mls-client/initializeConnection.ts`, `frontend/src/lib/utils/chat/historyReconcile.ts` |

## The search bar

The bar is part of `ChatArea`. A query shorter than two characters (after folding) clears the match list. Otherwise `refreshSearchMatches` asks `onSearchAll(conversationId, foldedQuery)`, which returns the ids found in the local store for a DM or a group. It returns `null` for a channel, whose messages are not persisted locally; the thread then falls back to the loaded window (`inMemoryMatches`) and sets `searchLimitedToLoaded` so the UI says the result covers only what is loaded.

- Matches are held newest first. `onSearchAll` answers oldest first and the list is reversed, so the counter's "1" is the match nearest the bottom.
- When the list for the current term is known, `refreshSearchMatches` ends by calling `navigateToMessageEnsureLoaded(searchMatches[0])`: typing lands on match 1. A newer keystroke bumps `searchSeq`, and a superseded call returns before it moves the view. No timer is involved.
- Up arrow and Shift+Enter go to OLDER matches (the counter rises); down arrow and Enter go to NEWER ones (the counter falls and wraps from 1 to the oldest). An unloaded match pages older history in through the same path as a search hit.
- `openSearch` sets `showSearch`, calls `flushSync()` so the input is mounted in the tap's own call stack, then focuses it.
- Escape or the toggle calls `closeSearch`, which resets the search and calls `ChatHeader.focusSearchToggle()` to put the focus back on the magnifier.

### What a failed search leaves behind

Two failure branches collapse onto values the happy path returns on purpose:

| Branch | On failure it becomes | Which also means |
| --- | --- | --- |
| `onSearchAll` throws | `ids = null` | "this is a channel, use the loaded window" |
| `onRequestOlderFromPeers` throws | `'unavailable'` | one of the three answers that call returns deliberately |

The UI collapses each pair, which is correct: there is one thing to tell the user either way. The log keeps them apart: both branches `console.warn` with the conversation (first 8 characters of its id) and, for the search, how many loaded messages the fallback looked at. Without those lines a report of "search finds nothing" leaves no trace of whether the query ran, threw, or ran over a truncated corpus.

## What counts as a hit

`isSearchHit(message, foldedQuery, previewText)` is the ONE predicate of every in-thread search. A deleted row has no text and never matches. A system row (a membership line, a device-added line, an invitation card) never matches either: it is drawn by the app and written by nobody. It is recognised by type through `isSystemRow` (the system sender, or the `isSystem` flag), never by its wording.

Three paths call it: a group's stored history (`MainChatPage.searchConversation`), a channel's server history (`channelSearchMatches`), and the loaded-window fallback (`ChatArea.inMemoryMatches`). The sidebar's message index reaches the same rule through `LocalMessageIndex.indexableText`.

## One fold behind every search box

`textFold.ts` is the only place that removes case and accents. Everything that compares text for a search goes through it:

| What | Uses |
| --- | --- |
| The in-conversation matcher (`ChatArea`), the local-store matcher (`MainChatPage`), the store search (`useConversations`) | `foldForSearch` on BOTH sides |
| The highlighter (`splitWithHighlight`) | `foldWithIndex`, then slices the ORIGINAL text |
| The sidebar ranking and message index (`search/rank.ts`, `search/localMessageIndex.ts`) | `foldForSearch` on BOTH sides |
| The native-string guardrail's own comparison (`frontend/src/lib/mobile/nativeStrings.test.ts`) | `foldForSearch` |
| File and workspace slugs (`useChannelWorkspaces.svelte.ts`, `qrCode.ts`) | `slugify(label, maxLength?)` |

### The highlighter works from a map

Folding does not preserve length: a precomposed accented letter folds one character to one, but the same letter written as a base letter plus a combining mark folds two to one, and one string can hold both spellings. An offset found in the folded text and used against the original is wrong by the number of accents before it.

`foldWithIndex` therefore returns `sourceIndex`, mapping each folded character to the offset it came from, plus an end sentinel so a match running to the last character has an addressable end. `splitWithHighlight` finds in the folded text and slices the original, with two cursors. It walks code points, so an emoji is one unit and never two halves of a surrogate pair.

### Slugs

`slugify(label, maxLength?)` is the single slug function, so one name always slugs the same way. With `maxLength` it trims separators AFTER truncating, so a cut that lands on a `-` leaves no trailing one.

## Sidebar search also offers members with no conversation

While words are typed in the Discussions field, a people section under the conversation rows lists matching members who have no direct conversation (never the reader, an existing DM peer, or a blocked account). A tap starts the DM through `Sidebar`'s `handleStartDirect`, the same path as the "+" panel's `onAddContact`; a refusal is a toast. The mechanism is in [universal-search](../universal-search.md#people-with-no-conversation-yet-and-the-gap-under-the-field-owner-2026-12-09).

## An attachments tab item opens its message

In `ConversationMediaPanel` the primary tap of a media tile, a link row or a file row calls `onOpenMessage(messageId)`. `MainChatPage.openMessageFromPanel` closes the side panel (a phone's overlay, a desktop's third column) and calls the thread's exported `ChatArea.jumpToMessage`. That is the same path as a search hit: `navigateToMessageEnsureLoaded` pages older history in until the message is held, then scrolls to it and outlines it with `chat-message-jump-highlight`.

- One store read comes first (`onMessageStored`, then `isMessageStored`, then `getMessage`): a message the store no longer holds is reported at once, with no paging.
- A stored message is reached by contiguous paging that ends by proof (the message is held, or the store is exhausted), with no page cap. The memory cost is the distance to the message; a window around it would need a newer-than store read and a gap-aware thread.
- One jump in flight: a second tap on the same message joins it, and a tap on another message retires the first at its next page (`outsideJumpSeq`).
- A message not held (deleted, never stored here) or never yielded by exhausted history gives the toast `chat_attachment_message_gone` and a `Log.w` line from `chat.jumpToMessage`. A reader who left the thread meanwhile gets neither.
- Opening the file or link itself is the secondary control of each item: an expand button on a media tile (the lightbox), an external-link button on a link row, a download button on a file row.

## The connection pass stops on a fact and counts instead of listing

After a connection, `initializeConnection` runs one reconciliation pass over the groups (`reconcileAllGroups`), asking peers for history.

- A pass does not outlive its connection. `reconcileAllGroups` takes a `stopReason` callback, read before each group is asked; `initializeConnection` supplies "the app went to the background" (`BACKGROUND_STOP`) and "offline or server unreachable". Elections that fail after the app is paused would otherwise be reported as the server being unreachable (see [the suspension](../offline-and-weak-network.md#a-request-the-suspension-cut-is-not-a-server-failure)).
- A group not asked is owed: the audit discharges only the groups a probe really left for.
- `reconcileGroupOutcome` answers `asked`, `no-peer`, `unreachable` or `skipped`, and the pass counts them. `complete` is false when the pass stopped, when an election never left the device, on a failure, or when a group was coalesced.
- ONE pass line: `[HISTORY_RECONCILE] reconciliation pass stopped, <why> - ...` or `... pass complete - ...`, never both.
- A sweep cut short does not write the connection record, so the next connection sweeps again and restarts where it stopped: the groups already asked are kept per store (`history_open_sweep`), so the tail of a long list cannot starve. A group found unreachable on its own `OPEN_SWEEP_UNREACHABLE_ATTEMPTS` (3) times, counted only from passes nobody cut, stops holding the sweep open and stays owed by the audit.
- A pass stopped in the background is re-run once on the return to the foreground (`armForegroundRerun`); session teardown disarms it (`disarmForegroundRerun`). Only one pass runs at a time (`passInFlight`): a second caller awaits the first and runs again only if it was cut short.
- "No member online" is not logged per group in a pass: the pass line carries the count (`N with no member online`), and the group is still deferred for the peer-online edge. A single-group trigger keeps its own line.
- A skipped Graine roster pass is said once per key-group version (`skipSaid` in `frontend/src/lib/utils/graine/keyGroupConvergence.ts`); a pass that ran despite a record is always said.

## Rules in force

- **Never fold only the query**, because the defect then shows only on the accented text the app really carries. Owner: `textFold.ts`; tests: `textFold.test.ts`, `messageDisplay.test.ts`.
- **Never map a folded offset to the original by assuming equal length**, because combining marks change it. Owner: `foldWithIndex` / `splitWithHighlight`.
- **Never add a second slug or accent-removal implementation**, because three character sets for one idea made one name slug two ways. Owner: `slugify`.
- **Never decide a system row by its wording**, because the wording is localised; use `isSystemRow` through `isSearchHit`. Test: `threadSearch.test.ts`.
- **Never let a failed search or scrollback ask map onto a deliberate answer without a log line**, because the two become indistinguishable at every consumer. Owner: `ChatArea.svelte`.
- **Never move the view from a superseded query**, because a keystroke whose list is still computing would jump to a stale match; guard with `searchSeq`, not a timer.
- **Never focus the search input from `tick()` or a timeout**, because iOS raises the keyboard only for a focus made inside the gesture. Owner: `openSearch`. Test: `ChatArea.search.svelte.test.ts`.
- **Never cap the paging of a jump to an old message**, because any cap answers "gone" for a message that exists beyond it.
- **Never list one log line per group for an identical outcome**, because hundreds of identical lines bury the pass. Owner: `historyReconcile.ts`.

## How to verify

- `ChatArea.search.svelte.test.ts` (bar, directions, focus, Escape), `threadSearch.test.ts` (system rows), `textFold.test.ts`, `messageDisplay.test.ts` (highlighter), `localMessageIndex.test.ts`.
- `ConversationMediaPanel.openMessage.svelte.test.ts` and `ChatArea.messageJump.svelte.test.ts` (attachments jump, gone toast).
- `historyReconcile.test.ts` and `initializeConnection.test.ts` (stop reason, single pass line, counts).
- A search that finds nothing: look for `[ChatArea] full-history search FAILED`.
- Owed on a phone: tap an old file, link and photo in a long conversation on Android and iOS and read the landing.

## See also

- [chat-thread-scroll](chat-thread-scroll.md) (landing and render window), [chat-history-pooling](chat-history-pooling.md) (history between devices), [chat-conversation-list](chat-conversation-list.md), [chat](chat.md) (index).
- [universal-search](../universal-search.md), [offline-and-weak-network](../offline-and-weak-network.md).
