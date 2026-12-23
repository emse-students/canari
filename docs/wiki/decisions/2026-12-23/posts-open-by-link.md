# A post opens by its link, for any signed-in account its public admits (owner, 2026-12-23)

**Status: BUILT 2026-12-23.** The code is `postLinkDoorSql` in
`apps/social-service/src/spaces/reader-spaces.ts`, asked through `linkDoor: true` by the by-id paths
only. Proof: `apps/social-service/src/posts/post-link-door.integration.spec.ts` (real PostgreSQL).

## What broke, and what the owner decided

Since 2026-10-05 (#1389, WP6b) opening a post by its id follows the space predicate
(`postVisibleToViewerSql`): a MiTV post addressed to the campus of Saint-Etienne answered `404`
(`[VISIBILITY] READ_OR_REACT <post> withheld from <user>: outside its audience`) to a Gardanne
student who was sent its link, and a MiProd manager of Gardanne could not open a MiTV post to
republish it. The owner (2026-12-23): *"J'aimerais bien qu'un post puisse etre partage par lien.
Personnel ou d'asso. Si quelqu'un peut faire une capture d'ecran autant qu'il puisse partager le
post."* Four answers:

1. **Who**: any SIGNED-IN Canari account holding the link. The anonymous web keeps only today's link
   preview head, unchanged.
2. **"Entre etudiants" stays closed to staff**: the link opens such a post to any STUDENT of any
   campus, never to personnel (the same `studentsOnly` and institution-public gates that narrow
   every other door, `postPublicAdmitsUserSql`).
3. **Rights**: a reader who opens a post by link has everything its native audience has - read,
   react, comment, vote, republish (a MiProd manager who received a MiTV post restricted to
   Saint-Etienne opens it and republishes it for MiProd).
4. **Personal posts too**, anonymous ones included: the author stays hidden, as everywhere.

## The charter

- **Principle 1, your messages are yours.** The post a person writes was already copyable by anyone
  who could read it: a screenshot is one gesture. Refusing the link only made the sender hand over a
  picture, which strips the author's name, the comments and the reactions, and cannot be withdrawn.
  A link is the same disclosure with the author's name and the live thread attached, and it follows
  the post (deleted, hidden by moderation, expired, blocked: the link stops answering, a screenshot
  never does). The sender's act of sharing is the consent the screenshot already implied.
- **Principle 3, your attention is not for sale.** The door is by ID only: no feed, no search, no
  profile list, no suggestion, no announcement and no count widens. A reader is reached by a person
  who chose to send them the link, never by the platform. Nothing is recommended through the door.
- **Principle 5, community.** MiProd republishing what MiTV made is the community working; the
  republication still asks the carrier's own rules for the readers it reaches (G4).
- **Principle 2, the essential is never lost** is untouched: no data is written or deleted.

## The design: ONE door, asked by id

`postVisibleToUserSql` gains one option, `linkDoor`. Off (the default) the predicate is exactly the
space predicate of D38. On, it ORs `postLinkDoorSql`, which is true when ALL hold:

- the post's public admits the reader (`postPublicAdmitsUserSql`: the "Entre etudiants" switch and an
  institution's public - a staff account never opens a students-only post);
- the reader and the author are on the same side of the review cohort's boundary
  (`sameSideOfReviewCohortSql`): the store reviewers' world stays closed;
- the post is not a live replay (`kind = 'replay'`: the broadcaster on screen, never wider than its
  live; the live's own watch rule is unchanged);
- **the reader has NO native door at all** (`NOT postVisibleNativelyToUserSql(.., { readGrants: true })`).

The last term is what keeps every existing limit exact: a named reader whose read grant opens a
post keeps the grant's limits (read and react, no vote, no comments with "voit les commentaires"
off); a first-hand test (`memberReposts: false`, what may be republished) is never widened by a repost
the door did not consent to; and `commentsWithheldFromViewerSql` - which reads the native predicate - is
false for a link reader, so a link reader's comments are never withheld. Everything else a post can
be refused for stays in `readPostOpenVerdict`, unchanged: not published yet, hidden by moderation
(`403`, now confirmed to any signed-in holder of the id), an expired reel, a block between the reader
and the author of a personal non-anonymous post, a replay removed from its live.

### Every consumer, classified

`linkDoor` is opt-in: a call site that does not pass it keeps the space predicate.

| Consumer | Kind | Door |
| --- | --- | --- |
| `PostsService.openVerdict` -> `readPostOpenVerdict`: `getById`, `assertVisible` (react, comment create / edit / delete, comment like, comment page, people lists, share), `assertMayVote`, the comment-page read | by id | **yes** |
| `ModerationService.assertOpenableBy` (report a post or a comment) | by id | **yes** |
| `PostsService.readerVisibleIds` (`participableIds`: what a moderator or admin may act on) | by id (capability) | **yes** |
| `PostsService.grantFreeVisibleIds` (`canVote`, `canRepublish`: the controls offered exactly when the write is accepted) | by id (capability) | **yes** |
| `PostsService` requestable-republication query (`canRequestRepublication`) | by id (capability) | **yes** |
| `PostsService.serveReactionsTo` (who reacted, in the answer of a reaction): the ADD route passed the gate, so it asks `opened`; the REMOVAL route checks no hide, block or expiry and keeps the audience alone | by id (add only) | **yes** for the add, no for the removal |
| `RepublicationsService.assertVisibleTo` (an association republishes a post it does not see) | by id (write) | **yes** |
| `PersonalRepublicationsService.assertVisibleWithoutGrant` (ask a personal post's author to be carried) | by id (write) | **yes** |
| `PostNotificationsService.mentionRecipientsOf` -> `readPostOpenVerdict` | **fan-out**: it would push a post's text to someone never shown it | no |
| `LivesService` replay watch -> `readPostOpenVerdict` | live's own rule, `kind = 'replay'` excluded anyway | no |
| the feed: `PostsService` feed filters (`feedVisibilityOpts`, the visibility term of every list query), search, profile and publisher lists, the linked-event post | list | no |
| `list-feed`, `republished-feed-sql`, `campus-trend`, `suggested-posts` | list | no |
| `institution-reach`, `post-announce.scheduler`, `NEWLY_REACHED_BY_REPUBLICATION_SQL`, the announce and unseen-count rules of `reader-spaces.ts` | fan-out and counts | no |
| `memberRepostCarriesSql`, `member-reposts.service` (may repost), `member-repost-card` | the author's consent covers ONE hop: a link reader is not first-hand, and a repost they made would carry to nobody | no |
| `bellRowShownSql` (a bell row hides a post its reader no longer sees) | a delivery channel, tied to who is still IN the audience (a follower removed, a membership left) | no |
| `PersonalRepublicationsService.describe` (the queue of requests a manager answers) | queue of proposals | no |
| `PostsService` "view as a member" explain (`postVisibilityReasonsSql`) | explains NATIVE doors | no |

So the rights of a link reader (decision 3) are: read, react, comment, like a comment, vote, report,
republish (association) and ask a personal post's author to be carried. **A member repost to their own
followers is not among them**, on purpose: it is the one right that is the audience's own (the author
consented to ONE hop), and a repost by a reader the audience did not reach would carry to nobody.

### The two gates in front of the read

- **The server's `FeedAudienceGuard`** ("may this account use the feed at all": an admin, a space, a membership, a grant, an accepted follow) was on `GET /posts/:id`, `POST /posts/by-ids`, `GET /posts/:id/comments` and `GET /posts/:id/calendar-link`, and answered `403` to a staff member with no space and no membership BEFORE the predicate. Those four routes now carry `NginxAuthGuard` only (identity), the lists and the search keep the feed gate. `posts.controller.visibility.spec.ts` pins which routes carry it.
- **The client's `redirectIfNotFeedAudience`** in `routes/posts/[postId]/+page.ts` sent such an account to `/chat` before the post drew. It is gone from that page (the feed route keeps it); the server's read is the one verdict.

### What a link reader's actions do

Notifications to the author and to the association work as for a native reader (the author holds
the native door). A comment thread is served to a link reader whole (not withheld). The bell does NOT: a bell row stays tied to who is still in the audience (`bellRowShownSql` asks the space predicate, and the follower and repost tests hold it so), so a link reader who commented outside the audience is not shown the replies in their bell - they see them when they open the post. The republication a MiProd manager makes reaches
MiProd's own readers (G4), as any republication, and the author's newly-reached sweep is unchanged.

## What this changes for the privacy of a post

A post's audience stops being a confidentiality boundary against someone holding its id: it is a
boundary on what the platform DELIVERS (feeds, search, notifications, announcements). What a writer
may still choose is the "Entre etudiants" switch, which the link respects, and the moderation hide.
The privacy policy and the register of processing are unchanged: no new data is processed and no new
recipient of a processing exists (the reader was always able to be sent the content by a person).
