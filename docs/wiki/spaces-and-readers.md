# Spaces and readers: who sees what (D16-D22, D34-D37, D41)

**Purpose.** The spaces (formation x campus), the one module every read asks, and what each surface shows
to whom. Not covered: republication ([republication](republication-and-proposals.md)), follows
([follows](follows-and-member-reposts.md)), per-item institution reach ([institution reach](institution-reach.md)),
the audience editor and read grants ([audiences](audiences-and-read-grants.md)), the agenda ([agenda](agenda-access.md)).

## Where it lives

social-service `src/spaces/`: `reader-spaces.ts` (every visibility fragment), `bde.ts`, `bde-moderation.ts`,
`audience-policy.ts`; migrations `071_spaces.sql` (spaces, `association_audiences`), `072_drop_is_bde.sql`,
`075_institution_type.sql`. Frontend `lib/associations/audienceRules.ts`, `lib/posts/feedAudience.ts`,
`/admin/spaces`.

## How it works today

- **Data.** `spaces(formation, campus, bdeAssociationId)` (the `openedAt` column was unmapped in 1.12.5 and is dropped by held migration 273), all ten pairs seeded (CHECKs on the D4/D6
  values, one space per BDE). **A BDE governs several spaces at will**: the same association may be the BDE
  of several, so the BDE column has NO unique index. `association_audiences(association, formation NULL,
  campus NULL)`: one row per rule, NULL means "any": (ICM, saint-etienne) one space, (NULL, saint-etienne)
  the whole campus, (NULL, NULL) everyone; an association has zero or more rows (an empty set reaches nobody).
  Rules are resolved against the spaces AT READ TIME, so a space needs no per-association link.
