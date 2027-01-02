# Chat thread chrome and gestures

**What this is / where the code is.** The conversation's visible shell and its touch behaviour: glass header and "+" in `frontend/src/lib/components/chat/` (`ChatHeader`, `ChatArea`, `ChatComposer`), message gestures in `components/messages/` and `utils/` (`messageSwipeReply`, `tapDisambiguator`), `actions/swipeBack.ts`, the viewer in `ConversationMediaViewer`, the tab signal in `stores/tabIndicator.ts`, keyboard media in `utils/keyboardMedia.ts`.

Purpose: how the open conversation looks and answers a finger in the phone apps and on the web (glass header, composer "+", profile links, swipes, taps, typing row, day pill, jumps, media viewer, reaction failure toast, tab unread signal, Android keyboard media). It is not the scroll engine ([chat-thread-scroll.md](chat-thread-scroll.md)), the composer's contents ([chat-composer.md](chat-composer.md)) or the attachment menu and GIF panel ([chat-gif.md](chat-gif.md)).

## Where it lives

Paths are under `frontend/src/lib/` unless stated.

| Concern | Files |
| --- | --- |
| Glass chrome, header, menu | `mobile/glassChrome.ts`, `components/chat/ChatHeader.svelte`, `components/shared/GlassMenuButton.svelte`, `mobile/nativeGlassPiece.svelte.ts`, `ChatArea.svelte`, `ChatComposer.svelte`; CSS in `frontend/src/app.css` |
| Profile links, reader position | `utils/users/profileHref.ts`, `absentUsers.ts`, `components/shared/ProfileLink.svelte`, `utils/chat/scrollAnchors.ts` |
| Swipes, taps, sheet | `utils/messageSwipeReply.ts`, `utils/tapDisambiguator.ts`, `utils/viewerGestures.ts`, `components/messages/MessageBubble.svelte`, `MessageMobileActions.svelte`, `actions/swipeBack.ts` |
| Typing row, day pill, jump | `components/chat/ChatTypingBubble.svelte`, `utils/chat/composerHeight.ts`, `utils/dates.ts`, `utils/chat/stickyDate.ts`, `utils/chat/scrollToMessage.ts` |
| Media viewer | `components/chat/ConversationMediaViewer.svelte`, `components/shared/MediaLightbox.svelte`, `utils/chat/viewerSequence.ts` |
| Reaction failure, tab signal | `composables/useChannelWorkspaces.svelte.ts`, `utils/chat/salonOwed.ts`, `mls-client/mlsDeliveryApi.ts`, `stores/tabIndicator.ts`, `utils/tabTitle.ts` |
| Keyboard media | `utils/keyboardMedia.ts`, `frontend/src-tauri/patches/wry/src/android/kotlin/RustWebView.kt`, `.../gen/android/app/src/main/java/fr/emse/canari/KeyboardMediaBridge.kt` |

## The glass chrome (phone apps only)

`usesGlassChrome()` is the one predicate: the iOS and Android apps wear the glass chrome, the website keeps its classic header and composer at every width, a phone browser included. `ChatHeader`, `ChatArea` and `ChatComposer` read it. The glass layout applies at phone width (`@media (width < 48rem)`); the desktop header has no back button and keeps its icon row.

