# social-service - salons (channel messages)

## Purpose

How a salon (a channel of a community) message is stored, sent, announced, read and pushed. The
community, its roles and its access rules are on [social-service-communities](social-service-communities.md);
the sealing protocol is on [channel-encryption](../protocols/channel-encryption.md). This page is
what the SERVICE does: it stores ciphertext and checks shapes, never content.

## Where it lives

| What | Where |
| --- | --- |
| Routes | `apps/social-service/src/channels/channels.controller.ts` (`/api/channels`) |
| Logic | `channels/channel.service.ts`, `channels/permissions.ts`, `channels/community-refusals.ts` |
| Retention | `channels/channel-retention.scheduler.ts` |
| Internal routes (chat-delivery only) | `internal/` (`InternalChannelReadController`) |
| Tables | `channel_messages`, `channel_message_fanout`, `channel_message_client_tombstones`, `channel_members` (`notifLevels`, `readMarks`, `clearedMarks`), `channel_workspaces` (`historyVisibility`) |

## How it works today

### What a message row is

- A send must name `senderSessionId` and `messageIndex` and carry a Graine v2 `signature` (64 bytes,
  base64). A missing one is `CHANNEL_SESSION_REQUIRED`, `CHANNEL_MESSAGE_INDEX_REQUIRED` or
  `CHANNEL_SIGNATURE_REQUIRED`. The service checks the shape and cannot verify the signature.
- The key is derived on the sending devices from a seed the server never holds. Seeds travel over the
  community's MLS distribution group; its `groupInfo` is served to members only
  (`/workspaces/:id/distribution-group`) because that GroupInfo is the capability to read every seed.
- `channel_workspaces.historyVisibility` (`shared` | `joined`, `PATCH .../history-visibility`,
  `workspace.manage`) is stored and broadcast as `workspace.updated`; members apply it, the server
  enforces nothing.
- `PATCH /api/channels/workspaces/:id/name` (`workspace.manage`) renames a community: the name and
  `plainRevState` move in one statement, the answer carries `{ name, slug, plainRev }`, the slug stays
  ([writers](../protocols/sealed-names-slice-e1-writers.md)).
- `POST /api/channels/graine/live-sessions` answers which of a device's sessions a stored message
  still names (or that is the session of a current sealed state record, which no message ever names: [sealed-names](../protocols/sealed-names.md)), so a device forgets the rest ([channel-encryption](../protocols/channel-encryption.md)).
- Deleting a message drops the row and broadcasts `channel.message.deleted`
  `{ channelId, messageId, deletedBy }`.
- `GET :channelId/messages`: newest first, `limit` <= 200, `before` is an ISO `createdAt` (keyset).
  The page fills with non-`silent` rows, then adds every silent row newer than the oldest of them.
  Full-text search is client-side (`ChannelService.fetchAllChannelMessages`, about 2000 messages).

### Storage and retention

- A message is ONE row whatever the member count; online clients are served over Redis, offline ones
  by chat-delivery's `/internal/push/notify`. No `queued_message` row exists for a salon.
- `channel_messages` expire after `CHANNEL_MESSAGE_RETENTION_DAYS` = 365 (`ChannelRetentionScheduler`,
  daily 03:45); pinned messages are exempt. Posts have no such sweep.
- A community's deletion drops its rows; an account erasure rewrites `authorId` to `[deleted]` and
  keeps the row.

### A send is idempotent and its fan-out is an outbox

- `channel_messages."clientMessageId"` (migration 090) is the send's idempotence key, a partial unique
  index on `(authorId, channelId, clientMessageId)`. A repeat of `POST /:channelId/messages` with the
  same `messageId` answers the stored row (echoing `clientMessageId`), writing and pushing nothing.
  A `messageId` that is not a UUID is `400 CHANNEL_CLIENT_MESSAGE_ID_INVALID`. The column is
  `select: false, update: false` on the entity.
- A delete first writes a tombstone (`channel_message_client_tombstones`); a repeat meeting it is
  `410 CHANNEL_MESSAGE_DELETED`. Tombstones are purged after
  `CHANNEL_MESSAGE_TOMBSTONE_RETENTION_DAYS` = 30 (daily 03:50). The delete locks the message row
  before the client id's advisory lock.
- `sendMessage` inserts the row and a `channel_message_fanout` entry in ONE transaction, answers,
  then publishes `channel.message.created` and rings phones off the request path; the entry is
  deleted only when both were handed off. Who finishes an incomplete fan-out: `settleFanouts()`
  awaited by `drainOnSigterm` (a deploy), the boot drain in `onApplicationBootstrap` (a crash; a
  failure is logged and retried at the next boot), and a repeat of the send. No clock decides.
  A Redis outage is NOT covered (`RedisService.publish` swallows its errors). Accepted: an entry kept
  by a DB failure waits for the next boot and rings for an old message; a boot drain on a new replica
  can repeat a fan-out the old replica is finishing (one duplicate frame, settled by message id).

