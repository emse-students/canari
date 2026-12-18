# Chat conversation list: ordering, loading and merging

Purpose: this page says how the sidebar list of conversations and salons is ordered (one clock, one key, one comparator), how history pages, catch-up batches and community listings are merged into what is already on screen, and how the restore keeps salon rows. It is not unread counts ([chat-unread-counts.md](chat-unread-counts.md)), read points, or frame arrival ([chat-inbound-pipeline.md](chat-inbound-pipeline.md)).

## What this is, and where the code is

The list order has one clock (`messageTime`), one message comparator (`compareMessageOrder`) and one conversation comparator (`compareConversationRecency`). Frontend paths are under `frontend/src/lib/`.

| Concern | File / symbol |
| --- | --- |
| One clock, order, batch merge | `frontend/src/lib/utils/chat/messageTime.ts`, `messageOrder.ts` (`messageTime`, `compareMessageOrder`, `awaitsServerTime`, `mergeMessagesInInputOrder`) |
| Conversation order | `frontend/src/lib/utils/chat/conversations.ts` (`conversationRecency`, `conversationHasActivity`, `compareConversationRecency`, the restore); sorted by `components/sidebar/Sidebar.svelte`, `components/posts/ConversationsMiniPanel.svelte`, `sharing/` |
| Page merge | `utils/chat/messageMerge.ts` (`mergeMessagePage`, `reconcile`) |
| Salon loads, stale copies | `utils/chat/loadGenerations.ts`, `composables/useConversations.svelte.ts` (`loadChannelHistory`, `noteLiveStreamTransition`) |
| Workspace listing and prune | `composables/useChannelWorkspaces.svelte.ts` (`executeWorkspaceLoadAttempt`, `pruneAfterLoad`, `keepUnlisted`), `utils/chat/listingLedger.ts` |
| Admission seed | `mls-client/messagePipeline/setupMessageHandler.ts` (`admissionSeed`) |
| Server floor | `apps/chat-delivery-service/src/migrations/057_dm_group_last_message.sql`, `controllers/members.controller.ts`; client `utils/chat/serverGroupConversation.ts` (`recordGroupStart`) |


## How it works today

### One clock per message

`messageTime(msg)` is the one clock:

- `serverTimestamp` when the row has a positive finite one, else the row's own `timestamp` (the author's `sentAt` for an MLS row, `createdAt` for a salon row);
- the server time is `queued_message.createdAt` on a recipient's copy and the `receivedAt` the send answered on the author's, so it is the same value on every device;
- every consumer of "when" (sort, bubble time, day separators, recency, read marks) reads this one function;
- a row with no server time (a copy older than the field, a bundle row whose source lacked it) keeps its `sentAt`.

`compareMessageOrder` is a total order, lexicographic on (tier, `messageTime`, id). Tier 1 is `awaitsServerTime`: a salon echo, or an own row with status `pending`, `sending`, `error` or `unconfirmed` and no `serverTimestamp`. Such a row sorts after every dated row and takes its place when the send answers (`patchServerTimestamp`, which moves it with `replaceMessageOrdered`). An own row with no status and no server time is an old copy and keeps its `sentAt`.

Edits, reactions, deletions and pins never write `serverTimestamp`, so they never move a row.

Read marks use the same clock through a second map: [chat-read-state.md](chat-read-state.md). A server time relayed by a history bundle is vetted first: [chat-history-pooling.md](chat-history-pooling.md).

`[ADD_MSG]` carries `sentAt=... serverAt=... gap=...ms` (`clockGapNote`): a gap of minutes is delivery delay; a negative gap, or one constant per sender, is a wrong clock.

### The store is keyed on the same value

Each stored row carries its order key in the clear beside the ciphertext (`order_at` in SQLite, `orderAt` in IndexedDB, each with a `(conversation, key, id)` index, written by every save as `storedOrderAt`). A page is cut on the PAIR `(orderAt, id)`, so rows tied with the boundary are neither lost nor read twice, and every row a page returns carries its `pageKey`.

The server time is inside the ciphertext, so a row the store cannot key yet is keyed PROVISIONALLY on its `timestamp` and flagged (`order_pending` / `orderPending`, an index holding flagged rows only).

- `frontend/src/lib/db/orderKeyDerivation.ts` derives the real key in the background: `ORDER_KEY_CHUNK_ROWS` (500) rows per chunk, one lane for every conversation, and a run a reader waits for goes first.
- The screen always sorts on the decrypted `messageTime`; only the store's boundary is provisional, so a load-older below a provisional `pageKey` waits for the derivation.

Scrollback pages below the lowest `pageKey` held (`oldestPageKey`, `loadOlderMessages`), never below the oldest row in memory: a row that arrived another way (live, bundle, an outbox put-back) may sit far below the last stored page.

### The order of the conversation list

