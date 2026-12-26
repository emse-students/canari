# Per-item audience: "Entre etudiants", an institution's reach per post and per event

**Purpose.** Two narrowing tools over the space predicate: the **students-only switch** on an association's or
list's post, and an **institution's reach** (spaces + public) chosen at every post and calendar event. Both live
in the ONE visibility predicate. Not covered: the base predicate ([spaces and readers](spaces-and-readers.md)).

## Where it lives

social-service `spaces/reader-spaces.ts` (`studentsOnlyAdmitsUserSql`, `institutionReachAdmitsUserSql`,
`postPublicAdmitsUserSql`, `institutionReachStaffCampusDoorSql`, `institutionReachHoldsSpaceSql`,
`institutionReachNotForStudentsSql`, `isStudentSql`, `isStaffSql`, `isCampusStaffSql`), `spaces/institution-reach.ts`
(`resolveInstitutionReachWrite`, `institutionReachOptionsOffered`), `posts/students-only.ts`; migrations
`133_post_students_only.sql`, `162_institution_post_reach.sql`, `165_institution_event_reach.sql`; contracts
`libs/contracts/students-only.json`, `libs/contracts/institution-reach.json` (asserted on both sides). Frontend
`StudentsOnlySwitch.svelte`, `StudentsOnlyChip.svelte`, `InstitutionReachPicker.svelte`,
`InstitutionReachChip.svelte`, `lib/posts/institutionReach.ts`, `lib/calendar/eventForm.ts`.

## Who is a student, who is staff

