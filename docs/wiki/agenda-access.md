# Who reads the agenda: signed-in, subscription links, anonymous (D30, D40)

**Purpose.** What a signed-in reader, a calendar subscription and an anonymous visitor get from the agenda
feeds. Event reach is [co-organisation](co-organisation.md) and [institution reach](institution-reach.md); the
anonymous surface as a whole is [anonymous-surface](anonymous-surface.md).

## Where it lives

social-service `associations/` (`agenda-signature.ts`, `AssociationsService`, `assertAgendaSelectionAllowed`,
`subscriptionNarrowing`, `restrictToViewerSpaces`, `restrictToSelection`), `spaces/reader-spaces.ts`
(`eventVisibleToUserSql`, `eventReachesSpaceMatchingSql`, `AGENDA_REACHED_SPACES_SQL`), migration 173
(`agenda_subscriptions`); frontend `lib/calendar/` (`agendaSelection.ts`, `agendaSpaceFilter.ts`,
`subscriptionLink.svelte.ts`).

## How it works today

- **Signed in.** The aggregated feed and per-association `/events` keep an event when its association, or an
  ACCEPTED co-organiser, reaches one of the reader's spaces, or they are a member (an admin is an ordinary
  reader); read grants add their cell. `GET /api/associations/calendar/feed` signed in is narrowed by
  `restrictToViewerSpaces` and never refused.
- **The space filter of the view** (`/calendar`): a reader whose agenda reaches SEVERAL spaces narrows the
  VIEW to one campus or formation; it decides nothing about access. Options come from
  `GET /api/associations/calendar/spaces` (`AGENDA_REACHED_SPACES_SQL`): the reader's own spaces; the spaces
  addressed by the rules of an association they are a MEMBER of; for a read grant, the spaces of a ticked cell
  that an association addresses. **The (NULL, NULL) "everyone" rule addresses no space here**, and an
  association merely visible through its rules adds nothing (else everyone would get every option).
  `agendaSpaceOptions` lists "Tous les espaces", campuses, formations, drops an axis with one value and hides
  the control under two choices. An event visible only through membership whose association does not address
  the chosen space is hidden under that filter. The narrowing is the feed's `campus=`/`formation=`
  (`restrictToSelection`) applied on top, so it can only shrink. Remembered per reader in `localStorage`
  (`ACCOUNT_KEY.agendaSpaceFilter`); a value no longer offered is dropped. A `?association=` deep link still
  works. The subscribe link and the PDF export keep their own selectors.
- **A subscription link is its HOLDER's.** `agenda_subscriptions` (migration 173): `id`, `userId`, `campus`,
  `formation`, `associationId` (cascade), `selectionKey` NOT NULL (`agendaSelectionKey`:
  `campus|formation|associationId`, `-` for a side left out, the ONE spelling), `createdAt`, UNIQUE
  `(userId, selectionKey)`; the entity declares every constraint. `POST /api/associations/calendar/subscription`
  (signed in; body `{campus?, formation?, associationId?}`) answers `{token}` in ONE statement `INSERT ... ON
  CONFLICT ("userId","selectionKey") DO UPDATE SET "userId" = EXCLUDED."userId" RETURNING id` (same selection,
  same link); the signing key is checked BEFORE it; a foreign-key violation (SQLSTATE 23503) is the 404
  `findById` gives. The modal asks only on the reader's tap ("Obtenir mon lien d'abonnement"), never when it
  opens. The token is `<id>.<HMAC>` of `v2|subscription=<id>` under `AGENDA_SIGNING_KEY`
  (`agendaSubscriptionToken`, `verifiedAgendaSubscriptionId`): its own canonical prefix, so no other signature
  reads as one.