`conversationRecency(convo)` is the key of a row, and `compareConversationRecency` is THE ONE order of every list surface (sidebar, home panel, share sheets). It is two-tier:

1. `conversationHasActivity` decides the tier. A real message (not a notice, `isNoticeRow`) is activity. Messages loaded but ALL notices is not, whatever the server floor says: the server cannot tell an invitation frame from a message. With NOTHING loaded (a stub) the persisted `hasRealMessage` decides, so a cold start never sinks a conversation with history; with no meta at all (a new device) `serverLastMessageAt > 0` decides. A legacy meta without the field restores as `true`.
2. Within a tier: `conversationRecency` descending, then id. A row with activity: `max(messageTime of the newest non-notice message, serverLastMessageAt)`; with no loaded message, `max(lastMessageAt ?? startedAt ?? 0, serverLastMessageAt)`.

A row holding no real message but a creation or admission instant (`noticeOnlyCreation`) counts that instant as activity, so a group just created or just admitted sits at the top until a message orders it. That instant is `max(startedAt, admittedAt)` when `admittedAt` exists, else the seed `lastMessageAt` while the server states nothing, else `startedAt` (the server floor then also carries an invitation frame, which is not a creation). A plain notice never lifts a row.

A message applied by any path moves the row, because the key is read from `messages`. `recentDirectPeers` (the new-discussion panel) applies the same tier.

**The server's floor.** `dm_group_last_message` (one row per group, in a table of its own):

- holds the receive time of the newest VISIBLE frame the server accepted into the group (not silent, durable, not addressed, never a Welcome or Commit), upserted with `GREATEST` so it only moves forward; every group event (rename, member change, photo, deletion) is a visible frame and raises it too;
- is returned by the members list as `lastMessageAt`, which is ordered by it (`null` for a seat still awaiting admission); the single-group read never carries it;
- is read by the client on every connection's discovery sweep (`recordGroupStart`, forward only) into `Conversation.serverLastMessageAt`, persisted on its own (SQLite `server_last_message_at`);
- has no backfill: a group quiet before the table existed has no row and keeps its old order until its next visible frame;
- goes with its conversation, and the retention sweep deletes it once older than the queued copies it stands for (`RETENTION_WINDOW_MS`);
- holds no content or author ([register of processing](../../compliance/register-of-processing.md)).

**A joined row's seed.** The row a Welcome writes holds notices at most, so without a seed its key would be 0 and it would sit last.

- The Welcome's own server time (`deliveryMeta.queuedCreatedAt`, passed as `admittedAt`) is the joined row's `lastMessageAt` seed (`admissionSeed`) on every path that creates the row: a fresh install, a DM's new row, and the "already held" Welcome of a group joined in the background.
- `admittedAt` is write-once for a row that stayed a member (a re-Welcome never moves it); a rejoin after a removal takes the new one.
- A Welcome with no server time is logged at warn (`[WELCOME] ... carries no server time`) and nothing is invented.

### A page read is merged into the list, never assigned over it

Every history load fetches, decrypts, persists, then re-reads a page from the store to render. That read is issued at the end of a load that takes seconds, so it answers a question asked before it began. `mergeMessagePage(current, page)` is the one replacement for assigning it; every site that applies a page uses it (the full load, the fast path, the startup restore, `loadChannelHistory`). Its rule needs no timer and holds at any conversation size:

- the page is authoritative INSIDE the window it covers: a held row between the page's oldest and newest that the page omits is dropped, so deletions and tombstones still land;
- memory is authoritative OUTSIDE it: newer arrivals the read could not have seen, and older pages the reader scrolled back to, are kept;
- an UNSENT message (`pending`, `sending`, `error`, `unconfirmed`) is kept wherever it sits, because no page can carry it;
- an empty page asserts nothing and removes nothing.

For a row on both sides, `reconcile` takes the stored row for content and server-assigned fields, with two exceptions: the page may never DOWNGRADE an on-screen envelope back to a notification preview, and the status is never the page's to give (it is derived in memory; no stored row carries one). The page's `pageKey` is always adopted.

### Overlapping salon loads: only the latest started merges

A stale page is destructive, since it is authoritative for its window. So `loadChannelHistory` takes a generation per salon (`createLoadGenerations`, `begin` / `isLatest`):

- only the latest load STARTED merges; an older one logs `history load of <id> superseded by a newer one - its page is not merged` and merges nothing;
- the order of starts decides, never completions and never a clock;
- if the newer load fails, the older page is still not merged: the salon keeps what it held and is not marked loaded, so the next open asks again.

### A catch-up batch is merged with one sort

