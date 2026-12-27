# The review cohort: store reviewers in a world of their own

**Purpose.** The Google Play and App Store reviewers sign in with accounts the team gives them. They must see
no real person's data, and no member may ever see what they do. Not covered: the store checklist
([store-review-live-checklist](store-review-live-checklist.md)).

## The rule

The review accounts are a COHORT that is a space of its own and **nothing crosses its boundary in either
direction** (owner: "Tout fermer"). A review account finds, reads, follows, messages, calls, mentions and buys
only within the cohort; a member never does any of these with a review account. It holds **whatever profile the
identity provider hands the account**, so nobody keeps a reviewer's profile empty. Every refusal of an ACT is the
same typed 403 `REVIEW_COHORT_BOUNDARY`, worded neutrally like a block's (it never says the other account is a
review account); a READ across the boundary returns nothing, as for anything outside one's spaces.

| Surface | Rule | Where |
| --- | --- | --- |
| Search and people directory | a review account finds the cohort only; only a global admin finds a review account | `applyReviewCohortVisibility`, core `users.service.ts` |
| A profile (`GET /users/:id`, `POST /users/batch`) | refused across the boundary both ways (a batch reads such an id as unknown); a global admin opens every profile, a review account no admin's | `assertMayOpenProfile` / `profilesOpenTo` |
| What a profile shows (memberships, roles, follow status, Minesweeper standing) | empty across the boundary, both ways; memberships and roles need a session ([anonymous-surface](anonymous-surface.md)) | `profileOpenAcrossCohort`, `follow-requests.controller.ts`, `minesweeper.service.ts` |
| A face and the shared-link preview (`GET /users/:id/avatar`, SSR head of `/profile/<id>`) | a review account has none: the same 404 for everybody, never cached; neither request carries the viewer, so a review account gets what an anonymous visitor gets (the generic head) | core `users.controller.ts`, `internal-users.controller.ts` |
| Spaces | a review account has NO real space | `isReaderSpaceSql`, `readerSpaces` |
| Personal posts, member lives, announcements, live pushes | two review accounts share the cohort space; a review account and a member never share one | `sharesSpaceWithAuthorSql` |
| The feed gate | a review account is in the audience (its cohort is a space) | `IN_FEED_AUDIENCE_SQL` |
| Feed and post search | a review account's posts are also filtered on the AUTHOR for every reader outside the cohort but an admin | `reviewCohortAuthorFilterSql` |
| Comments, reactions, mentions | no notice crosses (post author, parent author, mention); a mention across is not sent at creation or edit | `post-interactions.service.ts`, `posts.service.ts` |
| Follow requests | an ask, and an acceptance of one written before the rule, refused both ways; a row written before is left out of the inbox, followers, sent requests and bell | `recordFollowRequest`, `follow-requests.service.ts`, `sameSideOfReviewCohortSql` |
| Communities | no invitation link or salon invitation seats one side among the other; a roster row across the creator's side entitles no NEW seat in its key group (asked of a PENDING seat only: an active device keeps its keys) | `review-cohort-community.ts`, `channel.service.ts` |
| Shop, partnerships, roster, forms | a review account sees, buys, claims, submits and reads the roster of only the associations it is a member of (none real); only an admin sees a review account on a roster, the public roster never lists one; a personal form is not answered across | `review-cohort-reach.ts`, `products` / `partnerships` / `forms.service.ts`, `listMembers`, `listMembersPublic` |
| Association membership, read grants | an officer cannot add a review account to a roster holding a member, nor a member to the cohort's; a read grant never opens a real association to a review account | `assertRosterStaysOnOneSide`, `readGrantReachesAssociationSql` |
| Minesweeper board | each side ranks among its own | `minesweeper.service.ts` |
| Conversations and calls | no Add, invitation link or admission puts the two sides in one conversation; no call or ring crosses | chat-delivery `utils/review-cohort-groups.ts`, `enrolAdmittedPeople`, `calls.service.ts` |
| Booking spaces | a review account lists and uses only spaces a review account created and nobody else lists or uses those (a link reaches the space, never across); nobody books for, or names as a participant, someone across | `listedSpaces`, `assertSameSideAsSpace`, `bookings.service.ts` |

**An admin browses like any reader and the cohort is not one of their spaces.** An admin reaches the cohort only
by an id: a post opened to moderate it (`mayReadToModeratePost`), a profile, and **a review account's live opened
by its id (`adminSeesCohort`, `get` and `manifest` only)**, because no admin shares the cohort's space and a
reported cohort live would otherwise be judged by nobody. It opens the key and manifest and nothing else; the
admin's chat lines and reactions on that live are refused (`mayWatch`).

## Rules in force

- **Where the cohort comes from**: `SERVICE_ACCOUNT_USER_ID` (dev `DEV_SERVICE_ACCOUNT_USER_ID`), a
  comma-separated list of user ids, read by `review-cohort.ts`, one module byte-identical in core-service,
  social-service and chat-delivery-service (declared duplicate). An entry follows the user-id grammar
  (`users/user-id.ts`) minus `,` and is read lower-cased; **an entry outside it stops each of the three services
  at boot** (`assertReviewCohortConfigured`), because dropping it would leave that account visible with no sign.
  The three are replaced `overlap` ([cicd](cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to)), so a
  replica that never becomes healthy fails the deploy red and the previous one keeps serving. An id is never
  written into SQL as text: bound as a parameter, or hex-encoded where a fragment has no parameter slot. The ids,
  accounts and credentials are in the private operations notes ([MIGRATION](../../infrastructure/MIGRATION.md)).
- **Changing the secret takes three steps, in order**: (1) ship the release carrying the cohort code with the
  CURRENT value; (2) once the count of crossing rows reads zero for the full list, change the secret to the full
  list (and its `DEV_` twin); (3) redeploy that same release. Never the list before the code: a value the
  running code reads differently is a second change hidden in the first. One window is accepted: step 3 replaces
  the three services one after another, so briefly one reads the old list and another the new (the account being
  added is fictional with nothing visible).
- **Rows written before the rule**: a follow (pending or accepted) or a bell row across the boundary is left out
  of every list and the bell; a community roster row across its creator's side stops a NEW join only. **Every
  crossing row (a community seat, an association membership, a booking) is removed by the operator BEFORE the
  secret changes, through the app (leave, remove, cancel), never by a raw delete**; none is filtered from rosters
  or booking lists, deliberately: every writer of those rows is gated (a community row has three writers,
  a booking one: `book`), so a filter would be a second rule nobody exercises. The count is re-run before each
  change of the list and a crossing row found is removed, not hidden. The review account's OWN history is left the
  way the app leaves one.
- It changes no account. The cohort's own content (a few fictional posts, a conversation, a link-only booking
  space) is seeded by an operator BEFORE the deploy (with the current code a review account shares no space with
  anyone).

## How to verify

core-service `review-cohort.spec.ts` and the cohort block of `users.service.spec.ts`; social-service
`review-cohort.integration.spec.ts`, `follow-requests.integration.spec.ts`, `bookings.service.integration.spec.ts`
(PostgreSQL) and the cohort cases of the products, partnerships, forms, roster, posts and comment specs;
chat-delivery `add-enrolment.integration.spec.ts`, `members.controller.blocks.spec.ts`, `refusal-codes.spec.ts`,
`calls.service.spec.ts`.

## See also

[Spaces and readers](spaces-and-readers.md), [follows](follows-and-member-reposts.md),
[store-review-live-checklist](store-review-live-checklist.md), [moderation-and-blocking](moderation-and-blocking.md).
