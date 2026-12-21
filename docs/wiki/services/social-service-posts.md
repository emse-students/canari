# social-service - posts, feed, follows and bells

## Purpose

The news feed: posts (Markdown, polls, reactions, comments, pins, republications), who may read it,
how a publication is announced, how follows and bells decide who is pushed, and how a queued write is
made safe to send twice. CanaReels are posts of `kind = 'reel'`, on [reels](reels.md). Pin, spaces and
audience rules are on [profiles-and-access](../profiles-and-access.md).

## Where it lives

| What | Where |
| --- | --- |
| Routes | `apps/social-service/src/posts/posts.controller.ts` (`/api/posts`), `space-pins.controller.ts`, `republications.controller.ts`, `member-reposts.controller.ts` |
| Follows, bells | `follows/` (`follow-requests.controller.ts`, `follows.service.ts`, `follow-status.ts`, `account-bells.controller.ts`, `account-bells.service.ts`) |
| Visibility SQL | `spaces/reader-spaces.ts` (`IN_FEED_AUDIENCE_SQL`, `postVisibleToViewerSql`, `postVisibleToUserSql`, `announceRecipientsSql`) |
| Announce sweeper | `posts/post-announce.scheduler.ts` |
| Idempotence | `posts/post-client-id.ts`, `posts/comment-client-id.ts`, `posts/queued-edit.ts`, `posts/comment-claims-backfill.service.ts` |
| Tables | `posts` (comments, reactions, polls are columns), `post_notifications`, `deleted_post_ids`, `comment_client_ids`, `queued_edit_ids`, `user_follows`, `user_follow_notices`, `association_follows`, `account_bells`, `read_grants` |

## How it works today

### Routes (`/api/posts`)

