# Post access rules: by id, by link, the author's door, moderation scope (D23, D41)

**Purpose.** What a platform admin, a moderator, an author and a stranger with a link may do to one post
opened BY ITS ID, and who may edit or moderate what. The space predicate for lists is
[spaces and readers](spaces-and-readers.md); the full role matrix is
[moderation-authority](moderation-authority.md).

## Rules in force

### By id, what a platform admin may do

**By id, whoever moderates a post READS it to moderate (the post, its comments, its replay) and participates
only as an ordinary reader**, because moderating never needs the right to react or comment
([moderation-and-blocking](moderation-and-blocking.md#the-moderation-read-of-a-post-its-comments-and-its-replay-owner-2026-11-15)).
The widening is the moderation read alone: `readPostOpenVerdict` with `allowHidden`, set from
`AssociationsService.mayReadToModeratePost` (a platform admin; a BDE `MODERATE` holder within its scope, a
post scheduled later only once published or while an open report targets it) for `getById`, `listComments`
and the replay. The same table holds for a BDE moderator in scope; out of scope they are an ordinary reader.

| Intent | A platform admin outside the post's audience |
| --- | --- |
| Read the post, its comments | opens them (hidden, scheduled, a block, "Entre etudiants" included; the moderation read, logged) |
| Hide, unhide, delete, unmask, delete a comment | unchanged: moderation, never a visibility question (`mayModeratePost`, `commentRights`) |
| React and the reactions served back | 404; the answer lists their own entry only |
| Comment, like a comment, edit their own comment | 404 (an edit no longer passes `allowHidden`: a write) |
| Vote in a poll (`assertMayVote`), republish (`RepublicationsService.assertVisibleTo`), member repost, personal republication request | 404; `canVote`, `canRepublish` false (the predicate has no admin door) |
| Report the post or a comment | 404 `CONTENT_NOT_FOUND`; `canReport` false: an admin acts directly instead |
| Be mentioned (push, bell) | not told: a mention is a notice, not moderation |
| Calendar link of the post | 404 (the participation gate; moderating needs no event) |
| Controls a card draws | `canParticipate` false: no reaction, no double-tap like; the comment preview and thread are READ-ONLY (a delete the server grants kept: `CommentsPreview`, `PostComments`, `CommentItem readOnly`), so a reported comment is read in context. Served for an admin's page and a BDE moderator's page of a post they moderate (`participableIds`); every other signed-in reader is served `true` |
| Pin in a space (`SpacePinsService`) | unchanged: judged on the post reaching that space, never on the admin's sight |
| Watch a live replay as a viewer (`GET /api/lives/:id/replay`) | the LIVE's own gate; a review account's replay opened (`adminSeesCohort`) |
| Watch a replay to moderate it (`?moderation=true`) | whoever MODERATES its post, past the viewer's gate, same key and segment list, logged; the client asks exactly when the post was served with `canParticipate` false (`ReplayPane`); anyone else sending the flag meets the ordinary gate; a live in progress keeps its own rule |

A grant-only post (read grants) opens, reacts, comments and shows reactors exactly as for any reader; the
moderation read is unchanged. An admin's own report of content outside their audience is refused; a comment
thread an admin may not act in is read-only rather than hidden.

### A post opens by its link (owner, 2026-12-23)

Opening a post BY ITS ID (the read, a reaction, a comment, a vote, a report, a republication) admits any
SIGNED-IN account the post's public admits (`postLinkDoorSql`: the "Entre etudiants" switch and an
institution's public still apply, so staff never open a students-only post), outside the post's audience,
with every right of that audience except a member repost, because a link is a capability the author or a
member handed out. Lists (feed, search, profile lists, agenda), counts, announcements and every notification
fan-out keep the space predicate exactly. A reader with any native door (a read grant included) keeps that
door's limits. A live replay, an expired reel, a post moderation hid, a block and a review account's boundary
stay refused, and the by-id routes carry no feed gate (a staff account with no space opens it too).
Decision and table of every consumer: [posts-open-by-link](decisions/2026-12-23/posts-open-by-link.md).
Proof: `post-link-door.integration.spec.ts`.

### The author's door: an entity's post belongs to the entity

`authorDoorHoldsSql` (`spaces/reader-spaces.ts`) is the one fragment: the writer of a PERSONAL post always
holds the author's door; the writer of a post in an ENTITY's name holds it only while they still have an
`association_members` row in that entity, whatever their role, because an officer who left keeps nothing a
former member does not have (owner: "Tant qu'il est membre"). A demoted officer reads the post but cannot
edit it (editing asks `POST_AS_ASSO`, via `isPublisherOf`, never `authorId`). Every place "the author" is
special asks it:

| Where | What it does |
| --- | --- |
| `postVisibleToUserSql` first door | the author's door (also bypasses "Entre etudiants" and the institution public) |
| `readPostOpenVerdict` term 4 (scheduled later) | "unless the reader wrote it" is the door, asked of a scheduled post only |
| comment and reaction notice to the author | `PostNotificationsService.postAuthorIsTold`; a departed writer stays reachable as a parent comment's writer or by mention |
| bell rows already written to the author | `bellRowShownSql` re-asks the door at every read (nothing deleted; a rejoin shows them again) |

A platform admin who publishes in an entity's name through the admin tier with no membership row holds no
author's door either (`reader-spaces.integration.spec.ts`); announce and newly-reached sweeps keep leaving out
`authorId` itself. A push already delivered cannot be recalled. Proof:
`posts/entity-author-door.integration.spec.ts`, `post-interactions.comment-notify.spec.ts`.

### MODERATE is scoped, and only the author edits

- **A post's integrity: ONLY ITS AUTHOR changes its text.** The author is the publisher: the writer of a
  personal post; for an association's post, any holder of `POST_AS_ASSO` in it (a platform admin only by
  holding that flag there). A BDE moderator and the platform admin are refused 403 `POST_EDIT_PUBLISHER_ONLY`
  (`PostsService.assertMayEdit`); the pencil is served apart from the bin (`canEdit` beside `canManage`).
- **A comment's integrity, the same rule.** Only its author edits it (any `POST_AS_ASSO` holder for an
  association's); moderators and admin may hide or delete, never rewrite: 403 `COMMENT_EDIT_AUTHOR_ONLY`
  (`PostInteractionsService.editComment`). `canEdit` of `commentRights` both draws the pencil and enforces the
  write; the admin tier does not count as `POST_AS_ASSO` there (`CommentIdentityService.viewerFor`). Deleting is
  MODERATE's within scope: `canDelete` is the author, the platform admin, or a moderator of the post, the same
  answer `POST /moderation/comments/:id/delete` gives.
- **The BDE's `MODERATE` is SCOPED** (`spaces/bde-moderation.ts`, on the one standing every BDE power reads,
  `bdeStandingInSpaceSql`); the platform admin stays global:

