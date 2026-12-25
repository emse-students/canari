# Audiences and nominative read grants (D24, D33, WP-A, WP-B, WP-C)

**Purpose.** Who may set the audience of an association, list or institution, which audiences are legal, and
the named readers (staff, a director) a global admin lets READ a campus. Not covered: the predicate itself
([spaces and readers](spaces-and-readers.md)), per-item reach ([institution reach](institution-reach.md)).

## Where it lives

social-service `spaces/audience-policy.ts` (rules and typed codes), `AssociationsService.create`/`setAudiences`,
`read-grants/` (migration `078_read_grants.sql`), frontend `lib/associations/audiencePresets.ts`,
`audienceRefusal.ts`, `components/associations/edit/EditAudienceTab.svelte`,
`components/profile/ProfileCampusPrompt.svelte`, `/admin/read-access`.

## Rules in force: the audience policy (WP-A)

The seven owner decisions of 2026-10-07, enforced by ONE module that throws typed codes classified at the throw
(a client reads `code`, never the message):

- **Default at creation** (replaces "the creator's spaces"): `AssociationsService.create` writes, in the row's
  transaction, the audience: a COPY of its parent BDE's own audience
  ([decision](decisions/2026-12-17/a-new-entity-takes-its-bdes-audience.md)); a global admin's creation with no
  parent gets the whole profile campus; a BDE star's gets the governed spaces of its campus (`creatorDefaultRules`:
  the whole campus when it governs every opened space of it, else one rule per governed formation, never a whole
  campus it shares with another BDE). A creator with no valid campus is refused `400 AUDIENCE_CREATOR_CAMPUS_REQUIRED`
  and the row rolls back (never guessed); one governing no space of its campus `403 AUDIENCE_OUTSIDE_BDE_CAMPUS`.
  An institution starts with NO rule (a global admin ticks it afterwards with `PUT /api/associations/:id/audiences`).
  When the parent addresses two campuses `defaultRulesFromParent` hands the child the rules of the CREATOR's
  campus (an `everyone` rule narrowed to it); a creator whose profile names neither campus is refused `400
  AUDIENCE_DEFAULT_CAMPUS_UNDECIDED`, saying a platform admin creates it with a placement.
- **`everyone` is for institutions only**: `setAudiences`, the one write path (the admin grid and the BDE both
  call it), refuses any rule with `campus` NULL (a formation across campuses included) with `400
  AUDIENCE_EVERYONE_INSTITUTION_ONLY`, for a global admin too; `PATCH` cannot change an entity's type.
- **One campus per association or list**: `assertAudienceAllowedForType` refuses rules naming two campuses on
  anything that is not an institution with `400 AUDIENCE_ONE_CAMPUS_ONLY` (global admin included; several
  formations of one campus allowed; a stored two-campus audience written back unchanged is refused too: the rule
  is about what an entity holds). An association present on two campuses is TWO associations, partners on a
  shared event ([co-organisation](co-organisation.md)). Order of refusals: the type rule first (everyone, then one
  campus), before a BDE's bound (`403 AUDIENCE_RULE_BEYOND_BDE_SPACES`); at creation before the slug checks.
