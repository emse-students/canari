# social-service - associations, calendar, forms and the document vault

## Purpose

Clubs and their members, boutique products, partnership cards, the shared calendar, dynamic forms and
the encrypted document vault. Every association-scoped right goes through one predicate,
`AssociationsService.mayAct` ([association-permissions](../association-permissions.md)). Cotisations
(membership dues as time-bounded `user_tags`) are on [cotisations](../cotisations.md); bookings on
[bookings-chantier](../bookings-chantier.md); live broadcasts on [lives](lives.md).

## Where it lives

| What | Where |
| --- | --- |
| Routes | `apps/social-service/src/associations/associations.controller.ts` (`/api/associations`, the source of the route list), `forms/forms.controller.ts` (`/api/forms`), `bookings/`, `lives/` |
| Read projection | `associations/association.projection.ts` (`toAssociationView`) |
| Field rights | `associations/association-update-rights.ts` (`UPDATE_FIELD_RIGHTS`) |
| Calendar | `associations/associations.service.ts`, `event-write-side.ts`, `event-reopen.ts`, `coorganisation/` |
| Partnerships | `associations/partnerships.service.ts` |
| Vault markers | `associations/vault-markers.util.ts`, client `frontend/src/lib/associations/vaultCrypto.ts` |
| Forms | `forms/` (`form-blocks.ts`, `forms-reminder.scheduler.ts`) |

## How it works today

### Associations

- A client reads an association only through `toAssociationView`, an ALLOWLIST (`ASSOCIATION_FIELDS`)
  applied at the controller on every route that answers a row. The payout account has its own read
  (`GET :id/payout-account`, `canManagePayoutAccount`), the vault key `GET :id/vault-key`, the notes
  `GET :id/notes`. The seam is the controller because writers (`update`, `resolvePaymentTarget`)
  need the whole row.
- `PATCH /:id`: each field asks its own right (`UPDATE_FIELD_RIGHTS`: profile `EDIT_PROFILE`,
  `archived` `MANAGE_MEMBERS`, cotisation `MANAGE_PRODUCTS`, quota and a list's parent the platform
  admin).
- The Lydia Business private token is write-only: written by the internal `POST :id/lydia-account`
  (`setLydiaAccountId`), stored encrypted (`common/secret-box.ts`, `LYDIA_KEY_ENCRYPTION_SECRET`) in
  `"lydiaBusinessKeyCiphertext"` (entity `select`/`insert`/`update: false`, raw SQL only). The one
  decrypting route is the internal `POST /api/internal/associations/lydia-callback-key`
  (`X-Internal-Secret`, `no-store`) for core-service ([payments](../frontend/modules/payments.md)).
- Product checkout is one `product_checkouts` row per attempt: `POST :id/products/:productId/checkout`
  opens it, `.../checkouts/:checkoutId/confirm` reads the attempt's own request at Lydia
  ([payments](../frontend/modules/payments.md)).
- A user id is the 64-character hex digest carried in `x-user-id`, never a uuid: every user-id column
  is `varchar(255)` (`partnership_codes."claimedByUserId"` was widened by migration 056).
  `user-id-column.spec.ts` fails on any user-id-shaped column typed `uuid`.

### Partnership cards

`POST :id/partnerships/:cardId/claim` (any logged-in member, `membersOnly` gated server-side) answers
by mode: `shared_code` and `text` come off the card; `code_pool` allocates one row in a transaction
(`claimPoolCode`: `SELECT ... FOR SKIP LOCKED`, then an `UPDATE ... RETURNING`). TypeORM answers an
`UPDATE` as `[rows, rowCount]`, so the service destructures the tuple and throws when no row matched.
A revisit goes through `findClaimedCode`, which keeps re-claiming idempotent. The client refuses and
logs a success carrying no code. Copy is a button (`utils/clipboard.ts`; its boolean is load-bearing,
the toast shows only on a resolved write).

### Calendar events

- **Nothing is validated by the act of creating it.** `createCalendarEvent` writes `pending` for every
  caller, a BDE or platform admin included. A validator grant buys REACH (`targetAssocId`, `kind:
  'break'`), never a verdict; `validateCalendarEvent` and `rejectCalendarEvent` are the only places a
  validation happens. The column default is `pending` (migration 060).
