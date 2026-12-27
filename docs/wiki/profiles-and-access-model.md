# Profiles and access: the model (affiliations, spaces, decisions D1-D33)

**Purpose.** Who a person is in MiConnect and Canari (a cursus, a post, a campus) and what that opens.
It is the decision record D1-D33 in its current form; the mechanisms are on the pages of the
[index](profiles-and-access.md). Not covered: the sign-in screens ([authentik](infrastructure/authentik.md)).

## How a person enters

- Two sources lead to ONE MiConnect profile: `cas-emse` (the School CAS, OIDC) and `alumni` (SAML,
  Alumnforce). The provider is only a way in and never distinguishes people (D7).
- The CAS says nothing about the person (no affiliation, track or year), so everything that decides
  access is **declared at enrolment and verified by nobody** (D8). Abuse is corrected after the fact.
- Every OAuth provider receives `name`, `firstName`, `lastName`, `promo`, `formation`, plus `campus`,
  `cursus`, `posts` on the `profile` scope and `miconnect_uuid` for Canari's providers. Old APKs request
  `openid profile promo name formation`, so new claims ride the `profile` scope, never a new one.
- The user id every application holds is `sub` = `hashed_user_id` = `sha256("<pk>-<install id>")`; it is
  the same on every provider and is Canari's `users.id`. Authentik's user API cannot filter on it, so
  Canari also stores the authentik `uuid` (`miconnectUuid`) to address a user it edits.

## The decisions in force

**A person, then a list of affiliations.**

- **D1** Affiliations are cumulative; what they open is the UNION (D16).
- **D2** Two kinds: a **cursus** (formation + entry year) and a **post** in one of three staff
  organisations: `EMSE`, `ME` (Maison des Eleves, never "MdE") and the Alumni association (`ALUMNI`).
- **D3** No graduated/current distinction: a student and an alumnus both have a cursus; a time filter
  goes through the promo.
- **D4** Formations: ICM, ISMIN, FISA (apprentices), PDIS, Autre (masters, doctorates, the rest; no
  sub-values). **The list is data since 2026-12-24 (WP-D1b)**: campuses, formations and the campuses each
  formation is attached to are rows (`campuses`, `formations`, `formation_campuses`) the platform admin
  edits in the platform settings; no code names them any more, Canari pushes them into MiConnect on every
  change, and the enrolment reads that copy
  ([design](spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24)). The five names are only what
  the tables were seeded with.
- **D5** Promo is the ENTRY year (the School's and the alumni network's convention).
- **D6** A person's campus is their HOME campus (`users.campus`, staff included), and each cursus entry
  carries the campus it is followed on (amended 2026-12-24, owner): a person may hold several couples on
  different campuses; their spaces are the set of those couples
  ([readers moved](spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24)).
- **D9** Authentik is the ONE source of truth, edited from Canari's admin; every change is traced.
- **D10** Only an admin edits a profile (every field, name included); a person asks through a button
  and an admin queue ([pipeline](miconnect-profile-pipeline.md)).
- **D11** Enrolment asks the campus first, then boxes: "I am / was a student" (formation + entry year)
  and "I work for" EMSE / ME / Alumni; at least one cursus or one post is required.
- **D12** Nobody outside the boxes gets in (a CAS account that fits no box is refused at enrolment).
- **D13** Staff need nothing beyond organisation and campus; fine rights are NOMINATIVE (D19, D24).
- **D14** A change takes effect at the next sign-in (Canari writes its own row in the same request,
  because it never re-reads authentik after the first sign-in).

