# Follow requests, accepted followers and member reposts (WP-F1 to WP-F7)

**Purpose.** Following a person is a REQUEST the person accepts; an ACCEPTED follower reads that person's
personal posts across spaces; a member may repost a post to their own accepted followers with the author's
consent. Associations, lists and institutions stay free to follow. Not covered: republication by an association
([republication](republication-and-proposals.md)).

## The decisions in force

1. **All personal accounts are private**: following any PERSON is a request the person accepts; there is no
   public/auto-accept variant, no per-profile default and no setting. "Private" governs who may FOLLOW; space
   visibility of the Tout feed is unchanged. A private account stays findable by name and can be asked. No
   age- or profile-based distinction exists or is stored.
2. **Existing follows were kept, recorded as accepted** (migration 114, `acceptedAt = createdAt`) and open across
   spaces exactly like an answered follow ("Ouvrir a tous les abonnes"); no one-time notice was sent (owner:
   "Non, ouvrir directement"); each person may prune their followers.
3. **Visibility opens to ACCEPTED followers only**, whatever their space: the Tout feed stays filtered by spaces
   for non-followers, so what widens is exactly what the author approved, one person at a time.
4. **A member's repost of an ENTITY post widens it to the reposter's ACCEPTED followers** with no consent from the
   entity; never an anonymous post; blocks both ways; the hide cascades. A repost enters Suivis at repost time;
   notices go only to readers who NEWLY see the post.

## How it works today

- **Data.** `user_follows.status` (`pending` | `accepted`, a CHECK; default `pending` so a writer that forgets
  the column fails closed); a partial index serves the inbox. `POST /api/posts/users/:id/follow` writes a
  `pending` request and answers `{ok, status}`; `DELETE` unfollows or withdraws; `GET .../follow-status` answers
  `{following, status}` (`following` stays true for a request for older builds,
  [legacy-compatibility](legacy-compatibility.md)). EVERY reader counting follows ANDs ONE fragment,
  `acceptedFollowSql` (`follows/follow-status.ts`): the Suivis arm (`getFollowedUserIdsForUser`), the announce
  sweep (`announceRecipientsSql(true)`), the personal republication's newly-reached rule and the live push
  (`liveAudienceSql`). A pending row read as a follow would be a leak. Erasure and block severing delete
  whatever the status. Details: [social-service-posts](services/social-service-posts.md#a-follow-of-a-person-is-a-request-first).
- **The request API.** `GET` pending requests FOR the caller; `POST .../accept` (pending -> accepted under a row
  lock, so a concurrent withdraw cannot be accepted); `POST .../refuse` (the row is deleted; tells nobody; a later
  ask is allowed). A new request notifies ONE person (`follow_request`: bell + push, NOT in
  `MUTABLE_PUSH_TYPES`); an acceptance notifies the requester (`follow_accepted`); each at most ONCE per pair from
  `user_follow_notices` (never a clock); the ask route is throttled (`FOLLOW_ASKS_PER_DAY` = 50). An ask of a
  non-person is 404 `FOLLOW_TARGET_NOT_FOUND`, across a block 403 `FOLLOW_BLOCKED`, both decided inside the one
  `INSERT ... SELECT`. A re-ask after a refusal rewrites the target's unread bell row (no push, one row per pair).
- **The lists.** My ACCEPTED followers (a person sees only their own), "Retirer" (the removed person is told
  nothing and may ask again), my outgoing requests. Each page is at most `FOLLOW_PAGE_MAX` = 100 rows, newest
  first, ordered `(instant DESC, id DESC)`, with an opaque `cursor` (`follows/follow-cursor.ts`: PostgreSQL's own
  text of the instant plus the row id, never a JS `Date`, which drops microseconds) and `?after=<cursor>`; no
  `offset`. The client appends pages behind "Voir plus" (`nextFollowCursor`, `appendFollowPage`). Screens:
  `/notifications/follow-requests`, the profile section `followers`, a `follows` notification category with its
  switch; the profile button has three states (Suivre / Demande envoyee / Abonne(e)). A save from an older build
  must not re-enable a category it does not know (`unknownDisabled` in `notifications/preferencesApi.ts`).
- **Accepted followers read across spaces (WP-F5).** `acceptedFollowerOfAuthorSql` is ORed into the personal branch
  of `postVisibleToUserSql` and `liveVisibleToUserSql`, never the association branch. It holds when an `accepted`
  row links reader to author, NO block stands between them either way (checked, not trusted to the best-effort
  severing), and both stand on the same side of the review cohort's boundary. **Never an anonymous post** (a
  follower would learn who wrote it; a live has no anonymous form); never a read grant. `followers: false`
  (`FollowerOpts`) is passed by the `all` and `custom` arms of `listPosts`; the CanaReels viewer (`feed=reels`,
  the union of the three tabs) asks the whole predicate; the Associations arm drops the member-repost door
  (`memberReposts: false`: a post reached only through a followed person's repost is in Suivis, never in
  Associations); search, by id, comments, reactions, votes, the request menu (a cross-space follower may ASK to
  carry; nothing widens before the author consents), the announcement and the newly-reached rules all count the
  follower. The disjunct reads no republication, so the predicate stays monotone. Revocation is the row:
  `leave`, "Retirer" or a block deletes or overrides it, and the first two drop the feed cache.