- **`feed.ics?token=` and only it** serves the holder: it checks the HMAC (constant time), loads the row and
  serves `listAggregatedCalendarFeed(from, to, row.associationId, {viewer: {userId: row.userId}, selection})`,
  EXACTLY the holder's signed-in agenda (spaces, memberships, read grants, the event's public and reach, the
  promo cutoff), re-read at every poll, so a profile change, lost membership or grant follows by itself.
  `Cache-Control: private, max-age=120`. Unknown, revoked or wrongly signed: a BODYLESS 403 logged
  `[AGENDA_SUBSCRIPTION_REFUSED]` once per process per UTC day (per row for a verified token, once overall for
  tokens that do not verify, `DailySightings`). A `token` on the JSON feed, or beside `sig`, a selection or an
  `eventId`, is a 400 `AGENDA_TOKEN_NOT_ALONE` (a holder's agenda is never handed out as JSON: account ids,
  per-event links). The URL carries the token ALONE; the server's rolling window keeps a saved link current.
  **A staff account's link shows its in-app agenda**: `subscriptionNarrowing` (one function, read by
  `holderFeed`): a row naming a space or an association keeps that selection; a row naming a CAMPUS ALONE (the
  one link an account with no space can ask) narrows nothing, so it is its holder's whole in-app agenda
  (memberships and read grants, any campus), never the campus as a door.
- **The bound on what may be ASKED** (`assertAgendaSelectionAllowed`): a pair that is one of the reader's
  spaces (`READER_SPACES_SQL`, twin of `readerSpaces`: a student is offered ONE space, a campus AND a
  formation of theirs, never a campus alone or "all campuses"); a STAFF reader with a campus and no space (a
  post EMSE or ME) their own campus alone (`campusWideReaderCampus`); an association needs only to exist.
  Anything else is a 403 `AGENDA_SELECTION_FORBIDDEN`, an empty body a 400 `AGENDA_SELECTION_REQUIRED`. An
  event across campuses reaches both agendas through a co-organiser partnership, not a wider subscription.
  `AgendaSelectionFields` offers only the reader's own campus and cursus formations (`campusSelectOptions`,
  `formationSelectOptions`; staff see their campus and "all formations"; "complete your profile" shows for a
  reader with neither). Membership gates nothing for an association's anonymous feed: an association with no
  audience rule is NOT "members only" for its feed (owner: no constraint on seeing an event has a reason).
