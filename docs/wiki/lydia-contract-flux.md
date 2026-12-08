# The platform's Lydia contract: its terms, its flux counter, the payout estimate

**Decided by the owner on 2026-11-14.** The platform signed a partnership with Lydia that runs by
contract year and commits it to a minimum yearly FLUX of payments; below it, Lydia regularizes the
year's rates by volume band. The owner: *"Tout dans reglages admin, marges comprises. Ce sont des
reglages plateforme."*

**THE CONTRACT IS CONFIDENTIAL AND THIS REPOSITORY IS PUBLIC.** No contract value - the target, the
rates, the bands, the VAT rate - appears in code, tests, this wiki, a changelog, a commit or a pull
request. Every value is entered by a global admin at `/admin/platform` and lives in the database
only. The tests use obviously made-up numbers. No value is seeded, the anniversary included (owner,
2026-11-14): core migration 024 adds the columns, NULL until an admin enters them.

## The terms, and where they live

ONE place: the `platform_config` singleton row of core-service (migration 024), beside the other
platform switches - but never part of `PlatformConfigPublic`, which `GET /api/version` publishes.

| Column | Holds | Unset means |
| --- | --- | --- |
| `lydia_contract_anniversary` (`DATE`) | the date every contract year starts on | no counter |
| `lydia_contract` (`JSONB`) | `fluxTargetCents` (TTC), `vatBps`, `fees` by payment kind, `bands` | each value "not configured" |

`fees` and each band's `fees` are keyed by payment kind (`LYDIA_PAYMENT_KINDS`,
`apps/core-service/src/platform/lydia-contract.ts`): `remote` (a request Canari issues: the boutique
and paid forms), `qr` and `tap_to_pay` (collected face to face in Lydia's own app by the cashiers
Canari adds). Each fee is `{ percentBps, fixedCents }`, **HT as the contract states it**; `vatBps`
turns it into what is really deducted. A band is `{ fromCents, fees }`, ascending.

**Every write is parsed whole and refused by field** (`parseLydiaContractTerms`; `PUT
/api/users/admin/platform/lydia-contract`, a 400 `LYDIA_CONTRACT_INVALID` naming the field, nothing
written): a typo in a confidential rate is caught at the write or nowhere. A stored value that no
longer parses (a hand edit) is read as not configured and logged at ERROR. The write is logged at
WARN with the actor and WHICH values are set, never a value.

**The editor owns the band order** (owner, 2026-11-18, after "from 100" was entered above "from 0" and
refused). A band applies once the contract year's CUMULATED flux (payments minus refunds, TTC - the
counter's own figure) reaches its `fromCents`, so the order an admin types them in carries no
meaning: `fromLydiaContractForm` sends them ascending and the panel re-sorts the rows when focus
leaves a band row. Two bands at one threshold stay an error, refused client-side and, as a backstop,
by core, whose 400 carries a typed `reason: 'BAND_ORDER'` beside the `field`. **The page never prints
a field path**: `lydiaRefusalMessage` maps core's typed field (and reason) to a localized sentence,
and a field it does not know is logged at ERROR with a generic sentence - a fallback is a signal.

**A copy of production carries no terms.** `copy-strips.sh` clears `lydia_contract` and the anniversary,
and empties `lydia_enrolled_businesses` with the other live Lydia identifiers, so dev's counter
and estimate say "not configured" until someone enters made-up values there.

**No default for any value, the anniversary included.** A value not entered is said to be not configured -
by the counter (`missing`), by the payout estimate - and the server logs it at WARN each time an
estimate or a counter is asked without it: a fallback is a signal, never a path.

## The payout estimate

`PayoutFeeHint.svelte` (the price screens of the boutique, of paid forms and of the Cercle top-up)
asks `GET /api/payments/lydia-fee-schedule` (core-service `LydiaFeeScheduleController`): the `remote`
fee and the VAT, or `{ schedule: null }`.

