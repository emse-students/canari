# chat-delivery: notification categories, conversation levels and @tous

## Purpose

What decides, before a push is sent, whether an account is notified: the per-account category switches, the
per-conversation level (`all` / `mentions` / `none`), and the `@tous` call. It does not cover how a push
is built or transported (see [chat-delivery](chat-delivery.md)) nor a community salon's own level, which
social-service applies first (`channel_members.notifLevels`).

## Where it lives

| What | Path |
| --- | --- |
| Category ids, push-to-category map, opt-in set, client floors | `apps/chat-delivery-service/src/services/push-category.ts` |
| Reads and writes of the two stores | `src/services/notification-preferences.ts` |
| Routes | `src/controllers/notification-preferences.controller.ts` |
| Decisions at send | `src/services/messaging.service.ts` (`sendFcmForQueued`, `sendPushToUser`) |
| Wire fields | `src/services/push-payload.ts` (`notifLevel: 'mentions'`, APNs `interruption-level: passive`) |
| Tables | `notification_preference` (migrations 028, 047), `dm_group_members."notifLevel"` (029), `."callsAllowed"` (032) |
| Client mirror | `frontend/src/lib/notifications/categories.ts`, `conversationLevel.ts`, `preferencesSnapshot.ts`, `stores/notificationPreferences.svelte.ts` |
| Native deciders | Android `push/NotificationLevelGate.kt`, iOS `canari_NSE/NotificationService.swift` (`levelDecision`) |
| Shared contract | `libs/contracts/mention-decision.cases.json` |

## How it works today

### Category switches

One row per account that ever saved in `notification_preference`: `disabledCategories` (the switches turned off)
and `enabledCategories` (the opt-in categories whose push is on). An account with no row, and a category added
later, are ON with no backfill, except the opt-in categories, which are OFF until turned on.

Ids (`NOTIFICATION_CATEGORIES`): `messages`, `channels`, `posts`, `comments`, `mentions`, `reactions`, `events`,
`forms`, `follows`, `bookings`, `birthdays`, `suggestions`, `moderation`, `booking_managers`. Opt-in
(`OPT_IN_CATEGORIES`): `suggestions`, `booking_managers`. `CATEGORY_BY_CONTENT_KEY` maps each social push
content key to a category; `categoryOfDataPush` returns the category of a data push, or `null` for none.

| Push | Category | Decided in |
| --- | --- | --- |
| MLS message | `messages` | `sendFcmForQueued`: delivered silent, not dropped |
| `chat_join_ask` | `messages` | `sendPushToUser`: not sent |
| `type: 'channel'` | `channels` | `sendPushToUser` |
| DM reaction (`reaction: 'true'`) | `reactions` | `sendPushToUser`, then the conversation level |
| other social, form, event, booking keys | by content key | `sendPushToUser` |
| `channel_read`, `call_ring`, `call_ring_end`, every MLS control frame, silent frames, live moderation sanctions | none | always delivered |

`moderation` has no push: social-service writes only the bell row while the switch is on.

Routes:

- `GET /api/mls/notification-preferences` returns `{ disabled, enabled, groupLevels, groupCalls }` (strict read,
  fails loudly). `groupLevels` lists only non-`all` levels.
- `PUT /api/mls/notification-preferences` takes `{ disabled: [...], enabled?: [...] }`. It replaces the
  disabled set only for categories the caller's build can name (`categoriesNameableBy(X-Canari-Client-Version)`,
  floors in `CATEGORY_MIN_CLIENT`); every other category keeps its stored choice. `enabled` is read only when
  present and may hold opt-in ids only; unknown ids answer 400.
- `PATCH /api/mls/groups/:groupId/notification-level` and `PATCH /api/mls/groups/:groupId/calls`: 403 for a
  non-member, logged `[NOTIF_PREF]`.

### A conversation's notification level

Stored on the member's own row, `dm_group_members."notifLevel"` (default `all`, CHECK on the three values): per
account, ends with the membership (a member who returns starts at `all`).

| Level | Server (`sendFcmForQueued`) | Device |
| --- | --- | --- |
| `all` | visible frame | draws it |
| `none` | frame sent `silent` (delivered, never drawn) | nothing to decide |
| `mentions` | visible frame with `notifLevel=mentions`; APNs `interruption-level: passive`, no sound | decrypts, draws only if the whole plaintext holds `@[<own user id>]` or `@[everyone]` |

The level is read only when the frame would otherwise draw and only for a group id that is a uuid
(`isGroupUuid`; a salon reaction carries `channel_<id>`). A DM or group reaction (`sendPushToUser`) is refused at
`mentions` and `none`. A failed level read logs `[NOTIF_PREF]` and delivers as `all`.

Why the server does not decide `mentions`: who is mentioned is inside the ciphertext, and a cleartext list
would hand the server a social graph.

One decision per platform, fed by that field:

- Android push: `NotificationLevelGate.decide`, called once in `handleMlsFrame`; a withheld message is still
  cached and its worker still enqueued.
- iOS extension: `levelDecision`. An extension cannot withhold an alert, so withheld is `passive`; a proven
  mention is raised to `timeSensitive`.
- Socket frames (web, desktop, a backgrounded app): `conversationLevelRefusal` in `notifyInbound`, reading
  `notificationPreferences` by group id. A salon takes the same decision with its own level read once per salon
  (`GET /api/channels/:id/notification-level`) and cached for the session.

