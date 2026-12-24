# Cotisations: payments paid and not granted, and their closing

Part of [cotisations](cotisations.md); the rise and settlement rules that produce this state are in
[checkout](cotisations-checkout-and-closing.md#rising-to-a-higher-tier).

## Paid and not granted: `paid_not_granted`

A verdict that does not grant leaves the held tier alone. The payment is recorded with status
`paid_not_granted` on `purchase_records` (a varchar, no CHECK), logged at ERROR, listed with a "Not
granted" mark in the association's purchases and export (it is money received), never counted as
having bought the product, and counted every hour by `PaidNotGrantedScheduler` (minute :29, `count=0`
at log, ERROR while non-zero). `receivedStatus` (`purchase-record.entity.ts`) is the one place that
chooses the status from "delivered or not", for the boutique and forms alike.

Three more payments take the marker: a settlement whose product row was DELETED while its buyer paid
(nothing deliverable, a refund is owed, ERROR); a paid form whose payment landed with no seat
(`paid_over_capacity`) so no grant ran; and a form payment whose record is written by a call that ran no
grant itself (a replay after the record write failed), which reads whether the submitter holds the form's
tier NOW (`formTierDelivered`), the only durable trace of the earlier grant. A grant that FAILED
(retryable) in the same call is marked too; a later replay that grants it does not clear the mark. The
read OVER-marks by design, so the mark, the purchases hint and the hourly line all say to check what
the buyer holds before refunding, never that a refund is owed. The mark stays as history; the payment
leaves the hourly count only when a person CLOSES it, never by a clock.

### Closing a marked payment

A refund or a grant by hand is owed; the manager records which one happened from the purchases list
("Mark refunded" / "Mark granted"). `POST /api/associations/:id/purchases/:purchaseId/close` with
`{ outcome }`, guarded `MANAGE_PRODUCTS`, writes ONE row in `purchase_record_closings` (migration 113:
record id, `refunded` or `granted`, `closedByUserId`, `createdAt` from the server's `now()`), unique per
record. The record keeps `paid_not_granted`; the list and export show the outcome; the hourly count
reads only marked records with NO closing row (`countUnclosedPaidNotGranted`). Each closing writes one
`[SHOP] [AUDIT]` line naming outcome, manager, association and buyer.

**`granted` performs the grant, and only a protected one.** It grants the tier paid for IN the same
transaction through the manual path (`grantCotisantWithin`): a boutique record's tier is its product's,
a paid form's is the form's `cotisationVariantKey`. First `closingGrantVerdict` decides, under the
buyer's tier lock and with the record locked `FOR UPDATE`, and refuses with a typed 409, nothing
written:

| Refusal | Code | Why only a refund is left |
| --- | --- | --- |
| `buyer-erased` | `PURCHASE_BUYER_ERASED` | the buyer is an erased account (`[deleted]` or `[deleted]:<id>`, `isErasedAccount`): a grant would mint a cotisant out of the placeholder |
| `tier-gone` | `PURCHASE_TIER_GONE` | the product or form names no tier any more, the association has no mode, or the catalogue lacks it |
| `year-over` | `PURCHASE_YEAR_OVER` | a `dated` association whose academic year of `paidAt` is over |
| `target-held` | `PURCHASE_TARGET_ALREADY_HELD` | the buyer holds the tier paid for and its tag is NOT this payment's delivery: granting would only renew it and the closing row would hide a payment still owed a refund |
| `not-a-rise` | `PURCHASE_NOT_A_RISE` | ranked like a checkout against the DEARER tier when two are held, the tier is `lower`: granting would move the buyer down |
| `not-comparable` | `PURCHASE_TIER_NOT_COMPARABLE` | the tier paid for or held has no fixed price: `unranked` cannot be told from a move down |
| `held-tier-deleted` | `PURCHASE_HELD_TIER_DELETED` | unranked because the held tag is a DELETED tier's orphan; a repair exists and the sentence names it: the manager grants the tier from the roster (its sibling swap removes the orphan), then the closing finds that grant as the delivery |

`none` and `higher` grant. **Whether a held tag IS this payment's delivery** (`deliveryOf`,
`products.service.ts`) is read from its provenance first: a tag already stamped with another record
(`metadata.purchaseRecordId`), granted by another payment (`paymentIntentId` present and not this
record's; a null on either side matches nothing, and a paid grant never falls back to time), by a
legacy claim (`legacy`), or by a form answer not this record's (`submissionId`) is refused however
recent. A form answer counts as this record's only when it answers this record's form, by its buyer,
AND the buyer has exactly ONE paid record AND exactly ONE paid answer (`paid`/`paid_over_capacity`,
`totalPaid` > 0) for that form: a purchase record names no answer, so with two the tag cannot be told
to be this one's and the manager grants or replaces explicitly. The answers are counted too because
fulfilment writes the grant, then the record, apart and outside the tier lock. Manual and cash grants
write `paymentIntentId` null, so they never count as a delivery: a cash record closes only by a refund
or an explicit grant. A tag with no provenance (a manager's roster grant, which the hourly report asks
for) is the delivery when first granted after `paidAt`. A delivered closing records `granted`, renews
nothing, and only stamps the tag with `purchaseRecordId`, so ONE delivery closes ONE payment (the stamp
writes only an unstamped tag).

- **Accepted**: a manager who revokes the tier and grants it afresh makes a new tag with a new
  `createdAt`, which counts as a delivery; the closing is manager-attested (the same person could record
  `refunded` falsely) and nothing engineers around it. A tag row reused across academic years keeps its
  old keys (`legacy`, a past `submissionId`, a past stamp), so a returning member's roster re-grant over
  it is refused by `deliveryOf`; the manager then records `refunded` or grants explicitly.
- A `granted` closing carries what the list showed (`expectDelivered`, the row's `delivered`); when that
  is no longer so (a tag revoked between list and click) it is refused `409 PURCHASE_CLOSING_CHANGED` and
  writes nothing, so a confirmation saying "nothing is granted" never grants.
- The list reads its closing advice in a fixed number of queries per association whatever the number of
  open rows (`closingContextOf`), the same reads the closing makes for its one locked row. The SAME
  verdict function answers the list without the lock as advice: an open marked row carries `grantRefusal`
  and `buyerTier` (the tier held now, none for an erased buyer), shows the reason, and offers "Mark
  refunded" only when a refusal stands.
- `refunded` is never refused this way, so the report can always be drained, and takes no tier lock.
- Other refusals: 404 for a record of another association (every read is scoped to the PATH's
  association), 409 `PURCHASE_NOT_CLOSABLE` (not marked), `PURCHASE_ALREADY_CLOSED` (the first outcome
  stands; only a violation of `purchase_record_closings_one_per_record`, by constraint name, is read as
  one). Every 409 re-reads the list in the panel.
- **The export says what is kept**: `Montant` is what was received, `Montant conserve` is 0 for a
  refunded payment, so a sum of it is income and never counts money that went back. An OPEN payment
  not granted counts as kept until its refund is recorded; its `Statut` says it is to settle.

**Erasure and the tier paths queue, they do not deadlock nor leave a real id.** The erasure rewrites
`product_checkouts`, then `purchase_records`, then deletes `user_tags` (`ERASURE_TIER_ORDER`, pinned by
`account-erasure.spec.ts`), the order a settlement (checkout row, new record, tag) and a closing
(record, tag) take. Checkouts FIRST matters: an erasure meeting a settlement mid-flight waits on its
checkout row, so the record that settlement inserts is committed before the erasure rewrites
`purchase_records`, and the real id is never left behind. An erasure first is seen by both: a closing
refuses `PURCHASE_BUYER_ERASED`, and a settlement of a checkout already rewritten to `[deleted]:<id>`
records `paid_not_granted`, grants nothing and dispatches no top-up (a refund is owed). That record
carries `[deleted]`, the one form the erasure writes on `purchase_records` (the `[deleted]:<id>` form
stays on `product_checkouts`, whose partial unique index needs one value per row), so a count by
`userId` on `purchase_records` finds every erased buyer's payment.