**Only a caller who may edit a price somewhere is answered** (owner, 2026-11-14: *"Reserver a ceux
qui gerent la boutique, les formulaires etc ? Enfin tous ceux qui en ont besoin"*); anyone else gets
a 403 `LYDIA_FEES_NOT_A_PRICE_EDITOR`, and a check that cannot be made a 502, never an answer. The
predicate is social-service's ONE `AssociationsService.mayEditAPrice`, built from the rights that
guard the editors and asked by core through `GET internal/payments/may-edit-a-price`: a global admin;
a BDE super-admin; a member holding `MANAGE_PRODUCTS` or `MANAGE_FORMS` in an association or a list
(not an institution, which collects nothing). A form's creator is not one by being its creator: an
association's form is managed by `MANAGE_FORMS` alone, and a personal form is offered no price and no
estimate (owner, 2026-11-14, [forms](frontend/modules/forms.md#who-manages-an-associations-forms-owner-2026-11-14)).
The client asks once per reader (`fetchLydiaFeeSchedule`, a `SharedCache` holding the schedule, "not
configured" and the refusal alike; an admin's save drops it), so the WARN of an unconfigured
schedule is one per session, not one per estimate mounted.

The fee really deducted from a payment is

    fee = round((fixedCents + gross * percentBps / 10000) * (1 + vatBps / 10000))

rounded once to the cent (`computeLydiaFeeCents`, `frontend/src/lib/payments/lydiaFees.ts`), and the
net is `gross - fee` - exact for the entered schedule, so nothing is worded as approximate.

**What each side sees** (owner, 2026-11-14: *"Le client doit toujours voir le montant qu'il paye, et
l'association doit voir le montant paye et en plus petit le montant net."*): the PAYER sees only the
price they pay - no fee, no net, anywhere; the EDITOR sees each price paid and, smaller beneath it,
the net for the association, then the one short notice: the provider's fees are deducted from each
payment, and the rate may be raised at the end of the contract year if the target is not reached.
While no schedule is entered the hint says the net is unavailable, never a figure.

Until 2026-11-14 the estimate was a constant in `lydiaFees.ts`, HT, so it under-estimated the fee
by the VAT.

## The flux counter

On `/admin/platform` (`LydiaContractPanel.svelte`, `GET .../lydia-contract/counter`): the current
contract year `[anniversary, next anniversary)`, its flux against the target with a progress bar, the
days left, and the band the flux falls in with the next one up - the regularization risk at a
glance.

**Which association the total comes from** (owner, 2026-11-14: *"L'admin devrait aussi voir, si
possible, quel montant sur le total vient de quelle association"*): under the total, one row per
association - a list has its own row - with its payments, its refunds, its net flux and its share of
the total, sorted by flux descending, and how much of its payments came from a HISTORICAL account (counted, shown for information),
and what is NOT counted (a payment with no identifiable Business). A payment belongs to
the association its record was written for (`purchase_records."associationId"`), a refund to its
`lydia_refunds."associationId"`. `measureLydiaFlux` measures BY association and the totals are the
SUMS of those rows - one query, one definition of the flux, asserted by both specs.

**The contract year** is the one the anniversary puts today in, in Paris (`contractYearOf`,
`parisDate`): from the last anniversary on or before today to the next one. A 29 February
anniversary falls on the 28th in a common year. Before the first anniversary there is no year.

**The flux** is measured by social-service (`measureLydiaFlux`,
`apps/social-service/src/associations/lydia-contract-flux.ts`, `GET internal/payments/lydia-flux`):
the payments Lydia confirmed within the year, MINUS the refunds Lydia executed within the year, TTC,
across every association, **on whichever Business took the payment, enrolled or historical** (owner,
2026-12-08, see the discriminator below). The window's bounds are Paris midnights.

- **A payment** is a `purchase_records` row, `paymentMethod = 'online'`, status `paid`,
  `paid_not_granted` or `refunded` (refunded since: the money WAS collected, and the refund is
  counted on its own date), dated by `paidAt` - the record is written when Lydia's confirmation is
  settled.
- **A refund** is a `lydia_refunds` row Lydia executed - `confirmed`, or `pending` with Lydia's own
  `refunded-unrecorded` answer - dated by Lydia's answer, else the manager's declaration after
  checking Lydia (the date the association's statement prints).
- **Why a refund counts in the year it is executed, not the payment's year.** The contract counts the
  volume of transactions in the contract year, and a refund is a transaction of the day it happens.
  A payment of one year refunded in the next therefore counts in full in the first and reduces the
  second. Deciding the other way would rewrite a closed year after its regularization.

### Enrolled or historical: the discriminator

**DECIDED 2026-12-08, SUPERSEDING the rule of 2026-11-14.** The first rule excluded payments collected
on an association's HISTORICAL account (one it held with Lydia before Canari's enrolment, collecting
through a [bridge](frontend/modules/payments.md#a-historical-account-collects-until-the-enrolled-business-is-validated-owner-2026-11-13))
as belonging to that association's own earlier contract. **Lydia then confirmed to the owner that
payments collected on a historical account since the partnership was signed DO count towards the
yearly flux target** ([decisions](decisions/owner-decisions-of-2026-12-08.md)). So the flux is every
Lydia payment Canari issued and Lydia confirmed within the contract year, minus the refunds executed
in it, whichever Business took it. The window stays the contract year from
`lydia_contract_anniversary`, which the owner confirmed IS the start date: no new setting, no
migration.

What remains of the two durable facts is INFORMATION, never a filter:

1. **Which Business took the payment** is the purchase record's own `"lydiaVendorToken"` (social
   migration 169), written with the record at the settlement - the paid attempt's token for a
   boutique purchase, the answer's for a form payment - so a payment keeps its Business when its
   answer is deleted or its form retired (owner, 2026-11-14: *"Ca doit aussi survivre a la
   suppression d'un formulaire."*). Migration 169 backfilled every earlier record from the same
   trace. A record without it (written by an older image during a rollout) is read through the row
   that issued it - `product_checkouts."vendorToken"`, `submissions."lydiaVendorToken"` - and
   counted at WARN as `recordWithoutToken`. Nothing deletes a record, and **a paid answer is never
   deleted** (`FormsService.deleteSubmission` refuses `paid` and `paid_over_capacity` with a typed
   409 `FORM_ANSWER_PAID`).
2. **Whether the Business is historical** is read from `lydia_enrolled_businesses` (social migration
   168, written by `AssociationsService.setLydiaAccountId`, the ONE link path) and the bridges
   (`historicalVendorToken`, migration 167): a Business is historical when it has no ledger row or a
   bridge holds it as an association's historical account. Only the counter's breakdown reads it:
   `historicalCents` and `historicalCount`, on the whole measure and on each association's row, are a
   SUBSET of `paidCents` and `paymentCount`, so the admin still sees how much of each association's
   flux came from a historical account.

**What happened to `excluded`.** The category is gone, renamed `historical` and counted. A Business
that is neither enrolled nor any bridge's historical account CAN exist (a linked account that predates
the ledger and carries no dashboard URL, with no bridge opened yet: the backfill left it out on
purpose), and it is a historical account in fact, so it falls under `historical` with no second
category and no fallback. Its refunds count like any other: a refund is no longer filtered by its
Business. The ledger-vs-bridge contradiction ERROR is deleted: with no filter, a Business both
recorded as enrolled and held by a bridge changes nothing in the total and is simply shown as
historical, so the log accused something nobody needs to act on.

**Unchanged: a payment no row ties to a Business** (a form answer before migration 120, a boutique
purchase before 101) is `untraceable`, counted nowhere and logged at ERROR.

**The backfill (migration 168, HELD for the owner).** Businesses linked before the ledger existed are
backfilled once, from an ALLOWLIST: an association's active `lydiaAccountId` only when it carries the
proof of `business/create` - its dashboard URL, which Lydia hands out in that answer alone and without
which the enrolment refuses to link (enrolment lot 1) - and never a bridge's historical account; plus
every bridge's enrolled Business. The first draft took every active `lydiaAccountId` except a bridge's
historical account, a denylist: migration 167 ships in the same release and its bridges are opened by
hand afterwards, so the denylist would have been EMPTY when it ran and every historical account still
collecting would have been counted. Measured read-only on 2026-11-14: production held 5 linked
associations, 2 of them historical accounts with no dashboard URL (and no bridge table yet); dev held
1, with no dashboard URL. With the proof, the backfill takes 3 on production and 0 on dev.

**Before approving its checksum**, the approver lists what the backfill would leave out - every linked
association without the proof - and checks each is a historical account:

```sql
SELECT a.id, a.name FROM associations a
 WHERE a."lydiaAccountId" IS NOT NULL AND a."lydiaDashboardUrl" IS NULL;
```

and what it would take, each of which must have enrolled through Canari (its cashier rows were added
by Canari under that Business):

```sql
SELECT a.id, a.name, (SELECT count(*) FROM lydia_cashiers c WHERE c."vendorToken" = a."lydiaAccountId")
       AS cashiers
  FROM associations a
 WHERE a."lydiaAccountId" IS NOT NULL AND a."lydiaDashboardUrl" IS NOT NULL;
```

A Business left out is shown as `historical` on the counter (still counted), and a person who knows it
was enrolled adds it by hand (`INSERT INTO lydia_enrolled_businesses ("vendorToken", "associationId") VALUES (...)`).
A Business enrolled and unlinked before the migration is not recovered: no table names it.

**A Business put into a bridge BY HAND** (the second step of
[opening a bridge](frontend/modules/payments.md#a-historical-account-collects-until-the-enrolled-business-is-validated-owner-2026-11-13),
for a Business created before the bridge existed) does not pass through `setLydiaAccountId`, so the
same transaction inserts its ledger row; otherwise its payments are shown as `historical`.

### What the counter cannot see

**Only payments Canari issues are counted.** The cashiers Canari adds to a Business collect face to
face in Lydia's own app (`qr`, `tap_to_pay`), and those payments never reach Canari's rows; Lydia's
flux includes them. The counter says so under its figures. The face-to-face fees are entered anyway,
for the bands.

**`paidAt` is a `timestamp` without time zone** (TypeORM's `CreateDateColumn`), written with the
database session's clock and compared to the Paris-midnight bounds in that session's zone, as every
other read of it does.

## Where to look

| What | Where |
| --- | --- |
| The terms, the year, the band | `apps/core-service/src/platform/lydia-contract.ts`, `lydia-contract.service.ts` |
| The routes | `platform-admin.controller.ts` (`lydia-contract`, `lydia-contract/counter`), `lydia-fee-schedule.controller.ts` |
| The flux and the ledger | `apps/social-service/src/associations/lydia-contract-flux.ts`, migration 168 |
| The admin screen | `frontend/src/lib/components/admin/LydiaContractPanel.svelte`, `frontend/src/lib/admin/lydiaContract.ts` |
| The estimate | `frontend/src/lib/payments/lydiaFees.ts`, `PayoutFeeHint.svelte` |
| The proof against PostgreSQL | `lydia-contract-flux.integration.spec.ts` |