The three are asserted against `mention-decision.cases.json` (`conversationLevel.contract.test.ts`,
`NotificationLevelGateTest`, `MentionDecisionContractTests.swift`).

Before the server has answered the sign-in read, the device keeps the last answered set per account
(`ACCOUNT_KEY.notificationPreferences`, applied at `bind` as `persisted`; every sign-out erases every account's
copy). A frame decision waits on `notificationPreferences.answered()` (typed `answered`, `unanswered` or
`superseded`); a decision parked under an account is dropped if another account, or none, is signed in; a
failed read is latched until connectivity returns, the app returns on screen, the next sign-in or an explicit
load. A call ring reads the set synchronously and defaults to ringing.

`dm_group_members."callsAllowed"` (NULL = never chose) sits beside the level; `CallsService.ringGroup` applies it
via `callsAllowedFor` (default: rings unless the level is `none`). Its client half is in
[calls](../frontend/modules/calls.md).

### A salon at `mentions`

The level decides sound and count, not only the banner. Server-side count: social-service writes one row per
named member in `channel_unread_mentions(messageId, userId, channelId, createdAt)` (migration 203) inside the
send transaction, for members who can read the salon; a message carries only `metadata.mentionsTracked`. For
salons at `mentions` the unread count keeps a row that names the member, is a vouched `@tous`
(`metadata.mentionsEveryone`), or has no `mentionsTracked` flag (older rows count). Entries are deleted when
the read mark passes them (`sweepReadMentions`), on message or salon delete (cascade), on leaving
(`dropMentionsOfLeaver`) and at account erasure. The sender's cleartext `mentionedUserIds` is not stored.

### @tous

`@[everyone]` (`MENTION_EVERYONE_TOKEN`, `frontend/src/lib/utils/mentions.ts`) is written only by picking the
row in the mention picker (`withEveryoneRow`); the typed word `@tous` is text and rings nobody. The id
`everyone` is not an account id (those are 64 hex).

| Venue | Who may | Enforced by | How a receiver knows |
| --- | --- | --- | --- |
| private conversation | every member | nobody (no roles) | the device reads the decrypted text (`mentionsUser(..., 'honoured')`) |
| salon | holders of `channel.moderate` | the server, `vouchedEveryoneMention` in `ChannelService.sendMessage` | `metadata.mentionsEveryone`, the live frame's `mentionsEveryone`, the push's per-recipient `mentioned` |

The sender's client declares `mentionsEveryone: true`; the server vouches only for a moderator, logs
`[MENTION_EVERYONE] not vouched` otherwise, and never refuses the message. The bubble draws the accent chip only
for a vouched call (`everyoneMentionOf`). A vouched call rings members at `mentions`, never one at `none`.

## Rules in force

- A muted category is never sent, decided server-side, because no client should filter what was never delivered.
- A message is silenced, never dropped (muted `messages`, level `none`), because an MLS ciphertext is state
  the account needs to stay decryptable.
- Control frames, calls and read frames belong to no category, because filtering them would break a
  conversation or a ring instead of quieting it.
- A category read that fails delivers (opt-in categories off) and logs `[NOTIF_PREF]`, because dropping a
  push over an unreadable preference loses a message the user wanted.
- A new category ships ON for everyone with no migration, because the stored value is the disabled set;
  opt-in categories are the exception and need a second switch.
- The PUT keeps what is stored for categories the caller's build cannot name, because such a build made no
  choice about them.
- A server-decided `mentions` does not exist, because the server cannot see mentions in ciphertext.
- A message the device cannot read at `mentions` does not alert, because the member chose to be interrupted
  only by a mention and a false alarm on every undecryptable frame breaks that choice; the message waits unread.
- `notifLevel=mentions` and `passive` are cleartext to Google and Apple, because they say how loud a
  conversation is, never what was said or who was named.
- A parked decision is never taken on another account's settings, because charter principle 1 (messages are
  yours).
- `@tous` rings only when picked, and in a salon only with the server's vouch, because neither a modified
  client nor a ciphertext merely containing the token may ring a salon.
- No rate limit exists on `@tous`, because abuse is a community governance question and a rate would be a
  clock deciding a notification; its audience is bounded by the grant, by `mentions`/`none`, and by each
  reader's one-gesture level.
- The category ids and push map live in one file mirrored by the frontend, because `categories.contract.test.ts`
  reads the server file and no compiler spans the boundary.

## How to verify

- In `apps/chat-delivery-service/src`: `push-category.spec.ts`, `notification-preferences.controller.spec.ts`,
  `notification-preferences.integration.spec.ts`, `messaging.push-category.spec.ts`, `push-payload.spec.ts`.
- In `apps/social-service/src/channels`: `mention-everyone.spec.ts`, `channel-unread-mentions.integration.spec.ts`.
- Frontend: `categories.contract.test.ts`, `conversationLevel.contract.test.ts`, `notificationPreferences.test.ts`.
- Logs: `[PUSH_SEND] level=none|mentions ... sent silent|the device decides`, `[SOCIAL_PUSH] category=<c> disabled`.
- Native halves are unit-tested on the decision and on what reaches FCM/APNs; whether they behave on a phone
  is a device reading ([device-verification](../device-verification.md)).

## See also

- [chat-delivery](chat-delivery.md) (index), [conversations](chat-delivery-conversations.md)
- [calls](../frontend/modules/calls.md), [mls-protocol](../protocols/mls-protocol.md)
- [charter](../../principes.md)
