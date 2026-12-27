# Chat module

Purpose: the end-to-end encrypted messaging client: direct messages, groups, and the community channels (salons). This page is the index: what the module is made of and which page explains each mechanism. It does not repeat the mechanisms.

## What this is / where the code is

- Routes: `frontend/src/routes/chat/+page.svelte` (conversation list plus the open conversation), `frontend/src/routes/communities/+page.svelte` (the same page in community mode), `frontend/src/routes/c/join/` (accept a community invite link, then land in the joined channel), `frontend/src/routes/g/join/` (accept a group invite link).
- There is no per-conversation URL. A conversation is opened by publishing its id to `notifNav`, which is why a notification tap works from any route while a hand-written path does not.
- Components: `frontend/src/lib/components/chat/` (`ChatArea.svelte`, `ChatComposer.svelte`, `ChatMessageGroups.svelte`, `ConversationMediaPanel.svelte`, `ComposerEmojiPicker.svelte`), `frontend/src/lib/components/messages/` (`MessageBubble.svelte`, `MessageTextBody.svelte`, `MessageEmojiPicker.svelte`), `frontend/src/lib/components/sidebar/Sidebar.svelte`, root `frontend/src/lib/components/MainChatPage.svelte`.
- Composables: `frontend/src/lib/composables/useChatSession.svelte.ts`, `useConversations.svelte.ts`, `useMessaging.svelte.ts`.
- Utilities: `frontend/src/lib/utils/chat/`; the MLS client and message pipeline: `frontend/src/lib/mls-client/`.

## Responsibilities

- MLS end-to-end encrypted direct messages and group chats; all encryption runs in the WASM core and the server stores ciphertexts ([mls-wasm](../mls-wasm.md)).
- Real-time delivery over the chat gateway WebSocket, and a pull on reconnect for what was missed.
- Reactions, edits, deletes, replies, mentions, voice notes, GIFs, photos, videos and files (the media key travels inside the MLS ciphertext).
- Read state, unread counts and badges across devices.
- Community channels (salons) next to private conversations.
- In-chat search and an offline-tolerant outbox.

## The three composables

| Composable | Responsibility |
|---|---|
| `useChatSession` | Session lifecycle: login, WebSocket, reconnect, MLS init, device sync |
| `useConversations` | Conversation state: create, list, select, paginate, history replay |
| `useMessaging` | Message operations: send, receive, react, edit, delete, media upload |

Conversation state lives in a `SvelteMap<string, Conversation>` local to the composables, not in a global store. `MainChatPage.svelte` and `ChatBackgroundService.svelte` each instantiate their own instance.

## Which page explains what

| Question | Page |
|---|---|
| How an inbound message is drained, deduplicated and applied | [inbound pipeline](chat-inbound-pipeline.md) |
| Why the opened conversation draws first after a long background, and what a catch-up no longer pays for | [catch-up, open conversation first](chat-catch-up-open-conversation-first.md) |
| Why a decrypted row is stored before the ratchet advance | [rows before ratchet](chat-rows-before-ratchet.md), [the archive walk and poison rows](chat-rows-walk-and-poison.md) |
| How a send is queued, which tab flushes, how failures are classified | [outbox: leader tab](chat-outbox-leader.md), [tab commit delegation](chat-tab-commit-delegation.md), [outbox: sending](chat-outbox-sending.md) |
| The message envelope, system events, reactions, edits, deletes | [envelope and events](chat-envelope-and-events.md) |
| Channels, deep links, joining, leaving, role names | [channels and membership](chat-channels-and-membership.md) |
| How a bubble draws `*bold*`, `_italic_`, `~strike~`, `` `code` `` typed by hand, and the lines that strip them | [inline formatting](../../decisions/2026-12-24/message-inline-formatting.md) |
| The new discussion panel, group names, nicknames, Mes notes | [new conversations](chat-new-conversations.md) |
| Group creation, retirement, the orphan purge, welcome requests, exits | [group lifecycle](chat-group-lifecycle.md) |
| How devices of one user repair each other's history | [history pooling](chat-history-pooling.md) |
| Ordering and loading of the conversation list | [conversation list](chat-conversation-list.md) |
| Unread counts and badges | [unread counts](chat-unread-counts.md) |
| Read points moving between devices | [read state](chat-read-state.md) |
| Scrolling, anchoring, the keyboard | [thread scroll](chat-thread-scroll.md) |
| The render window: entry, widen, return, short-thread fill | [render window](chat-thread-render-window.md) |
| Chrome, swipes, taps, typing row, day pill, jump, media viewer | [thread gestures](chat-thread-gestures.md) |
| The composer, edit, mentions, emoji, quotes, photo resize, drafts | [composer](chat-composer.md) |
| The attachment menu, the GIF panel and the GIF relay | [GIF](chat-gif.md) |
| Search | [search](chat-search.md) |

Neighbouring areas: [reels in chat](reels-in-chat.md), [calls](calls.md), [community rail order](../community-rail-order.md), [sessions](../../sessions.md).

## Rules that hold across the module

- **Never branch on an error message**, because a distinction carried in prose is read by exactly one call site; classify at the throw, as a type.
- **Every swallowed branch logs**, because in a best-effort path the log is all a loss leaves.
- **User-visible strings go through Paraglide** (`frontend/messages/fr.json`, `en.json`), because nothing types a string as user-visible and no compiler catches a literal.
- **Never add a second writer to state that has one** (the flusher, the conversation retirement, the unread floor), because two writers race; each topic page names its single writer.