### Write standing

- `channels.writePolicy` (`everyone` | `admins_moderators` | `admins`) gates sending.
  `writePolicyAllows` in `permissions.ts` is the only definition; the client is sent decisions
  (`viewerCanWrite`, `canWriteByPolicy`) and never applies the policy.
- A refused send is typed and logged: `[SEND] refused` at WARN naming the cause; a policy refusal
  carries `CHANNEL_WRITE_REQUIRES_MODERATION` or `CHANNEL_WRITE_REQUIRES_ADMIN`.
- Absent means YES, deliberately: a client too old to be sent `viewerCanWrite` fails open onto the server's refusal, which is the guarantee. `getChannelAccess` carries `writerRoles` for the access panel.
- A policy or visibility change publishes `channel.updated` with `viewerCanWrite` once per distinct
  verdict (the audience is split, at most two publishes). An absent `viewerCanWrite` means unchanged.

### Moderation, pins, polls

- `memberCanModerateMessages` (`channel.moderate`, subsumed by `channel.manage` and `workspace.manage`
  through `roleGrantsModeration`) is the single check behind delete, pin and poll close. The author
  may always delete and close; editing is only ever the author's.
- A pin needs `channel.moderate` for every message, the author's own included ([social-service](social-service.md#message-moderation-channelmoderate)).
- A poll lives in `metadata.poll` (`ChannelPollMeta`): question, options, per-option voters, optional
  `endsAt`. It is auto-pinned only when its author may pin (decided server-side, `[POLL] not
  auto-pinned` otherwise). It ends by its `endsAt` or by `PATCH .../poll/close` (author or moderator),
  which stamps `endsAt = now`, unpins and broadcasts `channel.poll.vote`.
- The served poll carries `closed` (`servedPoll`, stamped at every hand-out, never persisted): the
  server's own verdict, since `endsAt` is on its clock. The client closes a card at the deadline with
  one timer (`pollDeadlineClock`) and only ever adds closure; the vote itself is refused by
  `pollIsOver`.
- A user id is used as a property name in reactions and votes; `isUnsafeObjectKey`
  (`common/object-keys.ts`) is the one guard, and maps are built in a `Map`.

### Reactions and edits

A reaction is an encrypted salon message, not a column. The server keeps one boolean,
`channel_messages.silent` (may the row ring a phone): a silent row gets no push fan-out, and
history pages fill with non-silent rows first. Clients merge frames last-write-wins per
`(user, emoji)`; the 15-emoji cap is applied where the user acts, never in the merge.

### Read marks and unread counts

- `channel_members."readMarks"` (jsonb by channel id, migration 066) holds one instant per reader,
  only ever raised. `POST /:channelId/read-mark { at, serverAt? }` (`advanceChannelReadMark`) bounds
  `at` by the salon's newest `createdAt`, raises with one conditional `UPDATE`, and publishes
  `channel.read { channelId, workspaceId, userId, at }` to `channelAudience`. `GET .../read-marks`
  lists every current reader's mark. A salon row is dated by `createdAt` on every client path
  (`salonRowClock.test.ts`).
- `POST :channelId/read` dismisses the account's notifications on arrival (a silent `channel_read`
  push to its own devices); it is distinct from the receipt.
- A shut Android phone marks read through chat-delivery `POST /api/mls/push/channel-read`, which
  forwards to `POST /api/internal/channels/:channelId/read` (membership checked, `at` bounded).
  The same controller answers `POST .../reader { userId }` (`isReaderOfChannel`) for a salon
  reaction push. Failures are logged `[CHANNEL_READ_PUSH]` and never retried.
- `POST /workspaces/:workspaceId/unread/clear { upTo }` raises `channel_members."clearedMarks"`
  (migration 082, raw SQL only) to `LEAST(upTo, newest createdAt)`; it never touches `readMarks` and
  publishes only `channel.unread.cleared` to the caller.
