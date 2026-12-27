# The owner's decisions of 2026-12-24: a platform admin acts inside an association only once seated

Recorded so no question answered here is asked again. Charter: principle 1 (your messages are yours)
and principle 7 (simplicity) - one rule, applied everywhere, with a short list of exceptions
([principes](../../../principes.md)). Built in `feat/admin-elevation-principle`; the audit that asked the
questions was about what a platform admin or a BDE can see and do WITHOUT raising their own privilege.

**The principle, the owner's words (French):** *"En cas de besoin, l'admin peut toujours élever ses
privilèges en se mettant dans l'asso avec le bon droit. L'audit est sur ce que peut voir/faire un
admin sans élévation de privilège de ce type, c'est surtout sur la praticité des choses."*

So a platform admin who is NOT a member of an association does not act inside it. To act, they seat
themselves as a member holding the needed flag. Seating oneself is allowed, visible on the roster
and, since this decision, **journaled** (before it, the admin's member writes were the one tier
exempt from the audit line a BDE super-admin's carry). The owner's "sauf les secours" keeps a short
list of platform acts, below.

## The mechanism (one predicate, two markers)

- `AssociationsService.mayAct` honours the admin tier ONLY for a call marked `platformAct: true`. A
  caller that forwards only `{ isGlobalAdmin }` gets the member answer: the default is elevation.
- Route markers (`global-admin-or-association-role.guard.ts`): `@PlatformAct()` lets the unseated
  admin through; `@MembersOnly()` drops BOTH the admin and the parent-BDE tier. A refused admin gets
  the typed 403 `PLATFORM_ADMIN_ELEVATION_REQUIRED` ("add yourself with the right first"), which the
  client never branches on by message.
- The journal: an INFO audit line `[MEMBER-AUDIT] platform admin ...` (association, actor, target,
  whether it is the admin's own row, flags added and removed) on every member write by an admin. A log
  line, not a moderation-journal row: that table has a database CHECK on its acts, so a new act would
  have needed a migration (none was needed, none was written).
- Client mirror: `mayActOnAssociation(flag, { platformAct, membersOnly })` and `PLATFORM_ACT_FIELDS`
  (`updateFields.test.ts` reads the server's list); an unseated admin sees `AdminSeatBanner`
  ("Ajoute-toi à l'association") on both edit pages and none of the controls the server now refuses.

## 1. Posting, commenting, republishing as an association: elevation required

*"Élévation obligatoire"* (owner). `canPostAs(user, association)` is the member's `POST_AS_ASSO`
alone; the composer, the republish dialog and the "Publier en tant que" sheet (`actable.ts`) list
only the associations where the caller holds `POST_AS_ASSO`, the admin included.

## 2. The admin bypass is removed everywhere inside associations

*"Partout, sauf les secours"* (owner). Every `mayAct`/`mayActOnAny`/guard route now needs a seat
with the flag, except these **kept platform acts**, and why:

| Kept without a seat | Why |
| --- | --- |
| Create or archive an entity (`PATCH :id` with `archived` alone, `POST /associations/admin`) | an entity's existence is platform-level |
| Set its parent, audiences, spaces; institution-only flags; document quota (platform-admin-only fields, `UPDATE_FIELD_RIGHTS`) | they are statements about the platform, not acts of the association |
| **All of Lydia** (below) | *"J'aime que l'admin plateforme puisse gérer tout ce qui est Lydia, ne serait-ce qu'au cas où"* |
| Moderation: hide, delete, unmask, mute, the journal; delete or close a form, validate or delete an event where [the agenda decision](../2026-12-16/global-admin-agenda-badge-only-without-a-manager.md) gives it | platform moderation is not acting AS the association ([moderation-authority](../../moderation-authority.md)) |
| Adding a member (`POST :id/members`), raising or altering one's own row, recovering an association left with no `MANAGE_MEMBERS` holder | so that elevation and recovery stay possible; journaled |
| Deciding a payment delegation as the receiver's platform acceptor (`approve`, `reject`) | it routes a Lydia account; **a reversible reading, see the questions below** |

**Lydia, enumerated** (the admin passes through `canManagePayoutAccount`, `platformAct: true`, which
core-service reaches by `GET :id/manage-permission`): the credentials and unlink, the validation, the
Responsable set and change, the cashiers, the refunds (`assertPayoutManager`), the enrolment marker
and the contract terms (core-service's own `GlobalAdminGuard` routes, unchanged). Everything else in
the shop (products, prices, purchases, delegated purchases) needs a seat.

**Needs a seat now:** the roster beyond the rows above (removing or changing someone else), products,
events and agenda acts done AS the association, bookable spaces (`mayManageSpace`), exports
(cotisants, purchases, delegated purchases), forms, documents, the vault and notes, partnerships,
settings and the profile.

## 3. Form answers: only the form's own managers

*"Seuls ses gestionnaires"* (owner). `readsFormAnswers` (`forms/form-ownership.ts`) is the member
tier alone, `withoutGoverningBde`: answers, results, held answers, respondents, file download,
export, a submission by id. The admin and the parent BDE read them only once seated. The admin keeps
**close and delete** as recourse (the forms grid of [moderation-authority](../../moderation-authority.md)),
through `managesForm`; `managesFormInside` (the parent BDE, members, a personal form's owner; no
admin) gates what is done inside the form (cash, waitlist, cancel a submission, duplicate).

## 4. The vault and the notes: the association's own `MANAGE_DOCUMENTS` holders

`GET :id/vault-key`, the notes and the documents routes are `@MembersOnly()`: the admin and the
parent BDE need a seat. Reading the vault is no longer a trace-less act: a seat is journaled.

## 5. The parent BDE keeps management, not reading

`isAssociationSuperAdminOf` keeps members, deletion, audience and dependencies (WP-D2). Form answers,
the vault, the notes and the exports (cotisants, purchases and their listings) ask it to seat itself,
as the forms grid already said for editing a form (decision 12).

## 6. The unscoped BDE routes become scoped (closes WP7's open question)

*"Limiter à ses espaces"* (owner). Findings, route by route:

- `POST /associations`: ALREADY scoped (a non-admin needs `MANAGE_ASSO` in a BDE it governs, the parent
  must be such a BDE, `AUDIENCE_OUTSIDE_BDE_CAMPUS`; an institution is admin-only). No change.
- The carte and the poster: ALREADY scoped per space in the service (`poster-scope.ts`); the guard is
  only the door. No change.
- The document-reviewer grants and the reviewer listing: a grant reads documents across spaces and no
  column scopes it, so the grant routes are now the platform admin's (`GlobalAdminGuard`), and the
  listing is scoped: a BDE super-admin without a grant lists only the documents of the associations
  it governs; a grant holder and the admin list all. Grants a BDE made before stay (global).
  Alternative, not built (a held migration): a `scope` column on the grant.
- The admin console entry points: gated on `isGlobalAdmin()` or a held `MANAGE_ASSO` in a BDE the
  reader belongs to, as before; each page they open scopes its own data.
- **Categories: NOT scopable, kept as is.** The codebase has no server-side category list or route to
  scope (a `categoryId` appears in docs only). Options for the owner: (a) nothing, nothing exists;
  (b) when categories are built, make them per-BDE-space rows from the start.

## 7. Kept as is, by decision

Adminer (a 15-minute session behind the database password, the opening journaled); who sees
anonymous writers (every platform admin and the BDE moderating the space, no trace; only unmasking is
journaled); reporter identity (visible to moderators); the platform moderation-journal rows readable
by platform admins only; read grants (journaled, the students not told); admin role granting
(journaled, no second opinion, no notice); spontaneous profile edits (journaled, the person not told);
"end sessions" (not journaled, the person not told, decision of 2026-12-06); "Voir en tant que" (no
trace); operator-tier access to the servers: accepted, hosting governance.

## 8. The follow-up rulings (owner, 2026-12-24, after the deep review)

The questions the review left open were answered, each by the recommended option:

- **More platform rescues, with Lydia.** Closing a paid-but-undelivered purchase (`POST
  :id/purchases/:purchaseId/close`) and the Cercle webhook-failure screen with its retry and delete
  are `@PlatformAct()`: the admin does them without a seat, like everything Lydia. The failure LIST
  and the parked list are marked too, because the rescue is blind without them. **Stated plainly:
  `listWebhookFailures` exposes payer names, `userId`, the amount and the `paymentIntentId` of each
  failed delivery to an unseated platform admin, as part of the rescue.** The product list of the
  same screen is product management and still asks a seat: the page loads its three reads
  independently and shows a seat hint when only that one is refused.
- **Removing the Lydia Responsable is direct for the platform admin.** The route is
  `@PlatformActWhenConfirmed('lydiaResponsableAcknowledged')`: the typed confirmation opens the
  door, and the service lets it through ONLY when the target really holds the confirmed Responsable
  row (`isLydiaResponsable`, the hand-over's own predicate). Any other target still asks the seat.
- **For the parent BDE, three more reads are exports.** The claimants of a partnership card
  (`@MembersOnly()`), the bookings export and a booking's file (`mayManageSpace` with `membersOnly`,
  which reads the flag without the governing BDE). The BDE keeps managing rooms and partnerships.
- **Two admin reads are closed unseated.** The CanaQuiz read with its correct answers and the read
  of a form no respondent reaches (a draft), with its creator's id, now ask `managesFormInside`, so
  the platform admin without a seat gets 404. Moderation, closing and deleting stay (`managesForm`).
- **The deposit reach of an event is the BDE tier alone.** An admin seated in A with `PROPOSE_EVENT`
  no longer files on B through `targetAssocId`; a dual-role admin (also the parent BDE's
  super-admin) is judged on the BDE tier independently of the admin flag, for the roster writes too.
- **The admin leaving their own seat is journaled** like any platform-admin member write.
- **The recovery count is read under the member lock**, so two concurrent writes cannot both see
  "no member manager".
- **A flag the kind excludes answers `PLATFORM_ADMIN_FLAG_NOT_APPLICABLE`**, never "seat yourself".
- **The own-members reads are enumerated by tests**: every GET behind a roster flag must be
  `@MembersOnly` or be named with its reason (`association-elevation.spec.ts`), and every
  answer-bearing form route must ask the answers-reader gate (`forms.answers-gate.spec.ts`).

## Questions left to the owner (each has a reversible default, written above)

1. Payment-delegation approve and reject by the platform acceptor are kept as a platform act (they
   route a Lydia account) although the owner's Lydia list does not name them.
2. Document-reviewer grants became the platform admin's alone.
3. An unseated admin handling an institution's BDE-only flags must seat in the institution first.
4. Categories: see 6.