- **A block's left-over follow cannot come back.** `UserBlocksService.unblock` (core-service) severs the pair, both
  directions, BEFORE deleting the block row, and a failed severing refuses the unblock with a 503 and leaves the
  block; an ask and an acceptance are both refused across a block inside their own statement.
- **The gate admits a follower**: `IN_FEED_AUDIENCE_SQL` also admits the holder of one accepted follow, so a staff
  member with no membership is not pushed a post the gate then refuses.
- **Member reposts (WP-F6).** Migration 121 (`member_reposts(postId, reposterId, repostedAt)`, key the pair,
  cascade on the post; `user_repost_settings(userId, allowReposts)`, NO ROW IS THE DEFAULT, ON; `posts."allowReposts"`
  NULL follows the setting) and 123 (`member_repost_notices(postId, recipientId)`, the told ledger).
  `memberRepostReachesUserSql` is ORed into the personal AND association branches: an ACCEPTED follow links reader
  to a reposter, the post is not anonymous, reader/reposter/author on the same cohort side, no block between
  reader and reposter (and, for a PERSONAL post, none between reader/reposter and author; the author pairs are
  left out for an entity post because its `authorId` is the officer and a feed changing with a block would name
  them). Left out of Tout and the promo browse (`followers: false`) and the Associations feed. Never a read grant.
  - **A repost never outlives what its reposter holds**: `memberRepostCarriesSql` also asks that the reposter
    STILL sees the post FIRST-HAND (`memberReposts: false, readGrants: false`, never recursing) and is not muted
    (`user_moderation.isMuted`). The row stays and reaches nobody until access returns; the SAME helper filters
    "Republie par" names and the Suivis arm (`followedRepostLateralSql`, `republishedFeedAtSql`).
  - **NO CHAIN**: only a reader who sees the post FIRST-HAND may repost it (`FIRST_HAND`,
    `member-reposts.service.ts`); the author's consent covers one step. An association is never the second step:
    every D38/D38b path asks the predicate with `memberReposts: false`.
  - **Consent is state, not a predicate term**: `repostConsentSql` (an entity post always; a personal one by its
    override, else the setting, else ON) is read by the write under the author's advisory lock
    (`member-repost:author:<id>`) then the post row; turning the setting off, or an override leaving a post
    without consent, deletes the rows it no longer covers under the SAME lock in the same transaction.
  - **NEVER the post of a members-only entity or an unlisted type**: `memberRepostablePostSql`
    (`spaces/reader-spaces.ts`) requires the association's type in `MEMBER_REPOSTABLE_ASSOCIATION_TYPES` (an
    allowlist: association, list, institution; a new kind stays refused until listed) AND at least one audience
    rule (an association with no rule is read by its members only and a repost would carry its post past that
    circle). One clause read by the write, the card's `repostable` offer and inside `memberRepostCarriesSql`, so
    a stale row carries nothing and no row is deleted.
  - **Refusals in order, each a typed `MEMBER_REPOST_*` code**: absent/hidden/scheduled/expired 404; not seen
    first-hand without grant or admin reach 404 (a reader who sees it only through a repost included);
    anonymous 400; the reposter's own personal post 400; a block with a personal post's author is the SAME 404
    as a post not seen, body included (a refusal never distinguishes a block); no consent 403; already reposted
    409; a muted account refused at the route. An entity post the reposter wrote is NOT refused as "own" (that
    would tell them whose it is).
  - **Who is told**: `NEWLY_REACHED_BY_MEMBER_REPOST_SQL`, asked under the post row's lock BEFORE the row exists:
    the reposter's accepted followers who cannot see the post now, minus blocks and the cohort. A PERSONAL post is
    told at the repost; an ENTITY post not yet announced is told nothing (the sweep tells everyone who sees it).
    Type `member_repost`, push `social_member_repost`, category `posts`. **ONCE PER (post, reader), EVER**: the
    repost's transaction inserts the pairs into `member_repost_notices` (`ON CONFLICT DO NOTHING RETURNING`) and
    tells only the pairs it wrote; at most once (a pair is recorded even if the push after commit fails, logged).
    The sweep records its share in the same ledger in its stamp transaction
    (`ANNOUNCE_ENTITY_RECIPIENTS_RECORDING_REPOSTS_SQL`), and recipients plus ledger rows are ONE statement (a CTE),
    because as two READ COMMITTED statements an `unrepost` committing between them leaves a reader told but
    unrecorded. The write's newly-reached set repeats `memberRepostablePostSql`. The answer is `{postId}`, no
    count. Migration 123 holds a SHARE ROW EXCLUSIVE lock on `posts` until its COMMIT.
  - **Suivis at the repost's time**: the followed arm admits a post a followed person reposted and dates it at the
    latest of publication, counted republications and reposts by people the reader follows
    (`republishedFeedAtSql`); ONE `LEFT JOIN LATERAL` per candidate (`followedRepostLateralSql`), never for an
    anonymous post; the third evaluation inside the visibility predicate is the read gate.
  - **The feed cache**: a repost write drops the pages of the people concerned (reposter or consent author, the
    reposters whose rows were deleted, plus each one's ACCEPTED followers; `invalidatePostListCacheFor`, one SCAN
    deleting only the selected viewers' keys, builder and reader side by side in `post-list-cache.ts`). The
    `canRepost` offer may stay stale for the page's TTL: a hint the write re-checks under the consent lock.
  - **Removal**: a hide (`dropRepublicationsOf` -> `dropMemberRepostsOf`), a delete (foreign key, takes the
    notices too), the reposter's/reader's/author's erasure, a block (`severFollowsBetween` ->
    `severMemberRepostsBetween`, personal posts only), a withdrawn consent, "Annuler", the author's "Retirer".
  - **The author sees who reposted, and removes ONE repost.** On their own personal non-anonymous post the card
    carries `repostCount` and the menu draws "Republie par N personnes" (`PostRepostersSheet`, each row with
    "Retirer"). Who is listed is `repostShownToAuthorSql` (`memberRepostCarriesSql` asked with the AUTHOR as the
    reader: the reposter on the author's cohort side, no block either way, not muted, still first-hand), so the
    author never learns of someone the app otherwise keeps out of their sight; list, count and removal read the
    SAME fragment. Removal is a plain delete of one row under the consent lock then the post row; a repost the
    list does not show is ONE typed 404 `MEMBER_REPOST_NOT_LISTED`; the removed reposter is NOT told and may
    repost again while the author consents (withdraw consent on the post to stop all); `member_repost_notices` is
    left (a reader told once is never told again). The DELETE route refuses a `reposterId` no user could hold with
    400 `REPOSTER_ID_INVALID` (`PERSON_KEY.accepts`: 1..255 characters, no control character, wider than the mint
    rule on purpose so an earlier id can be removed). A reposter's own repost and take-back drop the AUTHOR's
    pages too (`dropAuthorCountOf`).
  - **"Republie par vous"**: the card's `repostedByMe` is the UNFILTERED `mine` set (`member-repost-card.ts`), so a
    reader whose repost carries nothing now still reads "Republie par vous" and keeps "Annuler ma republication",
    their one way to delete a row they wrote. `repostedBy` lists only people the READER follows.
  - **Routes**: `POST|DELETE /api/posts/:id/reposts`, `GET|PUT /api/posts/me/repost-settings`, `PUT
    /api/posts/:id/repost-consent {allowReposts: boolean | null}`, `GET /api/posts/:id/reposts?limit&after`,
    `DELETE /api/posts/:id/reposts/:reposterId`. Throttled per caller by `UserResourceThrottlerGuard` (20 reposts,
    take-backs or removals a minute, 10 consent changes, 60 reads); counted PER REPLICA (no storage named), a loop
    bound, not a quota: the told-once ledger is what keeps a second notice away.
  - **The client**: "Republier pour mes abonnes" / "Annuler ma republication" in the share sheet and the post's
    "..." menu (`toggleMyRepost`, `sharePost.ts`), "Autoriser / Interdire les republications de ce post" for the
    author, the switch `RepostConsentSetting` in Settings > Preferences. A live is never reposted; an officer may
    repost their own association's post (refusing would name them).
- **The bell** shows a `member_repost` row only while its recipient still sees the post (`bellRowShownSql`).

## Rules in force

- A reader-side feature that counts follows must AND `acceptedFollowSql`; a leak from a pending row is the failure
  this was built against.
- The opening reaches ONLY accepted followers, never an anonymous post, never a read grant, never across a block
  or the review cohort.
- A disclosure change (F5, F6) gets an adversarial security review before it is armed, and the register entry C5
  and the privacy-policy paragraphs change in the same pull request ([register](compliance/register-of-processing.md)).
- A repost row alone carries nothing: reach is recomputed from state at every read.

## How to verify

`user-follow-status.integration.spec.ts`, `follower-visibility.integration.spec.ts` (accepted/pending/none x
same/other space x personal/anonymous/association, a live, a block with the row left behind, a removal, a read
grant, Tout, monotone newly-reached), `follow-requests.integration.spec.ts` (250 rows per list, forged cursor),
`follows.service.spec.ts`, `core-service/.../user-blocks.service.spec.ts`, `lives.integration.spec.ts`,
`review-cohort.integration.spec.ts`, `posts/member-reposts.integration.spec.ts` (the refusal list, no chain, the
ledger, cache drops, the author's list and removal, migration 123 backfill), `member-reposts.controller.throttle.spec.ts`,
`post-list-cache.spec.ts`, `PostRepostersSheet.svelte.test.ts`.

## See also

[Spaces and readers](spaces-and-readers.md), [republication](republication-and-proposals.md),
[review cohort](review-cohort.md), [moderation-and-blocking](moderation-and-blocking.md).