- **Header.** Three glass pieces (`.chat-header-phone`): back, a centre pill (avatar and name), and a `GlassMenuButton` that grows into the actions: calls when their handlers are given, members, media, search, settings (in "Mes notes" a delete entry replaces settings). Same actions, same conditions as the desktop row (`ChatHeader.phoneMenu.svelte.test.ts`). The pill hugs its content, is centred and truncates only on real overflow. Header and composer share `--chat-side-inset`.
- **One floating layer.** `ChatArea` puts header, search bar, polls and pinned triggers in `.chat-chrome-slot` and publishes its measured height as `--chat-header-height` (a `ResizeObserver`). In the apps (`.chat-glass-chrome` on the panel) the slot is `position: absolute`, the list reserves the height as `padding-top`, and `.chat-thread-banners` starts below it; on the website the slot stays in the flow.
- **A bubble under the header shows faded** behind the pills (the scroller's mask): a yellow shape beside the title is the reader's own message, not a second pill.
- **Polls and pinned bars** are small centred glass pills under the title pill, CSS only (`.chat-chrome-bar`, `.chat-chrome-panel`); the website and the wide layout keep opaque bars (`chatChromeBarsGlass.test.ts`).
- **iOS** doubles the back button, pill, menu and "+" with a native Liquid Glass button at the web piece's rect (`nativeGlassPiece`), the web piece staying as invisible geometry ([mobile](../mobile.md#the-conversations-native-glass-chrome)).
- **Composer "+".** In the apps the actions are one `GlassMenuButton` built from `addMenuItems` (picker entries, GIF, poll, each under its classic button's condition); no paperclip, poll or GIF button and no chevron fold (`appChrome = isMobileViewport && glassChrome`). The website keeps the paperclip (`attachMenuItems`), poll, GIF and the fold. Menu contents: [chat-gif.md](chat-gif.md).
- **`GlassMenuButton`**: a round glass button whose portalled panel scales out of its corner, placed by `bindFixedPopover`; an on/off entry is a `menuitemcheckbox`; the `plain` variant is the same menu without glass.

## Profile from a conversation

Three entry points, all real `<a>` links (a labelled button for the glass pill), built by `profileHref` and drawn through `ProfileLink` for avatars:

- A message: the sender's avatar (received, last of a run) and, in a group, the name above it (`data-profile-link`, `data-sender-profile-link`). Both stop the click so the bubble's tap, long press and reactions are untouched. Own messages carry neither.
- Members lists (`ChatGroupPanel`, `ChannelMembersList`): the avatar joins the name; hrefs come from ids alone.
- A direct header: on desktop the peer's avatar and name link; on the phone the centre pill opens the profile (`openPill`, `peerLinked`) and settings stay in the menu. A group, salon, "Mes notes" or absent peer keeps the pill as the settings opener.

`isAbsentUser` is a reactive set filled when the name lookup learns the server answered 404 or deleted; `false` means "not known gone". A link drawn earlier is withdrawn when the answer lands. Test: `ChatProfileEntryPoints.svelte.test.ts`.

## The reader's position across a profile

The chat route unmounts on navigation, so the thread saves where the reader stood, with no clock and no scroll listener:

- `ChatArea`'s `beforeNavigate` (DOM still mounted), for a navigation to another pathname that is not a page unload, calls `measureReaderPosition`: `{ messageId, windowStart, offsetPx, lastMessageId }`, the first mounted row ending below the top of the visible thread. `onDestroy` commits it; a cancelled navigation commits nothing. A reader at the bottom or still entering saves nothing.
- At each entry `decideEntryAnchor` erases every other conversation's anchor, declines the restore when the newest message differs (`newer-messages`), and takes the anchor only once the entry has its groups. `resolveEntryAnchor` (pure) answers `restore` or `bottom`; a restore runs `restoreEntryAnchor` in place of `fillViewportThenPin`.
- A stale anchor (message gone from a settled list, row not mounted) falls back to the usual entry with one `Log.w('chat.anchor', ...)` line.
- In memory only; `clearConversationAnchors` runs at sign-out and in both account-erase paths.

Tests: `scrollAnchors.test.ts`, `ChatArea.scrollAnchor.svelte.test.ts`.

## Gestures on a message

| Gesture (phone) | Result |
| --- | --- |
| Drag toward the thread centre | Reply (`messageSwipeReply.ts`: lock 8 px, trigger 56 px, max 72 px) |
| Drag away from the centre | Nothing: `replySwipeDragOffset` returns `null` |
| Single tap | Toggles the info panel (time, readers) |
| Double tap | One heart, nothing else |
| Long press | The action sheet (`MessageMobileActions`) |
| Edge swipe right | Back (`swipeBack`) |

**Reply swipe.** `canStartReplySwipe` requires a coarse primary pointer (`isCoarsePointerDevice`), a non-mouse event, a live non-system message and a reply handler; the bubble re-reads the capability on mount and on change. The hint icon sits inside the bubble's footprint, behind it (`z-0`), on the edge the bubble leaves (`left-1` received, `right-1` own), arrow mirrored, so the bubble uncovers it. Tests: `messageSwipeReply.test.ts`, `MessageBubble.swipeReply.svelte.test.ts` (real pointer and touch events).

**Tap versus double tap.** `createTapDisambiguator` arms ONE timer of `GESTURE.DOUBLE_TAP_MS` (250 ms); a second tap within `GESTURE.DOUBLE_TAP_SLOP_PX` (50 px) cancels it and runs the double action alone. The bubble waits only where a second tap changes the answer (`heartOnDoubleTap`: a phone, a live message, `onReact` wired); `MediaLightbox` (tap toggles the chrome, double tap zooms) uses the same helper. Edges:

- A second tap too far away replaces the pending one (the single runs once, for the newer tap).
- `quietAfterDouble` (bubble only) ignores a third quick tap after a like.
- A long press or its `contextmenu` cancels a pending tap,.
- `tapBelongsToInnerControl` drops clicks that land in a nested link, button, form control or `role="button"`.

Tests: `MessageBubble.doubleTap.svelte.test.ts`, `MediaLightbox.videoTap.svelte.test.ts`, `tapDisambiguator.test.ts`.

**Action sheet.** A quick-reaction strip (`role="group"` named `msg_react_label`, each emoji a 44 px button named `msg_react_with_emoji` with `aria-pressed`) above ONE row of icon-only actions from one `actions` list (aria-label and title carry the name): at most seven, each `flex-1` and 44 px tall, never wrapped or scrolled.

**Edge swipe back.** `swipeBack` arms only when a touch starts inside the left edge zone (28 px) and commits at 90 px. It does not arm on:

- `button, a[href], [role="button"]`;
- `[data-swipe-reply]` (a received bubble owns a rightward drag) or `[data-swipe-back-off]`;
- a live text selection.

A `touchcancel` (Android's system back) resets tracking. The commit closes what is on top (menu, sheet, side panel) before the conversation. Test: `swipeBack.test.ts`.

## The typing row

`ChatTypingBubble` is an incoming row inside the scroller: the same avatar column (`min-w-8`), `--bubble-in` fill and `--radius-bubble` corner as a received message, three bouncing dots. It grows the pane like any row, so the follow observers handle it with no special case. One bubble however many people type: up to three avatars, then a `+N` chip.

The wrapper `.chat-typing-indicator` is permanent, `role="status" aria-live="polite"`, with the `{#if}` inside; the localized prose is `sr-only` (clipped, still rendered). The cross-client rig reads the class (`tools/cross-client-harness/state.mjs`, `archive/type.mjs`). It carries the thread's trailing space (`pb-4`) because it is always the last row.

`publishComposerHeight` publishes the footer's height without its bottom padding as `--chat-composer-height`; the thread's `padding-bottom` adds the floor (`--chat-composer-floor`, `max(0.75rem, safe-area-inset-bottom)`) and the keyboard's room in CSS. It observes the `border-box` and publishes on the next `requestAnimationFrame`. Test: `composerHeight.test.ts`.

## Day label and pill

`formatDayLabel` (`utils/dates.ts`) is the only implementation, called by `groupMessages` for each `date_separator` through one `dayLabeler` per pass: today and yesterday (`chat_day_today`, `chat_day_yesterday`), then the weekday alone up to six days back, then day and month, with the year only when it is not the current one (`Intl` in the Paraglide locale); a future day never gets a bare weekday. The pill reads its text off the separator's `data-chat-date-separator`.

The pill is the last row of `.chat-thread-banners` (centred by `align-self`, capped at thread width minus a gutter, below any catch-up banner). `updateStickyDateIndicator` measures from the top of the visible thread (the banner column, not the scroller's box); `floatingDateIndex` (`utils/chat/stickyDate.ts`) returns `null` while the separator it would name is still on screen below the banner. It shows while scrolling and hides 1.4 s after. Its surface is glass (`.glass-chrome` tokens); `stickyDatePillGlass.test.ts` reads the rule.

## Jump to a message

Every jump (pinned banner, poll banner, reply quote, search hit, notification deep link, attachments tab) ends in `navigateToMessage`:

1. A target outside the render window opens the window around it. `navigateToMessageEnsureLoaded` first pages older history in until the message is held, ending by a proof (store exhausted, conversation changed, a newer jump took over), never a page count.
2. `scrollMessageIntoList` centres the target with `container.scrollTo` on the list alone, `behavior: 'auto'`.
3. `chat-message-jump-highlight` (removed after 1.8 s) goes on the `data-message-bubble` element inside the row so the outline follows the bubble's own corners; a row with no bubble (system notice, invite card) carries the class itself.

Tests: `scrollToMessage.test.ts`, `ChatArea.messageJump.svelte.test.ts`.

## The media viewer

`ConversationMediaViewer` takes a list and the key to open on; the "Medias" panel and `MessageMediaRenderer` both use it. Arrows, horizontal swipe and Left/Right belong to `MediaLightbox` (shared with posts), as do rotation and fullscreen ([screen-orientation](../screen-orientation.md)).

- The sequence is what the client already holds: `MainChatPage` provides one loader (`provideChatMediaSequence`, a context) over the panel's local read (`loadSharedContent`). `buildViewerSequence` orders oldest first and drops a CanaReel sent in the chat, media past its expiry hint, media with a `purgedAt` (a `410` met), and deleted messages. The key is `messageId:mediaId`.
- It opens at once on the bubble's decrypted URL (`known`, never released by the viewer), then gains neighbours by key with no remount and no second history entry.
- `viewerBounds`: no wrap-around. The next item replaces the player (`{#key}`), which stops a video. The panel's grid stays newest first.

Tests: `viewerSequence.test.ts`, `ConversationMediaViewer.svelte.test.ts`.

## A reaction that fails

`toUiActionError` maps an action error to one toast sentence. A seal refusal is `GraineSealUnavailableError` (with a `reason`), answered by type through `sealUnavailableMessage`. The nameless last arm (not an API error, not transport) logs `console.error('[CHANNEL] <action>: unclassified failure', error)`. `MlsDeliveryApi.postApplicationMessage` turns a `fetch` rejection into `DeliveryUnreachableError` (a transport failure; Tauri's `plugin-http` rejects with a bare reqwest string), which `isRetryableLoadError` reads, so the toast is the network sentence; an `AbortError` is not it.

`toggleChannelReaction` flips the pill first, with the same `at` the frame carries. On failure, if `nothingLeftTheDevice` holds (a seal this device cannot make, a salon not loadable, a refusal status below 500) it applies the inverse frame at a later `at`, locally and never sent; otherwise the pill stays. Reactions in general: [chat-envelope-and-events.md](chat-envelope-and-events.md).

## The tab unread signal

`stores/tabIndicator.ts` is the ONE writer of `document.title` and the page's icon links, and needs no permission.

- The root layout calls `startTabIndicator` and publishes the total (`setTabUnread`, from `utils/unreadTotal.ts`, see [chat-unread-counts.md](chat-unread-counts.md)).
- The title is a pure render of `(base, unread, bell)`: `formatTabTitle` returns a whole title from an undecorated base (`(3) Title`, `99+` above `TAB_COUNT_CAP`; a ringing call's bell outranks a count).
- A `MutationObserver` on `<title>` adopts any change this module did not write as the new base.
- The favicon badge is one red dot (`#ef4444`) drawn once on a canvas and cached.

Tests: `tabIndicator.test.ts`, `tabTitle.test.ts`.

## Android keyboard media (commitContent)

The soft keyboard commits a GIF, sticker or image through the focused editor's `InputConnection.commitContent`. The native `KeyboardMediaBridge` wraps the WebView's input connection to advertise image MIME types (gif, png, jpeg, webp) and dispatches a `canari-keyboard-media` event `{ mime, name, data }` (base64), or `{ error: 'too-large' | 'unreadable' }` with no data (over 12 MiB, empty, failed read). iOS has its own bridge and the same event.

The one hook, `RustWebView.onCreateInputConnection`, is in the vendored wry TEMPLATE (`CANARI PATCH`), never in `gen/android/.../generated/RustWebView.kt`, which wry's `build.rs` rewrites on every Android build. The bridge logs `KeyboardMedia: input connection wrapped...` once per process: the line that says the hook is live. `.github/scripts/tests/android-keyboard-media-hook.test.mjs` (in `make test-ci-scripts`) fails if the template or the generated copy loses the override, stops returning the bridge's wrapper, or the bridge stops offering `image/gif`.

One dispatcher routes the event (`utils/keyboardMedia.ts`): the root layout installs one window listener (`installKeyboardMediaDispatcher`), a composer registers with the `keyboardMediaTarget` action, and the event goes to the innermost registered element containing the focused element:

| Focus | Result |
| --- | --- |
| `chat` (`ChatComposer` footer) | attached through `onFilesSelected`, the picked-file path |
| `chat`, attachments locked | refused by the composer, which says so itself (`said`) |
| `chat-edit` (same footer, editing) | refused: toast `keyboard_media_refused` |
| `comment` (`CommentComposer`) | staged through `stageMediaFile` |
| `post` (`CreatePostForm`) | added through `addFiles` |
| any other focused field | refused: same toast, one `KeyboardMedia` line naming the surface |
| no focused field | nothing attached, one line, no toast |

An unreadable payload or native error toasts `keyboard_media_unreadable`, after the same focus rule.

## Rules in force

- **One predicate (`usesGlassChrome`) decides the phone-app chrome**, because components that disagree draw a glass header over a classic composer.
- **The phone menu lists the desktop row's actions under the same conditions**, because two lists drift (`ChatHeader.phoneMenu.svelte.test.ts`).
- **The floating layer passes touches through except on its controls and surfaces**, because the gaps between glass pieces are the thread.
- **No profile link for a known-absent account; a link click never reaches the bubble under it**, because the page would be empty and the bubble's tap and long press keep their meaning.
- **A saved reader position is decided by facts, never a clock, and serves the immediate return only**, because the newest message id says whether it still holds (`resolveEntryAnchor`).
- **A late merge must not pin the bottom while a restore is in flight**, because that drops the restore (`restoringEntry`).
- **A gesture's eligibility predicate lives in the tested module**, because a gate private to a component can silently never run (`canStartReplySwipe`).
- **An outward drag moves nothing**, because reacting is the long press and the double tap.
- **A double tap likes and does nothing else**, because a single tap that fires at once flashes the readers' panel under every heart (`tapDisambiguator`, `heartOnDoubleTap`); one helper serves bubble and viewer so two timers cannot drift.
- **The edge swipe never arms on an interactive element or a bubble's own drag**, because after about 10 px of drift the browser cancels the click yet 90 px is not reached, and a reply swipe would also close the thread (`swipeBack.test.ts`). Its predicate stays local, not `swipeNavigation.ts`'s `shouldIgnoreSwipeTarget`, because the whole-screen tab swipe needs the opposite answer.
- **The typing row stays a thread row and `.chat-typing-indicator` stays permanent**, because a strip over the composer hides the last message and a live region must exist before it is filled.
- **The composer height is published from the `border-box`, a frame later, without its floor**, because padding and keyboard changes would otherwise leave the last row under the composer.
- **The pill reads the separator's own label**, because a second formatter would disagree with it.
- **The pill is measured from the visible thread top and hidden while its separator is visible**, because otherwise it names the previous day or draws the same day twice.
- **A jump scrolls the list container only, instantly**, because `scrollIntoView` moves every scrollable ancestor (the page header slides away) and a smooth scroll is cancelled by the growth observer's plain `scrollTop` write when the closing chrome moves the rows (`scrollToMessage.test.ts`).
- **The viewer sequence is local and never wraps**, because a fetch inside a swipe would stall it and a wrap jumps across the whole conversation.
- **Classify a failure at the throw, never by its message**, because only one call site would read the sentence (`GraineSealUnavailableError`, `DeliveryUnreachableError`).
- **An optimistic reaction is rolled back only when nothing left the device**, because after a 5xx peers may hold the frame and unflipping would disagree for good.
- **`tabIndicator` is the only writer of `document.title` and the title is derived, never edited**, because two writers saved and restored each other's prefix and an accumulated prefix cannot be told from another source's title.
- **The Android keyboard hook lives in the wry template, never in `generated/`**, because a build rewrites `generated/` and drops it silently (`android-keyboard-media-hook.test.mjs`).
- **Keyboard media goes only to a registered composer holding focus**, because Android offers the GIF tab in every field and iOS fires the event for the app's own pasteboard write: an unwired field refuses visibly, a copy with no focused field says nothing (`keyboardMedia.test.ts`).

## How to verify

- The tests named above (`make test-frontend`) and `make test-ci-scripts`.
- Log tags: `chat.anchor`, `chat.jumpToMessage`, `MESSAGE`, `[swipeBack]`, `KeyboardMedia`, `[TabIndicator]`, `chatHeader.openPill`.

## See also

[chat.md](chat.md), [chat-thread-scroll.md](chat-thread-scroll.md), [chat-composer.md](chat-composer.md), [chat-gif.md](chat-gif.md), [chat-read-state.md](chat-read-state.md), [chat-unread-counts.md](chat-unread-counts.md), [chat-envelope-and-events.md](chat-envelope-and-events.md), [mobile](../mobile.md), [design-reference](../design-reference.md), [keyboard-and-send-motion](../keyboard-and-send-motion.md), [screen-orientation](../screen-orientation.md).