- `GET /api/channels/:channelId/unread-count` (2026-12-22) is the same read for ONE salon: `listUnreadCounts(userId, channelId)`, the same
  rules and the same answer shape restricted to that salon (so `muted`, `mentionsOnly`, `lastAt`, `lastId` name it
  or are empty). A salon the caller may not read, one outside their communities, or an unknown id is simply
  absent (`counts: {}`), exactly what the batch says of it: the route confirms nothing about a salon the
  caller cannot see. Two reads at most (the channel row, the caller's membership of its community), never the
  community's whole salon list. What a live frame naming a salon re-reads; the batch stays for a cold start and a
  stream-back. Test: `channel-unread-counts.spec.ts` ("one salon").
- `GET /api/channels/unread-counts` answers `{ asOf, counts, muted, mentionsOnly, lastAt, lastId }`: per
  readable salon (`canAccessChannel`) the non-`silent`, non-own rows newer than the later of the
  caller's read mark, cleared mark, membership date and `UNREAD_TRACKED_SINCE_MS`. A salon at level
  `none` is listed in `muted`; one at `mentions` counts only the rows that name the member
  (`channel_unread_mentions`) or call everyone (`mentionsEveryone`), and a row stored before
  `mentionsTracked` is counted because unknown is never hidden. The query rides
  `IDX_channel_messages_channel_created` (migration 079) through a `createdAt >=` pre-filter.

### Push

- Per-channel level on `channel_members.notifLevels` (`all`, `mentions`, `none`;
  `GET|PATCH :channelId/notification-level`, merged in SQL so two devices keep both keys);
  `mentions` routes from the sender's cleartext `mentionedUserIds`.
- The payload data is `type, channelId, channelName, workspaceName, createdAt, senderSessionId,
  messageIndex, nonce, senderId` plus a per-recipient `mentioned`; `ciphertext`, `signature` and the
  seed frame (`seedFrame`, `seedGroupId`) travel together or not at all, and chat-delivery decides per
  device whether they fit (`withInlineGroup`); otherwise the banner degrades to a generic body.
  `createdAt` is the stored column, so a message that arrives by push and by socket is one Android
  banner line. A vouched `@tous` mention names every member (`rowMentionsEveryone`, read from the row).
  The contract is pinned in both directions by `frontend/src/lib/mobile/channelPushFields.test.ts`.
- The title is `<Communaute> - #<salon>`, spelled by four processes
  (`ChannelService.buildChannelPushTitle`, the Android service, the iOS extension, `canari_push.mm`);
  the test asserts all four. A missing workspace row degrades to `#<salon>` and logs
  `[CHANNEL_PUSH] workspace=<id> not found` at ERROR.
- A tap opens `fr.emse.canari://chat/channel_<uuid>`, routed to `/communities` (`chatDeepLinkRoute`).
- Banner removal across devices: [notification-banners-read-elsewhere](notification-banners-read-elsewhere.md).

### Refusal codes

`channels/community-refusals.ts` names ten codes every community and salon route shares:
`WORKSPACE_NOT_FOUND`, `CHANNEL_NOT_FOUND`, `CHANNEL_MESSAGE_NOT_FOUND`, `ROLE_NOT_FOUND`,
`NOT_A_COMMUNITY_MEMBER`, `TARGET_NOT_A_COMMUNITY_MEMBER`, `COMMUNITY_MEMBER_NOT_FOUND`,
`CHANNEL_ACCESS_DENIED`, `WORKSPACE_INVITE_INVALID`, `COMMUNITY_PERMISSION_MISSING`. They are thrown
as `{ code, message }` (`communityRefusal`); a missing permission also carries `permissions`
(`permissionMissingRefusal`). The client words them in `describeCommunityRefusal`
(`utils/chat/communityErrors.ts`).

Every other refusal of `channels/` (poll rules, salon and community ordering, the key release, the
distribution-group reads, an invalid permission key) is a row of `common/channel-refusal-codes.ts`,
built by `channelAreaRefusal(code, message?)`; the area has no bare sentence left
([typed refusals](social-service-posts.md#typed-refusals-of-the-other-areas)).

## Rules in force

- A salon row without session id, index and signature is refused, because nobody (its author
  included) could open it.
- The service never holds a seed or a derived key; a new endpoint returning a `Channel` projects
  fields explicitly, because the entity carries no `@Exclude` and nothing strips it.
- The code is the contract; the sentence beside it is for humans. A client never branches on an error
  message ([durable-rules](../durable-rules.md)); `ChannelApiError` carries status and `code`.
- A boot-time backfill is a repair, never a precondition of serving
  ([social-service](social-service.md#a-query-at-boot-runs-before-the-migration-that-adds-its-column-2026-10-02)).
- Silent rows (reactions, edits, control frames, membership notices) never ring and never count unread.
- A read mark only rises and is bounded by the newest message, because a max-merge cannot take a
  future value back.

## How to verify

`bun test` in `apps/social-service` for `channel.service.spec.ts`, `channel-retention.spec.ts`,
`channel-read-mark.spec.ts`, `channel-unread-counts.spec.ts`, `community-refusals.spec.ts`; with `SOCIAL_IT_DATABASE_URL` set,
`channel-message-client-id.integration.spec.ts` and `channel-unread-clear.integration.spec.ts`.
Client: `channelPushFields.test.ts`, `communityErrors.test.ts`, `salonRowClock.test.ts`.

## See also

[social-service](social-service.md), [social-service-communities](social-service-communities.md),
[channel-encryption](../protocols/channel-encryption.md), [chat-delivery](chat-delivery.md),
[chat module](../frontend/modules/chat.md), [offline-and-weak-network](../frontend/offline-and-weak-network.md).