| Target | In the BDE's scope when |
| --- | --- |
| an association's post or live | the BDE is the association's PARENT (`holdsBdeFlagOverSql`), whatever spaces it reaches; never an institution's, never a parentless one's |
| a post or live in ANOTHER BDE's name | never, even when seen in the BDE's spaces: only the platform admin |
| a personal post or live | its author belongs to a space the BDE governs (`isReaderSpaceSql`) |
| a comment | the post is in scope AND, for an association's comment, so is that association's content (`bdeModeratesCommentSql`); judged on itself: a reply the moderator does not moderate stays under a tombstone ([decisions](moderation-and-blocking.md#decisions-taken-2026-11-04-the-lead-reversible)) |
| a live chat line | its live is in scope (from the live, or its cut once purged) |
| a person (mute, unmute, broadcast withdrawal) | they belong to one of the BDE's spaces |
| a report | what it is about is in scope; once gone, the platform admin's |

- A space's governor may be an INSTITUTION: its `MODERATE` members moderate none of that space's people
  (`bdeModeratesUserSql` asks `governorIsAnAssociationSql`) and moderate their institution's OWN content
  instead. An association with no parent, a person with no space (staff) and an institution are governed by
  no BDE: their content is the platform admin's (and an institution's own `MODERATE` members').
- Kept within scope: hide, unhide, delete, unmask, reading an anonymous author, deleting a comment, cutting a
  live and hiding its chat lines, muting, reviewing a report.
- **The door and the reach.** `isContentModerator` opens the surfaces; every act asks the scoped predicate of
  its target (`mayModeratePost`, `mayModerateComment`, `mayModerateLive`, `mayModerateUser`,
  `mayModerateReport`). Refusals are typed at the throw (`refuseModeration`, `MODERATION_RESERVED_SQL`, logged
  `[MODERATION]`, worded by `describeModerationRefusal`): 403 `MODERATION_RESERVED_TO_PLATFORM_ADMIN` (an
  institution's or a BDE's content), `MODERATION_OUT_OF_SCOPE`, `MODERATOR_REQUIRED`,
  `POST_EDIT_PUBLISHER_ONLY`, `COMMENT_EDIT_AUTHOR_ONLY`, `COMMENT_DELETE_FORBIDDEN`. **Never a 401**: only a
  401 may log a user out and these callers' sessions are fine.
- **Lists are narrowed in SQL** (`reportInBdeScopeSql`, hidden posts, muted list) so page bounds stay true.
  **The client draws only what the server accepts** and an absent field is false, never a fallback (the pencil
  is not drawn from `canManage`): `canManage`, `canPin`, `canUnmaskAnonymous`, `canDelete`, `canEdit`,
  `canMuteReporter`, `canMuteReportedUser`, per live `viewerModerates` (list and `GET /lives/:id`). An
  out-of-scope BDE moderator is no staff of a live and gets the hide route's 404.

## How to verify

`post-openable.integration.spec.ts` (the gate, a BDE moderator in and out of scope, the scheduled exclusion),
`republications.integration.spec.ts`, `lives.integration.spec.ts` (both replay reads),
`posts.service.can-manage.spec.ts`, `bde-moderation.integration.spec.ts` (real PostgreSQL),
`post-link-door.integration.spec.ts`, `entity-author-door.integration.spec.ts`.

## See also

[spaces and readers](spaces-and-readers.md), [moderation-and-blocking](moderation-and-blocking.md),
[moderation-authority](moderation-authority.md), [association-permissions](association-permissions.md).
