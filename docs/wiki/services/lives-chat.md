# Lives: chat, reactions and mentions

## Purpose

Comments and floating reactions on a live: sealed with the live key, ephemeral, moderated like posts. The row, key and ingest are in
[lives](lives.md); the report of a chat line and the strikes in [lives-moderation](lives-moderation.md).

## Where it lives

| What | Where |
| --- | --- |
| Routes | `apps/social-service/src/lives/live-chat.controller.ts` |
| Logic | `live-chat.service.ts`, `live-chat-seal.ts` (server-side opening, used by reports only) |
| Tables | `live_chat_messages`, `live_reaction_bursts` (migration `098_live_chat`), `"mentionedUserIds"` column (migration `154`) |
| Constants | `live.constants.ts`, served by `GET /api/lives/limits` (`chatMessageMaxChars`, `chatSealedMaxBytes`, the two rates, `chatBacklog`, `reactionKinds`, `reactionWindowMs`) |
| Client | `frontend/src/lib/live/liveChatCrypto.ts`, `liveChat.ts`; [live](../frontend/modules/live.md) |

## How it works today

### Routes

| Route | Who | Answers |
| --- | --- | --- |
| `GET /api/lives/:id/manifest?chat=1[&messagesAfter=<seq>][&reactionsAfter=<seq>]` | who may watch | the manifest plus `chat: { messages, messagesCursor, reactions, reactionsCursor }` (and the [arrival fields](lives-viewers.md#arrival-lines)). `messages`: ascending `seq`, at most 100 after the cursor (newest 50 without one), each `{ id, seq, authorId, clientId, sealed (base64), createdAt }` or a tombstone `{ id, seq, hidden: true }`. `reactions`: `[{ window, counts }]`. Pass each cursor back as is. Without `chat=1` the manifest is unchanged. To a reader the chat is withheld from, `messages` is empty and `withheld: true` |
| `POST /api/lives/:id/messages` `{ clientId, sealed }` | who may watch, not muted, chat not withheld | `201` the message. `400 LIVE_MESSAGE_INVALID` (not a uuid, not base64, outside 29..928 bytes), `403 LIVE_MUTED`, `403 LIVE_CHAT_WITHHELD`, `409 LIVE_MESSAGE_CONFLICT`, `429 LIVE_MESSAGE_TOO_FAST` (with `retryAfterMs`), and the watch refusals |
| `POST /api/lives/:id/reactions` `{ burstId, counts }` | who may watch, not muted | `201 { burstId, seq }`. `400 LIVE_REACTION_INVALID`, `403 LIVE_MUTED`, `409 LIVE_REACTION_CONFLICT`, `429 LIVE_REACTION_TOO_FAST` (with `retryAfterMs`) |
| `POST /api/lives/:id/messages/:messageId/hide` | whoever speaks for the live, or staff (`isContentModerator`) | `200 { liveId, messageId, hidden: true, closedReports? }`, idempotent; `404 LIVE_MESSAGE_NOT_FOUND`, `404 LIVE_NOT_FOUND`, `410 LIVE_ENDED` |
| `POST /api/lives/:id/mention-audience` | who may watch | narrows the ids the `@` picker offers (below) |

Every chat route answers what the live's other routes answer: `410 LIVE_ENDED` with `endedAt` and `endReason` (a write reaching a live purged after a cut gets the
`410 cut` through `refuseIfCut`).

### The model

- **Storage is PostgreSQL rows** with a cascading foreign key on the live, not a Redis buffer: order is the row lock, idempotence a unique index, the rate a COUNT
  of durable rows, the erasure two SQL statements the coverage spec sees, retention the live row's own deletion. Redis stays the seat counter.
- **Retention**: a message is erased with the live, by the cascade when its row is deleted (at the broadcaster's end or by the 30 s sweep); there is no
  grace and no chat replay. The exception is a reported line, kept until handled ([lives-moderation](lives-moderation.md#a-reported-chat-line)). Database
  backups may hold the rows of a live that crossed a nightly dump ([register of processing](../compliance/register-of-processing.md)).
- **Transport is the manifest poll** the viewer already makes (once a second), not the WebSocket gateway nor a second endpoint: one request per viewer per tick
  (a sibling route would double the `auth_request` sub-requests), and the audience is a visibility predicate in social-service the gateway knows nothing of. The
  cursor is a sequence number, so a lost poll loses nothing. The nginx limits are untouched (`/api/lives` limits only `PUT` per address).
- **Order**: a server sequence per live (`lives."chatSeq"`, `lives."reactionSeq"`) incremented under the live's ROW LOCK in the transaction that inserts, so a snapshot
  sees a gapless prefix and "the highest seq I was given" never skips a row (a `bigserial` would commit out of order).
- **Idempotence**: the client's `clientId` is unique per `(live, author)`; a repeat with the same sealed bytes answers the stored message, other bytes are `409
  LIVE_MESSAGE_CONFLICT`. A reaction burst's `burstId` is unique the same way.
- **Rates** per account per live, counted from the rows under the row lock by the database clock: 3 messages per rolling 5 s; 2 bursts and 10 taps per rolling 2 s.
  `retryAfterMs` is when the OLDEST row of the window leaves it, read from the rows.
- **Reactions are aggregated by the server**: the client sums its taps and sends ONE burst `{ burstId, counts: { like: 3 } }` per tick at most; the poll answers the
  sums per 2 s window (`window` = the burst's age in 2 s steps), minus the viewer's own bursts and minus bursts of accounts blocked either way. Kinds
  (`LIVE_REACTION_KINDS`): `like`, `laugh`, `clap`, `fire`, `canari` (ASCII wire names, drawn with the Noto pictures, [emoji](../frontend/emoji.md); no sad or angry
  on purpose); an unknown kind is `400 LIVE_REACTION_INVALID`. Reactions are NOT sealed: the server must add them up.
- **Who may post**: who may watch (`assertMayWatch`) and not muted (`403 LIVE_MUTED`); the ended and removed checks are REPEATED under the row lock, so a removal or an
  end that commits first is never overtaken. No seat is needed (a message costs no bandwidth).
- **Blocks**: a viewer never receives messages or taps of an account blocked either way (`blockedUserIdsFor`, filtered per poll).
- **Content**: plain text, at most 300 characters (UTF-16 units, the client's to enforce before sealing); the server bounds the SEALED size (29 to 928 bytes:
  12 IV + at most 900 UTF-8 bytes + 16 tag). A link stays text, no media.
- **A late joiner**: the first poll without `messagesAfter` answers the newest 50 messages the viewer can SEE (hidden ones and blocked authors are left out in the
  SQL BEFORE the limit) and a cursor that is the live's highest seq read before the rows (a row read twice is deduped by the client on `author:clientId`); no reaction
  backlog.
- **Hiding**: `hide` erases the ciphertext (`sealed = NULL`, `hiddenAt` set) and gives the row a NEW sequence number, so the next poll carries a tombstone and every
  viewer removes the line. Who may: whoever speaks for the live (its broadcaster, or a holder of `POST_AS_ASSO` of its association) or staff. After the end, staff
  close the open reports of a line (never their own line, `403 LIVE_CHAT_OWN_LINE`), holders hide a line whose row still stands without touching any report
  ([moderation-authority](../moderation-authority.md#lives-their-chat-cuts-and-replays)). A removed viewer cannot post.
- **Push**: none, except a mention. A push per message to 24 viewers is noise.

### The seal (C12) and what it does not protect

The message is sealed with the LIVE KEY (AES-256-GCM, fresh 12-byte IV): `iv + ciphertext + tag`, AAD `canari-live-chat-v1` `0x00` + the live id (16 raw bytes) + the
`clientId` (16 raw bytes) + the author's account id (UTF-8), built in `liveChatCrypto.ts` (`LIVE_CHAT_V1_MAX_CHARS` 300 is part of the v1 format; a longer plaintext is
`LiveChatOpenError('out-of-format')` and dropped like any line that does not open; a line is drawn as one run so line breaks collapse). The AAD binds a line to its
live, author and idempotence key: another author's ciphertext, or another live's, fails to open and is dropped. Chat, segment and poster seals are domain-separated. An
adversarial review of the seal found it sound. What it does NOT give, stated:

- **No confidentiality against whoever holds the database or its backups, or social-service itself**: a line lives only in social-service's database, beside the key.
  The seal gives integrity of place and author.
- The sequence number is not in the AAD, so the server can reorder, drop or replay lines (a replay is not drawn twice, the client dedupes).
- A tombstone is not authenticated: a hide is the server's word, and moderation is the server's job.
- The ciphertext length reveals the exact UTF-8 length (no padding).
- Reactions are plaintext (kind counts per member per 2 s window).
- Declared mentions are not bound to the sealed text, and who wrote a line is the server's word (the authenticated `x-user-id` it stores); one key seals segments and chat, so
  only server write authorisation separates them. Each is accepted by design because the server cannot read the line.
- The report route answers `LIVE_CHAT_REPORT_MISMATCH` against `201`, so it confirms a guessed plaintext, with no bound on mismatches. Accepted: whoever may report holds the live key and can open the line anyway, so the guess gains nothing a viewer lacks; each mismatch is logged once (`logMismatchOnce`).
- A broadcaster's client that reused a key across lives would let an earlier audience read a later one. Accepted: `generateMediaCek` draws 32 fresh bytes per live, and the live id in every AAD stops a line or a segment moving between lives.
- An erased account's lines are deleted (no copy stays, a joiner never sees them) but no tombstone is emitted, so a viewer who already drew one keeps it until the viewer
  closes.

### Mentions

- **The picker** (`POST /:id/mention-audience`, `liveMentionRecipientsSql('suggest')`) offers what a chatter can already see (charter principle 1): FIRST the people the chat has
  shown (whoever wrote, whoever the broadcaster was told arrived, the broadcaster), THEN accounts found by the shared name search and narrowed by the endpoint. The endpoint carries
  only the part of the audience read from profile facts (an association's reach, the spaces a member's live shares, `followers: false`), whoever wrote one of the newest
  `LIVE_CHAT_BACKLOG` lines, and the author's own blocks; it carries nothing about who follows whom and not a removal or a block with the broadcaster. Cost accepted: on a member's
  live a follower from outside the broadcaster's spaces is offered only once they have written; they are still told when a line mentions them.
- **A line** keeps the stored token `@[<64-hex id>]` inside the sealed text, and the client sends `mentions: [ids]` in the clear beside it (at most 20 declared, the first 5 kept):
  candidates, because the server cannot read the line.
- **Who is told** is narrowed IN THE INSERT'S TRANSACTION (`liveMentionRecipientsSql`): they can see the live by the plain rule of a post (a read grant does not count), are not removed
  from it, have no block either way with the author or the broadcaster, and are never the author; the broadcaster can be mentioned. The send's answer never depends on who was reached:
  the fan-out starts after the commit and is NOT awaited (`startMentionFanout`), and a replica going down settles the ones it owes.
- **Once, not a flood**: one push per addressed person per line INSERTED (a retried send tells nobody), and the same author tells the same person at most once per minute on a live,
  counted from `live_chat_messages."mentionedUserIds"` (migration 154), never a clock.
- **The notification**: push `social_live_mention` ("X vous a mentionne dans un live", the body the live's title or a fixed sentence), category `mentions` (the reader's own switch),
  NO bell row (a live is deleted at its end), the tap opens the live by `liveId`. Sent after the commit, never throws: a failure is logged `[LIVE_MENTION]` and the line stands. Own key
  and native strings in Android, iOS app and NSE.
- **Drawn** as the shared amber chip (`LiveChatMention`, a `span role="link"`), the mentioned viewer's line tinted; a `#word` and a link stay text. A mention costs 67 of the 300
  characters. A build that predates mentions draws the raw token; the only lever, `LIVE_MIN_CLIENT_VERSION`, would shut those builds out of every live and is the owner's call.

### The row lock

A message, a burst and a hide take the live's row lock (`SELECT ... FOR UPDATE`) FIRST, like the ingest's two steps, the end and a removal; none calls another service inside the
transaction. So an ingest may wait behind a few short transactions bounded by the C6 rates. A refused write still takes the lock (the window is counted under it), so a client that
ignores `retryAfterMs` contends with the ingest for what it is refused; the app's own client sends at most one burst per tick. The account erasure deletes messages and bursts AFTER
`lives_broadcaster` (the lock order every chat write takes), so an erasure and a message on the account's own live wait for each other rather than deadlock; a message that commits after
the erasure's DELETE was not visible to it and survives until its live ends.

## Rules in force

- A chat line is never in the media store, because it lives beside the key that opens it and so the seal gives no confidentiality against the database.
- Every chat write takes the row lock first and calls no other service inside the transaction, because order, idempotence and the rate are all decided there.
- A rate is a count of durable rows against the database clock, because a device clock would let retries change the rate.
- A hidden line is erased and re-sequenced, never flagged, because nobody may read it again and the cursor must carry the hide without a second channel.
- A mention's push is never the answer to a send, because who was reached must not depend on who sees the response.
- The chat's AAD binds live, author and `clientId`, because a line must not be replayable under another name or live.

## How to verify

`lives.integration.spec.ts` (PostgreSQL: row lock, sequences, rates, hide, mention narrowing, erasure), `lives.controller.spec.ts`, `live-chat.service` specs, `liveChatCrypto.test.ts`,
`LiveChatPanel.svelte.test.ts` (client), `push-content.spec.ts`, `nativeStrings.test.ts`. Logs: `[LIVE_MENTION]`.

## See also

[lives](lives.md) - [lives-viewers](lives-viewers.md) - [lives-moderation](lives-moderation.md) - [live (client)](../frontend/modules/live.md)