- **BDE (D35: `isBDE` is gone).** `isBdeAssociationSql` (`spaces/bde.ts`) is the ONE definition: an association is a BDE exactly
  when it is the BDE of at least one space; the entity's `isBDE` is a read-only `VirtualColumn` derived from
  it. Governance predicate `holdsBdeFlagOverSql(user, association, flag)`: the user holds `flag` in the
  PARENT BDE of the association (D22 as amended); VALIDATE_EVENTS follows the spaces an event reaches.
  The super-admin tier EXERCISES every right on the associations it governs except `SUPER_ADMIN_EXCLUDED_FLAGS` (`POST_AS_ASSO`, `MANAGE_PAYOUT_ACCOUNT`) but may WRITE any flag into a membership row, its own included; every write granting an excluded flag or `MANAGE_PRODUCTS` is logged at info; an ordinary `MANAGE_MEMBERS` holder is capped at its own flags and the last holder cannot leave (`ASSOCIATION_LAST_MEMBER_MANAGER`, [association-permissions](association-permissions.md#the-grant-ceiling-who-may-write-which-bits-2026-11-02)).
  `GET /api/associations/me/bde-reach` and the queue's per-row `canValidate` draw the client's controls. An
  association is judged on its OWN row, never the URL's. Left unscoped on purpose (no association to scope
  to): creating an association, categories, carte, document reviewers.
- **Spaces admin.** `/admin/spaces` (global admin; `GET /api/associations/spaces`, `PUT
  /api/associations/spaces/:id/bde`, `GET/PUT /api/associations/:id/audiences`, registered BEFORE
  `associations/:id`) is ONE grid: associations in rows, "everyone" then per campus a "whole campus" box and
  one box per formation, ticked like folders. `audienceRules.ts` reads the stored rules as a set of pairs
  and WRITES THE SMALLEST EQUIVALENT RULE SET, so a campus rule keeps covering a formation added later. A
  star makes the association the BDE of a pair; **a BDE always reaches what it governs and the SERVER holds
  that**: designating one adds the pair's rule in the same transaction, and a rule set submitted without a
  governed pair gets it put back. A list has no star; an institution can never be a BDE.
- **A reader's spaces** (`readerSpaces`, SQL twin `isReaderSpaceSql`): the pairs whose formation is one of
  their `cursus` formations AND whose campus is their `campus`; no campus or no cursus is no space; jsonb
  containment, so a malformed `cursus` matches nothing instead of failing every query; a review account has
  no real space ([review-cohort](review-cohort.md)). A "student" is an account with at least one space
  (`isStudentSql`); "staff" is a post EMSE or ME (`isStaffSql`, [institution reach](institution-reach.md)).
- **A post is visible** (`postVisibleToUserSql`) to its author ([the author's door](post-access-rules.md#the-authors-door-an-entitys-post-belongs-to-the-entity)),
  to a member of its association (D21), and otherwise when its association's rules reach one of the reader's
  spaces, or a REPUBLISHING association is visible to the reader the same way. A personal post (anonymous
  included) is visible to readers sharing a space with its author, and a non-anonymous one to the author's
  accepted followers ([follows](follows-and-member-reposts.md)). Reels are posts. Scheduled, hidden and
  expired-reel rules are unchanged. The predicate has no admin door.
- **An admin browses as an ordinary reader** (feed, search, announcements, agenda): an admin who is an ICM
  Saint-Etienne student sees what one sees; an admin with no space sees only what they wrote. What an admin
  keeps is opening one post BY ITS ID to moderate it ([post access](post-access-rules.md#by-id-what-a-platform-admin-may-do)).
- **The gate** (`FeedAudienceGuard`, `IN_FEED_AUDIENCE_SQL`): an admin, a reader with at least one space, a
  member of at least one association, a named reader (read grant), an accepted follower, or staff of a campus
  an institution's rules reach. `GET /api/posts`, `/search`, `/:postId`, `/:postId/calendar-link` apply the
  per-post predicate; a post the reader may not see is a **404** (before the moderation 403, which would
  confirm the id). `GET /api/posts/audience` answers `{ inAudience }` from the guard's own SQL; the client
  remembers the verdict per account for first paint and revalidates. **A 403 from the gate is a verdict, not a
  failure**: `isFeedAudienceRefusal` (`lib/posts/feedAudience.ts`) classifies a 403, corrects the remembered
  verdict and renders the `posts_no_audience_*` empty state; 401/5xx/transport keep the generic error and retry.
- **Announce.** The recipients of a post are everyone who can see THAT post, minus its author
  (`announceRecipientsSql`).
- **Cache.** `SpacesService.setAudiences`/`setBde` and `addMember`/`removeMember` drop the feed cache. A
  profile change by an admin drops THAT reader's pages; a profile changed at MiConnect serves stale for at
  most the 30 s TTL. A follow that begins or ends drops ITS READER'S pages only
  (`dropFeedPagesOfReader`, `follows/follow-feed-cache.ts`; every successful call, a repeat included).
  Client side, every per-reader cache is forgotten when the reader's campus or cursus changes
  (`noteReaderSpaces`, `stores/user.ts`, compared against the last recorded profile, never a clock).

## What each surface shows

| Surface | Who sees it |
| --- | --- |
| Association post | author; members; readers the association's audience (or a republishing one's) reaches |
| Personal post | author and people sharing a space; readers of an association, list or institution carrying it with the author's consent; the author's ACCEPTED followers whatever their space (never anonymous; Suivis only); an admin only by id |
| Republication, event, agenda | [republication](republication-and-proposals.md), [co-organisation](co-organisation.md), [agenda](agenda-access.md) |
| Association directory (D37) | associations reaching one's spaces, or one is a member of, or a read grant reaches |
| Association page | NOT LISTED outside its audience but reachable by link; the member list does not follow the audience |
| Messaging, forms, people directory | any valid profile, no border (forms: the link is enough); the directory is open to every signed-in member (same fields as a public profile; blocked accounts hidden both ways) |
| Shop, partnerships, booking spaces | below |
| Admin browsing (D41) | exactly like an ordinary reader |
| Staff (a campus, an EMSE or ME post) | only by membership, a read grant, an institution's reach, or by consent (a follower, an accepted institution request); never a student's personal post otherwise |

Being personnel is DECLARED and gives NO right to publish as the School: that takes membership of the
institution's own instance with `POST_AS_ASSO`. Following opens nothing from associations.

## The directory (D37) and the new-entity default (D36)

`GET /api/associations` takes `scope`: `directory` (default: associations whose rules reach one of the caller's
spaces, plus memberships of any role, plus a read grant's reach; `associationVisibleToViewerSql`; a global
admin is an ordinary reader; read by `/associations`, `/lists`, `/institutions`) and `all` (the whole
catalogue, read by every PICKER and admin screen via `listAssociations`; `/admin/spaces` reads its own paged
`GET associations/admin/catalogue`, [admin](frontend/modules/admin.md#the-catalogue-and-the-create-form-adminspaces-owner-2026-11-02)).
**`scope=all` is open to any signed-in caller, deliberately**: half the pickers belong to non-admins and a
hidden association is not a secret (relevance, not secrecy; its page is reachable by link and the public
listing names every association). `?campus=` and `?formation=` (D4/D6 values, anything else 400 like an
unknown `scope`) keep associations whose OWN rules reach a matching space (`associationRulesReachSpaceMatchingSql`);
a membership does not put an association on a campus it does not address, and one with no rule is on no
campus. `GET /api/associations/slug/:slug`, `/:id`, `/:id/members`, `/me/list` and the anonymous
`GET /api/public/associations` (the sitemap) are unfiltered. An old client sends no `scope` and gets the
directory everywhere until it updates.

**The audience of a new association or list is a copy of its parent BDE's**
([decision](decisions/2026-12-17/a-new-entity-takes-its-bdes-audience.md)), written in the SAME transaction as
the row by `AssociationsService.create`; with no parent, the creator's campus rules
([audiences](audiences-and-read-grants.md)); an institution starts with NO rule and is visible to its members
only until an admin ticks the grid.

## The shop, the partnerships and the bookings follow the campus

Each listing and claim asks the directory's predicate of the row's OWNING association; no column, no migration.

| Surface | Rule | Where |
| --- | --- | --- |
| Shop `/shop` | `listAllActive` keeps products whose association is visible to the reader (member, rules reach their space, or read grant) | `products.service.ts` |
| A purchase by id | NOT scoped: whoever holds the association page's link may pay; the campus decides what the shop offers, not who may pay | `preparePurchase` asks no campus |
| Partnerships | `listAllActive`, `listActiveByAssoc` keep visible associations' cards; `claimCard` answers 404 `PARTNERSHIP_NOT_FOUND` outside | `partnerships.service.ts` |
| Booking spaces | an ASSOCIATION space follows its association (listing and every use by id); a PERSONAL space opens only to those whose `users.campus` is its owner's (`sameCampusAsViewerSql`: a campus, NOT a space, so staff can offer one); outside it 404 `space-not-found` on read and booking; the account linked to one of its resources passes the campus check on a READ by id only (`getSpace`, `spaceSlots`), never to book or upload; an ARCHIVED association's space opens to its managers alone ([what an archive closes](frontend/modules/associations.md#what-an-archive-closes)); a personal space is LISTED to its owner alone | `bookings.service.ts` (`listedSpaces`, `assertSpaceVisible`) |

Unchanged on purpose: an association page reached by link lists its products (`listByAssoc`); manager paths
(`grantProductPurchase`, `quoteCashSale`, the space organiser) are not scoped; forms are not (the link is
enough) except that an ARCHIVED association's form answers no respondent. A review account has no real space
and the cohort's narrowing composes (`review-cohort-reach.ts`); a refusal by id is a 404 asked AFTER the
cohort's typed 403.

## Who sells

| Kind | Shop, cotisation, paid forms | Own Lydia | How it collects |
| --- | --- | --- | --- |
| Association | yes | yes | its own Lydia, or a delegate's |
| List | yes | **never** (`LIST_NO_OWN_LYDIA_ACCOUNT`) | ONLY through an APPROVED payment delegation to any association whose Lydia is ready (not necessarily its BDE); else every collecting write is refused `LIST_DELEGATE_REQUIRED` |
| Institution | **never** (`ASSOCIATION_KIND_DOES_NOT_SELL`) | never | does not collect |

The delegation is accepted only by the receiver's own `MANAGE_PRODUCTS` holders or the platform admin, never
by a BDE governing the receiver, and every acceptance is recorded. A revoke, or the receiver losing its Lydia,
pauses the list's products and paid forms and tells its managers; a new acceptance resumes them
([associations](frontend/modules/associations.md#what-a-list-and-an-institution-manage-owner-2026-10-31),
[payments](frontend/modules/payments.md#pause-and-resume-when-the-receiver-stops-collecting-owner-2026-11-02)).

## Institutions (WP6e)

An institution is an `associations` row of type `institution` (`CHK_associations_type`), reusing every
mechanism. **Created and deleted by a global admin only** (`POST` with `type: 'institution'` and
`DELETE` on one are 403 `INSTITUTION_DELETE_ADMIN_ONLY` for a BDE member holding `MANAGE_ASSO`, which keeps
deleting the associations and lists it governs); the UI is `/institutions/new`. Members are added nominatively
([D20](profiles-and-access-model.md)); publishing in its name needs `POST_AS_ASSO`; events are proposed with
`PROPOSE_EVENT`. Republishing admits association and institution (a list does not); co-organisation takes any
association row. `/institutions` is its own page (same directory API, narrowed by type, `noindex` like `/lists` in `resolveSeoForPath`; "Mes institutions"
on top); `/associations` no longer lists institutions. A person with no space publishes AS an institution
through institutions they are a MEMBER of (D31); no way to pick one they do not belong to.

## Rules in force

- A refusal to read a post is a 404 that confirms nothing; a moderation 403 is asked after it.
- A visibility change must reach every consumer through the ONE predicate (feed, search, by id, comments,
  reactions, votes, bell, announcement, mentions, trends); a second copy of a rule is a defect.
- The BDE reach is judged on what a row says, never on the URL; a BDE never governs an institution.
- A hidden association is not a secret: its page, its public listing and the sitemap stay.

## How to verify

`reader-spaces.integration.spec.ts` (real PostgreSQL, applies 071; a control with the read-time ceiling or the
campus clause removed fails cases), `associations.service.create-default-audience.spec.ts`,
`associations.controller.spec.ts` (scope wiring and 400s), `shop-partnership-visibility.integration.spec.ts`,
the `the campus` block of `bookings.service.integration.spec.ts`, `directoryScope.test.ts`,
`feedAudienceRefusal.test.ts`.

## See also

[Model](profiles-and-access-model.md), [post access](post-access-rules.md),
[association-permissions](association-permissions.md), [spaces-and-audiences-reform](spaces-and-audiences-reform.md).
