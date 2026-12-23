# A post opens by its link, for any signed-in account its public admits (owner, 2026-12-23)

**Status: BUILT 2026-12-23 (revised the same day: ONE RULE FOR EVERYONE).** The code is
`postLinkDoorSql` in `apps/social-service/src/spaces/reader-spaces.ts`, asked through `linkDoor: true`
by the by-id paths only, listed in `spaces/link-door-allowlist.spec.ts`. Proof:
`apps/social-service/src/posts/post-link-door.integration.spec.ts` (real PostgreSQL).

## What broke, and what the owner decided

Since 2026-10-05 (#1389, WP6b) opening a post by its id follows the space predicate
(`postVisibleToViewerSql`): a MiTV post addressed to the campus of Saint-Etienne answered `404`
(`[VISIBILITY] READ_OR_REACT <post> withheld from <user>: outside its audience`) to a Gardanne
student who was sent its link, and a MiProd manager of Gardanne could not open a MiTV post to
republish it. The owner (2026-12-23): *"J'aimerais bien qu'un post puisse etre partage par lien.
Personnel ou d'asso. Si quelqu'un peut faire une capture d'ecran autant qu'il puisse partager le
post."* The answers:

1. **Who**: any SIGNED-IN Canari account holding the link. The anonymous web keeps only today's link
   preview head, unchanged.
2. **"Entre etudiants" stays closed to staff**: the link opens such a post to any STUDENT of any
   campus, never to personnel (`postPublicAdmitsUserSql`, the gate that narrows every other door).
   It is the ONE student protection the link keeps.
3. **ONE RULE FOR EVERYONE (owner, 2026-12-23, "Une regle pour tous")**: a link opens the post with
   ALL the rights of its native audience - read, react, comment, see the comments and who reacted,
   vote, republish, ask a personal post's author to be carried - for every signed-in account, staff
   included. No exception for staff (a first draft limited a non-student link reader to what a read
   grant gives, and was dropped: two kinds of link reader meant one more rule in every consumer).
   A MiProd manager who received a MiTV post restricted to Saint-Etienne opens it and republishes
   it for MiProd.
4. **Personal posts too**, anonymous ones included: the author stays hidden, as everywhere.
5. **The read grants' switch "voit les commentaires" is RETIRED for POSTS** (same decision): against a
   link it protected nothing, and it was one more rule in the post gate, the served post, the
   search, the bell, the mention fan-out and the trend. A read grant now ONLY adds the post to the
   reader's feed and lists; a grant reader comments and sees the people like anyone.
6. **LIVES KEEP THEIR RULE (lead decision under the owner's standing delegation, 2026-12-23,
   reversible, parked in [open-questions](../../open-questions.md#should-a-named-reader-see-the-chat-of-a-grant-only-live-lead-decision-2026-12-23-reversible))**:
   the owner's decision is about posts. A live has no link door and no "Entre etudiants" option,
   and for an association's live the grant is the only door of a named reader, so the chat stays
   withheld from a grant-only viewer - fixed, with no switch (`liveChatWithheldFromViewerSql`).
   Floating reactions stay open, the replay chat page is empty for them, a chat line cannot be
   reported by them (404). See
   [profiles-and-access](../../profiles-and-access.md) (the bullet "The switch ... is retired").

## The charter

- **Principle 7, simplicity** decides the one rule: a link is a link. The only protection that
  remains is the author's own "Entre etudiants" choice, which is explainable in one sentence.
- **Principle 1, your messages are yours.** The post a person writes was already copyable by anyone
  who could read it: a screenshot is one gesture. Refusing the link only made the sender hand over a
  picture, which strips the author's name, the comments and the reactions, and cannot be withdrawn.
  A link is the same disclosure with the author's name and the live thread attached, and it follows
  the post (deleted, hidden by moderation, expired, blocked: the link stops answering, a screenshot
  never does). The sender's act of sharing is the consent the screenshot already implied.
- **Principle 3, your attention is not for sale.** The door is by ID only: no feed, no search, no
  profile list, no suggestion, no announcement, no count and no bell row widens. A reader is reached
  by a person who chose to send them the link, never by the platform.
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
  live; the live's own watch rule is unchanged).

There is NO "no native door" term: a reader who also holds a grant, a space or a follow gets exactly
what a link reader gets. Everything else a post can be refused for stays in `readPostOpenVerdict`:
not published yet, hidden by moderation, an expired reel, a block between the reader and the author
of a personal non-anonymous post, a replay removed from its live.

### Order of the refusals, and what each one confirms (review of 2026-12-23)

`readPostOpenVerdict` computes TWO answers in one statement: `visible` (with the door) and `native`
(without). Then, in this order: not visible, `404`; scheduled later, `404`; a block, `404`; hidden by
moderation, `403` ONLY to a `native` reader and `404` to a link-only reader (a `403` would confirm an
id to someone the post was never shown to). The block and the schedule come BEFORE the hide, for the
same reason: no refusal may tell a link reader more than "not found". `PersonalRepublicationsService`
asks the block before the visibility for the same reason (a blocked pair gets the `404` the read
gives, never a distinct `403`).

A moderator who reads a post outside its NATIVE audience is still journaled (`[MODERATION_READ]`)
even when the link door would admit them: the journal records the read they could not make as an
ordinary reader of the audience.

### A member repost is a hop, not a limit

The first draft counted a member repost as a native door in the door's last term, so a reader reached
through a follow's repost lost the first-hand rights and could not republish or ask. Dropping the
term fixes it: such a reader holds the link rights like anyone. The one-hop rule of the repost itself
(a member reposts only what they see first-hand, to their OWN followers) is unchanged: a link reader
is not first-hand, so they cannot repost to followers, on purpose (the author consented to one hop).

### Every consumer, classified

`linkDoor` is opt-in: a call site that does not pass it keeps the space predicate.

| Consumer | Kind | Door |
| --- | --- | --- |
| `PostsService.openVerdict` -> `readPostOpenVerdict`: `getById`, `assertVisible` (react, comment create / edit / delete, comment like, comment page, people lists, share), `assertMayVote`, the comment-page read | by id | **yes** |
| `ModerationService.assertOpenableBy` (report a post or a comment) | by id | **yes** |
| `PostsService.readerVisibleIds` (`participableIds`: what a moderator or admin may act on) | by id (capability) | **yes** |
| `PostsService.grantFreeVisibleIds` (`canVote`, `canRepublish`: the controls offered exactly when the write is accepted) | by id (capability) | **yes** |
| `PostsService` requestable-republication query (`canRequestRepublication`) | by id (capability) | **yes** |
| `PostsService.serveReactionsTo`: the ADD route passed the gate, so it asks `opened`; the REMOVAL route checks no hide, block or expiry and keeps the audience alone | by id (add only) | **yes** for the add, no for the removal |
| `RepublicationsService.assertVisibleTo` (an association republishes a post it does not see) | by id (write) | **yes** |
| `PersonalRepublicationsService.assertVisibleWithoutGrant` (ask a personal post's author to be carried) | by id (write) | **yes** |
| `PostNotificationsService.mentionRecipientsOf` -> `readPostOpenVerdict` | **fan-out**: it would push a post's text to someone never shown it | no |
| `LivesService` replay watch -> `readPostOpenVerdict` | live's own rule, `kind = 'replay'` excluded anyway | no |
| the feed, search, profile and publisher lists, the linked-event post, `list-feed`, `republished-feed-sql`, `suggested-posts` | list | no |
| `campus-trend` | fan-out: the threshold counts only engagers IN THE AUDIENCE (`engagedAccountsSql(post, true)`), so a link reader's reaction or comment never takes a post past it | no (and see the note) |
| `institution-reach`, `post-announce.scheduler`, `NEWLY_REACHED_BY_REPUBLICATION_SQL`, the announce and unseen-count rules of `reader-spaces.ts` | fan-out and counts | no |
| `memberRepostCarriesSql`, `member-reposts.service` (may repost), `member-repost-card` | the author's consent covers ONE hop | no |
| `bellRowShownSql` (a bell row hides a post its reader no longer sees) | a delivery channel, tied to who is still IN the audience | no |
| `PersonalRepublicationsService.describe` (the queue of requests a manager answers) | queue of proposals | no |
| `PostsService` "view as a member" explain (`postVisibilityReasonsSql`) | explains NATIVE doors | no |

`spaces/link-door-allowlist.spec.ts` pins the list PER CALL SITE (`file::function`, the function that
passes `linkDoor`): a new list query inside `posts.service.ts` fails it even though the file is
listed, with a message naming this page. Adding a site means classifying it above as BY-ID first.

**Consequence on feed pages**: the capability queries (`readerVisibleIds`, `grantFreeVisibleIds`,
`personalRequestContext`) now ask with the door too, so the feed offers `canVote` / `canRepublish` /
`canRequestRepublication` to a named reader or a BDE moderator exactly when the by-id write accepts
them - it offers the control, never widens who is shown the post.

### The two gates in front of the read

- **The server's `FeedAudienceGuard`** ("may this account use the feed at all": an admin, a space, a membership, a grant, an accepted follow) was on `GET /posts/:id`, `POST /posts/by-ids`, `GET /posts/:id/comments` and `GET /posts/:id/calendar-link`, and answered `403` to a staff member with no space and no membership BEFORE the predicate. Those four routes now carry `NginxAuthGuard` only (identity); the lists and the search keep the feed gate. `posts.controller.visibility.spec.ts` pins which routes carry it. `PostPreviewService` (the anonymous web head) never carried it.
- **The client's `redirectIfNotFeedAudience`** in `routes/posts/[postId]/+page.ts` sent such an account to `/chat` before the post drew. It is gone from that page (the feed route keeps it); the server's read is the one verdict.

### What a link reader's actions do

Notifications to the author and to the association work as for a native reader (the author holds
the native door). A comment thread is served to a link reader whole. **The bell does NOT follow**: a
bell row stays tied to who is still in the audience (`bellRowShownSql` asks the space predicate), so
a link reader who commented outside the audience is not shown the replies in their bell - they see
them when they open the post. The republication a MiProd manager makes reaches MiProd's own readers
(G4), as any republication, and the author's newly-reached sweep is unchanged.

## What this changes, and what it does not

A post's audience stops being a confidentiality boundary against someone holding its id: it is a
boundary on what the platform DELIVERS (feeds, search, notifications, announcements, counts).

**Retroactivity**: it applies to every post that exists, not only to new ones. Posts that were
readable only by approved followers (personal posts) and by members only (an association's
members-only post) become openable by any signed-in account holding the id, student or staff (an
"Entre etudiants" post stays closed to staff). The author's controls are the same as for a
screenshot: delete or hide the post (the link stops answering), block the reader (a block between a
personal non-anonymous author and a reader answers `404`), or switch "Entre etudiants" on. No author
was told when this shipped beyond the changelog, as the platform delivers nothing new.

The privacy policy and the register of processing are unchanged in substance: no new data is
processed and no new recipient of a processing exists (the reader was always able to be sent the
content by a person). The register's wording about the grant switch is updated because the switch is
gone.