`mergeMessagesInInputOrder(existing, incoming)` (the bulk ingest of `useMessaging` and the background service's batches) is one stable sort of `existing ++ incoming` under `compareMessageOrder`, with equal keys kept in input order (existing first). It costs one sort per batch, not one copy and sort per message, and equals inserting one at a time (pinned on random input full of ties in `messageOrder.test.ts`).

### A salon copy is stale when the live stream had a gap

A salon's in-memory copy is the REST page plus every live socket event since. It is current until an event makes it stale, and a missed message shows up as a gap in the stream. `useConversations.noteLiveStreamTransition(connected, ctx)`, called from `ChatBackgroundService` when `isWsConnected` changes, invalidates every entry of `channelHistoryLoadedAt` on BOTH transitions:

- losing the socket is the gap itself (posts reach this device as pushes at best, which write no salon row);
- a page loaded while the socket was down misses what was posted before it came back.

Then:

- on disconnect it also withdraws every salon's last-message proofs;
- on reconnect it first asks the server for every salon's unread counts, then reloads the salon on screen (`[CHANNEL] live stream back - reloading open salon`); every other salon reloads on its next selection;
- deletion, kick and a seed repair keep their own invalidations.

### The workspace list prunes only what existed when it asked

`executeWorkspaceLoadAttempt` fetches `listUserWorkspaces()`, then per community joins the key group and lists the salons, and only afterwards deletes every salon and community the answer did not name. That gap is seconds, so anything created in it is absent from an answer already on its way, and anything removed in it is still present.

**A tick, not a timestamp.** The listing reads `ledger.tick` BEFORE its request goes out (`epochAtRequest`). `listingLedger.ts` holds the LAST live fact about each id, `present` (created here, or heard of on the socket) or `gone` (deleted, left, removed), with the tick it was recorded at; `learnedSince(key, askedAt)` returns the fact only when its tick is larger. Salons are keyed by conversation id, communities by `communityLedgerKey(slug)`. `leaveCurrentChannel` and `deleteCurrentChannel` record a removal as soon as the server answers.

Every live write goes through one of four entrances: `addChannelToWorkspace` (salon created here, heard of via `channel.member.joined`, or drawn by a community creation: `present`), `ensureWorkspaceForChannelEvent` / `ensureWorkspaceByName` (community heard of or created: `present`), `removeChannelFromWorkspaces` (salon deleted, left or kicked: `gone`), and `purgeWorkspaceLocally` (community deleted, left or removed, before its first await, for it and every salon on its rail: `gone`). The listing draws through `upsertChannelRow` and removes through `dropChannelRow`, which record nothing.

**Fields.** The same ledger is keyed per (row, field): `fieldHeard` / `fieldHeardSince`. A rename, a write policy, a role change and a cover or history change heard live record their field, and `upsertChannelRow` / `upsertWorkspaceFromDto`, called by the listing with its tick, leave that field alone, so an older answer cannot give a demoted administrator their controls back.

**A listing then:**

1. It does not draw back a community or salon learned `gone` after its request (`removedSinceRequest`, `[WORKSPACE-LOAD] <kind> <id> not restored: ...`), re-asked at each point `loadCommunitySalons` would write next, because a purge can land mid-chain.
2. `pruneAfterLoad` gathers every store that holds a salon the answer does not name (its conversation, its row in the communities the answer covers, its stored page). `keepUnlisted` then decides ONCE per salon, reading the ledger first:
   - `present`: kept;
   - `gone`: removed quietly, as the live removal it is;
   - nothing learned: the answer is the truth and the salon is pruned with ONE `warn` line (`pruned salon <id> (conversation, row, stored page): not listed by the server, and neither created nor heard of ...`), which marks a removal this device did not hear live (usually made while the app was shut).

   A salon pruned while on screen closes with a toast (`channel_closed_not_listed`). Communities get the same outcomes.
3. Each attempt of a retried listing reads the tick again; the keep and live-removal lines go to `ctx.log`, so they reach a phone's in-app log.



### Communities are loaded side by side

`executeWorkspaceLoadAttempt` runs these steps:

1. Upsert every community row synchronously in the server's order, skipping any learned `gone`.
2. Adopt the account's rail order unless a reorder made on this device is newer than the question ([community-rail-order.md](../community-rail-order.md)).
3. Run `loadCommunitySalons` for all communities with `Promise.allSettled`. The salon listings of all communities leave in one batched request (`startCommunityBootReads`; a failed batch leaves the per-community routes to answer); the key-group join (coalesced per scope by `ensureDistributionGroupFor`) and the roster stay per community.
4. Run the prune only after every community answered. The load costs the longest chain.

A failed community fails the attempt only once its siblings have settled, so the retry never starts beside a chain of the attempt it replaces.

### The restore keeps the salon rows the community load wrote

- A salon's conversation row is written by the community load, which does not persist it; the restore (`loadExistingConversations`) rebuilds the map from storage.
- The restore deletes only the rows it owns: every non-salon key whose row existed when the store was read.
- It keeps every salon key whole, with its messages, and any non-salon row written after the store was read (the read could not have seen it).
- It only seeds from storage what a kept row lacks (read watermarks, history floor, `startedAt`, the sort key); the live row wins.
- A stale salon is pruned by the community load, never by the restore. Log: `[RESTORE] kept N salon row(s) the community load owns`.

## Rules in force

- **Order by the server's acceptance time, never by the author's clock alone**, because a late-delivered message would slot above what was already read. Owner: `messageTime`; test `messageOrder.test.ts`.
- **The comparator reads (tier, key, id) and nothing else**, because tie-breaks used only when both rows had them were intransitive on a mixed population. Owner: `compareMessageOrder`.
- **An own row awaiting its server time sorts last; an old undated own copy keeps its `sentAt`**, because otherwise every pre-existing own message would sink. Owner: `awaitsServerTime`.
- **The conversation key is read from `messages`, floored by `serverLastMessageAt`, tiered by `conversationHasActivity`**, because a remembered key goes stale on every path that replaces `messages`. Owner: `conversations.ts`; test `conversations.recency.test.ts`.
- **A system notice is never activity, and no surface sorts on `conversationRecency` alone**, because a notice must not move a conversation up and a second copy of the sort diverges. Owner: `isNoticeRow`, `compareConversationRecency`.
- **The server floor lives in its own table, never a column of `dm_groups`**, because updating the group row conflicts with the FOR SHARE lock every send takes on it. Owner: `057_dm_group_last_message.sql`; test `057_dm_group_last_message.integration.spec.ts`.
- **A joined row is seeded with the Welcome's server time, never `Date.now()`, never invented**, because a seedless row sorts last, below the screen. Owner: `admissionSeed`; test `setupMessageHandler.test.ts`.
- **A page read is merged, never assigned**, because it answers a question asked before it began. Owner: `mergeMessagePage`; tests `messageMerge.mergePage.test.ts`, `messageMerge.test.ts`.
- **Only the latest load started may merge**, because an older load finishing later would delete a row a newer one decoded. Owner: `createLoadGenerations`; test `useConversations.staleLoad.svelte.test.ts`.
- **A salon copy never expires by a clock; a stream transition invalidates it**, because a missed message is a gap in the stream, not an age. Owner: `noteLiveStreamTransition`; test `useConversations.channelCache.svelte.test.ts`.
- **A listing prunes only what existed when it asked, and never draws back what was removed after**, because its answer predates both. Owner: `listingLedger.ts`, `pruneAfterLoad`; test `useChannelWorkspaces.svelte.test.ts`.
- **A heard field is never overwritten by an older listing answer**, because a demoted administrator would get their controls back. Owner: `fieldHeardSince`.
- **A salon pruned for not being listed is warned about once, naming its stores**, because a silent prune cannot be diagnosed. Owner: `keepUnlisted`.
- **Community chains are settled, never raced**, because a retry must not start beside a chain of the attempt it replaces. Owner: `executeWorkspaceLoadAttempt`.
- **The restore never clears the whole map**, because a restore erasing salon rows leaves a listed salon no tap can open. Owner: `loadExistingConversations`; test `restoreKeepsSalonRows.test.ts`.
- **Scrollback cursors come from the store's `pageKey`, never the oldest row in memory**, because a row that arrived another way would make the cursor skip stored rows. Owner: `oldestPageKey`; test `messagesPage.test.ts`.

## How to verify

- Tests: the ones named in the rules, plus `conversations.recentPeers.test.ts`, `listingLedger.test.ts`, `serverGroupConversation.groupStart.test.ts`, `sqliteConversationColumns.test.ts` and, server side, `members.controller.user-groups.spec.ts`.
- Log tags: `[ADD_MSG]`, `[WELCOME]`, `[CHANNEL]` (superseded, live stream back), `[WORKSPACE-LOAD]` (kept, not restored, pruned, closed on screen), `[RESTORE]` (kept salon rows), `[SELECT] <key> is not in the conversation map - selection dropped` (a row is missing from the map; the `[WORKSPACE-LOAD] communities/channels loaded` and `[RESTORE]` lines before it date the two loads).

## See also

- [chat.md](chat.md) (index), [chat-read-state.md](chat-read-state.md), [chat-unread-counts.md](chat-unread-counts.md), [chat-inbound-pipeline.md](chat-inbound-pipeline.md), [chat-history-pooling.md](chat-history-pooling.md), [chat-channels-and-membership.md](chat-channels-and-membership.md) (salon order), [chat-rows-before-ratchet.md](chat-rows-before-ratchet.md)
- [offline-and-weak-network.md](../offline-and-weak-network.md), [community-open-budget.md](../community-open-budget.md), [community-rail-order.md](../community-rail-order.md), [legacy-compatibility.md](../../legacy-compatibility.md), [register-of-processing](../../compliance/register-of-processing.md)
