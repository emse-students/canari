# Associations module

**Routes**: `src/routes/associations/`, `src/routes/lists/`, `src/routes/dashboard/`  
**Components**: `src/lib/components/associations/`

## Responsibilities

- Browse and search association (club) directory.
- Manage association profile, logo, colors, description.
- Member management (add, roles, permissions) - the flag model and who may exercise a flag are on
  [Association permissions](../../association-permissions.md); this module renders it.
- Calendar of events.
- Document storage (PDFs, files).
- Boutique / shop (products, online checkout - [payments](payments.md#a-product-checkout-is-a-row-one-per-attempt-2026-10-21)).
- Forms with payment (see forms module for form execution; this module handles form management within an association).
- Stripe Connect onboarding for receiving online payments.
- Tag-based autocomplete for association tagging on posts.
- Cotisant (membership dues) management - see [Cotisations](../../cotisations.md).

## Key components

| Component | Role |
|---|---|
| `AssociationDetailView.svelte` | Public-facing association page; the identity card's actions (follow, bell, leave, manage) are ONE wrapping row, not stacked full-width bars (2026-11-09) |
| `AssociationCard.svelte` | Card in the directory listing |
| `AssociationMembersSection.svelte` | Member list with role display |
| `AssociationCalendarSection.svelte` | Calendar events for an association |
| `AssociationDocumentManager.svelte` | Upload/download/delete documents |
| `edit/EditProfileTab.svelte` | Edit name, description, logo, color |
| `edit/EditMembersTab.svelte` | Manage members and roles |
| `edit/EditFormsTab.svelte` | The shared forms list (`FormsManagerList`) scoped to the association: edit, share, QR, export, responses, cash validation, delete ([forms](forms.md)) |
| `edit/EditPaymentsTab.svelte` | Stripe Connect setup and status |
| `edit/EditBoutiqueTab.svelte` | Boutique products (`type: 'other'`), members-only + member pricing - see [Cotisations](../../cotisations.md) |
| `edit/EditCotisationsTab.svelte` | Enable cotisation, membership price, cotisant roster (search, export, manual grant/revoke) - see [Cotisations](../../cotisations.md) |
| `edit/EditDelegationTab.svelte` | Route payments to a parent association + parent-side approval/accounting - see [Payments](payments.md#payment-delegation-parent-association-routing) |

## Routes

| Route | Description |
|---|---|
| `/associations` | Public association directory |
| `/lists`, `/institutions` | The list and institution directories (same API, narrowed by type) |
| `/associations/new`, `/lists/new`, `/institutions/new` | ONE creation flow, three types (`/institutions/new`: global admin only) |
| `/associations/[id]` | Association detail page |
| `/associations/[id]/edit` | Admin edit (profile, members, forms, payments, boutique, cotisations) |
| `/dashboard` | Association admin dashboard |
| `/lists/[slug]` | Member list public page |
| `/lists/[slug]/edit` | Edit member list |

## One header and one creation flow for the three directories (2026-10-07)

**"Mes ..." blocks live in their own tab (user, 2026-10-19).** `MyMembershipsSection.svelte` is the pinned block on top
of a directory: `/associations` draws only "Mes associations", `/institutions` only "Mes institutions", `/lists` only
"Mes listes" (one `groupAssociationsForSelect` classifier, the data `listMyAssociations` already returned). Empty blocks
are not drawn. The directory below still lists every row with the member's own one badged (the pinned-subset pattern the
Associations tab always had). Test: `routes/associations/mineBlocks.svelte.test.ts`.

Audited on 2026-10-07 after a screenshot of `/associations`: four buttons of two kinds (three links to
directories, one creation) drawn alike, and **`/institutions` had NO creation button**. What existed
before: creation was a checkbox on `/associations/new` visible to a global admin; the reach was only
editable on the `/admin/spaces` grid (`PUT /api/associations/:id/audiences`, global admin); members were
added on the generic members tab as `Membre` (0) or `Admin`, so a new institution member could not
publish in its name until a flag was ticked by hand.

Now:

- `AssociationsHeader.svelte` is the heading of the three directories. NAVIGATION is a row of outlined
  pills under the title (Associations, Listes, Institutions; the global agenda tab was removed 2026-10-18, `/calendar` stays as a route) with the current directory
  filled and `aria-current="page"`; the single PRIMARY action, yellow, sits on the title line and names what
  THAT directory creates (`Créer l'association`, `Créer une liste`, `Créer une institution`). The lists and
  institutions pages lost their "back to Associations" link: the nav carries it.
- `AssociationCreatePage.svelte` is the one creation flow, `kind = association | list | institution`; the
  three `/new` routes are three lines. A list adds a campaign field. An association or a list asks
  for its governing BDE only when there is a choice (`createParentField`, reform 2.8): a creator
  managing several BDEs picks one, one managing a single BDE is told which, the platform admin may
  pick any or none; a list may instead be SHOWN under a non-BDE (the G3 label). An institution adds an
  **audience choice**: none (default, D36 - visible to its members only), the whole School, one campus, or one
  campus x formation (`reachChoiceToRules` in `audienceRules.ts`; a half-filled choice yields no rule and the
  submit is disabled, never a wider reach). The rule is written right after the creation with the grid's own
  `setAssociationAudiences`, and the creator lands on the members tab of the new institution. A non-admin
  opening `/institutions/new` is sent back to `/institutions`.
- The members tab offers a third access level, `Publie en son nom` (`PUBLISHER_PRESET` =
  `POST_AS_ASSO | PROPOSE_EVENT`), which is the DEFAULT when the association is an institution.
- Test: `associationsHeader.test.ts` (wiring), `audienceRules.test.ts` (`reachChoiceToRules`). Read on the
  local estate at 390 and 1280 (no horizontal scroll, nav wraps cleanly).

## The slug is a technical id: derived by the server, never shown, typed or edited (user, 2026-10-26)

The product rule is *a technical id is never shown to, typed by, or edited by a person*. For an
association, list or institution it means: no `@slug` under the detail title (a list keeps its
parent's name), none in the edit subtitles (a list keeps its promo year), and no "Slug (URL)" field
on the shared creation flow. The slug remains the URL segment (`/associations/<slug>`) and the
unique key.

The server derives it (`CreateAssociationDto` has no `slug`), and `AssociationsService.create`
walks `slugCandidates(name)` from `association-slug.util.ts` - lowercase, accents folded, hyphenated,
at most 50 characters, then `-2`, `-3`... Each candidate is its OWN transaction and the unique index
is the arbiter (a unique violation aborts the transaction it happens in, and a check-then-insert
would let two concurrent creates both pass). (An explicit slug, sent by a build older than this
change, was validated and refused when taken until the `1.8.3` floor removed that branch, 2026-11-29.)

Four guards: only a unique violation of the SLUG column is retried, never any other `23505` - and
it is classified by the COLUMNS of the index the driver names (`violatesUniqueColumns` in
`common/pg-errors.ts`, one catalog read on the violation path), not by the constraint's NAME,
because production's schema is not built by `synchronize` and nothing proves its slug constraint
carries the name TypeORM would give it (a hand-named one would have turned every derived collision
into a `500`); a derived candidate whose cotisation stem would collide with another
association's (`bde-2026-2027` beside `bde`, `assertCotisationStemFree`, recognised by its typed
`COTISATION_TAG_COLLISION` code through `isCotisationStemCollision`) walks to the next suffix, a slug equal to
a static route word (`new`, `edit`: `RESERVED_SLUGS`, held equal to the route folders by a spec) is
never derived bare; letters
NFKD cannot decompose (`oe`, `ae`, `ss`...) are expanded before folding, and NFKD (not NFD) folds
full-width and other compatibility forms (`ＢＤＥ` is `bde`). `association-slug-derivation.integration.spec.ts`
proves it against a real PostgreSQL (`SOCIAL_IT_DATABASE_URL`), including a slug constraint renamed
by hand.

**The walk is capped.** A name with no Latin letter or digit folds to `asso`, so every such name
shares one base; after `SLUG_MAX_ATTEMPTS` (50) candidates the create is refused `400` with the
typed code `ASSOCIATION_SLUG_EXHAUSTED`, which the creation page maps to
`m.assoc_new_error_slug_exhausted()` (add a word to the name) - never the server's English message.

**Order of shipping: the server first.** A store build EMBEDS its frontend, so a build that sends no
slug must never meet a server that still requires one. The server change ships (production deploy)
BEFORE, or in the same release as, the first store build carrying the new form - never after. (The
explicit-slug branch kept for old clients is gone: see
[legacy-compatibility](../../legacy-compatibility.md#entries-183-retires-the-floor-raise-of-both-estates-2026-11-29).)

## The audience tab and the campus prompt (WP-B, 2026-10-08)

The edit page has an **Audience** tab (`EditAudienceTab.svelte`) for a global admin and a BDE star of the association: two presets (my campus; my campus and chosen formations), a third (everyone) for an institution only, the grid link for admins. The creation page shows `ProfileCampusPrompt` instead of the form when the creator's profile has no campus, and maps the five typed server refusals through `audienceRefusal.ts`. Mechanism, limits (a star cannot read the current audience) and tests: [profiles-and-access](../../audiences-and-read-grants.md#the-client-presets-wp-b).


**What closed the institution creation gaps (2026-10-09).** (1) Members are NOT asked for on the creation form: the creator lands on the members tab, where `Publie en son nom` is already the default for an institution, and an institution with no member is a state of one click, not a defect. (2) An institution's reach IS editable on its own edit page: the Audience tab is drawn for a global admin (`editRights.audience`), with the `everyone` preset. (3) A union of several campuses or formations - which three presets cannot say - is the **Custom** choice: `CellPicker.svelte` (one block per campus, a parent box and one box per formation, built on the `/admin/spaces` helpers), offered on the creation form of an institution and, to a GLOBAL ADMIN only, as a fourth preset on the Audience tab of an INSTITUTION (`offeredPresets(type, gridAllowed)`); never for an association or a list, which address ONE campus (decision 3 of the audiences chantier); the rules written are `toRules(cells)`, the smallest equivalent set, and an empty picker cannot be submitted. A union already stored on an institution opens the tab on Custom with its pairs ticked. Tests: `CellPicker.svelte.test.ts`, `reachChoiceToRules('custom', ...)` in `audienceRules.test.ts`, `offeredPresets` in `audiencePresets.test.ts`.

## Promo lists, and the second theme

A list is NOT its own entity: it is a row in `associations` discriminated by `type = 'list'`, so the
entity, the DTOs, the service, the frontend types and `AssociationTile` are all shared with
associations. Four columns are list-only: `promo` (the campaign year), `displayParentAssociationId`
(the association a list is SHOWN under, the G3 label), and `name2` / `logoMediaId2` - the SECOND
THEME. `parentAssociationId`, the governing BDE, is no longer list-only since WP-D1 (an association
has one too, [reform 2.8](../../spaces-and-audiences-reform.md#28-wp-d1-as-built-2026-11-03---built-its-three-migrations-held-for-the-owner));
a list's read side surfaces the label, else the parent, as the denormalised `parentName`.
**Adding a list by hand: `parentAssociationId` is the governing BDE, NEVER the bureau.** The BDS or
BDA a list is shown under goes in `displayParentAssociationId` (the Dependencies panel, or
`PUT /api/associations/spaces/dependencies/:id`); a create that names a non-governing association
as its parent stores it as the label only. A bulk import of historical lists is
[tools/list-import](../../../../tools/list-import/README.md).

**A campaign list can run two themes at once**, a public one and the one it is actually called, so
it carries two names and two logos. Migration `015_list_second_theme.sql` added both columns; they
are always optional and associations leave them NULL.

### What a list and an institution manage (owner, 2026-10-31)

*Lists re-decided by the owner on 2026-11-02 (below); the heading keeps its date so its links hold.*

ONE table, `EDIT_SECTIONS_BY_KIND` in `editSections.ts`, says which management sections each kind has;
the hub, the route guard and the permission editor all read it. An association has every section.

**A list keeps the shop, its cotisation, paid forms, purchases and the vault, but holds NO Lydia
account of its own** (owner, 2026-11-02): it collects ONLY through a payment delegation to an
association that accepts it (`paymentParentAssociationId`). Its sections are the eight selling-free
ones - profile, members, documents, forms, bookings, partnerships, the republication / co-organisation
queue and danger - plus payments (the shop only: no bank-account or Lydia enrolment card), purchases,
cotisations and delegation. **An institution sells nothing**: the eight, plus its audience (global
admin only). The list route `/lists/[slug]/edit/[[section]]` renders them with the SAME tab components
as the association page; `/associations/<slug>/edit` of a list forwards to the list route.

**Who enters the edit area** is `mayEnterEditArea` (global admin, the BDE governing the entity, or its
own officer), and both edit pages AWAIT the BDE reach before deciding: the list page used to fire it
and forget it, so a BDE governing a list - not a member of it - was sent to the public page and could
not delete its lists (F2).

**The kind table is `TYPE_EXCLUDED_FLAGS`** (server: `association-member.entity.ts`; client mirror in
`api.ts`, compared against the server source by `permissions.test.ts`): a list never holds
`MANAGE_PAYOUT_ACCOUNT`, an institution never holds `MANAGE_PRODUCTS` or `MANAGE_PAYOUT_ACCOUNT` -
whoever asks, the platform admin included. `mayAct` and `mayActOnAny` read it ABOVE every tier;
`writablePermissions` strips those bits on `addMember` / `updateMemberRole`; the role editor
(`permissionMaskFor`) never offers them, so a new list admin's preset is 7455 (with `EDIT_PROFILE`,
bit 12, since #2964: a list and an institution have a profile too, and the flag survives
`writablePermissions` on every kind).

**Whether an entity may collect is ONE predicate, `mayCollect`** (`associations/collection-policy.ts`,
derived from the same table): an association always, a list only with an APPROVED delegation, an
institution never. `assertMayCollect` refuses at every entry point - product create and update (taking
a product OFF sale is always allowed), the cotisation provisioning and `cotisationEnabled: true`, a form
price (`POST` / `PUT`, judged MERGED by `priceFingerprint` as before) - with a typed 403: a list without
an approved delegate gets `LIST_DELEGATE_REQUIRED` (WARN), an institution
`ASSOCIATION_KIND_DOES_NOT_SELL` (ERROR). A list's own Lydia link is refused up front with
`LIST_NO_OWN_LYDIA_ACCOUNT`, and a list or institution can never RECEIVE a delegation. The client reads
each refusal by its code (`providerRefusalMessage`), never the server's English; the not-ready banners
of the list's shop and forms tabs link to its delegation section.

**Readiness is the server's**: every member read of an association carries the derived
`paymentsReady` (`withPaymentsReady`: its own Lydia, or its approved delegate's), and the client asks
`canTakePayments` - which also fixed a delegating ASSOCIATION, told "payments not configured" while it
collected through its parent. The delegation lifecycle (who may accept, the acceptance record, the
pause and resume) is in [payments](payments.md#payment-delegation-parent-association-routing). The form editor draws its price
section for every kind with a `payments` section; for an institution a priced form is shown frozen
with a "make this form free" button (`FormPaymentSection`, `associationSells`).

### The half that could only ever be turned off

Until 2026-09-22 `logoMediaId2` was plumbed end to end - column, entity, `Create`/`Update` DTO,
public projection, frontend type, detail-page rendering - and **nothing could set it**. There was
no upload endpoint for it (only `setLogoFromUpload`, which wrote the primary slot), and no field in
either the create or the edit form. The blank-to-NULL normalisation on update meant the value could
be CLEARED and never written, and `list_new_logo2_label` sat in both message catalogues referenced
by zero source files - an orphan key left for the uploader that was never built.

The slot is now a parameter on the one implementation (`LogoSlot = 'primary' | 'second'`, a
`?slot=second` query on `POST`/`DELETE /associations/:id/logo`) rather than a second endpoint: the
permission flag, the 2 MB ceiling, the mime allowlist, the media upload and the deletion of what it
replaces are identical, and only the column differs. Anything but the literal `second` is the
primary slot - an unknown value must never silently write the other one.

**There is no `logoUrl2`, deliberately.** `logoUrl` exists to carry a `?v=` cache-buster for the
primary logo that every tile in the app renders; a media id changes on every upload and is
therefore its own buster. `associationSecondLogoSrc` is the ONE derivation of that path, so the two
surfaces showing it - the tile and the detail header - cannot disagree.
`associations.service.logo-slot.spec.ts` pins that neither slot writes the other's column, that the
replaced object deleted is the one the SAME slot held, and that the validation is shared.

**What `logoUrl` may hold (input validation, 2026-10-22).** The upload writes
`/api/media/public/<id>?v=<n>`; the create and update bodies still accept the field, and on both the
service holds it to an allowlist - that own-media shape, or an absolute `https:` URL with no quote,
angle bracket or whitespace - and refuses anything else with `400 ASSOCIATION_IMAGE_URL_INVALID`
(`apps/social-service/src/associations/association-image-url.ts`; a blank value clears it). Migration
`106` brings any stored value outside the allowlist back to the row's own media, or clears it -
**and loses nothing silently**: each changed row's id, old value and `updatedAt` are copied first
into `association_logo_url_rewrites`, and the count is raised as a `NOTICE` in the deploy log (the table is dropped by held social migration `264`)
(`association-logo-url-migration.integration.spec.ts` runs it against PostgreSQL). The deploy applies
migrations by itself (`infrastructure/lib/migrations.sh`), so releasing it IS applying it. Its SQL
patterns are at least as strict as the reader, not a byte-for-byte copy of the writer (which also
parses the URL). The reader's half is `imageSrcOrNull` (`frontend/src/lib/utils/imageSrc.ts`), called
by `associationLogoSrc`: only a path or an http(s) URL is ever drawn, and a dropped value is said
through `Log.i`. The two export sheets built as HTML strings (`calendarExport.ts`, `trombinoscope.ts`)
escape every interpolated value, attributes included, through the one `escapeHtmlAttribute`
(`frontend/src/lib/utils/escapeHtml.ts`). In the trombinoscope, a photo that does not load shows
initials (`showInitialsInstead`).

### What a list's card says, and what it stopped saying

Three changes, all of them about not repeating what the page already states (user, 2026-09-22):

| Was | Now | Why |
| --- | --- | --- |
| a "Liste 2026" pill on every card | gone | the shelf heading above it is already `Campagnes 2026` |
| `N membres` on every card | associations only | a list's card is read to find a campaign, and "0 membres" on a list whose members are not registered yet answers nothing |
| the second theme visible only on the detail page | on the card, small, under both main ones | `sm` (24px) against the main `lg` (48px), muted label |

The archived and "Membre" notes stay on both kinds, because they answer something the shelf does
not; the middot separator belongs to the count, so a list prints the note without one.
`AssociationTile` is shared by five call sites across `/associations` and `/lists`, which is why
the count is a CONDITION rather than a deletion. `AssociationTile.render.svelte.test.ts` MOUNTS the
tile for each of these (it read the markup's spelling until WP-T5, 2026-10-18,
[test-suite-reform](../../test-suite-reform.md)) - every one of them was valid markup that
rendered without complaint.

### What the detail header says, and the space a compiler kept eating

Two defects reported together on 2026-09-23, both visible in one screenshot of `/lists/minestagnard`.

**`BDE - Bureau des Eleves ·@minestagnard`, and `Mines'tagnard& Mines'diana Jones`.** Neither was a
typo. Svelte removes the whitespace at the end of an `{#if}` block and at the start of an element's
content, and the header had one of each: the space after the middot was the last thing inside the
parent-name block, and the space before `&` was the first thing inside the second name's `<span>`.
The source showed a space in both places; the emitted code did not, which `compile(src, { generate:
'server' })` prints in seconds. The meta line is now a `flex` row whose separators are its own
children, so the spacing is `gap-x-1.5` - the box model cannot be trimmed by a compiler, and the row
still reads correctly when the parent name is absent. The rule is in
[durable-rules](../../durable-rules.md).

**Each logo now sits with its own name.** Both logos shared one `lg` row while both names shared the
`<h1>`, so `logo1 logo2 / name1 & name2` asked the reader to cross the pairing over (user: *"ce n'est
pas logique d'avoir logo1 puis titre1 et titre2 puis logo2"*). The second theme is the subordinate
row `AssociationTile` already draws - an `sm` avatar beside its own name, under the main pair - so
the card and the detail page now state the same thing the same way, and the `&` shape that needed a
space in markup is gone. It renders when EITHER half is set, matching the tile: a list can be renamed
before its second logo is uploaded, or the reverse.

**The member count left the header** (user, same day). The members tab states it, and on a list it
read "0 membre" for a campaign whose roster simply is not registered yet - the same reason the card
stopped printing it on 2026-09-22. `asso_header_member_count` had no other caller and was deleted
from both catalogues. `Campagnes 2026` became a pill rather than the tail of a run of middots.

**Portail-etu carried both defects identically** and took the same fix (`EntityDetail.svelte`,
`AssociationCard.svelte`), plus one of its own: its `<h1>` tested `name2` alone while its logo row
tested `name2 && logoMediaId2`, so the two halves of the same header disagreed about whether a second
theme existed, and a list renamed before its logo was uploaded lost the logo. Its cards did not show
the second theme at all; they do now.

### The two orderings of the directory, and the grouping that lasted one day

`/lists` shelves by campaign year, most recent first, `promo`-less lists last under "Divers". The
year is the ONLY heading, and inside a shelf the lists are ORDERED by parent association then by
their own name, the parentless ones last - **one grid per year, never one grid per parent**.

The parent was a second GROUPING level on 2026-09-22 and was undone the next day: with two lists
per association, each group opened its own `CARD_GRID` and spent a full row on two cards, leaving
most of the width blank (user: *"enorme espace vide... c'etait plus les organiser en les ordonnant,
pas en les regroupant"*). A sort buys the same adjacency for nothing, and the sub-heading was a
duplicate anyway - every card already prints its `parentName` above its title, the same redundancy
that removed the per-card year pill under the year heading.

`buildCampaignShelves` (`lib/associations/listShelves.ts`) is the whole of it, with both orderings
total so the same data cannot render two ways, and both asserted apart in `listShelves.test.ts`.

## What an archive closes

`associations.archived` (`PATCH :id { archived }`, `MANAGE_MEMBERS`) ends an entity's active life, and
it is reversible: every rule below is read from state at each query, so un-archiving restores
everything and nothing is rewritten. An archived entity leaves the directory's "Mes associations",
every feed it carried (profiles-and-access), the shop (`ASSOCIATION_ARCHIVED`,
[cotisations](../../cotisations.md)), live (`LIVE_ASSOCIATION_ARCHIVED`), the opening reminders, and -
since 2026-11-14 - **its forms and booking spaces, by their link as well as in every list**:

- **A form** of an archived association answers its respondents exactly what an absent form answers
  (404, the existing refusal): read, check, submit (member and guest), answer edit, file upload,
  reminder. It is a clause of the ONE respondent `where` (`respondentFormWhere`), and `GET
  /forms/:id` judges a non-manager by that same `where` ([forms](forms.md#an-archived-associations-form-is-closed-by-its-link-2026-11-14)).
- **A booking space** of an archived association answers every reader and booker `404
  space-not-found` - the account linked to one of its columns included - through `assertSpaceVisible`;
  the listing already left it out ([bookings-chantier](../../bookings-chantier.md)).
- **What stays**: the association's managers keep every path (reading, submissions, export, the
  space's dashboard); a submitter keeps their own answer, its cancellation and its purchase line; a
  booking's people keep `mine`, cancelling, withdrawing and the calendar link - as a holder the
  audience no longer admits does; and **a payment issued before the archive still settles** (the
  callbacks and `confirm-payment` never read the archive).
- **Ordered, not raced**: a submit, an answer edit, a booking and a holder's edit read the
  association row `FOR SHARE` (`isAssociationArchived`, `associations/association-archived.ts`)
  BEFORE their own lock - the order an association delete takes - while the archive writes it under
  `FOR UPDATE`. So each is decided either before the archive commits or after it, never across it,
  as a shop checkout is. What is ordered is the ANSWER: the payment request of
  an answer decided before the archive is issued after the answer's transaction commits, so it may
  follow the archive, and it settles as any other payment.
- **The agenda link of a form** (`GET /forms/:id/calendar-link`) answers by the same read
  (`FormsService.mayRead`): no link to a reader who may not read the form, so the id is not
  confirmed there either.
- **Decided by the lead, 2026-11-14, reversible (the owner's absence delegation)**: a space's managers may still book on
  someone's behalf in an archived association's space; a manager cannot submit their own archived
  association's form (as with a draft); respondents get the existing 404, with no new wording.

Proof, on PostgreSQL: `form-status.integration.spec.ts` (the `where`, the `FOR SHARE` order),
`answer-edit.integration.spec.ts` (every respondent path, the managers, the settled payment, an archive
landing between the read and the lock), `bookings.service.integration.spec.ts` (the same for spaces).

## Permissions

Permissions are checked at the component level using the `X-Global-Admin` header and association-level role flags injected by Nginx. The key flags are:

- `MANAGE_MEMBERS` - add/remove members, edit roles
- `EDIT_PROFILE` - edit the profile and the logos (`editRights().profile`, read from the per-field
  table `updateFields.ts`); archiving is `MANAGE_MEMBERS` (`editRights().archive`)
- `MANAGE_ASSO` - BDE only: the super-admin tier over its children (`parentAssociationId`, WP-D2)
- Global admin - can do everything

The full table is [association-permissions](../../association-permissions.md).

## Stripe Connect

Associations that want to accept online payments must complete Stripe Connect onboarding. The `EditPaymentsTab.svelte` component handles:

1. Starting onboarding (`POST /api/payments/onboarding`).
2. Checking status (`GET /api/payments/connect-status/:associationId`).
3. Displaying the Stripe Dashboard link for reporting.

Forms with `basePrice > 0` show a warning if Connect is not yet configured.

## An institution is not called an association (2026-10-07)

The edit page is shared by the three kinds and said "association" to an institution in the tab title,
the Danger tab, the delete confirmation and the Lydia card, and sent a deleted institution to
`/associations`. `lib/associations/kindWording.ts` is now the ONE table of nouns per kind
(`association | list | institution`: edit title, danger panel, Lydia card, the directory to land on
after a delete); components call `wordingFor(kind)` and never ternary over a sentence
(`EditDangerTab` takes the full `AssociationKind`, the Lydia form reads `asso.type`). A new kind is a
new row, and `kindWording.test.ts` fails if an institution sentence says association or club.
The document title cannot come from the path (`/associations/<slug>/edit` does not say the type), so
the page hands it to `SeoHead` through `lib/seo/pageTitle.svelte.ts`, which stays the only writer of
`<title>`. Lists already redirected to `/lists`. A title set AFTER the navigation is not heard by
SvelteKit's hidden route announcer, which copies `document.title` at the navigation only: a page
whose answer arrives later announces it ITSELF, through its own polite status region present from
the first frame. The payment return does (`role="status"` on its heading and sentence only, the icon and the link
outside it) - the announcer read
"Verification du paiement..." over "Paiement introuvable" (iPhone 12, v1.2.9-alpha.4). Making the
router re-read the title by a shallow `replaceState` was refused in review: it rewrites the history
entry, notifies every page-store subscriber, and throws before the router has started.

### The tab title on a DIRECT load, and three sentences that still said "association" (2026-10-07, dev read)

Direct load of an institution's edit page read "Associations" in `document.title` and `og:title`:
`SeoHead` merges the server-injected head LAST, and the server resolved the path to the generic
`/associations` title, so it beat the page's own `pageTitle` hand-off (in-app navigation was right,
nothing was injected). `serverSeo.ts` now has an enricher for `/associations/<slug>/edit`
(`ASSOCIATION_EDIT_PATH`, exported from `resolve.ts`): it reads `type` from the public association
projection and returns `wordingFor(type).editTitle()` - the SAME row the page reads, so the two
cannot disagree. The edit path is `noindex` in `resolveSeoForPath` (it was crawlable under the
generic title). An unknown slug keeps the path's association wording; no kind is ever guessed.
`kindWording.ts` also carries `manageButton`, `descriptionPlaceholder` and `boutiqueSubtitle` now
(the public-page button, the Profil placeholder, the Boutique intro). Tests: `serverSeo.test.ts`,
`kindWording.test.ts`.

### The post composer filed an institution among the clubs, and its member could not find it (2026-10-14, prod)

Reported by a member of the `Représentants de promotion ICM` institution: *"je ne vois pas
l'institution quand je veux publier un post en tant qu'elle"*. **Nothing refused it.** Prod
(read-only, 2026-10-14): his membership holds `permissions = 1823` (`POST_AS_ASSO` included, the
publisher default of an institution), every one of the institution's 12 members holds
`POST_AS_ASSO`, and the edge log shows the composer's `GET /api/associations?scope=all` (the
global-admin branch of `listPostAsAssociations`, `lib/posts/postIdentity.ts`) answered `200` nine
minutes after the institution was created, so the row WAS in the picker. It was filed under
**"Associations"**: `groupAssociationsForSelect` split the kinds on `type !== 'list'`, so an
institution sorted alphabetically among 47 associations (16 of them archived) under a heading that
names what it is not - 30-odd rows down for a global admin, who is offered the whole catalogue.
The same split fed every association picker (calendar filter, event form, parents, Cercle admin,
role history, `CoOwnerPicker`).

`lib/associations/selectGroups.ts` now has FOUR groups and one display order,
`associationSelectGroups`: **Institutions** (`asso_select_group_institutions`), Associations,
Listes, then **Archivées** (`asso_select_group_archived`, user, 2026-10-14) - every archived row
whatever its kind, out of its kind's group, still choosable and drawn `text-text-muted` (the
`muted` flag of `PickerOption`, and `group.muted` in `CoOwnerPicker`). An empty group is dropped.
`associationPickerOptions` and `CoOwnerPicker` both read it, so a new kind is one row there. Tests:
`selectGroups.test.ts` (mutation-checked against the old two-way split and against an archived row
left in its kind).

**Archived stays SELECTABLE because the server accepts it.** `POST /api/posts` checks
`canPostAs` (`apps/social-service/src/posts/posts.controller.ts`, then
`AssociationsService.canPostAs`): `POST_AS_ASSO` via `mayAct`, then only that the row EXISTS -
`archived` is never read. Only a global admin meets an archived row here, since
`/associations/me/list` filters them out. If archived associations are ever to be refused as
authors, the refusal goes in `canPostAs` first and the group turns `disabled` with a reason in the
same change - the picker must never offer what the server refuses, nor hide what it accepts.

## The external profile projection

`GET /api/external/profile/:sub` (core-service, `x-api-key`, consumed by Sky) relays social-service's
internal `GET users/:userId/associations` unchanged - there is no DTO or whitelist in between. Both
arrays, `current` and `former`, carry `type` (`association` | `list` | `institution`) and `promo`
(a list's campaign year, else `null`); `former` rows also carry `slug` (`null` when the association
no longer exists). The fields are additive: the only consumer of the route is that controller.
Sky shows a list only until 1 August of its `promo` (`isPastCampaignList`, mirrored from
`frontend/src/lib/associations/campaign.ts`), never in its former section, and matches a past
mandate against a current one by `slug`.
Pinned by `apps/social-service/src/internal/internal-user-associations.spec.ts`.

## Which agenda event a post may link (2026-11-26)

A post written as association A links an event A **organises** or **co-organises** (an accepted
`association_calendar_event_co_owners` row); any other is refused 400
`POST_EVENT_NOT_OF_AUTHOR_ASSOCIATION` (`apps/social-service/src/associations/post-event-link.ts`,
enforced in `resolvePostCalendarEventLink`, under the event's `FOR SHARE` lock). Before this, the
server accepted only the organiser, while the composer's picker (the association's agenda) also
listed co-organised events, and the bare 400 had no sentence: the author could not tell why the post
would not go out. A co-organiser consented to the event (charter, principle 1), so announcing it is
within its rights; the rule is reversible by narrowing the one check. A personal post links no event.

The composers apply the same rule before sending (`postEventLink.ts`: the picker lists only what the
author may link, a stale selection is flagged inline and blocks the publish), and
`publishFailureMessage` words the code from the Paraglide key `post_event_not_of_author_association`,
naming the association. A code is never read from the message text.

## A poster layout the server did not store is a save error (1.10.2)

`updatePosterProject` (`frontend/src/lib/associations/api.ts`) sends a large layout as `layoutText`
(JSON text, to stay under the edge WAF leaf budget). A server older than 1.10.1 ignores that field,
answers 200 and keeps the OLD layout, so the editor would show "saved" while nothing was. The answer
is therefore checked with `echoesLayout`; when it does not echo what was sent the client logs a
warning and throws `PosterLayoutNotSavedError`, which the editor words as a failed save.

What the comparison covers is exactly what the server keeps as sent. The save path
(`apps/social-service/src/associations/poster.service.ts`, `update`, lines 289-297, and
`keepCurrentBureaus`, line 906) rewrites ONE thing: each bubble's `selectedBureau` is cut to the
current members of its association. Nothing else is stripped, defaulted or reordered by the service
(the DTO takes the layout as an opaque record, the global pipe's whitelist does not enter it), and
the jsonb column only reorders keys. So `echoesLayout` compares the bubbles by COUNT only (their
content may legitimately differ) and every other top-level key by key-sorted JSON. A test with a
normalising answer (`posterBodies.test.ts`) proves a large layout whose bureau picks were cut is NOT
an error, and swapping the count for a strict bubble comparison makes it fail.