| Method and path | Meaning |
| --- | --- |
| `GET /` | Paginated feed (`feed=all\|followed\|foryou\|custom\|associations\|reels`, `kind=reel\|post`, `multiMedia`, `ranked`); an expired reel is never served |
| `POST /` | Create (Markdown, poll or form, payment; `kind: "reel"` publishes a CanaReel) |
| `GET /audience` | Whether the caller may use the feed at all (the guard's own SQL) |
| `GET /search`, `GET /search/comments` | Search |
| `GET /:postId`, `PATCH /:postId`, `DELETE /:postId` | Read (404 for a scheduled or invisible post), edit (author), delete (author, `POST_AS_ASSO` holder, moderator, admin) |
| `POST /:postId/withdraw`, `.../comments/:commentId/withdraw`, `.../edits/:editId/withdraw` | The publish queue's Delete, see below |
| `POST\|DELETE /:postId/reactions`, `POST /:postId/polls/:pollId/vote`, `POST /:postId/comments` | Interactions |
| `PATCH /:postId/pin`, `PATCH /:postId/unpin`, `GET /space-pins/:spaceId` | A pin is per space (`SpacePinsService`), body `{ spaceId }`: the platform admin, or `MODERATE` in that space's BDE; at most `SPACE_PIN_LIMIT` = 3 shown per space, the rest `pending` |
| `POST /:postId/republication-requests`, `GET /me/republication-requests[/count]`, `DELETE /:postId/republications/:associationId` | A personal post carried by an association (needs the author's consent; the author answers through `POST /api/associations/proposals/:id/accept\|refuse`, `409 PROPOSAL_SENDER_GONE` when the asker no longer speaks for the association) |
| `GET /reel-limits`, `GET /my-reels` | Reel numbers, the author's reels with `expiringSoon` |
| `GET\|PUT /me/bells[/:kind/:targetId]` | The caller's bells |
| `POST\|DELETE /users/:userId/follow`, `GET users/:userId/follow-status`, `GET me/followers`, `DELETE me/followers/:userId`, `GET me/follow-requests[/sent]`, `POST me/follow-requests/:userId/accept\|refuse` | Follow requests |

`:postId` is a Postgres `uuid`; a malformed id is a `400` (the route-params guard, see
[social-service](social-service.md#path-parameters-are-declared-and-one-global-guard-reads-the-declaration)).
`AddCommentDto` refuses a comment with neither non-blank `text` nor `media` (`commentTextOrMedia`).

### Who may read the feed

`FeedAudienceGuard` (`posts/feed-audience.guard.ts`) sits after `NginxAuthGuard` on the feed read
endpoints (list, search, by id, calendar link). It asks the database, not `x-global-admin`.

| Caller | Gate | Posts returned |
| --- | --- | --- |
| no identity | `401` from `NginxAuthGuard` | none |
| global admin | 200 | every post |
| at least one space | 200 | posts whose rules reach one of their spaces |
| member of an association, no space | 200 | that association's posts and their own |
| none | `403` | none |

One post the reader may not see is `404`, before the moderation check whose `403` would confirm the id.
A post with a future `scheduledAt` is readable by id only by its author and a global admin
(`posts.service.scheduling.spec.ts`).

### A post is announced once, by a sweeper

`PostAnnounceScheduler` (every minute) announces a published post from its committed state, because
`scheduledAt` makes a post visible with no request happening.

- Migration 058 stamped every existing row (`UPDATE posts SET "feedNotifiedAt" = "createdAt"`): a null means "not yet announced", so a column shipped empty would announce the whole archive.
- Idempotence is `posts."feedNotifiedAt"` alone, stamped BEFORE the batch goes out (a conditional
  `UPDATE ... WHERE "feedNotifiedAt" IS NULL`): a crash loses one announcement where the other order
  would re-announce every tick.
- Recipients are `postVisibleToUserSql` asked of every user for that post, so a notification never
  points at a post its recipient would get a `404` for. Association post: everyone who can see it
  (type `association_post`, actor = the association). Personal post: the author's ACCEPTED followers
  who can see it (`followed_post`). `association_follows` is not consulted.

### Follow, bell, read grant

| | What it is | Decides who is pushed? |
| --- | --- | --- |
| Follow (`association_follows`, `user_follows`) | a reading preference feeding the "followed" feed | no for an association; a person's accepted followers are the personal-post audience |
| Bell (`account_bells`) | what the reader receives from ONE account: default (posts and lives), `lives`, `none` | yes, removes the recipient from the PUSH only |
| Read grant (`read_grants`) | access to read | no |

- The bell is applied in ONE place: `PostNotificationsService.fanOutPush` drops
  `AccountBellsService.withheldAmong(target, recipients)` before the push loop. The in-app
  `post_notifications` row is still written. If the lookup fails the push FAILS CLOSED and loud
  (`[NOTIFY] bell lookup failed`). The list is an allowlist, `BELL_PUSH_KINDS`: operational types
  (proposals, event validation, mentions, replies, reactions, comments) are never withheld; a
  `live_started` push is withheld at `none` only. Design:
  [engagement](../engagement.md#the-bell---data-model-and-how-it-combines-with-categories-and-mutes).
- Legacy association mute routes (`/api/associations/:id/push-mute`) read and write `account_bells`
  ([legacy-compatibility](../legacy-compatibility.md)).

### A follow of a person is a request first

- `POST users/:userId/follow` writes `user_follows.status = 'pending'`; only the person's answer
  makes it `accepted` (`acceptedAt`). An association, list or institution is followed at once.
- **Every reader of "a follow" goes through `acceptedFollowSql`** (`follows/follow-status.ts`): the
  Suivis feed, the announce sweep, the republication rule, the live push. Erasure and block severing
  delete rows whatever their status.
- Migration 114 added the column with `DEFAULT 'accepted'` (existing follows stay accepted) then set
  the default to `'pending'`, so a writer that forgets the column fails closed. Estates run
  `NODE_ENV=production`, so `synchronize` never reshapes their schema.
- Ask: ONE `INSERT ... SELECT ... ON CONFLICT DO NOTHING` carrying both conditions (target is a
  `users` row, else `404 FOLLOW_TARGET_NOT_FOUND`; no block either way, else `403 FOLLOW_BLOCKED`).
  A muted account may not ask. Caps: `FOLLOW_PENDING_MAX` = 100 unanswered (`409
  FOLLOW_PENDING_LIMIT`), `FOLLOW_ASKS_PER_DAY` = 50 newly told people (`429 FOLLOW_DAILY_LIMIT`),
  `FOLLOW_ASKS_PER_MINUTE` = 30 per caller. The caps are counts, so each ask is ONE transaction that
  first takes a transaction-scoped advisory lock keyed by the asker.
- **Every refusal of the follow and moderation routes carries a code** (2026-12-20; `FOLLOW_CODES` in
  `follows/follows.service.ts`, `common/refusal-codes.ts`): `FOLLOW_SELF` (400), `FOLLOW_NOT_FOUND` (an
  unfollow with no follow), `FOLLOW_REQUEST_NOT_FOUND` (accept, refuse or withdraw with no request),
  `FOLLOWER_NOT_FOUND`, `FOLLOW_ASSOCIATION_NOT_FOUND` (404), `FOLLOW_CHANGED` (409, retryable),
  `ACCOUNT_RESTRICTED` (403, a muted account: follow, post, react, repost, republish),
  `COMMENT_NOT_FOUND`, `REPORT_NOT_FOUND`, `MODERATION_RECORD_NOT_FOUND`. The body is built by
  `refusalBody(status, code, message)` (`common/refusal-body.ts`) and REPEATS `statusCode`: the client
  reads WHO refused from the body of a 404 or 403 that decides a destructive step (`refusalOrigin`), and
  a `{ code, message }` body without it would be read as the edge's. `refusal-body.spec.ts` fails on a
  bare `throw new XxxException('sentence')` anywhere under `follows/` or `moderation/`. The client words
  `FOLLOW_CHANGED` and `ACCOUNT_RESTRICTED` (`describeFollowRefusal`); the others are states a screen
  handles by status or ignores.
- A request re-reads the block after its insert and deletes its row if one landed meanwhile.
- Told once per pair from durable state: the first `follow_request` and first `follow_accepted` claim a
  `user_follow_notices` row (never a clock); a claim whose notice is never sent is released.
- Accept is ONE conditional `UPDATE ... WHERE status = 'pending' AND no block`. Refuse deletes the row
  silently. Withdraw is one `DELETE ... RETURNING status`. Pushes `social_follow_request` and
  `social_follow_accepted` file under the `follows` category in chat-delivery.
- `DELETE /internal/follows/between` removes every row between two people on a block.
- `GET users/:userId/follow-status` answers `{ following, status }`, `following` true for a pending request too (the meaning a client older than request screens gives it, [legacy-compatibility](../legacy-compatibility.md)). `GET me/followers` (most recently ACCEPTED first) and `me/follow-requests/sent` are the only lists: no rule says who may read
  another person's followers.

### Typed refusals of the other areas

The third slice (2026-12-21): `coorganisation/`, `proposals/`, `canaquiz/`, `spaces/`, `users/` and
  `read-grants/` have no bare sentence left either (the guard's list names them): the not-found family
  (`ASSOCIATION_NOT_FOUND`, `EVENT_NOT_FOUND`, `SPACE_NOT_FOUND`, `QUIZ_NOT_FOUND`, `GAME_NOT_FOUND`,
  `PLAYER_NOT_FOUND`, `ANSWER_NOT_FOUND`, `USER_NOT_FOUND`, `TAG_NOT_FOUND`, `PROPOSAL_NOT_FOUND`),
  the co-organiser pair (`COORGANISER_IS_OWNER`, `COORGANISER_ALREADY`), the proposal states
  (`PROPOSAL_KIND_UNKNOWN`, `PROPOSAL_KIND_MISADDRESSED`, `PROPOSER_NOT_ALLOWED`, `PROPOSAL_ALREADY_MADE`,
  `PROPOSALS_VIEW_FORBIDDEN`, `PROPOSAL_DECIDE_FORBIDDEN`, `PROPOSAL_NO_RECEIVER`,
  `PROPOSAL_ALREADY_DECIDED`), the cotisation tier (`COTISATION_NOT_ENABLED`, `COTISATION_TIER_UNKNOWN`,
  `COTISATION_TIER_REQUIRED`) and `CANAQUIZ_DISABLED` (the switched-off 404). All are builders in
  `common/refusal-codes.ts`; no client words them yet.

The fourth slice (2026-12-21): `associations/` (about 220 sites: the shop and its checkout, the vault,
  the Lydia cashiers and the Responsable handover, payment delegation, partnerships, posters, refunds,
  role history, the calendar range, the three guards) has no bare sentence left. Its 126 codes live in ONE
  registry, `common/association-refusal-codes.ts` (`ASSOCIATION_REFUSALS`, each row `[status, sentence]`,
  built by `associationRefusal(code, message?)`; a site with a detail passes it as `message`); the
  association, event, space and user not-found answers reuse the shared builders. A class that already
  carries its own code (`ReviewCohortBoundaryException`) is not a bare sentence, and the guard no longer
  scans project classes. `refusal-body.spec.ts` tests every row (status, code, sentence) and that no code
  repeats one of `refusal-codes.ts`. **The table form (`association-refusal-codes.ts`: one registry of `[status, sentence]` rows and one builder) is the template of every later area**; the guard also fails when an exception class carries another status than the row or builder it is given, and it flags any built-in `\w+Exception` with a bare sentence, a project class carrying its own code excepted.

The fifth slice (2026-12-21): `forms/` (about 130 sites: the publish rules of the editor, the answer files and their retention, the export labels, the form and submission lookups, the guest receipt and the payment hand-off) has no bare sentence left. Its 51 codes live in ONE registry, `common/form-refusal-codes.ts` (`FORM_REFUSALS`, rows `[status, sentence]`, built by `formAreaRefusal(code, message?)`; the name differs from `formRefusal` of `answer-bounds.ts`, which builds the answer-validation 400). One code per cause: every missing export label is `EXPORT_LABEL_MISSING` with the key in `message`; all the "Form not found" answers are `FORM_NOT_FOUND`, the submission ones `FORM_SUBMISSION_NOT_FOUND`. Refusals that already carried a code (`submit-refusal.ts`, `answer-edit.ts`, the product grid, the guest limits) were left alone. The prose guard is now inverted: in a guarded directory ONLY a builder call (`refusalBody`, `xxxBody`, `associationRefusal`, `formAreaRefusal`), a `{ code, ... }` literal, a `{ ...builder() }` spread, a ternary of those, or a project class with its own code is accepted; a string, a template, an identifier or no argument is flagged (the per-file list of trusted locals of this slice was deleted by the sixth, below). It found, and this slice coded, the six uncoded sites the literal-only scan missed in `associations/` (`PAYMENTS_DISABLED`, two onboarding refusals, the two tier clashes, the tag-gated product). The guard now checks the class status against the row of BOTH registries, reading an `HttpException` status from its `HttpStatus.X` argument, and no code repeats one of `refusal-codes.ts` or of the associations registry.

The sixth and last slice (2026-12-21): `posts/`, `channels/`, `internal/`, `minesweeper/`, `pricing/`, `public/` and `admin-queues/` (about 250 sites in the end, far more than the 50 first counted) have no bare sentence left, so every directory of the service is guarded. One registry per area, all built by `defineRefusals(rows)` of `common/refusal-body.ts` (rows `[status, sentence]`, the builder is `build(code, message?)`): `post-refusal-codes.ts` (`postAreaRefusal`, 50 codes: comments, polls, reels, reposts, republications, queued edits, the feed gate), `channel-refusal-codes.ts` (`channelAreaRefusal`, 37: ordering, polls, key release, distribution reads), `internal-refusal-codes.ts` (`internalAreaRefusal`, 24: the missing-field answers of the service-to-service routes; the shared-secret check stays uncoded on purpose: three services keep a byte-identical copy, and the forms controller calls it too), `minesweeper-refusal-codes.ts` (23, prefixed `MINESWEEPER_`), `pricing-refusal-codes.ts` (36, prefixed `PRICING_`: the grid and rule validation, the facts a price needs), `public-refusal-codes.ts` (4) and `admin-queue-refusal-codes.ts` (3). The community module keeps its own ten codes (`communityRefusal`, [channels](social-service-channels.md#refusal-codes)). Three codes are told with `refusalBody` directly because their status is not fixed by the cause (`CHANNEL_NAME_INVALID` for a salon name, `CHANNEL_SEND_FAILED`, `ERASURE_WORKSPACE_REPAIR_FAILED`, 503 when transient and 409 otherwise); a code already in another registry is reused, never repeated (`IMAGE_NOT_YOURS`, the association and post not-found answers). The not-found, forbidden and "already taken" sentences of the id-idempotent writes (`COMMENT_ID_TAKEN`, `POST_ID_TAKEN`, `EDIT_ID_TAKEN` and their `_DELETED` / `_WITHDRAWN` twins) are separate codes because a client replaying its own write must tell "that is mine, done" from "that is somebody else's". No client words the new codes yet.

**The guard, tightened in the same slice** (`refusal-body.spec.ts`, the scanner is `refusal-scan.ts`): an argument is parsed by balanced brackets, strings and comments skipped, so a multi-line body and a `:` or a `code` of LATER code can no longer fool it; the `CODED_LOCALS` allowlist is gone (the four sites that relied on it throw `refusalBody(...)` directly); an object literal needs `code` AND `statusCode` as TOP-LEVEL keys (`code: X` or the shorthand `code`), so `{ message: 'invalid code' }`, `{ details: { code } }` and a `{ code, message }` with no status are flagged (about 330 older literals of the guarded areas gained their `statusCode`, so a destructive 404 is still read as the service's and not the gateway's, see `refusalOrigin`); a ternary is accepted only when both branches are coded; a `fooBody()` is accepted only when it is a function this spec imports (the builders `refusal-codes.ts` exports, the area builders, `refusalBody`, `communityRefusal`, `permissionMissingRefusal`); `new HttpException(body, status)` is judged by its body and its status; and `refusalBody(409, ...)` must sit in the exception class of that status. Each rule has a control case that fails when the rule is loosened. No code may be in two registries, nor repeat a shared constant.

### A post created twice is the same post

`POST /api/posts` takes an optional `id` (`CreatePostDto.id`, a random UUID v4, `@IsUUID('4')`); the
primary key is the idempotency key. `createPost` calls `replayClientId`: absent, insert (`insert`, never
`save`); the caller's, return the stored post; another author's, `409` (`clientIdVerdict`). A
concurrent loser's `23505` is answered as a replay.

A deleted post is never created again: migration 135's `deleted_post_ids (id, "deletedAt")` is written
by an `AFTER DELETE ON posts` trigger, so EVERY hard delete path writes it; a create under a retired id
is `410`. `POST /api/posts/:id/withdraw {mediaIds}` writes the tombstone FIRST, deletes the row if
present, then the named media no live post, comment or salon message cites
(`PostMediaRetentionService.deleteWithdrawnMedia`). It is only ever the caller's own post, an admin
included (`409` otherwise).

### A queued comment or edit is the same write twice

Migration 199 adds `comment_client_ids` and `queued_edit_ids`; the capability `queuedWrites` in core's
`/api/version` tells the client the routes exist.

- A comment id is unique across EVERY post (`POST .../comments` takes an optional `id`, UUID v4):
  `addComment` claims the id of every comment under the post's row lock. A replay by the same writer on
  the same post is answered from the stored row; anything else is `409`. The boot backfill
  (`CommentClaimsBackfill`, `claimUnclaimedComments`) claims comments an older server wrote.
- A comment that went stays gone: `writeComments` retires the claim of every comment leaving the array;
  a create under a retired id is `410`.
- `PATCH /:postId` takes `editId` and optionally `base` (the text and media ids the edit started from);
  a changed base is `409 POST_EDIT_STALE`. The claim row is held for the whole edit and marked
  `appliedAt` in the transaction that ends it. `POST .../edits/:editId/withdraw` answers
  `{ ok, landed, post }`: `landed: false` retires the id and deletes only media no live row cites.
- Lock order for EVERY writer: the post row, then the claim row; the claims are not a foreign key to
  `posts`, to avoid that deadlock. Claims die with their post (migration 199's `AFTER DELETE` trigger);
  the account erasure anonymises them after the scrub and locks every post it will write in ONE
  id-ordered `FOR UPDATE` (`ERASURE_POST_LOCK_SQL`).
- The overlap limit: a comment the OLD replica writes after the new replica's boot backfill stays unclaimed until the next boot (only the deploy that first ships the claim, or a rollback), and an unclaimed comment costs only that its public id could be claimed by a copy on another post.
- Withdraw routes are throttled 60 a minute per user (`UserResourceThrottlerGuard`).

## Rules in force

- A gate is only a gate if it can say no: `auth_request` in the edge config answers 200 for a logged-out
  caller, so the feed asks the database (`FeedAudienceGuard`).
- Every SQL fragment of a visibility rule is parenthesised, because `AND` binds tighter than `OR`.
- Notification idempotence is a durable column or table, never a window or a clock.
- A push that is withheld by a bell is still a bell row; a bell failure never pushes everyone, because
  that would override a stated choice.
- A moderation or tombstone table keeps an id and a date and nothing else, because it must not outlive
  its post's content.
- A removal path added later must not need to remember tombstones: triggers on `posts` do it.

## How to verify

In `apps/social-service`: `post-announce.scheduler.spec.ts`, `posts.service.scheduling.spec.ts`,
`posts.controller.post-id.spec.ts`, `post-client-id.spec.ts`, `posts.service.client-id.spec.ts`,
`comment-client-id.spec.ts`, `posts.service.queued-edit.spec.ts`; with `SOCIAL_IT_DATABASE_URL`:
`comment-write.integration.spec.ts`, `follow-requests.integration.spec.ts`,
`reader-spaces.integration.spec.ts`.

## See also

[social-service](social-service.md), [reels](reels.md), [profiles-and-access](../profiles-and-access.md),
[engagement](../engagement.md), [posts module](../frontend/modules/posts.md),
[legacy-compatibility](../legacy-compatibility.md).