- **A validation is spent on a DATE.** A `validated` event whose `startsAt` or `endsAt` MOVES (compared
  on instants, `toMillis`) returns to `pending`, clears `validatedAt`/`validatedBy`, and re-enters the
  queue by `notifyEventValidatorsOfProposal`; whoever moved it. Only dates do it. The reopening is
  announced once by `announceEventReopened(event, reason, actorId)` (validators; organiser and
  accepted partners with `event_pending`, `event_pending_coorganiser` or, for a space cause, `event_pending_spaces`).
- An acceptance by a co-organiser on a PENDING event is announced by `announceCoorganiserAccepted`
  under `event_coorganiser_accepted` (floor 1.8.2); validators are told nothing; a rejected event stays
  silent.
- Who may touch an event: a global admin (any), a BDE validator (`mayValidateEvent`: `VALIDATE_EVENTS`
  in the BDE of a space the event's association reaches), anyone else needs `PROPOSE_EVENT` in the
  owning association. `:id` is always the owner; an event never changes owner. The association page
  gates on `PROPOSE_EVENT` there; the global agenda gates per event on the server rule
  (`GET me/bde-reach`).
- **A school-wide break is not an association's to declare.** `assertMayDecideKind` guards both write
  paths on the VALUE changing (an edit resends the existing `kind`), in both directions.
- A date refusal is a code, classified at the throw: `CALENDAR_ERROR_CODES` through
  `calendarDateRefusal` (start unparsable, end unparsable, end before start; an update compares to the
  STORED start). Both modals translate through `frontend/src/lib/calendar/calendarErrors.ts`; an
  untranslated code reads as the generic line, never the server's English
  (`serverProse.test.ts` owns the rule).

### Forms

`/api/forms` routes are in `forms.controller.ts`. A form's `items` hold questions and `text_block` /
`image_block` blocks; a block is stored with a block's fields only (`FORM_BLOCK_INVALID`), its answers
are dropped at submit and edit (`forms/form-blocks.ts`), a booking space refuses blocks. An anonymous
form's answers are released in batches (`GET :id/held-answers`); a released online payment is resumed
(`resume-payment`: `PAYMENT_IN_PROGRESS`, `PAYMENT_NOT_RESUMABLE`) or switched to cash
(`switch-to-cash`: `PAYMENT_NOT_SWITCHABLE`, `FORM_CASH_NOT_OFFERED`). The hourly cash tick
(`expireStaleCashPayments`) first tells each member once by a bell row `form_cash_expiring` (no push),
then expires the holds. Details: [forms module](../frontend/modules/forms.md).

### The document vault

A document's key is never stored: each CEK is `HKDF-SHA256(vaultKey, salt, info="doc-vault")` with a
random UUID salt the client mints and persists as a marker at the head of
`association_documents.description`: `(s:<cekSalt>)`, optionally `(pw:<pwSaltHex>)`. The client
(`vaultCrypto.ts`) writes and reads it; `vault-markers.util.ts` reads it server-side to derive keys for
the reviewer page (`/documents`). The reviewer listing refuses a `public` + password-protected row and
logs a warning naming document and reason for each row it skips.

## Rules in force

- An entity carrying a secret has ONE projection and every read passes through it, an allowlist
  because a denylist leaks the next added column.
- **A change to the marker format lands in BOTH the client and `vault-markers.util.ts`, in the same
  commit**, because there is no shared package and the two failed in opposite directions once.
  `vault-markers.util.spec.ts` pins the parser against `buildVaultMarkers`;
  `associations.service.reviewer-documents.spec.ts` pins the seam.
- A user id is never a uuid-typed column, because Postgres rejects the digest before reading a row.
- A raw `UPDATE` stub in a test returns the `[rows, rowCount]` shape, because a double that encodes
  the wrong shape asserts the defect is correct.
- A calendar refusal carries a code; no client branches on its prose.
- A silent skip in a reader logs, because an empty page is the only other symptom.

## How to verify

In `apps/social-service`: `associations.service.never-auto-validates.spec.ts`,
`associations.service.revalidate-on-date-change.spec.ts`, `associations.service.break-is-bde-only.spec.ts`,
`associations.service.calendar-date-codes.spec.ts`, `partnerships.service.spec.ts`,
`user-id-column.spec.ts`, `vault-markers.util.spec.ts`; client `membershipProbe.test.ts`.

## See also

[social-service](social-service.md), [association-permissions](../association-permissions.md),
[cotisations](../cotisations.md), [forms module](../frontend/modules/forms.md),
[payments](../frontend/modules/payments.md), [calendar module](../frontend/modules/calendar.md).