**Who reaches which application** is decided centrally by MiConnect (D15): Canari any valid profile;
Sky a cursus ICM; MiGallery, Le Cercle and MinoWiki any valid profile behind the D43 cotisant gate
([alumni](miconnect-alumni-link.md)). The policies, groups `acces-<app>` and their apply order are in
[authentik](infrastructure/authentik-alumni-and-gates.md#the-per-application-gates-written-disabled);
the cases are `libs/contracts/app-access.json`, run by CI on both sides.

**Inside Canari: spaces** ([spaces and readers](spaces-and-readers.md)).

- **D16** A SPACE is a formation x campus pair; a reader sees the union of the spaces their
  affiliations open.
- **D17** No one opens a space: all ten pairs exist from the start. A pair with no BDE has no governance.
- **D18** Messaging, forms/ticketing and the people directory are common to every valid profile, with no
  border between spaces.
- **D19** Feed, agenda and associations are per space. An association carries an audience (rules); an
  institution CHOOSES the reach of each post inside its audience ([institution reach](institution-reach.md)).
- **D20** A publishing entity type "Institution" (School, ME, Alumni association). Members are added
  NOMINATIVELY: its own `MANAGE_MEMBERS` holders under the grant ceiling and last-manager guard, the
  first named by the platform admin
  ([association-permissions](association-permissions.md#an-institution-manages-its-own-members-owner-2026-12-02)).
  **No BDE manages an institution, ever**: its audience reaching a BDE's space confers no super-admin
  tier (`holdsBdeFlagOverSql` carries the condition once); an institution has no parent and the
  predicate tests its type even for a hand-written one
  ([reform 2.4](spaces-and-audiences-reform.md#24-who-governs-what-and-how-the-predicates-change)).
  But **the agenda is the BDE's**: event validation follows the spaces an event TARGETS, so the BDE of
  those spaces validates, rejects and holds every agenda right over an institution's event
  (`holdsBdeAgendaRightOverSql`).
- **D21** Joining an association of another space opens its content (any `association_members` row; there
  is no pending state).
- **D22** One BDE per space, designated on `/admin/spaces`; it validates the agenda of its space. A
  space's governor may be an institution (it answers for the agenda and manages nothing); every change
  is journaled. An association or list is governed (`MANAGE_ASSO`, `MODERATE`, deletion) by its PARENT
  BDE only (`parentAssociationId`); with no parent, or a parent governing no space, by the platform
  admin alone. The space's BDE keeps the AGENDA and its students' personal content
  ([reform 2.8](spaces-and-audiences-reform.md#28-wp-d1-as-built-2026-11-03---built-its-three-migrations-held-for-the-owner)).
- **D23** Moderation is global for the platform admin and SCOPED for a BDE's `MODERATE`; editing another
  person's post is nobody's power ([post access](post-access-rules.md#moderate-is-scoped-and-only-the-author-edits)).
  **D23 amendment (owner, 2026-12-24): moderation stays platform-level, but a platform admin does not ACT inside an association without a seat** - hide, delete, unmask, mute and the journal stay the admin's; posting, members, products, forms, the vault and exports ask them to seat themselves with the flag, a journaled act ([decisions](decisions/2026-12-24/a-platform-admin-acts-in-an-association-only-once-seated.md)).
- **D24** Rules by population, plus nominative permissions that only ADD: a grant never removes what a
  population gives (removal is moderation's job). Grants come from a global admin, or a BDE for its own
  space; cross-space rights (widening, profiles, institutions) stay with global admins
  ([audiences and grants](audiences-and-read-grants.md)).
- **D25** Form prices keep their criteria (promo, formation, cotisation to the FORM's association in
  `pricing/audience.ts`); no campus or post bucket.
- **D30/D40** The agenda is per space and its anonymous ways in are capabilities a member hands out
  ([agenda access](agenda-access.md)).
- **D31** A personal post inherits its AUTHOR's spaces. Someone with no space (a staff post only) MAY
  publish a personal post: visible to their ACCEPTED FOLLOWERS only, to its author, and to an admin by id.
  Speaking for an institution stays MEMBERSHIP ONLY. Pinned by `follower-visibility.integration.spec.ts`.
- **D32** Two cursus pay the MOST FAVOURABLE price: the matrix is evaluated per cursus, the cheapest
  total wins (ties to the first), and everything shown or stored about the price comes from the winner.
  A condition (a form question's `showIf`, `submitCondition`, a booking space's audience) holds through
  ANY cursus. Core-service's internal public profile serves `cursusViews` (`cursusViewsOf`: every
  well-formed entry plus the legacy `promo`/`formation` pair when no entry carries it, logged
  `[PROFILE_CURSUS_BEHIND]`); social-service's `PricingFacts` carries the list (`NO_CURSUS`, one empty
  view, for a person with none). Mechanism:
  [forms](frontend/modules/forms.md#pricing-is-a-matrix-so-no-priority-rule-exists-to-get-wrong)
  (`cheapestCursus`, `forms/form-quote.ts`). The directory's promo/formation filters read every entry or
  the legacy pair, a person counted once; a `cursus` that is not a list contributes nothing instead of
  failing the query. Adding a second cursus through `ProfileEditService.applyEdit` can move a price.
- **D33** A post chooses its own visibility inside an entity's audience, which is its CEILING (the School
  everything, each of the two MEs its campus, an association its own). One mechanism for associations,
  lists and institutions. The ceiling no longer decides who governs: an audience edit can neither take an
  entity over nor hand it away; the parent writes its child's ceiling inside its own spaces only, and a
  wider rule is the platform admin's. (The per-post space rules of 6b were removed with D38: a post's
  audience widens only through a republication.)

**Migrating accounts (done, kept as rules).** Campus is deduced once: ISMIN -> Gardanne, everyone else
-> Saint-Etienne; the school staff became an EMSE post; errors go through the correction button (D10).
`Master` became `Autre` in the profile and the `formation` claim.

## Rules in force

- A claim that disappears from a sign-in clears the Canari column (the profile is replaced wholesale)
  because MiConnect is the single truth; the periodic sync is the exception that never erases
  ([pipeline](miconnect-profile-pipeline.md#the-24-hour-sync)).
- A user id is visible ASCII (0x21-0x7E, no whitespace) with no `:`, and since 2026-12-17 also fits
  `^[a-zA-Z0-9_-]{1,64}$` (`libs/contracts/user-id.json`, asserted by `user-id.spec.ts`), because every
  comparison lowercases ASCII only (`canonicalUserId` in `leafIdentity.ts`, `canonical_identity` in
  mls-core), the MLS device identity `userId:deviceId` splits on its one colon, and the client trims a
  sender. One validator, `userIdRuleBroken` / `assertMintableUserId` (`users/user-id.ts`), runs at the
  two places an id is made (the sign-in callback and `UsersService.create`) and refuses with a typed 400
  `USER_ID_INVALID` (logged at ERROR without the id, worded by `auth_user_id_invalid`). The exact 64-hex
  shape is deliberately not required: an earlier plain ASCII id keeps signing in. Columns that do NOT
  hold a user id must never take this pattern: `senderDeviceId`, `uninvited_entries.entrantUserDevice`,
  `channels.allowedUsers`.
- `users` is ONE table in `auth_db`, read by raw SQL from social-service (feed audience, promo floor,
  custom feed, rosters); core serves promo/formation to pricing over HTTP.
- Nothing is verified, so "Personnel" access rests on honest declarations (a tick-box in
  `20-enrollment.yaml`); a wrong one is corrected by an admin, never by code.
- Without an account, nothing goes further than the student portal shows
  ([anonymous-surface](anonymous-surface.md)); a profile's memberships and past roles need a session.

## How to verify

`libs/contracts/*.json` cases run on both sides in CI; `reader-spaces.integration.spec.ts` (social-service,
real PostgreSQL) asserts who sees what; `user-id.spec.ts` the id grammar.

## See also

[Index](profiles-and-access.md), [spaces-and-audiences-reform](spaces-and-audiences-reform.md),
[legacy-compatibility](legacy-compatibility.md) (the `promo`/`formation`/`school_status` shims and
their removal), [principes](../principes.md).