**An account is a STUDENT when it has at least one SPACE** (a campus and a cursus formation that make a space;
`isStudentSql`). **An account is STAFF when its MiConnect `posts` hold `EMSE` or `ME`, and nothing else**
(owner, 2026-11-24: "union plutot qu'intersection"; `STAFF_POSTS`, `holdsStaffPost`, `isStaffSql`, its pure twin
`isStaffProfile`; client `STAFF_POSTS`/`holdsStaffPost` in `profile/miconnectProfile.ts`). Student and staff are
INDEPENDENT: an account may be both (it then reads "Etudiants" AND "Personnel" items) or neither (`ALUMNI` alone).
A review account is never staff. `isCampusStaffSql` is a campus AND `isStaffSql` (SQL twin of
`campusWideReaderCampus`, held together by `reader-spaces.integration.spec.ts`). `users.posts` is the shared
`text[]` column rewritten at each sign-in. Staff is a DECLARATION (a tick-box at enrolment, nothing checks it, D8),
so a "Personnel" item is confidential only as far as those declarations are honest. The space-level surfaces keep
never showing a "Personnel" item as a space (`postReachesSpaceSql` for pins, trends, suggestions, and the
anonymous agenda's `eventReachesSpaceMatchingSql`): they treat a space as its students. The forms' respondent
status asks `holdsStaffPost` too ([forms](frontend/modules/forms.md)); an institution's `staffMembers` warning
asks `isCampusStaffSql` (its fingerprint changes when its staff side changes).

## "Entre etudiants" (the students-only switch)

An association's or a list's post may be marked "Entre etudiants" when published and changed afterwards both
ways; it is then read only by STUDENTS and by the MEMBERS OF THE ASSOCIATION THAT PUBLISHED IT, whatever the
path. Staff without a cursus and named readers see nothing of it. OFF by default, no per-association default;
one switch, one line, a chip on the card (owner: clear, clean, user-friendly; a per-post audience was weighed and
turned down as too heavy).

- **Model.** `posts."studentsOnly"` boolean NOT NULL DEFAULT false (migration 133, additive) and
  `CHK_posts_students_only_entity` (a personal post never carries it); the entity's TYPE is the write's to refuse
  (a CHECK cannot read `associations`).
- **ONE conjunct of the one predicate.** `studentsOnlyAdmitsUserSql` narrows EVERY door of `postVisibleToUserSql`
  but the author's. It admits a student or a member of the post's own association (`isMemberSql` on
  `posts."associationId"`, never a republisher's); it reads no republication and no repost, so the predicate
  stays monotone and the two newly-reached rules restate it on their "after" side (a carrier's staff member or a
  reposter's staff follower is never told about a post they will not see). Republication, member reposts and pins
  stay allowed: the rule follows the post wherever it arrives; a republished post keeps its chip.
- **Read grants never open such a post** (`ReadOpts.grantGuard` = not students-only), and the platform admin
  bypasses the gate only to MODERATE (the moderation read, [post access](post-access-rules.md)); a post's author's
  door is the author's (an entity writer only while a member).
- **Every consumer asks it**: feed arms `associations`, `all`, `followed`, CanaReels `reels`; search; the post by id
  with every intent (`readPostOpenVerdict`); the reaction answer (`serveReactionsTo`); the bell (`bellRowShownSql`);
  announcement (`announceRecipientsSql`) and mentions (`mentionRecipientsOf`); newly-reached readers; a pin; the
  agenda's link back to the post (`findPostLinkedToCalendarEvent`); a repost PROPOSAL (`RepublicationsService.announce`
  sends text only to acceptors the gate admits and an empty text to the others; `describe(ids, viewerId)` blanks
  the preview; a bell row written while OFF is blanked at the read by `repostProposalTextWithheldSql`, which FAILS
  CLOSED). The public link preview (`PostPreviewService.findShareable`) refuses such a post; the sitemap lists no
  post. A BDE `MODERATE` holder still sees the text of a reported or hidden post in the moderation queues.
- **The write** (`STUDENTS_ONLY_ASSOCIATION_TYPES` = association, list): elsewhere 400 `students_only_not_offered`;
  turning it OFF is never refused; `updatePost` changes it only when the edit names it (an older client never
  clears it), a reel's included. The event a post announces and a FORM attached to it are independent of the switch
  (only the link FROM the event TO the post follows the post's rule).
- **A change reaches every path at once**: no audience is stored; `updatePost` invalidates EVERY cached feed page
  (`invalidatePostListCache`). The cache carries a GENERATION (`posts:list:generation`, plus one per reader for
  `invalidatePostListCacheFor`): every invalidation increments it first, a page is stored with the stamp it was
  computed under, and a page whose stamp is not current is never served (`readPostListPage`, one `MGET`),
  because a sweep alone RACED a feed read computing across the flip. The counters carry NO TTL on purpose (Redis
  runs `volatile-lru`, evicting only keys with a TTL, and a reset to 0 could match a stale page; AOF keeps them;
  `post-list-cache.spec.ts` asserts the policy in both compose files). The prefix is `v3` with the stored shape.
- **Notifications already delivered**: a bell row is re-asked at every read, so closing hides it and reopening
  shows it again; nothing is deleted; a push already shown cannot be recalled (a tap answers the 404); reopening
  announces nothing new.
- **The client**: a plain `Toggle` "Entre etudiants uniquement" inside a collapsed "Plus d'options" disclosure that
  opens by itself when already ON (the full audience is the norm); in the composer, the reel publish step and the
  edit form, offered while the identity is an association or a list (`studentsOnlyOffered`) and in the edit form
  on any post that already carries it. The composer hands it to the reel step and back inside ONE object,
  `ComposerReelState` (`lib/posts/composerReelState.ts`), so no field of that round trip is carried one way only.
  A refusal reads `post_students_only_not_offered`.
- "A student" means a space: a student whose campus and formation have no space is refused like staff.

## An institution's reach per post

An INSTITUTION chooses, at every post, the spaces of its own audience the post targets and the public in them
(**Tous / Etudiants / Personnel**), with no default ("Publier" stays disabled until both are chosen), and may
change both after publishing, both ways; narrowing withdraws the post from excluded readers at once, widening
gives it back, an edit sends no notification. Associations, lists and personal posts keep D19. The spaces are
never wider than the audience the admin gave the institution (the server refuses, typed at the throw).

- **Schema** (migration 162, plain, not held): `posts."reachPublic"` (`all|students|staff`) and
  `posts."reachSpaces"` (jsonb array of `{formation, campus}`), three CHECKs (set together or not at all, only on an
  entity's post; public one of three; spaces a non-empty array). NULL on both is every non-institution post and
  every older institution post: its whole audience, everyone. No backfill. Concrete pairs rather than NULL
  wildcards (a campus shortcut is stored as the campus's spaces the institution reaches today); read by
  containment (`@>`), so a malformed value fails closed.
- **The public is a gate over every door but the author's**: `institutionReachAdmitsUserSql` admits a reader when
  the post has no reach, its public is `all`, `students` and the reader is a student, `staff` and they are staff,
  or they are a member of the publishing institution (D21: members read everything it publishes).
  `postPublicAdmitsUserSql` ANDs it with the students-only conjunct and narrows every door; the two newly-reached
  rules and a repost proposal's text restate it. **`students` closes the read-grant door and a browsing admin's
  by-id door exactly as the switch does** (guard: not students-only AND public not `students`).
- **Staff by campus is a door of its own** (`institutionReachStaffCampusDoorSql`): a "Tous" or "Personnel" post
  opens to every STAFF ACCOUNT OF A CAMPUS (`isCampusStaffSql`) whose campus is the campus of a space the post
  ticked AND that the institution's rules still reach, under the public gate ("Etudiants" closes it), so the
  School addresses its staff without naming each one; such staff are TOLD (the bell and announcement use the
  same predicate). Not opened: a post with no reach, staff of another campus, a ticked space outside the
  audience; a student who is also staff gets the door. The feed gate (`IN_FEED_AUDIENCE_SQL`) admits such staff
  when an institution's rules reach a space of their campus, or a staff account told of a post would be refused
  the feed that holds it.
- **The spaces narrow the post's OWN institution door**: `associationVisibleToUserSql` takes
  `ReadOpts.spaceFilter`, threaded into the rules door and the read-grant door, and `postVisibleToUserSql` passes
  `institutionReachHoldsSpaceSql` for the post's own association only: a reader is reached through a space that
  BOTH one of the institution's rules reaches AND the post ticked. A membership is not narrowed; **a republisher
  still reaches its own readers** (republication stays the inter-campus mechanism), as do a member repost and an
  accepted follow (the public still applies). `postReachesSpaceSql` asks the same filter and **honours the
  public**: a `staff` post reaches no space and never takes a pin slot, trend or suggestion.
- **The write** (`resolveInstitutionReachWrite`, shared with events): `reach: {spaces, public}` on `POST
  /api/posts` and `PATCH /api/posts/:id`. A create by an institution without one is 400
  `institution_reach_required`; on any other post `institution_reach_not_offered` (a live replay too: it keeps
  its live's audience); malformed `institution_reach_invalid`; a space the audience does not reach
  `institution_reach_outside_audience`. The spaces are folded and sorted. An edit with no `reach` leaves the stored
  one (an older client never clears it; a legacy post keeps its whole audience until an edit chooses); a present
  one replaces it. Every change drops the feed cache and nothing is announced again.
- **The options**: `GET /api/posts/reach-options/:associationId` answers `{spaces}` from
  `INSTITUTION_REACH_OPTIONS_SQL`, the SAME statement the write checks, so what is offered and what is accepted
  cannot disagree; 403 for a caller who may not publish as it (`canPostAs`), 400 for a non-institution. Every post
  is served `reach: {spaces, public} | null` (`foldServedReach`).
- **The public link preview** refuses a post whose public is `students` or `staff` (spaces alone narrow an
  audience as any association's does and leave the preview as it was). An entity's type is not editable today; if
  it ever became so, the type change would have to clear `"reachPublic"`/`"reachSpaces"` on that entity's posts in
  the same transaction.
- **The client**: `InstitutionReachPicker.svelte` (spaces grouped by campus, a campus chip ticking the whole
  campus, "Toute une formation" only for a formation on several campuses, the public as three choices with none
  selected, ONE line saying what is missing or who will see the post) in the composer, the reel step and the edit
  form; `InstitutionReachChip.svelte` on the card and in CanaReels. Four rules: **every reach leaving a component is
  built by `plainReach`** (fresh objects: a `$state` proxy makes IndexedDB's structured clone throw
  `DataCloneError`, and the publish queue stores the payload there); **the edit form sends a reach only after the
  author touched the picker** (`ontouch`: the picker prunes a space the audience no longer holds, which is no
  choice); **a failed options load offers Retry**, and an option on a campus this build does not know is not drawn,
  `console.warn`ed and, when nothing is left, told (`post_reach_unknown_campus`); **the four codes are FINAL in the
  durable publish queue** (`retryCannotCure`, `QueuedPostFailure.final`): the banner offers Delete alone.

## An institution's reach per calendar event

Decided: the same model, the same picker, the same refusals, the same chip, code factored not copied; "Deposer"
stays disabled until both are chosen; the reach is editable after validation or publication both ways, sends no
notification and does NOT send the event back to validation.

- **Schema** (migration 165): `association_calendar_events` gains the posts' two columns with the same three
  CHECKs; NULL is every non-institution event and every older institution event. Not held (additive).
- **One predicate**: `eventVisibleToUserSql(event, user)` - the public gates every door, the spaces narrow the
  organiser's own door (rules and read grants, `ReadOpts.spaceFilter`), a `students` event closes the read-grant
  door; `eventReachesSpaceMatchingSql` (the agenda's space filter and the anonymous per-selection feed) asks the
  same filter and a `staff` event reaches no space. **Staff by campus applies to events**
  (`institutionReachStaffCampusDoorSql`, one more disjunct of the organiser's side, behind the same public gate).
- **Co-organised events**: the public gates every door, an accepted co-organiser's included; the organiser's
  members AND an accepted co-organiser's members are exempt from the public (they co-own the event); the spaces
  narrow only the institution's own door and **an accepted co-organiser keeps its own audience**; **only the
  organiser sets the reach** (E2: a partner's PATCH naming one is refused `partnerOrganiserOnlyRefusal('reach')`).
- **Every surface asks it**: agenda lists and filters, the event by id, search, the `.ics` and JSON feeds, the
  opening reminders (`eventOpeningSeenBySql`, asked when followers are written AND again at the opening), the feed's
  event card and a post's linked event (`eventCardShownToViewerSql`; an event with no reach is unchanged).
- **Anonymous feeds** withhold an event whose public is `students` or `staff` (`restrictAnonymousToPublicReach`,
  [agenda](agenda-access.md)); the signed ONE-event link is left whole by intent.
- **The write**: `reach` on event create and update through `resolveInstitutionReachWrite`, mandatory on a create by
  an institution, refused on any other owner; an edit with none leaves the stored one; the status is never
  touched. Options: `GET /api/associations/:id/events/reach-options` (a global admin, `PROPOSE_EVENT` holders or
  validators; 403 otherwise; 400 for a non-institution). Every event is served `reach` (`servedInstitutionReach`).
- **The form**: `canSetReach` (true when "Au nom de" is an institution, or on the institution's own page),
  `offersReach`, `reachBlocksSave`; a new event's reach is required, an existing one's only when it already
  carries one; an edit sends the reach only once the picker was touched; the codes read as event sentences
  (`calendarErrors.ts`). An old app on a new server meets `400 institution_reach_required` on an institution's
  create (accepted; [legacy-compatibility](legacy-compatibility.md)).

## An institution as a whole opens to the staff of its campuses (owner, 2026-11-19, built 2026-12-25)

The per-item door above covers posts and events. The association-level surfaces asked "do I see the
ASSOCIATION?" and gave a staff account (a campus, no cursus) nothing. Decided ("Oui, par campus"): an
**institution** opens to every staff account (`isCampusStaffSql`: a post EMSE or ME) whose campus is one
its own audience rules reach.

- **One fragment**: `institutionStaffCampusReachesAssociationSql` (`spaces/reader-spaces.ts`), the same campus
  test as the posts' door, read over the institution's rules; `type = 'institution'` only, so an ordinary
  association is unchanged, and it shrinks with the rules.
- **One switch, on the READ paths only**: `ReadOpts.institutionStaffCampus`, set by `associationVisibleToViewerSql`
  and `liveVisibleToViewerSql`: the directory, the shop, the partnerships, the association booking spaces, the
  bell-row gates and the institution's lives. `associationVisibleToUserSql` without it (who is notified, who is
  suggested an association) is untouched, so the door lists and sells, it never pushes.
- **The write paths it opens**: `PartnershipsService.claimCard` and the bookings space gate (`book`,
  `assertSpaceVisible`) both ask `associationVisibleTo`, so staff of a reached campus may claim a card and
  book on the institution, staff of another campus may not (an integration case pins both). A space's own
  audience condition and a card's `membersOnly` still apply after it.
- **The `booking_open` bell-row gate** (`bell-row-gates.ts`) now passes for such staff, but it only filters rows
  already addressed to followers, so it opens nothing new: no notification is created for them.
- **Legacy no-reach posts and events** still open nothing through the per-item door (their readers are what they
  were); only the association-level surfaces widened.
- **Proof**: `reader-spaces.spec.ts` (the door is on the viewer predicates and on no other; removing the disjunct
  fails it) and `reader-spaces.integration.spec.ts` (real PostgreSQL: staff of a reached campus sees the
  institution and not an ordinary association with the same rules; staff of another campus, an alumnus and a
  student by that door see nothing more; narrowing the rules closes the door).

## Rules in force

- A visibility narrowing belongs in the ONE predicate and is restated on the "after" side of each newly-reached
  rule, or a person is told about a post they will not see.
- "Personnel" and "Etudiants" are independent definitions (`isStaffSql`, `isStudentSql`); never define one as the
  negation of the other.
- The students-only and reach writes are allowlists of types; a kind added later stays refused until listed.
- A reach never travels as a `$state` proxy into the durable queue; the four reach codes are final there.

## How to verify

`posts/students-only.integration.spec.ts` (real PostgreSQL, every case OFF then ON), `posts/institution-reach.integration.spec.ts`
(break-proof: with `institutionReachHoldsSpaceSql` always true 9 of 28 fail; with `institutionReachAdmitsUserSql`
always true, 11), `associations/institution-event-reach.integration.spec.ts` (11 of 11 each),
`opening-reminders.integration.spec.ts`, `posts.service.students-only.spec.ts`,
`posts.service.institution-reach.spec.ts`, `post-preview.service.spec.ts`, `post-list-cache.spec.ts`,
`CreatePostForm.institutionReach.svelte.test.ts`, `eventForm.test.ts`.

## See also

[Spaces and readers](spaces-and-readers.md), [co-organisation](co-organisation.md), [agenda](agenda-access.md),
[audiences](audiences-and-read-grants.md), [spaces-and-audiences-reform](spaces-and-audiences-reform.md).