- **Revocation.** `DELETE /api/associations/calendar/subscriptions` (signed in) deletes every row of the
  caller and answers `{revoked}`; the next ask mints a new id. The modal's "Revoquer mes liens
  d'abonnement" is CONFIRMED first (`showConfirm`). Erasure: `agenda_subscriptions."userId"` is classified
  `delete` in `account-erasure.ts` (an erased account's links answer 403; the row is not a source of the
  erasure's association lock). A link ends ONLY by revocation, the association's deletion or the account's
  erasure (an account deactivated at the identity provider keeps its links until erased: social-service holds
  no suspension state). Rotating `AGENDA_SIGNING_KEY` ends every link of every kind at once, kept for a leaked
  key ([MIGRATION](../../infrastructure/MIGRATION.md)). A calendar subscription needs an account.
- **Fails closed.** With `AGENDA_SIGNING_KEY` unset or under 32 characters the subscription route, every
  token and every signed selection answer **503**; `render-env.sh` fails the deploy naming the secret when it
  is blank or under 32 (`min_length`, asserted in `deploy-env.test.sh`). The modal tells the two apart:
  `createSubscriptionLink` reports `error` only for a 4xx and `unavailable` for a 5xx or transport failure,
  classified by `SocialApiError` type and status, never message.
- **Anonymous: no event is published.** Only what the student portal shows is public, and it shows no event
  (owner), so without a session NO event is served whatever the audience (an institution addressing everyone
  included). The anonymous ways in are capabilities a member hands out:
  - **A single-event link** `feed.ics?eventId=..&sig=..`: `sig` is that EVENT's signature
    `v1|event-ics|event=<id>` (`signEventIcs`, its own prefix), served on every validated event listed
    (`icsSig`, `withEventIcsSig`, `withOneEventIcsSig`; `event-ics-sig-routes.spec.ts` fails if a route drops
    it); the client builds no link without it (`eventIcsAbsoluteUrl`). Unsigned or wrong: a bodyless 403 logged
    `[AGENDA_ICS_REFUSED]`. **Accepted as a capability link**: it never expires, is not bound to the event's
    current audience, and only a rotation of `AGENDA_SIGNING_KEY` revokes it. It is left whole by the
    anonymous public gate: minted for one event by a reader who saw it, like a forwarded invitation.
  - **A legacy `sig` selection link** (dated shim, [legacy-compatibility](legacy-compatibility.md)): still
    verified (unsigned 403 `AGENDA_SIGNATURE_REQUIRED`, wrong 403 `AGENDA_SIGNATURE_INVALID` logged
    `[AGENDA_SIG]`); it names no holder, so it serves only a PAIR (campus AND formation, with or without an
    association) unchanged, ANY OTHER SHAPE a valid EMPTY calendar (200, no event); an event for students or
    staff never (`restrictAnonymousToPublicReach`). `POST calendar/feed-signature` still answers older store
    builds, for a PAIR only (any other shape the typed 403 `AGENDA_SELECTION_FORBIDDEN`). Each distinct link
    logs ONE `[AGENDA_LEGACY_LINK] shape=pair|campus|formation|association link=<8 hex>` per process per UTC
    day: count distinct links, not lines. No selection at all is the 400 `AGENDA_SELECTION_REQUIRED`
    (subscriptions saved before D40 stopped working, accepted by the owner,
    [legacy-compatibility](legacy-compatibility.md#nothing-to-remove---a-calendar-subscription-saved-before-d40-now-gets-a-400-2026-10-05)).
  - Every anonymous read withholds an event whose public is `students` or `staff`, whatever space it ticks
    (the same as posts: those links are signed over the SELECTION, not a reader). `GET
    /api/associations/:id/events` answers an EMPTY list anonymously (never a 401, logged `[AGENDA]`,
    `isAnonymousAgendaRead`); the server-side SEO of `/calendar` writes no `Event` into its JSON-LD and reads
    no feed (`serverSeo.ts`; the internal secret grants the feed nothing); nginx has no per-route allowlist
    here, `auth_request` answers 200 with empty identity headers and the service decides. `GET
    /api/public/associations` (the sitemap) stays COMPLETE. `GET /forms/:id/calendar-link` is guarded and
    filtered by `eventVisibleToViewerSql` (outside the audience: `null`); a post's linked event is behind the
    post's own visibility.
  - Anonymous per-selection feeds (`/feed`, `feed.ics`) take `campus=`/`formation=` (D4/D6 values; an unknown
    one is a 400 so a saved URL fails where it is typed): `eventReachesSpaceMatchingSql` keeps an event whose
    organiser's or an accepted co-organiser's RULES reach a matching space (an anonymous reader has no
    membership).

## Rules in force

- A subscription link serves ONLY what its holder sees, is bound to the account, is revocable and ends with
  the account, because a link that served more than its holder could see would be a leak (owner, "Respecter
  les publics").
- A bare anonymous URL is refused with a typed code and a saved URL must fail where it is typed.
- A 403 on these routes is bodyless and logged once a day; never a 401 (only a 401 logs a user out).
- No time-based grace period for a signed link; a capability link is accepted as such and its revocation is
  the key's rotation.

## How to verify

`agenda-subscription.integration.spec.ts` (real PostgreSQL: a holder outside the audience gets nothing then its
events once a member; a holder losing a space stops on the same token; students-only follows the public; legacy
shapes; erasure; revocation; a table built from the ENTITY alone keeps one row per selection; a staff row on
campus alone showing a grant on the other campus), controller and signature specs (other campus, tampered,
unsigned, `eventId` unsigned, rotated key, unset key, internal caller),
`associations.service.calendar-owner.spec.ts`, `serverSeo.test.ts`, `eventIcsUrl.test.ts`.

## See also

[Co-organisation](co-organisation.md), [institution reach](institution-reach.md),
[spaces and readers](spaces-and-readers.md), [calendar](frontend/modules/calendar.md).