- **The BDE star** ("Lire tout, modifier dans ses espaces"): `PUT /api/associations/:id/audiences` is open to a
  global admin OR the holder of `MANAGE_ASSO` in a BDE (spaces it governs, `BDE_SPACE_STANDINGS_SQL`); `PUT
  /api/associations/spaces/:id/bde` stays global-admin only. Refused `AUDIENCE_ADMIN_OR_BDE_REQUIRED` when it
  governs no space and `AUDIENCE_INSTITUTION_ADMIN_ONLY` on an institution. A star READS (`GET .../audiences`,
  `assertBdeMayReadAudience`) the audience of any association or list with a rule on a campus where it governs a
  space, or with no rule; it WRITES only an entity it already governs (`holdsBdeFlagOverSql` at `MANAGE_ASSO`,
  never an institution or another BDE, `AUDIENCE_OUTSIDE_BDE_CAMPUS`), and every rule the write ADDS or REMOVES
  must lie inside the spaces it governs or, for a child, those the BDE's own audience reaches
  (`changedRules` + `ruleInsideGovernedSpaces`); a rule already in force beyond them stays, the star can neither
  remove nor widen it; widening is the platform admin's alone. Each read rule carries `editable`; the editor lists
  the others read-only and sends them back unchanged
  ([association-permissions](association-permissions.md#the-grant-ceiling-who-may-write-which-bits-2026-11-02)).
- **A write is judged on the rules it REPLACES.** The rules in force, the entity's type and the writer's standing
  are read INSIDE the write's transaction after the entity's row is locked (`AUDIENCE_WRITE_LOCK_SQL`, `FOR NO KEY
  UPDATE`, so a post or seat being created is not held up; a platform admin's write takes the same lock), the
  transaction NAMES `READ COMMITTED` because each statement after the lock must see what the awaited write
  committed. An editor opened before an admin removed a wider rule submits it back as an ADDITION and gets
  `AUDIENCE_RULE_BEYOND_BDE_SPACES` with nothing written (`audience-takeover.integration.spec.ts`).
- **A change applies to everything, past posts included**: visibility is computed from the CURRENT rules at read
  time and nothing is stored on a post. No back-fill migration (`users` belongs to core-service, so a social
  migration reading `users.campus` would fail on a fresh database); an entity left rule-less stays so until
  decided with the owner after a read-only count.
- **A manager with no campus completes their profile first**: `AssociationCreatePage` shows `ProfileCampusPrompt`
  (the existing correction request plus the link to `/profile`; the campus is MiConnect's); a stale profile the
  server still refuses lands on the same prompt.

## The client presets (WP-B)

`audiencePresets.ts` (pure: `offeredPresets`, `presetToRules`, `readPreset`): an association or a list is offered
TWO presets (`campus`, `formations`), an institution THREE (plus `everyone`); `presetToRules` maps them to
`(null, campus)`, `(formation, campus)` per ticked formation and `(null, null)`; a half-filled choice yields NO
rule, never a wider one. The "Audience" tab of the edit page is shown to a global admin or a BDE star of THIS
association (`me/bde-reach`), never an institution's star and never a plain member (the server would refuse: no
button that can only fail); the admin keeps the campus picker and the `/admin/spaces` link. The editor preselects
the matching preset (a grid-edited audience is "custom"); when the read is refused it opens with none ticked and
the "saving replaces what is in force" warning. Refusal sentences `audience_err_*`
(`audienceRefusalCode` reads `SocialApiError.code`).

## Nominative read grants (WP-C, D24)

- **Decisions.** A named reader (the director of the ME, the ME communication, the School's liaison, a director of
  formations) READS the posts, agenda, directory, shop and partnerships of ticked cells (campus x formation, or a
  whole campus) of associations, lists AND institutions of ANY campus, with comments and reactions; NEVER the
  personal posts of students; a global admin grants and the grant ADDS and never removes; staff without a cursus
  see nothing more by default, the named ones do; no end date; the list is internal (global admin only on both
  routes, a grantee cannot read their own row); a journal keeps who granted what to whom and when.
- **Model** (migration 078): `read_grants(user_id, campus, formation NULL = whole campus, granted_by, created_at)`,
  unique per cell (`COALESCE(formation,'')`); `read_grant_journal` is append-only (`grant`/`revoke`, `actor`, `at`).
  A revocation deletes the row and writes the journal line in one transaction; setting a state already held
  writes nothing. API `GET`/`PUT /api/associations/read-grants`; an unknown account is a 404. `users.id` is the
  lowercased OIDC subject, so the controller lowercases the grantee and actor; no foreign key crosses services, so
  `InternalController.deleteUserData` deletes the account's grants and anonymises it (`[deleted]`) in the journal
  as grantee and as actor.
- **Visibility.** `readGrantReachesAssociationSql` (`spaces/reader-spaces.ts`): a grant cell contains the OPEN
  spaces it matches and an association is reached when one of ITS RULES reaches such a space (an institution
  addressing Gardanne is reached by a Gardanne cell whatever campus the grantee has). Spliced through
  `ReadOpts.readGrants`, which only the `*ToViewerSql` read paths turn on (feed, search, one post, comments,
  reactions, votes, signed-in agenda, calendar link) and the feed gate; into the ASSOCIATION branch of
  `postVisibleToUserSql` (and the republisher's), never the personal-post branch.
- **A grant opens everything of its cell, with no per-person switch** (owner: "elle pourrait meme payer le tarif
  cotisant si elle cotisait"): `associationVisibleToViewerSql` ALWAYS counts read grants, so the association
  directory (`AssociationsService.list`), the shop (`ProductsService.listAllActive`), the partnerships
  (`activeCardsVisibleTo`, `claimCard`) and an association's booking spaces (listing and every use by id) open
  too, review-cohort gate included. A PERSONAL booking space still follows its owner's campus alone. Staff are
  NOT opened by campus there: the grant is the door.
- **Not widened**: `announceRecipientsSql`, `NEWLY_REACHED_BY_REPUBLICATION_SQL` and who is notified or suggested
  use the plain predicate, so a grantee is NEVER notified; the agenda signing signs the reader's OWN spaces only;
  publishing is untouched (a grantee publishes through an institution they belong to). A grant never opens a
  personal post, a poll vote or a republication: `postVisibleToViewerSql` counts the grant by default and takes an
  explicit `readGrants: false` for writes; `PostsService.assertVisible(postId, viewer, intent)` has a REQUIRED
  intent (`READ_OR_REACT`, `COMMENT`, `VOTE`); `RepublicationsService.assertVisibleTo` is grant-free (a grantee
  who is `POST_AS_ASSO` of X cannot republish into X a post only the grant shows them: 404). A grant never opens
  an "Entre etudiants" post or a `students` institution item ([institution reach](institution-reach.md)).
- **The "voit les commentaires" switch is RETIRED** (owner, 2026-12-23, "une regle pour tous", charter principle
  7; [decision](decisions/2026-12-23/posts-open-by-link.md)): once a post opens by its link to every signed-in
  account with every right, the switch protected nothing against a link. A grant now ONLY adds the post to the
  reader's feed and lists; a grant reader reads, reacts, comments and sees comments and reactors like a native
  reader; the one thing it never opens is a poll vote. **THE LIVE CHAT IS THE EXCEPTION, KEPT FIXED** (reversible,
  [open-questions](open-questions.md#should-a-named-reader-see-the-chat-of-a-grant-only-live-lead-decision-2026-12-23-reversible)):
  a live has no link door and no "Entre etudiants", and a grant is the only door of a named reader to an
  association's live, so `liveChatWithheldFromViewerSql` withholds the chat from such a viewer (`chatWithheld` on
  the open, `withheld: true` on each poll, no arrival note, `403 LIVE_CHAT_WITHHELD` on send, the `404` of a hidden
  line on a report, an empty replay chat page) with NO per-person switch; floating reactions stay open.
  `POST /api/associations/read-grants/comments` stays a no-op `204` for an older admin client and `GET /read-grants`
  answers `readers: []` ([legacy-compatibility](legacy-compatibility.md)). The `read_grant_readers` table
  (migration 132) is no longer read or written, and is dropped by held migration social-service 251 once applied; account erasure clears it only if the table exists
  (`ErasureStatement.ifTable`); dropping it destroys data, so it is a separate held migration (rollback floor `v1.12.3`)
  ([legacy-compatibility](legacy-compatibility.md)); the client branches (`canSeeComments === false`, the live `chatWithheld`) STAY for good (a reader's own hidden post and a grant-only live chat still set them), only the shim and `readers: []` wait for the floor
  ([backlog](backlog.d/withheld-client-branches-removal.md)). The journal keeps old `cmt_show`/`cmt_hide` lines.
- **UI** `/admin/read-access` (two tabs, one template: a card per named reader with chips, edited in a sheet,
  each change saved at once with an undo toast, the journal folded under the list; the document reviewers in the
  other tab; `document_reviewer_grants` is a different capability, still open to BDE super-admins,
  [admin](frontend/modules/admin-read-access.md)). The feed cache is dropped on every real change. A cost
  measured on a 50,000-post synthetic seed was +10% for a reader with no grant; no index was added (the planner
  kept the sequential scan of a 300-row table).

## How to verify

`spaces/read-grants.integration.spec.ts` (real PostgreSQL, `SOCIAL_IT_DATABASE_URL`, set by CI's
`test-social-integration`: the per-post matrix over four named readers, personal posts never visible, gate,
agenda, no notification, the directory per grantee, revocation, unique key, idempotent migration, "a grant-only
reader, the switch retired"), `republications.integration.spec.ts`, `posts.service.visibility.spec.ts` (the SQL of
`'VOTE'` has no `read_grants`), `posts.controller.visibility.spec.ts`, `lives.integration.spec.ts` ("a named reader
and the chat of an association live"), `shop-partnership-visibility.integration.spec.ts`,
`associations.service.create-default-audience.spec.ts`, `audiencePresets.test.ts`, `audienceRefusal.test.ts`,
`audience-takeover.integration.spec.ts`.

## See also

[Spaces and readers](spaces-and-readers.md), [model](profiles-and-access-model.md),
[association-permissions](association-permissions.md), [spaces-and-audiences-reform](spaces-and-audiences-reform.md).
