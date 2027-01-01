# Payments module

**Routes**: `src/routes/shop/`
**Components**: `src/lib/components/shop/`

## Responsibilities

- Boutique: browse and purchase association products.
- Online checkout (Lydia, shown as "Paiement Canari") for products and paid forms; cash for forms that allow it.
- Purchase history.

**Stripe left the product on 2026-10-07**: what it did, what was removed and the names kept for
rollback are in [stripe-archive](../../stripe-archive.md). Saved cards left with it - Lydia has no
saved methods, so every purchase is its own interactive request.

## Which payment provider is live

A `PaymentProvider` interface (`apps/core-service/src/payment/payment-provider.interface.ts`) sits
between `PaymentService` and the processor. The ids are `'lydia' | 'disabled'`; the implementations
are `lydia-payment-provider.ts` and `disabled-payment-provider.ts`.

Which one is active is a **platform admin setting read from Postgres per call**, not an environment
variable and not a startup decision - flipping it in `/admin/platform` takes effect with no deploy and
no restart. **The default is `disabled`** (migration `011_platform_config_drop_stripe.sql` moved a
stored `stripe` there). The frontend asks **`GET /api/payments/provider`** which is live and renders
the matching onboarding: Lydia needs the club's legal profile collected by Canari and posted to
`business/create`.

Lydia has no live status-poll endpoint, no customer object and no saved methods: the flows that do
not map onto it were removed rather than faked. The provider mapping and the credentials are in
[lydia-api](../../lydia-api.md).

**Which Lydia the credentials address is `LYDIA_ENV`, and each estate sets it differently (2026-10-23).**
`lydia-payment-provider.ts` trims and lowercases the value and uses `https://lydia-app.com` only when
it reads `production`; anything else (a typo included) is the homologation sandbox. Production renders
it from the GitHub secret `LYDIA_ENV` (manifest row `required`); **`render-env.sh` accepts only
`production` for the production estate (user, 2026-10-23)** and refuses a deploy without it or with
any other word, so pointing production at the sandbox takes a deliberate edit of `allowed_values()` in
a pull request, never a secret typed by hand. **When it is checked matters:** on a stable, `serve-prod`
runs only after BOTH stores took the version (`release.yml`: it `needs` `android` and `ios`), so a
missing or mistyped secret found by the render would surface AFTER the store submission. The release
`preflight` job therefore checks the secret is exactly `production` for a stable, before anything is
published (the value is never printed; the render stays the second guard). Until that row existed, production's `.env` kept
`infrastructure/.env.example`'s `homologation` - the compose default `${LYDIA_ENV:-production}` never
applies, because the template always sets the key. Dev skips the row and pins `LYDIA_ENV: homologation`
as a literal in `docker-compose.dev.yml`, with the sandbox pair in `DEV_LYDIA_*`
([dev-environment](../../infrastructure/dev-environment.md)). A LOCAL estate built from a production
dump gets `LYDIA_ENV=homologation` and EMPTY Provider tokens (`env-from-prod.sh`): production's pair
moves real money and must not sit on a laptop.

**What this does and does not decide.** The platform setting above (`payment_provider`) already read
`lydia` in production before this change, so it never kept production inert: the sandbox base URL did
(a request issued there moves no money). With `LYDIA_ENV=production` and the production pair, an
association whose Business is linked and validated takes real payments, and the setting STAYS `lydia`
(user, 2026-10-23).

**Rolling back to a release BEFORE this one is a trap.** An older `render-env.sh` and manifest do not
know `LYDIA_ENV`, and the older `verify-secrets` does not check it, so the rollback deploy re-renders the
template's `homologation` and the core addresses the sandbox with the production tokens, in silence.
After such a rollback: set `LYDIA_ENV=production` in the production `.env` and recreate the core-service
by hand (the container alone, through the compose file the deploy uses). The same recreate with
`LYDIA_ENV=homologation` is the way back to the sandbox, where the production pair then fails loudly
with Lydia's "Provider inconnu" (code 104) instead of moving money.

GitHub masks the word `production` in the logs of a run that reads this secret, because it is a
secret: expect `***` where the value would print; the render's error line names the key and the
accepted word, not the value.

## Where a provider's name may appear, and where it may not

**A provider's name is true in exactly one layer.** The message catalogue says "prestataire de
paiement" / "payment provider"; the neutral contract (`ConnectAccountStatusResponse`) lives in the
interface; log tags on shared paths are `[Payments]`. The names deliberately kept (the two columns that hold the
live Lydia references, the return-URL placeholder) are listed with
their reasons in [stripe-archive](../../stripe-archive.md#the-names-that-outlived-the-processor---what-2026-10-09-renamed-and-what-stays).
`PayoutFeeHint.svelte` shows the estimate only once `GET /api/payments/provider` has answered
`lydia`, with the fees a global admin entered as the platform's Lydia contract terms, VAT included
([lydia-contract-flux](../../lydia-contract-flux.md#the-payout-estimate)).

## Product purchase flow

```
/shop or /associations/:id (boutique tab)
  -> GET /api/associations/:id/products
  -> User clicks "Buy"
  -> POST /api/associations/:id/products/:productId/checkout
     -> social-service settles the buyer's previous OPEN attempt, checks "already purchased",
        writes a product_checkouts row, then core-service creates the Lydia request
        (order_ref product:<productId>:<checkoutId>)
  -> Redirect to the Lydia page
  -> On return (success OR fail URL): /shop?checkout_id&association_id&productId
     -> POST .../products/:productId/checkouts/:checkoutId/confirm, polled while open
  -> And Lydia's confirm callback (core-service, verified with the Business key): a trigger on the
     attempt its order_ref names, read at Lydia the same way
```

The whole mechanism is [below](#a-product-checkout-is-a-row-one-per-attempt-2026-10-21).

## Components

| Component | Role |
|---|---|
| `shop/ProductCard.svelte`, `shop/MembershipCard.svelte`, `shop/ProductPrice.svelte` | A non-tier product card; ONE membership card with a row per tier still offered (`$lib/shop/productCards.ts`'s `offeredTiers`, a thin wrapper over the ONE pricing decision in `$lib/pricing/viewerPrice.ts`: the held tier and lower ones are not offered, the association's cotisations being disabled hides the whole card behind its reason, and the highest-tier holder gets no card at all). `ProductPrice.svelte` reads `viewerPrice.ts`'s `preferentialPriceLabel`/`fullPriceLabel` (the server's `viewerDueCents`, through `formatAmount` - Intl, never `toFixed`); a technical name such as `balance_topup` is replaced by a localized type label (`productDisplayName`). The paid return banner names a top-up or a membership by the product type; the confirm answer carries no amount and no delivery state, so a top-up says the credit follows |
| `shop/ProductPurchaseButton.svelte` | Buy button with loading state and success toast |

## Routes

| Route | Description |
|---|---|
| `/shop` | Global boutique (all associations' products) |
| `/shop/[productId]` | Product detail |

## Key API endpoints (core-service)

| Endpoint | Description |
|---|---|
| `POST /api/payments/create-checkout-session` | Checkout for forms |
| `POST /api/associations/:id/products/:productId/checkout` | Checkout for products |
| `POST /api/payments/lydia-request-callback` | Lydia's own confirmation |
| `POST /api/payments/request-state` | Internal secret only. A request's state at Lydia, by its `request_uuid` (or a boutique attempt's order_ref) and the Business's vendor token |
| `POST /api/forms/submissions/:id/confirm-payment` (social-service) | Submitter or manager. Reads the row's OWN request at Lydia and records it if paid |
| `POST /api/associations/:id/products/:productId/checkouts/:checkoutId/confirm` (social-service) | The buyer only. Reads the attempt's OWN request at Lydia and records it if paid |

**A form payment is confirmed by Lydia's answer about the row's OWN request, read on either of two
triggers: the callback, verified with the association's Business key, and the payer's return**
([what confirms a payment](#what-confirms-a-payment-2026-10-16)). The callback fires whether or not
the buyer's browser returns; the return page polls `confirm-payment`. Both read the request the row
stored and record it only if Lydia answers paid. `verify-session` and `cancel-session` were meant to be that return
path and never worked - they took the submission from an `order_ref` `request/state` does not echo
([below](#what-requeststate-answers-and-what-it-does-not-2026-10-15)) - and were deleted on
2026-10-15. Repair a payment the callback missed through `confirm-payment`, never by an
`UPDATE`: `markPaid` in social-service writes the submission status, the cotisation tier
(`user_tags`, when the form sets `grantsCotisation`) and the `purchase_records` row, and a hand-written
update produces only the first. The 2026-08 Stripe webhook that never verified under bun is told in
[stripe-archive](../../stripe-archive.md#what-it-did).

## Payment delegation (parent-association routing)

An association that has no payment account of its own (or simply wants a parent to collect
on its behalf) can **delegate** its online payments to a **parent association**. When approved,
**all** of the child's online payments - shop products, paid forms, paid posts - are charged onto
the parent's payment account instead. The child keeps its own "association" identity in the
UI (never renamed to "club"); only the money destination changes.

### Model

Two dedicated fields on the association entity, kept distinct from the lists-only
`parentAssociationId` (which is about org ownership, not money):

| Field | Meaning |
|---|---|
| `paymentParentAssociationId` | The parent that receives this association's payments (`null` = none) |
| `paymentDelegationStatus` | `pending` (awaiting parent approval), `approved` (routing live), or `null` |

Constraints (enforced server-side in `associations.service.ts`):

- **Parent must approve - and only ITS OWN managers may** (owner, 2026-11-02). A request lands as
  `pending`; it is accepted only by a holder of `MANAGE_PRODUCTS` ON THE RECEIVER (read with
  `mayAct(..., { withoutGoverningBde: true })`, so a BDE governing the receiver does not count) or by
  the platform administrator. Anyone else gets `403 DELEGATION_ACCEPT_RECEIVER_ONLY`. **Rejecting
  and revoking follow the same rule** (owner review of #2967, 2026-11-03):
  `403 DELEGATION_REVOKE_RECEIVER_ONLY` for anyone else, a governing BDE included. The child itself
  still CANCELS its own delegation (`DELETE :id/payment-delegation`) through its own managers.
- **Every acceptance is recorded.** The same transaction that writes `approved` inserts a row in
  `payment_delegation_acceptances` (migration 125: child, receiver, `acceptedByUserId`, `acceptedAs`
  = `member` | `platform-admin`, `acceptedAt` from the database clock, and
  `accepterGoverningSuperAdmin`), append-only, logged `[AUDIT]`. The accepting account id is
  anonymised at account erasure (Art. 30 register, C8).
- **A governing BDE that granted itself the shop right is recorded, not refused.** A BDE super-admin
  may give itself `MANAGE_PRODUCTS` in the receiver's own roster and accept as a `member`. A member
  row keeps no provenance of who granted its bits (if #2949 adds one, the record should read it
  instead), so the acceptance records whether the accepter governed the receiver at that moment
  (`isAssociationSuperAdminOf`), and a WARN says so. Decided on review, reversible: the grants
  themselves are audited separately.
- **A list collects ONLY this way.** A list holds no Lydia account of its own
  (`LIST_NO_OWN_LYDIA_ACCOUNT`) and may sell only while its delegation is APPROVED
  (`mayCollect`, `LIST_DELEGATE_REQUIRED` otherwise). The receiver may be ANY association whose Lydia
  is ready - not necessarily the list's BDE. A list or an institution can never be a receiver, and an
  institution never delegates (it sells nothing). See [associations](associations.md#what-a-list-and-an-institution-manage-owner-2026-10-31).
- **On the CHILD side, a governing BDE acts for the list - intended** (owner, 2026-11-03).
  Requesting, re-pointing and cancelling a list's delegation read `MANAGE_PRODUCTS` on the list
  through `mayAct` WITH the BDE tier, so the BDE super-admin governing the list may do all three.
  Only the RECEIVER side (accept, reject, revoke) excludes the governing BDE, because the account
  is the receiver's, not the list's.
- **A list with no shop manager: the BDE grants the right, no backfill** (owner, 2026-11-03).
  Measured on production that day: 32 of 44 lists have no member holding `MANAGE_PRODUCTS` (bit
  256). The owner says those lists are empty, so no migration grants it. When such a list wants to
  collect, its governing BDE super-admin - or the platform admin - grants `MANAGE_PRODUCTS` to one
  of its members (or requests the delegation itself, above). The list's own managers CANNOT grant
  it: the grant ceiling (#2949) lets an ordinary `MANAGE_MEMBERS` holder write only the flags its
  own row holds ([association-permissions](../../association-permissions.md#the-grant-ceiling-who-may-write-which-bits-2026-11-02)).
- **Explicit + always to parent.** Once `approved`, every payment routes to the parent even if the
  child also has its own payment account.
- **One level only.** A parent that itself delegates cannot be chosen as a parent (no chains), and
  an association that already receives delegated payments cannot delegate its own. **The request
  checks this before any lock**, so two crossed requests (A asks B while B asks C) both pass; **the
  acceptance checks it again, inside its transaction and under its locks** (review of #2967): a
  receiver with any link of its own (pending or approved), or a requester already receiving an
  APPROVED delegation, is refused `409 DELEGATION_CHAIN_REFUSED`, logged `[DELEGATION] acceptance
  refused, it would make a chain`. Two crossed acceptances meet on B's row (FOR SHARE as the
  receiver, FOR UPDATE as the requester), so the later one reads the earlier's commit
  (`payment-delegation.integration.spec.ts`, both orders).
- **Fails closed.** If a delegating child's parent can't be loaded, or the parent has not finished
  payment onboarding, payments are treated as *not ready* rather than falling back to the child.

### Pause and resume, when the receiver stops collecting (owner, 2026-11-02)

When the receiver REVOKES an approved delegation (`rejectPaymentDelegation`), when the child CANCELS
one, or when the receiver LOSES its Lydia (`setLydiaReadiness` to not-ready, or `clearLydiaAccount`
by the platform admin), the stranded child's on-sale products are withheld in the SAME transaction
(`isActive = false, activationWithheld = true`; a product a manager had already taken off sale is
left alone). A child whose own account is ready is not stranded and is not touched - and a LIST is
never such a child: `resolvePaymentTarget` resolves a non-delegating list NOT ready whatever
`lydiaAccountId` an old row carries (`holdsOwnAccount`, read from `TYPE_EXCLUDED_FLAGS`), and the
release reads the same answer. Paid forms need no write: `paymentsPaused` is DERIVED on every read
(`forms.service`: the form charges by `chargesMoney` - the ONE predicate, which counts a choice
option's supplement - and `collectsNow` is false), and the respondent page holds an online submit
with `form_view_payments_paused_note`. A paused list may still EDIT its products: only putting one on
sale or changing what it charges is refused (`productUpdateCollects`).

**The managers are told by their OWN notices** (owner review of #2967, 2026-11-03), NOT behind
`LYDIA_PAYMENTS_NOTIFICATIONS_ENABLED`: `delegation_revoked` (the receiver ended it),
`delegation_receiver_not_ready` (the receiver's Lydia was reverted or unlinked) and
`delegation_resumed`, written by `LydiaPaymentsNotifier.tellDelegation` to the child's own
`MANAGE_PRODUCTS` holders, with a push (`delegationNoticeContent`, the native strings of both
platforms) and a row that opens the child's delegation section. **An entity is told exactly when
its COLLECTING changes**, never on a product count (a list selling through paid forms only has none
to withhold, and stops all the same): `collectsThrough` before and after a revoke or an acceptance,
and every approved delegate on the receiver's readiness TRANSITION (a replay changes nobody) or on
the unlink of a Business that was ready. Rejecting a pending request, or a child that collects on its
own ready account, tells nobody. A client older than the release carrying them draws the neutral
unknown-type row ([legacy-compatibility](../../legacy-compatibility.md)).

Everything RESUMES **in the same transaction** as what made it possible: a new acceptance releases
the child's products inside `approvePaymentDelegation`, and a receiver ready again releases its own
and its approved delegates' inside `setLydiaReadiness` (replays included), so a commit never leaves a
product withheld and no release after it is owed. **The delegates are read SHARE-locked**
(`approvedDelegateIds`, `FOR SHARE` in id order): a revoke, a cancel or a move locks the child FOR
UPDATE, so it either commits before the read - and the child is no longer a delegate - or waits for
the readiness to commit and then withholds what was released. Without it a revoke committing between
the read and the release re-opened a paused list's products for good; an integration row interleaves
the two on two connections and fails without the lock. Every caller holds the receiver's lock
first, as the approval does, so the lock order is the same everywhere. After an unlink the link stays `approved`: the
products wait withheld until the receiver is ready, or until the child picks another receiver.

Proven against PostgreSQL in `associations/payment-delegation.integration.spec.ts` (accept refused to
a BDE, revoke refused to a BDE, recorded for the treasurer, the admin and a governing member,
purchase routed to the receiver, revoke and unlink pausing, resume in the acceptance's and the
readiness's own transaction, a stale list account never ready) and
`refunds/refunds.integration.spec.ts` (below).

### Who refunds a delegate's payment: the account that TOOK it (owner review of #2967, 2026-11-03)

A refund belongs to the association whose Lydia Business TOOK the payment - the paid checkout's
`vendorToken`, or the form answer's `lydiaVendorToken`, compared with the refunder's own
`lydiaAccountId` - never to whoever the delegation points at NOW. After a revoke the former receiver
still holds the money and still refunds it; a new receiver, which never took it, gets the 404 any
stranger gets. The spec approves, pays, moves the delegation to a new receiver, then refunds from the
former one and is refused from the new one - a boutique payment and a form answer alike.

**A form request in flight follows the same fact.** Every read, cancel and callback check of an
issued form request uses the Business it was ISSUED to (`requestAccountOf`, the row's
`lydiaVendorToken`), never the form's payee resolved now: the verified callback (`isCallbackPayee`),
the payer's return (`confirmPayment`), the retry's cancel (`settleOpenRequest`) and the sweep
(`LydiaReconciliationService.reconcileSubmission`). Reading the payee now lost the payment of a list
whose delegation was revoked or moved within the request's lifetime: the money at A, A's callback
refused, the answer expired unpaid with no purchase record. A row with request ids and no account
predates migration 120 and is not read with another Business's key - it is said at WARN and left.
`forms/form-order-ref.integration.spec.ts` issues on A, revokes (and, separately, moves to B), then
records A's callback and refuses B's.

**The refund button is on the receiver's own screen.** An approved child's rows in the delegation
section (`EditDelegationTab`, expanded) draw the same refund cell as the purchases list
(`PurchaseRefundCell`, shared with `EditAchatsTab`: state, "Rembourser", the check and the dialogs). The
standings come from `GET /associations/:id/payment-delegation/children/:childId/refunds`
(`RefundsService.describeDelegated`, `:id` the RECEIVER): `MANAGE_PAYOUT_ACCOUNT` of the receiver, like
every refund route (a 403 hides the controls, never the rows), and only the child's payments whose
vendor token is one the receiver holds now - the same fact `refund` checks, so a new receiver reads
nothing and a payment the child's own Business took has no button. The refund itself is the existing
`POST /associations/:receiver/purchases/:id/refunds`; no permission was widened. Proven in
`refunds.service.spec.ts` (took-by scope, new receiver empty), `refunds.controller.spec.ts` (the right is
asked of the receiver first), `refunds.integration.spec.ts` (after a revoke) and
`EditDelegationTab.svelte.test.ts` (drawn, hidden on 403, hidden without a standing).
A FORMER receiver (delegation revoked) no longer lists the child in this section, so it reaches the
payments it still holds only through the API; showing them there is not done.

### Routing decision point

`resolvePaymentTarget(asso, parent)` in
`apps/social-service/src/associations/payment-delegation.util.ts` is the **single** pure function
that decides where a payment goes. Every payment path in social-service
(`products.service` checkout/charge/`isActive`, `forms.service`, `posts.controller` paid posts)
resolves its payment account through it, so routing stays consistent. core-service just executes the
charge against whatever `connectAccountId` it is handed (a historic wire name now holding the Lydia account).

The purchase record still carries the **child's** `associationId`, so the Canari DB remains the
accounting source of truth even though the money lands in the parent's account.

### Parent accounting access

Approving a child grants the parent read access to that child's accounting (purchase records + paid
form payments), including an `.xlsx` export. These are **parent-scoped** endpoints: the route id is
the parent (so the existing `MANAGE_PRODUCTS` guard proves parent-admin), then
`childAccountingScope` says what it may read: everything while the delegation to it is approved, and
once it ended, **the payments its own Business took** (`purchaseIdsTakenBy`) - the ones it still
holds and refunds. The parent does **not** get the child's payment dashboard or balance.

### UI

`/associations/[slug]/edit` and `/lists/[slug]/edit` -> **Delegation** tab (`edit/EditDelegationTab.svelte`, gated on
`MANAGE_PRODUCTS`). One component, two sections:

- **Club-side** - pick a parent association, request delegation, and see status (`pending` /
  `approved`, with a warning if the parent isn't payment-ready) or cancel.
- **Parent-side** (never drawn for a list, which cannot receive) - incoming request queue: approve/reject pending requests, revoke approved ones,
  and expand an approved child to view its accounting table + export button (reuses the "Achats"
  purchase-row layout).

### The receiver is told of a request (owner, 2026-12-01, migration 191)

A request waited in the receiver's delegation tab with nobody told. The owner's answer, "Oui,
sobrement" ([decisions](../../decisions/owner-decisions-of-2026-12-01.md)):

- **One bell row per request** (`delegation_requested`), to the RECEIVER's members whose OWN rights
  carry `MANAGE_PRODUCTS` (the right that answers it), actor `system` / `Canari`, the requester's name
  as text, `meta {childId, requestedAt}`; a tap opens the receiver's delegation section. **No push.**
- **A request's identity is `associations."paymentDelegationRequestedAt"`**, stamped by
  `requestPaymentDelegation` in the same transaction as the request and its rows
  (`delegation-request-notice.ts`): the same request sent again is not told twice, a request moved to
  another receiver is a new one. Cancel and reject clear the stamp.
- **It leaves when the request does**: the bell gate draws the row only while the child is still
  pending to that receiver with the SAME stamp, and the reader still holds `MANAGE_PRODUCTS` there -
  accepted, refused, cancelled or moved, it is gone.
- **The requests pending before migration 191 are told once** by the daily 09:30 sweep
  (`PaymentQueueNoticeScheduler`): it claims each pending request whose stamp is NULL
  (`claimUntoldDelegationRequest`, `FOR UPDATE SKIP LOCKED`) and tells it; a request an older image
  wrote during the rolling deploy is caught the same way. Idempotent from the stamp, never a clock.
- **A receiver with nobody holding `MANAGE_PRODUCTS`** is said at WARN: the request is stamped, nobody
  is told.
- **Floor** `1.8.5`. **Tests**: `associations.service.delegation.spec.ts` (told once, a moved request is
  new), `payment-delegation.integration.spec.ts` and `payment-queue-notices.integration.spec.ts` on
  PostgreSQL (told and named; cleared by accept, replace and cancel; the backfill once over repeated and
  concurrent sweeps; nothing for a told or approved request; the WARN).

### Endpoints (social-service, all `MANAGE_PRODUCTS`)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/associations/:id/payment-delegation` | This association's delegation state |
| POST | `/api/associations/:id/payment-delegation` | Request delegation to `{ parentAssociationId }` |
| DELETE | `/api/associations/:id/payment-delegation` | Cancel own delegation (pending or approved) |
| GET | `/api/associations/:id/payment-delegation/children` | Parent's request queue (pending + approved) |
| POST | `/api/associations/:id/payment-delegation/children/:childId/approve` | Approve a child (parent must be payment-ready; the receiver's own `MANAGE_PRODUCTS` holder or the platform admin only; recorded) |
| POST | `/api/associations/:id/payment-delegation/children/:childId/reject` | Reject/revoke a child |
| GET | `/api/associations/:id/payment-delegation/children/:childId/purchases` | Read a delegated child's purchases |
| GET | `/api/associations/:id/payment-delegation/children/:childId/purchases/export` | Child's purchases as `.xlsx` |
| GET | `/api/associations/:id/purchases/export` | Own purchases as `.xlsx` |

## See also

- [../../lydia-api.md](../../lydia-api.md) - the Lydia API reference: credentials, calls, states, callbacks, what is measured and what is not.
- [associations.md](associations.md) - association model, permission flags, admin panel tabs.
- [../../cotisations.md](../../cotisations.md) - membership dues (also routed through the online payment).
- [admin.md](admin.md) - platform admin surfaces (Cercle top-ups).

## The payer types an e-mail, and Lydia bounds the amount (2026-10-05)

Lydia's `request/do` sends the payment request to a **recipient**, and Canari stores no e-mail
address (the OIDC sign-in carries none). So the payer types one at payment: `PayerEmailPrompt` opens
from the boutique button and the form page ONLY when `GET /api/payments/provider` says `lydia`, the
address travels as `payerEmail` (social-service -> `POST /api/payments/create-checkout-session`),
core-service turns it into the provider's `payerRecipient`, and nothing keeps it. A malformed one is
refused before any provider call. The recipient is NOT an invoice address: Canari issues no invoices.
A GUEST on a public form (no account, WP-P1) types it the same way, through the same prompt, and it
is the guest's only contact with the payment: it is forwarded once and stored nowhere (decision PP2).

**OWED MEASUREMENT (2026-10-22): whether Lydia writes to the recipient of a `request/do` on its
own, and which documented field turns that off.** `request/do` sends no notification field today,
so Lydia's default applies, and nothing here has measured that default. It matters most for a
public form's guest (`forms.md`), whose recipient is typed on a public page and verified by no
one. No field is added until it is measured: on homologation, once the dev Business is relinked
(owed by the user), send one request per candidate value to an inbox someone watches, and record
here what arrived. Until then, a guest's payment request may reach the typed address from Lydia.

**The prompt and `PaymentModal` are portalled to `body` and take their z-index from the overlay stack (2026-10-07; a fixed modal rung until 2026-11-13).** Both
were written in place at a raw `z-50`. The form page renders them inside `.page-scroll-wrap`, whose
`will-change: transform` makes it the containing block and a stacking context
([the layer ladder](../../../../frontend/src/app.css)): the "fixed" overlay was laid out against the
wrapper, so it started under the banner and scrolled away with the form (measured on dev's CSS at
390 px: overlay top `84`, then `-316` after a 400 px scroll), and the form's sticky submit bar, also
`z-50` and written later in the tree, painted over the hint, the field and its own "save a card"
link. `layerLadder.test.ts` now treats `data-keyboard-aware-overlay` as what it is - a window-covering
layer - and fails one that is not portalled or carries no named rung.

Lydia confirmed on 2026-10-04 that a request must be between **0,50 EUR and 1000 EUR**;
`LydiaPaymentProvider.createCheckoutSession` refuses anything outside it instead of letting Lydia
answer. The refusal is TYPED: `code: AMOUNT_OUT_OF_RANGE` with `minCents` / `maxCents`, the same
shape a shop product's own free-amount bounds answer, and social-service refuses a form total outside
the range before calling core, with the same answer. The range lives in two constants that share no
package - `LYDIA_MIN/MAX_AMOUNT_CENTS` (core) and `PROVIDER_MIN/MAX_AMOUNT_CENTS` (social,
`core-payment-error.ts`) - and both apps' specs assert them against
`libs/contracts/payment-amount-range.json`, so they cannot drift. Every frontend refusal builder
reads the bounds through `amountBoundsOf` (`associations/api.ts`), and `providerRefusalMessage`
words them in the reader's locale (`formatAmount`), never echoing the server's English. A shop
product's free amount (`customAmountCents`) and a manager's cash grant go through ONE bounds check
(`assertWithinCustomBounds`, `products.service.ts`); the checkout body is typed inline and so never
validated by the pipe, which is why `wholeCentsOf` refuses anything but a non-negative safe integer
at the controller (`AMOUNT_INVALID`) - `5000.5` used to be charged rounded and recorded as sent. **A product is refused at the SAVE, typed, when it cannot be bought**
(`product-save-rules.ts`, called by `ProductsService.create` and `update`): a product with no fixed
`amountCents`, no free amount and no `priceMatrix` answers 400 `PRODUCT_HAS_NO_PRICE` (its checkout
used to answer a bare 400 with no log), and a free-amount bound outside the payable range answers 400
`AMOUNT_OUT_OF_RANGE` carrying that range - a bound the provider would refuse at checkout for an amount
the product itself allowed. Membership tiers are outside the first rule (their own rank,
`rankPriceCents`). An update refuses only the TRANSITION from priced to unpriced, judged on the merged
result against the stored row (the editor's settings save always sends `priceMatrix`, null without a
grid, so a product saved unpriced before the rule stays editable); a bound is judged only when the
request sets it. The editor words both in the manager's locale
(`membersOnlySaveRefusalMessage`: `admin_product_has_no_price`, `admin_product_bounds_not_payable`).
In homologation the payer page offers a card form and, at its end, buttons to
choose the final status - a real card is refused at the 3-D Secure step, so never type one there.

## Where Lydia sends the payer back (2026-10-05)

Stripe used to replace `{CHECKOUT_SESSION_ID}` in a return URL; **Lydia does not**, so a
paid form's page received the literal braces, `verify-session` refused it and the screen said
"payment not found" while the signed callback had in fact marked the submission paid. For Lydia,
`forms.service.ts` now swaps that placeholder for `submission_id=<id>` (the id exists before the
request does), the success page asks the submission and keeps asking while it is `pending` (the
callback may land after the redirect; `paymentReturnVerdict` is the one rule, at most 10 reads 3 s
apart, then an honest "awaiting confirmation" instead of an error), and the cancel page cancels that
pending submission. Since 2026-10-15 each of those reads is `confirm-payment`, which also asks
Lydia about the row's own request, so a payment whose callback was lost is confirmed while the payer
looks; the cancel page shows a paid answer as paid and a still-open request as such
([forms](forms.md#an-online-payment-holds-its-seat-for-30-minutes-and-a-late-one-is-decided-from-the-row-2026-10-15)).
The boutique has the same shape since 2026-10-21: its return URLs carry the attempt
(`checkout_id`), and the shop page asks about it
([below](#a-product-checkout-is-a-row-one-per-attempt-2026-10-21)).

**A GUEST comes back elsewhere (WP-P2, 2026-10-22).** A guest on a public form has no session for
`/forms/success` to authorise, and a submission id is no proof. Its request is created with
`/f/:formId/receipt?receipt=<random>` as both return URLs, and that page confirms through
`POST /api/public/forms/receipts/confirm`, which finds the row by the receipt's SHA-256 and runs the
same `confirmPayment` - Lydia read about the row's own request, server to server. The verified
callback settles a guest row exactly as a member's ([forms](forms.md#the-guests-return-from-lydia-a-receipt-not-an-id-wp-p2---a-security-surface)).

**Not verified, and owed to Lydia or a phone**: whether Lydia appends parameters to
`browser_success_url`, whether it accepts the `fr.emse.canari://` deep link the phone app sends,
and the mobile deep-link branch itself (`hooks.client.ts` reads `submission_id` now). A return URL
you see in a test is the one the request was created with: a link made by hand with `/ok` and
`/ko` returns there, which is how a test once ended on `/ko`.

## What `request/state` answers, and what it does not (2026-10-15)

Measured from inside `canari-dev-core-service-1` with the dev estate's HOMOLOGATION provider token
and the "Les Rootz" homologation Business, against `homologation.lydia-app.com` only (tokens and
signatures redacted). One request, `request_id 12115506`, created with `order_ref` set and
`expire_time 3600`, then read four ways while open:

| `request/state` called with | Answer |
|---|---|
| `request_uuid` only (what `retrieveSession` sent) | `{state: "0", used_ease_of_payment: "unknown"}` |
| `request_uuid` + `provider_token` | the same |
| `request_uuid` + `vendor_token` | the same **plus `signature`** (32 characters) |
| `request_id` + `vendor_token` | the same as the line above |

- **The vendor token is not what lets the call through: it is what makes Lydia sign the answer.**
  The state is readable with the uuid alone.
- **No variant echoes `order_ref`**, although `request/do` echoed it back on creation. So the
  answer cannot say which submission it is about: the caller must already know, which is why
  `confirm-payment` reads by the uuid its own row stored, and why `verify-session` (which expected
  the `order_ref` there) could never name a submission and was deleted.
- **`request_uuid` is 32 hex digits, no dash** (`077f2efc...`). `payments/request-state` validated
  it as the dashed RFC 4122 shape and refused every real one until this was measured.

- **The answer carries no amount**, so `confirm-payment` trusts that the request it reads is the
  one the row stored at issue time (its own uuid, never the client's) and that its amount is the
  one `request/do` was sent. **Its `signature` is not verified on this path**: the answer is read
  server to server over TLS from Lydia's own host. (Since 2026-10-27 Lydia's documentation is read:
  the signature covers the amount and the id read, not the state, and the reconciliation sweep
  verifies it - [lydia-api](../../lydia-api.md#requeststate---read-a-request).)

**State 1 (paid) and state 5 (declined by the payer) were measured on dev, sandbox, on
2026-10-21**: `1` is a paid request, `5` a payer's decline, which sends NO callback and ends on
Lydia's own error page with no link back. `LYDIA_REQUEST_STATES` classifies 0 / 1 / 5 / 6 as `open`
/ `paid` / `declined` / `cancelled-or-expired`, and any other code as `unknown` (never paid, never
settled). A `declined` request is final: a retry settles it and issues a new one, and
`confirm-payment` releases the answer so the payer can retry
([forms](forms.md#a-declined-payment-releases-the-answer-2026-10-21)). Before that it read as an
unmeasured `other`, and a retry refused with `PREVIOUS_PAYMENT_OPEN` until the hold ended. A boutique attempt closes as `declined` on it, and its buyer can start a new one. On a PAID request `request/cancel` answers error 2 and the request stays paid (measured
2026-10-23); on a DECLINED one it is still not measured (the state read after an error 2 is what makes
either harmless). Request `12115506` was left open on the sandbox; it
expires on its own (`expire_time 3600`).

## Which onboarding flag a screen reads (2026-10-03)

Stripe and Lydia kept independent account ids and `*OnboardingComplete` flags (migration 037; the Stripe pair is dropped by the held migration 177), so
"is this association ready" is a question about the ACTIVE provider. `isPaymentAccountReady(asso,
provider)` in `lib/associations/api.ts` is the one answer; the provider comes from
`activePaymentProvider.svelte.ts` (fetched once, `null` until known and on failure - which reads as
not ready and logs at error level, never as another provider). The edit page's boutique/forms warnings, the
paid-form recipient gate and the delegation tab all read it; before, they read the Stripe-era flag only
and a Lydia association whose flag was `true` in the database still showed as incomplete. The Lydia
card shows Pending until `lydiaOnboardingComplete` is true, then Active (nothing sets it
automatically yet - see the core-service page).

**Manual validation.** A GLOBAL ADMIN sees "Valider l'onboarding" on the Lydia card while the flag is
false (`POST /api/payments/complete-lydia-account/:associationId`, `NginxAuthGuard` +
`GlobalAdminGuard`, refused without a linked Lydia account). It calls social-service's existing
`lydia-complete`, which also releases withheld products. Not open to the club's own managers: they
would be declaring their own account ready. Removal of Lydia (`disconnect`) resets it.
**Removal is the global admin's too** (owner, 2026-11-02): `POST /api/payments/disconnect-lydia-account/:associationId`
runs `NginxAuthGuard` + `GlobalAdminGuard` (403 otherwise), and the screen draws "Retirer Lydia" only when
`lydiaEnrolmentView(...).adminCanDisconnect` - no empty button row for a manager. A club that wants its
Business unlinked asks a platform administrator.

## The platform can declare payments DISABLED (2026-10-05)

`platform_config.payment_provider` takes the value `disabled` (admin platform page, "Paiements
desactives"; `VARCHAR(16)` holds it, no migration). Core-service answers it with
`DisabledPaymentProvider`: `isConfigured()` is false, so every route gated on it gives its existing
"not configured" answer, and anything that reaches the provider anyway fails with a 400,
`Payments are disabled on this platform`. `GET /api/payments/provider` returns `{provider:'disabled'}`.

It is NOT a kill switch for money already moving: the Lydia request callback
verifies with its own secret, independent of the active provider, so a payment in flight still
completes. Social-service's `fetchActivePaymentProvider` returns the real value (it used to map
anything but `lydia` to `stripe`, and now rejects `stripe` as unknown), and `resolvePaymentTarget` resolves `disabled` to not ready with no
account id - a ready Lydia account, delegated or not, never routes. The client agrees:
`isPaymentAccountReady` is false, the association payments card shows the existing "no provider
configured" line instead of an onboarding flow, and `PayoutFeeHint` renders nothing.

## A provider-specific card waits for the provider (2026-10-07)

Found on dev `v1.1.2-alpha.1`: a direct load of `/associations/<slug>/edit?section=payments` (since 2026-12-09 the loader redirects it to `shop`, and the Lydia card lives in the `collection` section, [five groups](../section-navigation.md#the-settings-hub-in-five-groups-owner-2026-12-09)) drew the
old Stripe "Configurer les paiements" card on a Lydia platform, and its button got a 400 from
`/api/payments/onboarding`. The edit page held its OWN `activePaymentProvider` initialised to
`'stripe'` and fetched it only on a click of the tab, so a deep link (no click) never fetched it, and
a failed fetch fell back to `'stripe'` too. Both are the fallback `CLAUDE.md` forbids.

- The page now reads the shared store (`activePaymentProvider.svelte.ts`) like every other screen,
  and starts the load on mount. `current` is `null` until known; `failed` separates "loading" from
  "the fetch failed" (`activePaymentProvider.test.ts` pins the three states).
- Payments card (now the `collection` section): `null` + not failed draws a loading line, `null` + failed draws a visible error with a
  retry button, and only a KNOWN provider draws its card (`lydia` or `disabled`).
- `onlinePaymentsReady` is false while the provider is unknown.

## Provider copy and refusals are one function each (2026-10-07)

`paymentProviderCopy.ts` (`onlinePaymentCopy`) words the form editor's single online line per KNOWN provider (Lydia =
"Paiement Canari", disabled = unavailable, no wallet or card-network copy); `paymentRefusal.ts` turns a typed `PAYMENT_PROVIDER_REFUSED`
into the one sentence both the shop toast and a paid form's inline error show. Details in
[forms](forms.md#four-defects-found-on-dev-v112-alpha2-2026-10-07).

## Expiry, merchant cancel and the callbacks, measured on the sandbox (2026-10-15)

Measured from inside `canari-dev-core-service-1` with the dev estate's HOMOLOGATION pair
(`DEV_LYDIA_*`, `LYDIA_ENV=homologation` pinned) against `https://homologation.lydia-app.com`, the
base URL hardcoded in the probe. Vendor: the dev homologation Business "Les Rootz" created that
morning. Every request: `0.50 EUR`, recipient `lydia-probe@example.com`, the same fields
`createCheckoutSession` sends, callbacks pointed at dev's `lydia-request-callback`. Tokens, the
vendor token and every `signature`/`sig` value are redacted below.

**`request/do` answers** `{error, request_id, request_uuid, message, mobile_url}`: the numeric
`request_id` (e.g. `12115496`) the callbacks carry IS in the response, beside the `request_uuid`
Canari stores today. `request/state` (`request_uuid` + `vendor_token`) answers
`{state, used_ease_of_payment, signature}` - no expiry date, no `request_id`.

**Expiry - the parameter is `expire_time`, an integer number of SECONDS from creation.**

| `expire_time` sent | Answer | Observed |
|---|---|---|
| absent | `error: "0"` | still `state 0` at the end of the session |
| `60` (created 16:38:50 UTC) | `error: "0"` | `state 6` at 16:40:34; `expire_url` POSTed at 16:40:09 (+79 s) |
| `120` (created 16:43:06) | `error: "0"` | `expire_url` POSTed at 16:46:07 (+181 s), then `state 6` |
| `0` | `error: "0"` | still `state 0` minutes later - `0` is NOT "expire now" |
| `3600`, `604800`, `2592000`, `31536000`, `1792000000` | `error: "0"` each | no upper bound refused; `1792000000` read as a Unix date would be YESTERDAY and the request stayed `state 0`, so the value is a duration, not a timestamp |
| `abc`, `-5`, `2026-10-16 12:00:00` | `error: "1"`, "Format de la date d'expiration incorrect" | the name is recognised and validated |

Expiry fires on what looks like a once-a-minute sweep at or after the deadline (both callbacks at
`:07`-`:09` past the minute), ONE `expire_url` POST each in the window watched, and leaves
`request/state` at **`6`** - the same code a merchant cancel leaves, so `state` alone cannot tell
expired from cancelled; the callback's `outcome` can.

**Merchant cancel - `POST /api/request/cancel.json` with `request_id` (the NUMERIC id) and
`vendor_token`, no signature.**

| Fields sent | Answer |
|---|---|
| `request_uuid` + `vendor_token` | `error: "1"`, "Parametre manquant" |
| `identifier` (numeric or uuid) + `vendor_token` | `error: "1"`, "Parametre manquant" |
| **`request_id` + `vendor_token`** | **`error: "0"`**, then `state 6`, and `cancel_url` POSTed (16:41:31) |
| `request_id` alone, or with `provider_token` instead | `error: "105"`, "Operation not allowed." |
| `request_id` of a request already cancelled, or already expired | `error: "2"`, "Cette transaction a deja ete traitee" |
| unknown `request_id` + `vendor_token` | `error: "105"`, "Operation not allowed." |

So cancelling needs the numeric `request_id`, which Canari does not store today (it keeps
`request_uuid` only), and the target Business's `vendor_token`.

**The callbacks reach dev and our controller REFUSES them before verifying anything.** All three
(`expire` x2, `cancel` x1) arrived from `91.194.60.148` and dev's nginx logged `400 78`. 78 bytes is
exactly `{"message":"Missing request_id or sig","error":"Bad Request","statusCode":400}`
(`webhook.controller.ts`, unlogged since `BadRequestException` is not logged); an `Invalid
signature` answer is 70 bytes and logs an error line, and none was logged. Replaying a forged
callback against dev settles the encoding: `request_id=1&sig=00` form-urlencoded -> `400 70`,
the same as JSON -> `400 70`, but as `multipart/form-data` -> `400 78`, Lydia's exact answer.
core-service parses JSON and urlencoded only, so Lydia most likely POSTs `multipart/form-data`
and `@Body()` is empty. **Consequence: the signature has never been checked, so whether Lydia signs
with the provider's or the Business's private token (the CSM says the Business's) is still unmeasured;
and no confirm/cancel/expire callback can fulfil anything on dev or prod until the body is parsed.**

**Still unknown.** The callback's exact field names and Content-Type (inferred from the 78-byte
answer, not read; nginx logs neither); the signing key; the DEFAULT lifetime when `expire_time` is
absent or `0` - request `12115504` (uuid `2c4c4bb4...`, no `expire_time`) and `12115498`
(`expire_time=0`) were left open on the sandbox, so a `request/state` on them later bounds it;
whether `expire_time` has a ceiling (one year and `1792000000` s were both accepted); whether
an expire/cancel callback is retried after a non-2xx.

### `request/state`, the payer's own cancel, and a callback that is PARSED (2026-10-15, 18:30Z)

Same sandbox, same rules. `request/do` echoes `order_ref` in its answer when one is sent.

| `request/state` fields sent | Answer |
|---|---|
| `request_uuid` alone (what `retrieveSession` sends) | `{state, used_ease_of_payment}` - works, unsigned |
| `request_uuid` + `provider_token` | same, unsigned |
| `request_uuid` + `vendor_token` | `{state, used_ease_of_payment, signature}` |
| `request_id` + `vendor_token`, or `order_ref` + `vendor_token` | same, signed - both lookups find the request |
| unknown `request_uuid`, or unknown `order_ref` | `error: "2"`, "Requete introuvable" |

**No variant ever returns `order_ref`**, so `retrieveSession`'s `metadata` from it is always empty;
`vendor_token` is optional and only adds a `signature`.

**The payer's "annuler la commande" link** (`/collect/cancel?uuid=...` on the payer page) redirects
to `browser_fail_url` and leaves `state 6` - the same code as a merchant cancel and an expiry, not
`5`. It POSTed `cancel_url` at 18:37:02Z, by then on a dev build carrying the multipart parser of the
section below: nginx logged `400 70` and core-service logged `signature verification failed
(outcome=cancel)`. **So the body now parses (`request_id` and `sig` are present) and the PROVIDER
private token does NOT verify Lydia's callback** - consistent with the CSM's "signed with the
Business's token", though a wrong field set in `verifyRequestCallback` would fail the same way; the
field names were not logged, since that log line fires only when fields are missing.

**Not produced that day** (since measured, 2026-10-21: `1` paid, `5` declined, see above): the
state of a PAID request and of a payer decline. A test card (`4111...`) is
refused before any status choice ("ne permet pas l'usage du code de securite 3DSecure",
`/collect/payment-error?code=4`) and the request stays `state 0`; no Lydia sandbox test card is
documented here, and none was guessed further.

## Lydia's callbacks reached `lydia-request-callback` with an EMPTY body (2026-10-15)

Two real calls from Lydia's servers (an `expire` at 16:40Z and a `cancel` at 16:41Z on dev, source
`91.194.60.148`) were answered `400` with the 78-byte `Missing request_id or sig`, and the route
logged nothing: the global parsers read JSON and urlencoded only, so a body of any other type arrives
with no field at all. **The route now reads `multipart/form-data` too** (`NoFilesInterceptor`, which
leaves every other body type alone), and a refusal for missing fields logs the content type and the
FIELD NAMES, never a value - at most 16 names of 32 characters from `[w.-]`, plus the count, because the
sender chooses every name and a newline in one would forge a log line. **The route is public, so
multer is bounded** (16 fields, 4096 bytes each, 16 parts, no file) and the signature comparison is
`timingSafeEqual`. **A callback that fails verification now logs, on the same line, the names it carried
and the names it was verified over** (`verified-over=[request_id,amount,currency,order_ref,vendor_token]`),
because 2026-10-15 measured that the Provider private token does not verify Lydia's callback and a wrong
field SET fails identically to a wrong KEY. **This is a hypothesis about Lydia's body type, not an observation of
it**: the test reproduces the exact symptom without the interceptor, but the next real callback's
log line is what settles it. (Settled on 2026-10-16: the Business's key, over every field but `sig` -
[what confirms a payment](#what-confirms-a-payment-2026-10-16). The `verified-over` list is gone with
the guessed field set.)

## What confirms a payment (2026-10-16)

**Measured on the sandbox, 2026-10-16:** Lydia's `request/do` callback is `multipart/form-data` with
seven fields - `currency`, `request_id`, `amount`, `signed`, `vendor_token`, `order_ref`, `sig` - and
`sig` is `signLydiaParams` (MD5 of the `key=value` pairs sorted by key, joined by `&`, then `&` and the
key) over EVERY received field but `sig`, `signed` included, with the **Business** private token of the
Business that issued the request. The Provider private token never verified one; since enrolment lot
2 it signs `business/addcashier` only (the Responsable, below), and is required in production. The cancel and
expire callbacks were measured; a CONFIRM is not (no payment completes in the sandbox) and is assumed
to come from the same mechanism.

**The verification** (`lydia-callback-verification.ts`, core-service): the signed set is whatever
arrived minus `sig` - not a list the code chooses - and every value must be a string (16 fields, 512
characters each at most). The key is the one of the Business the body's `vendor_token` names - an association's active
`lydiaAccountId`, or the standby Business of a
[historical-account bridge](#a-historical-account-collects-until-the-enrolled-business-is-validated-owner-2026-11-13)
(`HELD_BUSINESSES_SQL`) - asked of social-service over `POST /api/internal/associations/lydia-callback-key`
(`X-Internal-Secret`, `Cache-Control: no-store`, under `/api/internal/`, which no nginx `location`
routes). Resolving the key FROM the body is sound because the signature is the proof: naming a vendor
token is not signing for it. **Every failure is ONE 400 `Invalid
signature`** - unknown association, no key, wrong key, wrong field set, a non-string value - so the
route says nothing about which associations hold a key; the reason (`unsignable-body`,
`no-vendor-token`, `no-key`, `mismatch`) goes to the server log only. Failing to READ the key (social
unreachable, or social without `LYDIA_KEY_ENCRYPTION_SECRET`, which throws rather than answering null)
and failing to APPLY a verified callback (fan-out error, the row's request unreadable at Lydia) are a
503: not a verdict about the callback, and the status Lydia may retry.

**A verified callback is a TRIGGER, never the payment.** For a form, core posts `{ vendorToken,
requestId }` to `internal/forms/submissions/:id/provider-confirm`; social-service first checks the row's
PAYEE account (its form's association, or that association's approved parent, whatever provider is
active) is that `vendorToken` - so an authentic callback of association A naming B's submission in its
`order_ref` settles nothing, logged at ERROR - then reads the row's OWN `request_uuid` at Lydia
(`request/state`, with the verified Business) and calls `markPaid` only if Lydia answers paid. That is
the very settle the payer's return makes (`settleFromProvider`); nothing of the callback's amount or
request id decides a status. A confirm naming a request the row no longer holds is logged at ERROR (a
payment nothing would record). The internal `mark-paid` route is gone. **A cancel or expire callback is
a trigger by the same rule (2026-10-18):** core posts `{ requestId, vendorToken }` to `cancel-pending`,
which acts only on the row's current request AND only if `vendorToken` is its payee, and then reads
that request at Lydia (`settleFromProvider` again): `cancelled-or-expired` (state 6) or `declined` (5) releases the seat, under the row
lock and only while the row still names the request read; `paid` records the payment instead; `open`,
an unmeasured state or a failed read keeps the seat (`unreadable` becomes core's retryable 503). So a
cancel signed with a key the payout manager typed cannot release a seat Lydia still holds open.

**The signature is not canonical, and nothing depends on it being so.** Lydia's scheme joins
`key=value` pairs with `&` and escapes neither, so `{a: '1&b=2'}` and `{a: '1', b: '2'}` sign the same
string: one signed body can be re-split into another with the same digest. That is Lydia's format, not
ours to change, and it costs nothing here because no outcome is decided from a callback's fields - every
one re-reads the row's own request at Lydia. The signed set is built with `Object.fromEntries`, so a
sender-chosen `__proto__` name stays a plain key (the protection of #1946).

**The public route is rate-limited at the edge:** nginx's `lydia_callback` zone, 5 r/s burst 50 per
client address on `POST`, answering 429 - far above the handful of callbacks Lydia sends per payment,
and a bound on what a flood of forged bodies (each one a key lookup) can cost.

**The boutique was REFUSED on the callback path until it stored its attempts (2026-10-16 to 2026-10-21).**
A product checkout stored no row naming its request, so there was nothing of ours to settle from - and a
verified signature proves only that the key the payout manager TYPED signed it. Settling from the
callback would have let that manager grant any tag, fire any Cercle webhook and record any purchase with
no money moved. So a verified `product:` confirm fulfilled nothing and was logged at ERROR for a human.
Since migration 101 it is a trigger on the stored ATTEMPT, by the same rule as a form: the attempt's own
request is read at Lydia, and the verified Business must be the one it was issued to
([below](#a-product-checkout-is-a-row-one-per-attempt-2026-10-21)).

**Production rollout (per the user, 2026-10-22, relayed by the lead session):** migrations 100 (the
per-association Lydia Business key) and 101 (product checkout attempts) MAY ride the next STABLE to
production; payments stay OFF in production (`platform_config.payment_provider` unchanged).
**Corrected 2026-10-23:** production's `payment_provider` already read `lydia` when that was written. What
kept production inert was NOT the flag: it was the sandbox Provider pair (a request issued to Lydia's
sandbox moves no money) and the absence of any onboarded Business or stored callback key. Read on
2026-10-23: one association linked, none validated, no key stored - so none was payment-ready.

**What changed with the production pair (2026-10-23, the user's direct order).** The production secrets
now hold Lydia's PRODUCTION Provider pair, and the production core-service was recreated with
`LYDIA_ENV=production`, so it talks to `lydia-app.com`: a request it issues now moves REAL money, and an
association whose Business is linked and validated takes real payments. The flag stays `lydia` (the
onboarding needs it), and it STAYS `lydia` after the user's test too (user, 2026-10-23): it is not set
back to `disabled`.

- **The recreate**: the core-service container alone, through the same compose file the deploy uses, with
  `LYDIA_ENV=production` in the environment of that one command. No file on the host was edited.
- **The rollback**: the same recreate with `LYDIA_ENV=homologation`, which puts the core back on the sandbox
  URL; paired with the production tokens it then fails loudly (Lydia answers "Provider inconnu", code 104)
  rather than moving money.
- **THE TRAP**: that value lives only in the running container. A deploy re-renders the production `.env`
  from the manifest, which carried no `LYDIA_ENV` before #2323, and recreates the core from it - so a
  deploy silently undoes the recreate and leaves the production tokens on the wrong base URL. **No stable
  and no deploy of any kind until #2323 is merged**: it makes `LYDIA_ENV` a required secret rendered with
  an allowed-values check.
- **While live**, anything unexpected is reported at once: a payment request nobody launched, an
  association other than the test one holding a Business, any callback arriving.

**Where the key came from until enrolment lot 1: the payout manager typed it** (now captured at
`business/create`, [below](#the-key-is-captured-at-businesscreate-enrolment-lot-1)). `PUT /api/associations/:id/lydia-business-key`
(`MANAGE_PAYOUT_ACCOUNT`, REMOVED since 2026-11-29) stored it ENCRYPTED in
`associations."lydiaBusinessKeyCiphertext"` (migration 100): AES-256-GCM (`common/secret-box.ts`)
under a key derived by HKDF from `LYDIA_KEY_ENCRYPTION_SECRET`, with `<associationId>:<vendorToken>` as
additional data, so a ciphertext copied to another row, or kept across a re-onboarding to another
Business, does not open. **Write-only:** `GET` on the same path answers `{ set }` and nothing else, the
PUT answers `{ set: true }`, the audit line names the association and the actor and never the value,
and the column is mapped `select`/`insert`/`update: false` so no entity read can carry it. Unlinking
the Business clears it. The copies of production strip it (`copy-strips.sh`) and a local estate
regenerates the secret (`env-from-prod.sh`), so a laptop with a dump cannot open one.

### The key is captured at `business/create` (enrolment lot 1)

`api_token_id` IS the Business private token (`auth/vendortoken`, homologation 2026-10-30,
[lydia-api](../../lydia-api.md#1-the-four-credentials-and-what-each-is-for)), and Lydia answers it once.
So the onboarding (`POST /api/payments/onboarding`, core-service) now:

1. **Refuses a re-run** while the association has a `lydiaAccountId`: a typed 409
   `LYDIA_ACCOUNT_ALREADY_LINKED`, read BEFORE `business/create`; social-service's link is one
   `UPDATE ... WHERE "lydiaAccountId" IS NULL`, so two concurrent onboardings cannot both link. The
   screen maps the code (`lydiaOnboardingRefusal.ts`) and re-reads the payout account.
2. **Proves the key** with `auth/vendortoken` (`vendor_token` + `vendor_id`). Only `status: "ok"` goes on.
3. **Links the Business WITH its key** (`POST associations/:id/lydia-account`, internal secret): the
   same column, encryption and binding as a pasted key, in the same statement as the vendor token. The
   browser receives the public pair only.

The payout account is read first, before anything is created: a 404 is an unknown association (refused,
nothing created) and a 5xx or a transport failure is the typed 503 `PAYOUT_ACCOUNT_UNREADABLE` - never
read as "not linked", which would invite a second `business/create`. A link refused with the body code
`LYDIA_ACCOUNT_ALREADY_LINKED` (a concurrent run won) is the same 409, classified on the code and not
on the status.

**What may be logged:** the `vendor_token` (`api_token`) - an ERROR line may carry it, and the
orphan's must. The Business private key (`api_token_id`, `vendor_id`) and every signature are secret and never
logged (`LYDIA_LOG_REDACT_KEYS` in `lydia-payment-provider.ts`).

#### An orphan Business: ONE typed outcome, and what an admin does

Every failure AFTER a successful `business/create` - `auth/vendortoken` unreachable or 5xx, error 103 or
any other Lydia code, a missing `api_token_id` or `dashboard_url`, a link that fails for any reason but a
concurrent run -
is ONE answer: the typed 502 `LYDIA_BUSINESS_CREATED_UNLINKED`. The Business exists at Lydia, Canari
links nothing, and the line logged at ERROR is

```
[LYDIA-ORPHAN] association <id>: Business vendor_token=<token> was created at Lydia and is NOT linked (<why>) ...
```

(a concurrent run that lost the link logs the same line before its 409: its Business is an orphan too).
The screen branches on the code and says not to retry and to contact a platform administrator.
**A retry can still create a second Business** - the association is not linked, so the 409 guard does
not stop it; the no-retry message and the admin path below are the mitigation, not a lock.

What the admin does, in this order:

1. **Find the line**: `[LYDIA-ORPHAN]` and the association in core-service's log; take its `vendor_token`.
2. **Confirm that NO association holds that token** - the link may have committed after its answer was
   lost, and deleting a linked Business would cut a working association off. Ask social-service's own
   lookup (the one the webhook uses), from inside the core-service container, which carries both
   variables (core reaches social-service through `FORM_URL`, and social-service serves every route
   under `/api` - the sibling internal routes `lydia-callback-key` and `lydia-disconnect` answered at
   that shape in production on 2026-10-30). Run it on an estate where enrolment lot 1 is deployed:
   before that the route does not exist and answers 404 (dev, measured 2026-10-31):

   ```sh
   bun -e 'const r = await fetch(`${process.env.FORM_URL || "http://social-service:3014"}/api/internal/associations/lydia-business-of-vendor-token`, {method: "POST", headers: {"Content-Type": "application/json", "X-Internal-Secret": process.env.INTERNAL_SECRET}, body: JSON.stringify({vendorToken: process.argv[1]})}); console.log(r.status, await r.text())' '<vendor_token>'
   ```

   Only `200 {"associationId":null,"onboardingComplete":null}` lets step 3 go on. An `associationId` means
   the Business IS linked: nothing to delete, the association is enrolled. Any other status means the
   check did not run: repeat it, never skip it.
3. **Give the `vendor_token` to Lydia's support** and ask them to delete that Business (the API has no
   delete call); then let the association enrol again from its settings. Nothing is stored in Canari for
   an orphan, so there is nothing to clean here.

**No report scans these lines today** (the hourly reports read databases, not core-service's log); a
report that should would grep the tags `[LYDIA-ORPHAN]` and `[LYDIA-ORPHAN-SUSPECT]`.

#### A `business/create` with no answer: the outcome is UNKNOWN, and the screen says so

The onboarding is five calls in a row - the permission and payout-account reads, `business/create`,
`auth/vendortoken`, the link - behind nginx's `/api/payments` location, whose `proxy_read_timeout` is
nginx's 60 s default. Each step has its own bound (`LYDIA_ONBOARDING_STEP_TIMEOUT_MS`: 5 + 5 + 25 + 10 +
10 = **55 s**, a spec asserts the sum stays under 60 s), so core always answers TYPED before nginx answers
a bare 504; the client waits **75 s** (`LYDIA_ONBOARDING_DEADLINE_MS`), above both.

A `business/create` that times out, answers a 5xx, a 4xx that does not say refused, or a 200 with no
`api_token` is AMBIGUOUS - Lydia may have created the Business. core answers the typed 504
`LYDIA_BUSINESS_CREATE_UNCONFIRMED` and logs at ERROR `[LYDIA-ORPHAN-SUSPECT] association <id>: ...`
(no `vendor_token` to name: the admin asks Lydia's support which Businesses the Provider created for that
association, then runs the check of step 2 on each). The screen treats that code, its own deadline, a
transport failure and a code-less 5xx the same way (`lydiaOnboardingOutcomeUnknown`): it re-reads the
payout account - linked after all, it shows the linked state - and otherwise says "check before
retrying", never the generic save error.

**A lock since lot 2.** The read of the payout account is now a CLAIM: social-service's
`internal/associations/:id/lydia-enrolment-claim` sets `associations."lydiaEnrolmentStartedAt"`
(migration 118) in ONE statement, only where it is NULL and no Business is linked, BEFORE
`business/create`. A second attempt meanwhile is the typed 409 `LYDIA_ENROLMENT_IN_FLIGHT`. The link
clears the marker; a TYPED refusal of `business/create` (nothing was created) releases it at once;
an UNCONFIRMED create keeps it, so no second Business can be made until a global admin who checked
with Lydia clears it (`POST /api/payments/lydia-enrolment-clear/:associationId`, an `[AUDIT]` line).

**The webhook marks a Business ready, and nothing else (owner, 2026-10-30, lot 2).**
`business/create` carries `webhook` = `/api/payments/lydia-business-webhook` (public, multer-bounded,
nginx zone `lydia_callback`). Its body is unsigned, so anyone can send it. The owner ACCEPTED
the risk of a forged `BUSINESS_VALIDATED`: it cannot make anyone pay into nothing, because a Business
Lydia has not validated answers the first `request/do` with error 5 BEFORE any request exists, and
that answer reverts the readiness at once (below). So `BUSINESS_VALIDATED` asks social-service's
`internal/associations/lydia-readiness` for `{ ready: true, cause: 'webhook-validated' }` and nothing
else; a failure to apply it answers 503 to ask for a retry, and so does a VALIDATED naming the
PENDING token of an enrolment: `business/create` answered it and the link has not run yet. Core
records that token on the association (`lydiaEnrolmentVendorToken`, migration 118) through
`lydia-enrolment-vendor-token` BEFORE the key check and the link; the link, a typed refusal and the
admin's clear erase it. That 503 carries the typed code `LYDIA_ENROLMENT_PENDING` (shared contract),
so core logs the expected retry at WARN; every other failure to apply carries none and stays an
ERROR, also answered 503. Any OTHER unknown token is a 200 that writes nothing, at WARN, so one stuck
enrolment never turns every unknown token into a retry; failing to record the pending token is an
ERROR and the enrolment goes on. **That Lydia retries a 503 is UNMEASURED.** An unsigned VALIDATED DOES clear a holder whose cause is Lydia's own answer
(`request-refused`, `request-blocked`): the cause becomes `webhook-validated`, a WARN names the earlier cause and date, and the next `request/do` Lydia refuses reverts it at once (owner, 2026-12-10, superseding the 2026-10-30 "never clears":
[decision](../../decisions/2026-12-10/lydia-validated-clears-a-refusal.md)). `BUSINESS_UNVALIDATED` NEVER changes state and NOTIFIES NOBODY: its
WARN line in core-service's log is the only record. Anything malformed or unknown writes nothing. So no
body can make an association NOT ready. A spec drives every event, a forged field set and an oversized body
through the real route and asserts exactly that. A global admin keeps "Valider l'onboarding", now the
same writer.

### Readiness: one writer, and Lydia's own refusal reverts it (enrolment lot 2)

`lydiaOnboardingComplete` has ONE writer, `AssociationsService.setLydiaReadiness` (social-service):
one transaction that locks the holder of the vendor token, and an
`UPDATE ... WHERE "lydiaOnboardingComplete" <> $ready RETURNING` that IS the transition - a replay
updates nothing, logs a debug line and notifies nobody. Every write records why and when
(`lydiaReadinessCause` = `webhook-validated` | `admin` | `request-refused` | `request-blocked`,
`lydiaReadinessAt`). No holder, or two, writes nothing. A second refusal naming ANOTHER cause (2701
after error 5) updates the cause and its date, with no transition and no second notice.

- **Ready** (`ProductsService.markLydiaReady`, the webhook and the admin route): the SAME
  transaction releases the withheld products of the holder (when it collects on its own account) and
  of its APPROVED delegates, on every call, replays included (owner review of #2967): a commit never
  leaves one withheld, so nothing has to heal afterwards (`activationWithheld` is the allowlist, so a
  second release finds nothing). The holder row is locked FOR UPDATE by both the readiness and the
  revert, so the two serialise (an integration spec races them). The transition is the designed
  path, logged at INFO (1.7.1; it was a WARN that production read as an alarm):
  `[LYDIA-READINESS] holder <id> marked READY by <cause> (<where>); before: <the earlier marking, or
  "no earlier marking on record">; managers told next` (`at the first request Lydia issues on it` after a bridge switch), or `managers not notified (notices off by
  switch, LYDIA_PAYMENTS_NOTIFICATIONS_ENABLED)` when the kill switch is off. The anomalies
  of this path keep their level: the clear of a Lydia refusal and the bridge switch at WARN, the revert at ERROR.
- **Error 104 is deliberately NOT a revert**: it names our Provider token, a platform failure, so it
  changes no readiness and switches no bridge ([decision](../../decisions/2026-12-22/lydia-104-is-our-provider-token.md)).
- **Reverted** when `request/do` answers **error 5** (not validated; core's typed
  `LYDIA_BUSINESS_NOT_VALIDATED`) or **2701** (blocked; `LYDIA_BUSINESS_BLOCKED`), from the shop and
  from a form (member or guest): the unissued attempt is released, then the HOLDER of the vendor token
  the request went to (an approved parent's, when delegating) is set not ready, its on-sale products
  and its approved delegates' withheld in the same transaction - through `approvedDelegateIds`, the
  SAME predicate the release reads, a spec spying on both. Logged at ERROR, `[LYDIA-READINESS] holder
  <id> reverted: request/do answered error 5 (...); before: was marked by <cause> at <date>; ...`.
  **Error 5 pauses the WHOLE holder** (the owner's decision). Its meaning - "the Business is not
  validated" - comes from ONE homologation measurement and is believed to be a property of the
  Business, not of the payer's input; nothing yet rules out a payer-side cause, which is why the
  revert is a report a person sees (next bullet).
- **Lydia's sentence is kept for the managers** (owner, 2026-12-10): the revert stores Lydia's own message with the cause in `lydiaReadinessDetail` (migration 207, nullable, cleaned, capped at 300, never a token, display only - nothing classifies on it), nulled when the holder turns ready. `getPayoutAccount` returns it as `readiness.detail`, and the collection card reads "Lydia refused the last payment: <message> (on <date>)" with what to do. A later VALIDATED clears the refusal SILENTLY (no notice; `lydiaClearedRefusal` remembers which refusal, so the same one again reverts with no second "paused" notice or admin bell) ([decision](../../decisions/2026-12-10/lydia-validated-clears-a-refusal.md)); only the bridge's standby switch keeps its held rule.
- **A VALIDATED racing a revert ends in one of two SERIAL outcomes, never a mix** (2026-12-10): both writers lock the holder row in `setLydiaReadiness`, so it is either not ready + `request-refused` with every product withheld, or ready + `webhook-validated` with every product released; `lydia-readiness.integration.spec.ts` asserts exactly that.
- **The global admins** (`users.admin`) get a bell row `lydia_payments_paused` (no push) written in
  the REVERT'S OWN transaction, so the state and its report commit together, whatever the managers'
  switch says. No alerting mechanism exists in this estate, so the existing bell is what was reused;
  an older native build draws it as the neutral unknown-type row, which still names the association.
  The managers' payments screen shows the pause with its cause and date, and says payments stay
  paused until a platform administrator re-checks the account with Lydia.
- **The payer** reads the typed 409 `PAYMENTS_NOT_ACTIVATED` while the Business is not yet validated, and `PAYMENTS_BLOCKED` after Lydia refused it (error 5 or 2701) with a neutral sentence (owner, 2026-12-10),
  from `assertPaymentsReady`, `preparePurchase`, and `decidePurchase`, which re-reads the routing
  under the buyer's lock BEFORE the product's own flag: a revert committed while the purchase was
  being prepared answers the code, never "product not found", and issues no request (an integration
  spec on PostgreSQL commits the revert between the two reads).
- **The managers** (`MANAGE_PAYOUT_ACCOUNT`) get a bell row and a push on a transition
  (`lydia_payments_active` / `lydia_payments_paused`), behind `LYDIA_PAYMENTS_NOTIFICATIONS_ENABLED`
  (`lydia-payments-notifier.service.ts`), ON since the 1.7.0 floor (2026-11-20; lot 2 shipped in
  `v1.5.3`), kept as the kill switch ([legacy-compatibility](../../legacy-compatibility.md)); while off,
  the transition line says the managers were not notified.

**Error 102 on a real `request/do` reverts it too (2026-12-27).** A production payment on a Business an admin had marked ready weeks earlier was refused with 102, "Token marchand invalide" (the association's own `vendor_token`), and the payer read Lydia's raw sentence while the next student was sent to the same doomed checkout. Core now types 102 (like 5 and 2701, answered before any request exists; 103 is UNCONFIRMED on `request/do`, never seen there, and NOT mapped until observed) as the 400 `LYDIA_BUSINESS_KEY_INVALID`; social-service reads that CODE (`lydiaReadinessRefusal`) as the cause `request-key-invalid` and runs the ordinary revert: the holder stops being ready, its on-sale products are withheld, the payout managers and the global admins are told ONCE per episode (the transition itself is the idempotence; the same refusal replayed by another payer tells nobody), and the holder is accused at ERROR with its id and Lydia's code, never the token. The payer gets the typed 409 `PAYMENTS_CREDENTIALS_INVALID` (not `PAYMENTS_BLOCKED`) and the Paraglide sentence `shop_payments_credentials_invalid`: the association's payment setup has a problem, its organisers are warned, nothing was charged, a form answer is kept (the submission is released as `unissued`, so the resume path stays open) - never Lydia's sentence, which only the managers read on the enrolment card. Later checkouts meet the ordinary "payments not ready" state at once. A BUSINESS_VALIDATED, signed or not, NEVER clears it (it answers "is the Business validated", not "is the stored key valid", and clearing on it would loop the revert silently; the webhook answers `held-by-lydia`, a WARN, nothing written). Only a key Lydia accepted clears it: an admin replacing the active Business key on Admin > Plateforme (core checks it first) runs `clearKeyRefusalAfterVerifiedKey`, which clears ONLY a still-standing key refusal (checked under the holder lock; a cause that moved meanwhile clears nothing; journaled "key verified by Lydia") and marks the holder ready by `admin` (products released, managers told). The other refusals keep the 2026-12-10 rule. **The daily key check (`lydia_check_runs`) never filtered on readiness or its cause**: `businessesToCheck` takes every held Business WITH a stored key, an admin-marked one included. What it cannot cover is a Business with NO stored key (a historical account, `hasKey: false` on Admin > Plateforme): `auth/vendortoken` needs the Business private token, and no call checks a bare `vendor_token` without an effect, so such an account has no row in `lydia_business_key_status` and its only detector is this revert.

### The Responsable (enrolment lot 2)

The second step of the enrolment screen names the member Lydia adds as a cashier of the Business, so
they can run it in the Lydia Pro app (the one measured route,
[lydia-api](../../lydia-api.md#activating-a-business-that-businesscreate-made-production-2026-10-23)).
`POST /api/payments/lydia-responsable/:associationId` (core-service, a payout manager), with the chosen
member and their phone in E.164:

1. **Checks and claim through social-service** (`lydia-responsable-claim`): the Business linked now
   (`LYDIA_NO_BUSINESS` otherwise), whether the person is a MEMBER (`LYDIA_RESPONSABLE_NOT_A_MEMBER`),
   whether another person is already the live Responsable (`LYDIA_RESPONSABLE_ALREADY_SET`), and - the
   same person asked again - whether the phone is the number already sealed: the same number is a
   resend, ANOTHER number a number change since lot 3 ([below](#the-cashiers-enrolment-lot-3)). Only when every check passes is the step CLAIMED, in ONE statement on
   the association row (`lydiaResponsableStartedAt`, migration 118): a second manager meanwhile reads
   the typed 409 `LYDIA_RESPONSABLE_IN_FLIGHT` (or `LYDIA_BUSINESS_CHANGED`), so Lydia is asked ONCE
   (an integration spec races two steps). A typed outcome releases the claim
   (`lydia-responsable-release`); the store clears it in its own transaction; an add with no usable
   answer, or a store that failed after the add, keeps it until a global admin clears it with the
   enrolment marker (`lydia-enrolment-clear`). The payout read answers `responsableInFlightSince`, and
   the admin's clear button is drawn whenever EITHER marker is set, linked or not.
2. **`business/addcashier`** (`LydiaPaymentProvider.addBusinessHolder`): the 13 rights as a JSON array
   of names, `notify=yes` (Lydia sends the SMS), the signature over the URL-ENCODED values with
   the Provider private token (read from the vault, pasted on Admin > Plateforme). Then the rights are READ
   BACK (`business/getpermission`): anything short of all 13 is `LYDIA_CASHIER_RIGHTS_INCOMPLETE`,
   never counted as confirmed. **Once the add has answered, every later failure is "added,
   unconfirmed"** (`LydiaCashierAddedUnconfirmedException`, the original status kept): Lydia holds a
   cashier, so core stores the row UNCONFIRMED (`confirmedAt` NULL) at ERROR (association and
   `phoneEnd` only) and the record releases the claim; if that store fails, the claim stays. An
   unconfirmed live row guards `ALREADY_SET` like a confirmed one, the same-number
   resend confirms it, and the screen shows it as added at Lydia and not confirmed (the admin reads
   that a revocation may be owed). Typed: 444 `LYDIA_SIGNATURE_REFUSED`, 3 `LYDIA_CASHIER_PERMISSIONS_INVALID`,
   102/103 `LYDIA_BUSINESS_TOKEN_REJECTED` (502); no answer or an HTML page `LYDIA_UNREACHABLE` (503;
   the claim is kept, and a later add is safe once cleared: a second add replaces the rights). **Record mode**, for a Business whose holder is
   already a cashier: no add, the read-back alone, and `access_cashier` is required
   (`LYDIA_RESPONSABLE_NOT_A_CASHIER`).
3. **Stored** (`lydia-responsable`, social-service): `lydia_cashiers` (migration 118), the phone
   SEALED (`secret-box.ts`, purpose `lydia-cashier-phone/v1`, the association id as context) and only
   its last two digits (`phoneEnd`) ever read back or logged. In ONE transaction, the association row
   locked: the Business must still be the one claimed (`LYDIA_BUSINESS_CHANGED`), one live Responsable
   per association (a partial unique index, whose violation answers the typed
   `LYDIA_RESPONSABLE_ALREADY_SET`, never a 500), the same person with another number a number
   change (lot 3, the other number kept sealed, and the old one removed once the new one is
   confirmed - [below](#the-cashiers-enrolment-lot-3)); the same person and number confirms an unconfirmed row; a row of an
   EARLIER Business is closed, its phone and `phoneEnd` cleared; the unlink closes every row the same
   way. Nothing ties the phone to the member: the member is not asked, and the manager types it.
   **A live row deleted** - by a Responsable's account erasure (a Tresorier's or Vendeur's is detached instead, [below](#the-cashiers-enrolment-lot-3)), or by the association's delete (`ON DELETE
   CASCADE`) - is an `[AUDIT] [LYDIA]` ERROR naming the association and the Business, never the phone:
   Lydia still lists that cashier. Personal data: register entry C23 and
   the privacy policy, changed together ([register](../../compliance/register-of-processing.md)).

The codes are one file, `libs/contracts/lydia-refusal-codes.json`, asserted by core, social and the
frontend. Core redacts `cashier_phone`, `phone`, `firstname`, `lastname` and `name` (with the private
token fields) at ANY depth of a Lydia answer before logging it. The screen never shows the `vendor_token`, and the "Ouvrir le tableau de bord Lydia" button
is gone (its link answered 404 to anyone not signed in to Lydia's console).

**Every Lydia credential is managed by the platform admins since 2026-12-23** ([decision](../../decisions/2026-12-23/lydia-credentials-in-platform-admin.md)): Admin > Plateforme lists the Provider pair and the key of every association account (active, bridge standby, historical), each pasted value checked against Lydia first (`business/create` with only the token; `auth/vendortoken` for a Business key), shown masked, re-checked daily by core-service (`LydiaCredentialsService`). The vault is social-service's (`lydia_platform_credentials`, `lydia_business_key_status`, migration 244; `internal/payments/lydia-credentials/*`); core reads the Provider pair from it at EVERY call and reads the environment only to seed a vault that ANSWERS empty, on the first read of the pair that finds it so (never from one boot call: a 404 from a not-yet-rolled replica is not "empty" and the next read retries, [decision](../../decisions/2026-12-23/lydia-credentials-in-platform-admin.md)). Each account also carries a durable JOURNAL (`lydia_account_events`: webhooks received, readiness changes with Lydia's code and sentence, manual validations, checks, key changes, never a value; webhooks are folded per token and event and checks per token and result, one row with a count, and the screen reads the latest five rows of each kind), drawn on the same screen - the evidence when Lydia says "validated" and payments are refused. `payout-account` answers `lydiaKeyRefused` and the panel tells the managers to contact the platform admins - they paste nothing.

**The paste field is gone** (production has no linked Business without a stored key, counted
2026-10-30). The `PUT lydia-business-key` shim (a typed `410 LYDIA_KEY_PASTE_RETIRED`) and the `GET` status
old store builds read were removed with the `1.8.3` floor (2026-11-29); both routes now answer `404`.

**No key: no longer a reachable state** for a Business linked by the onboarding (lot 1 links it with
its key or not at all). Were one keyless anyway, every callback of that association is refused (400)
and a FORM payment is still confirmed when the payer comes back (`confirm-payment`).

**The secret is REQUIRED on both estates** (`env-manifest.tsv`, like `AGENDA_SIGNING_KEY`): a deploy
without `LYDIA_KEY_ENCRYPTION_SECRET` / `DEV_LYDIA_KEY_ENCRYPTION_SECRET`, or with one under 32
characters, fails its render naming the secret rather than starting a service that cannot store a key.

### The cashiers (enrolment lot 3)

The owner's decisions of 2026-10-30 ([lydia-api](../../lydia-api.md)):
Canari keeps its own list of the people Lydia lists as cashiers of an association's Business
(`lydia_cashiers`, migrations 118 and 119), managed by `MANAGE_PAYOUT_ACCOUNT` holders; a cashier is a
MEMBER of the association, and the manager types their number (E.164). Lydia's SMS stays on.

**The roles and their rights - ONE mapping, `LYDIA_CASHIER_ROLE_PERMISSIONS`
(`apps/core-service/src/payment/lydia-payment-provider.ts`).** Lydia's documentation lists the 13 right
names and describes none of them, so each set is read from the names and kept NARROW:

| Role | What the owner asked | Rights sent to `business/addcashier` |
| --- | --- | --- |
| Responsable | everything | all 13 (`LYDIA_CASHIER_PERMISSIONS`) |
| Tresorier | statements, refunds, cancels | `access_statement`, `access_canceltransaction` (the right Lydia's refund call names), `access_cancelrequest` |
| Vendeur | collect | `access_collect` |

Left out, their meaning unknown: `access_allreceipt` and `access_fee` (not given to a Tresorier) and
`access_checkout` (not given to a Vendeur). A role whose real use needs one of them is a one-line change
of the constant, with this table.

**Adding** (`POST /api/payments/lydia-cashiers/:associationId`, body `{ userId, phone, role }`, core's
`LydiaCashiersController`): social-service checks and CLAIMS (`lydia-cashier-add-claim`) - a Business is
linked (`LYDIA_NO_BUSINESS`), the person is a member (`LYDIA_CASHIER_NOT_A_MEMBER`) and not already a live
cashier (`LYDIA_CASHIER_ALREADY_SET`), a CONFIRMED Responsable exists (`LYDIA_CASHIER_NO_RESPONSABLE`), and the
number is not one a live row holds, its own or a Responsable's other number (`LYDIA_CASHIER_PHONE_IN_USE`).
Then `addCashier` sends the role's set signed, `notify=yes`, and READS IT BACK. Once the
add answered, any failure is `LydiaCashierAddedUnconfirmedException` and the row is recorded UNCONFIRMED,
as for the Responsable. A confirmed NEW cashier gets a bell row (`lydia_cashier_added`, behind
`LYDIA_CASHIER_NOTIFICATIONS_ENABLED`, ON since the 1.7.0 floor (2026-11-20; lot 3 shipped in `v1.6.0`), kept as the kill switch -
[legacy-compatibility](../../legacy-compatibility.md)) that opens the Lydia Pro help page
(`/help/lydia-pro`); no push.

**The read-back fails CLOSED** (`parseCashierReading` / `cashierRightsDifference`, core's
`lydia-payment-provider.ts`). `business/getpermission` lists 18 `access_*` names on homologation, the 13
documented and 5 undocumented ([lydia-api](../../lydia-api.md)). A reading counts only when `error` is
`"0"`, `data` is a non-null object, EVERY `access_*` value present is exactly `"0"` or `"1"`, and all 13
documented names are present; anything else is the typed 502 `LYDIA_CASHIER_READBACK_INVALID`, never a
success. Then: a Tresorier or Vendeur must hold EXACTLY its set - any `access_*` at `"1"` outside it, the
undocumented five included, is a mismatch; the Responsable must hold the 13 documented names (the owner
grants the 13 and not the five, so the five are not required of it).

**Changing a role** (`.../:cashierId/role`, body `{ role }`): the same number re-added with the new set
(a repeat add replaces the rights), read back exactly, recorded on the same row - only while that row
still holds the number Lydia was asked about (`LYDIA_CASHIER_NUMBER_CHANGED`), and the record clears a
removal flag (`revokeUnconfirmedAt`): the number holds the new role's rights again. Never the
Responsable's role (`LYDIA_CASHIER_ROLE_FIXED`), and never a row whose number is one of the
Responsable's (`LYDIA_CASHIER_PHONE_IN_USE`).

**The owner's gate: adding, changing a role and changing the Responsable's number are ON since 1.7.1**
(owner, 2026-11-18). One switch in three places, changed together: `LYDIA_CASHIER_ADD_ENABLED` in core,
the frontend constant of the same name, and `switches.cashierAddEnabled` in
`libs/contracts/lydia-refusal-codes.json`, asserted equal by each side's contract spec. Off, the add
and the role change are the typed 409 `LYDIA_CASHIER_ADD_DISABLED` (nothing sent to Lydia) and the
number change the 409 `LYDIA_RESPONSABLE_PHONE_LOCKED` (below); the specs pin both refusals with the
gate closed by a spy, and run the ON paths against the shipped value. Removing is never gated: it only
takes rights away. **Why it flipped before a production removal:** lot 3 shipped OFF until ONE removal
was observed in production, a condition nothing could meet - every production association held only
its Responsable, whose current number is never removed, so nothing was removable while adding was off.
The removal path was measured on Lydia homologation (2026-10-30), and the owner's own first
production removal is a closed reading, no hand of ours can take it
([closed readings](../../device-verification.md)).

**Reading a removal in the logs** (core, then social; phones only by their last two digits):

1. core `[LYDIA-CASHIER] association <id>: removal of phone ending NN asked` (INFO), after the
   preconditions read back as expected (DEBUG `removal preconditions met`);
2. the `business/getpermission` RE-READ of that number, and its verdict: `... removal of phone ending NN:
   confirmed, 0 rights` (INFO) - the ONLY line that is a removal. `the re-read still shows N right(s)`,
   `the re-read failed` or an unreadable answer are each an ERROR, the row stays live, flagged;
3. core `Lydia cashiers of <id>: removal of a current number confirmed` (INFO);
4. social `[AUDIT] Lydia cashier removal on association <id>: row <8 chars> (current number), by <8
   chars> - confirmed by Lydia (0 rights)` (INFO), the row closed.

A WARN `Lydia did not accept the call (...) - the re-read decides` between 1 and 2 is not a failure by
itself: the re-read decides. An add reads the same way: `adding a vendeur (phone ending NN, 1 right(s))`,
then `vendeur confirmed with exactly 1 right(s)`, then social's `[AUDIT] Lydia cashier added ...`; with
the cashier kill switch off (below), the notifier says so at DEBUG and nothing at WARN or ERROR.

**A membership that ends owes its Lydia rights** (review of the flip, built with it in 1.7.1). The debt
is DURABLE STATE, not a job: a live `lydia_cashiers` row of the managed Business whose person holds no
`association_members` row of that association (`CASHIER_DEPARTED_SQL`, `lydia-cashiers-list.ts`) owes
the removal of its numbers - every number of a Tresorier or Vendeur, a Responsable's OTHER number,
never the Responsable's current one (`owesDepartureRemoval`). Re-joining ends the debt by the same
predicate. `LydiaCashiersService.settleDepartures` pays it through the SAME verified path as "Retirer"
(the claim and `revokeTarget`'s checks, core's internal `revoke` route with `reason: departure`, the
`getpermission` re-read, `recordRevoke`): 0 rights closes the row; anything else - rights still read,
core's typed refusal, no answer - is recorded NOT confirmed (flagged, ERROR), so the card shows it;
a flagged number is asked again only by a new departure or by "Retirer", never by a card read or a
release (`CURRENT_UNTRIED_SQL`, `PREVIOUS_UNTRIED_SQL`), so opening the card never calls Lydia for it. Each number takes its own claim WITHOUT waiting and re-reads, under the
association's lock, that the row is live and its person still not a member (a member back, or a row
closed meanwhile, is no longer owed). The run re-reads the debt until nothing it has not attempted is
left, so it terminates. Three triggers read the debt, none awaited and none able to fail the write it
follows (`LydiaCashierDeparturePort`, registered at boot - `LydiaCashiersService` depends on
`AssociationsService`, so the port breaks the cycle): `removeMember` once its delete committed
(leaving goes through it); every payments-card read that finds a row owing one; and every release of
the cashier claim (`claim-released`: a step's record or release, the Responsable's - except a
Responsable record answering `removeOther`, whose removal of the replaced number claims next and asks
on its own release), so a departure
that met the claim busy (INFO) is paid when the holder lets go. **A Responsable who leaves** keeps
their current number (the Business needs a manager): the departure says so at ERROR, once, for the
person who left, and the card reads "a new Responsable is needed, contact a platform administrator" -
who hands the role over for them ([below](#handing-the-responsable-over-owner-2026-11-19)). Once the
hand-over is switched on, that state is reached from a membership removal only by a platform admin
who confirmed it by typing: the departure of the confirmed Responsable is otherwise REFUSED. core bounds each of the removal's three
Lydia calls (`LYDIA_REMOVAL_STEP_TIMEOUT_MS`) so their sum answers within social-service's wait
(`timeouts.cashierRemovalWaitMs` in `libs/contracts/lydia-refusal-codes.json`, asserted on both
sides): a core still talking to Lydia after social released the claim would act outside it. The other
paths that end a membership or close the rows: **an account erasure** removes the numbers first
(`revokeBeforeErasure`, unchanged - see the entry below for what it does not surface); **deleting the
association** and **unlinking its Business** (a global admin's) are refused, typed, while a Tresorier, a
Vendeur or a Responsable's other number is live (`LYDIA_CASHIERS_LIVE`: the rows would go and the
rights stay) or a cashier step holds the claim (`LYDIA_CASHIER_IN_FLIGHT`: its record would land on a
row the act took) - `assertNoCashierOwed`, under the association's lock; core passes both through to
the admin's screen. A role change re-checks membership (`LYDIA_CASHIER_NOT_A_MEMBER`).

**Four residuals of the cashier steps, settled (2026-12-24).**

- **The fence narrows the window of a removal outliving its claim; it does not close it.** social releases the claim after `ERASURE_REVOKE_TIMEOUT_MS`
  (30 s) whether core answered or not, and a re-add of the same number could then be hit by a late
  `removecashier`. The fence is at core: the departure's and the erasure's calls to
  `internal/lydia-cashiers/revoke` carry the claim token, and `LydiaPaymentProvider.removeCashier`
  awaits `beforeRemoval` after the preconditions and BEFORE it sends `removecashier`
  (`LydiaCashierOps.assertClaimHeld` asks social's read-only `lydia-cashier-claim-check`). A token no
  longer held is the typed 409 `LYDIA_CASHIER_CLAIM_LOST`, social-service unreachable is a 503: nothing
  sent either way. The token is REQUIRED: a body with none, or a malformed one, is the typed 400 `LYDIA_CASHIER_CLAIM_TOKEN_REQUIRED` (a fenceless path would be a fallback; both callers are social-service, shipped with core). **Timing, fails closed:** the fence step may add up to 10 s (`SOCIAL_STEP_TIMEOUT_MS`) after Lydia calls of up to ~24 s, about 34 s against social's 30 s wait, so a slow but successful removal can be refused and recorded "not confirmed"; the row stays live and flagged, never the other way round. **The admin and cashier route is not fenced:** `LydiaCashierOps.revoke` (`lydia-cashier-ops.ts`) removes without a pre-send re-check, because it takes the claim in the same request and the record is checked under it (`lockForRecord`). What stays
  open is a removal that STARTS after the check and still outlives social's 30 s wait, and a Lydia that takes the request and acts after social gave up - the three calls are bounded to
  fit in the wait, so it needs Lydia itself to stall past the socket timeouts.
- **A platform admin may delete past owed numbers Lydia can never confirm.** `DELETE
  /api/associations/:id?overrideCashiers=true` (global admin only, ignored and said at WARN for anyone
  else) lifts `LYDIA_CASHIERS_LIVE` when EVERY owed number is already flagged NOT confirmed
  (`assertNoCashierOwed(..., overrideUnconfirmed)`: the durable proof the verified removal was tried);
  one number never tried keeps the refusal, and a claim in flight is never overridden. One `[AUDIT]` ERROR per
  number left at Lydia names the admin and the Business, never a phone. The delete screen offers it once,
  after a confirmation dialog (`showConfirm`, not a typed text), to a global admin who met the refusal. The unlink is not overridable: it is
  core's internal call and the Business stays reachable by an admin.
- **The debt is reported, not only shown on a card.** The hourly `PaidNotGrantedScheduler` (the platform
  admins' report) prints `[LYDIA_CASHIER_DEBT]`: `count=0` at log, an ERROR naming the number of flagged
  numbers, of departed rows never tried and the first ten association ids (`countCashierDebt`). Ids and counts only.
- **An add refused after Lydia answered is an accepted residual.** `LYDIA_CASHIER_CLAIM_LOST`,
  `LYDIA_BUSINESS_CHANGED` or a lost race on the one-live-row index after Lydia replied leave rights at
  Lydia with no row and no "Retirer"; it is logged at ERROR and the recovery is to re-add the same
  member and number (the add replaces - the trace below lets it through - and the record then exists)
  and remove it. Not worth a heal job: it needs a platform admin's claim clear or a Business change in
  the same seconds.

**A NEW add reads the number first, behind `LYDIA_CASHIER_PRECHECK`** (2027-01-01; a role change and the Responsable's step do not). The switch is OFF unless exactly `1` (a GitHub variable per environment, mode logged once at boot): off, a new add is sent without a read, as before, and the attempt trace below is written all the same. On: `LydiaPaymentProvider.assertNumberHoldsNothing` reads `business/getpermission` (8 s, `LYDIA_PRECHECK_TIMEOUT_MS`) BEFORE `business/addcashier`: any `access_*` at `"1"`, documented or not, is the typed 409 `LYDIA_CASHIER_NUMBER_HAS_RIGHTS` (a co-manager added in the Lydia console would have had its rights REPLACED), and nothing changes. A refused Business token stays `LYDIA_BUSINESS_TOKEN_REJECTED`. Anything else - an error answer, a malformed one, no answer - is the typed 502 `LYDIA_CASHIER_PRECHECK_UNREADABLE` (fail closed, the claim released, nothing sent), said once at ERROR as `[LYDIA-CASHIER-PRECHECK]` with Lydia's code; count that tag in core-service's logs.

**What a never-added number answers is NOT measured**, which is why the switch is off. The one dev record (2026-11-18) is `status: error`, code `1`, "Parametre manquant", which the read refuses: if that is what Lydia says for every unknown number, every new add is refused. The reading is [owed](../../backlog.d/forms-payments-and-shop.md), taken with the read-only probe `lydia-getpermission-probe.ts` inside the core-service container: `bun dist/payment/lydia-getpermission-probe.js <associationId> <+number>`, on a non-bridged association (the probe reads the active Business, the add the managed one).

**An add sent and never recorded can be retried** (migration 277, `lydia_cashier_add_attempts`). If `addcashier` takes effect and no row follows (no answer from Lydia, social failing the record, `LYDIA_CASHIER_CLAIM_LOST`, `LYDIA_BUSINESS_CHANGED`), the same number would read Canari's own rights and be refused for ever. So, before the add is sent (after the read showed nothing held, when the read is on), core has social write the sealed number for that Business (`lydia-cashier-add-attempt`, under the claim); the trace is the member's AND the number's and keeps `readDone`. A claim answers `attempted`, and the add skips the read and overwrites, only for that same member and number with `readDone` true: a trace written while the switch was off, or another member's, is read again, and ONE rule covers another member: any add of theirs for the number, read or not, switch on or off, downgrades my trace to `readDone` false in the same transaction (kept, never deleted), so my retry reads again. The trace is not written at the claim, so a number holding console rights never has one. It is deleted when the number is recorded by any path (cashier add or role change, the Responsable step, a number change, a hand-over), when Lydia refused it with a typed code (release route, that claim's own trace only, before the claim is released), with the account, or after 30 days (the daily sweep). A newer core with an older social-service gets a 404 on the attempt step, sends nothing and logs `[LYDIA-CASHIER-ATTEMPT-ROUTE-MISSING]`. Recovery for an unanswered add: a platform admin clears the claim (`lydia-enrolment-clear`), then the same member and number are added again.

**What the read does not cover.** The Responsable's step (first enrolment, number change, hand-over) does not read, so it replaces the rights of a number listed only in the Lydia console. The member check still binds the person, not the number typed, while the cashier notice is unread; a French number typed with its trunk 0 (`+330...`) is refused by every server check and rewritten by the client.

**Removing** (`.../:cashierId/revoke`, body `{ number: 'current' | 'previous' }`): social-service checks
and claims (`lydia-cashier-revoke-claim`) and hands core what the call needs, opened server-side only.
A removal runs only when its preconditions read back as expected at Lydia; otherwise, or unreadable,
it is the typed 409 `LYDIA_CASHIER_REMOVAL_PRECONDITION`, the claim released and nothing removed. Lydia's cashier-removal call (its shape is in the private operations
notes) is followed by a `business/getpermission` RE-READ, and only **no `access_*` at `"1"`** - the
undocumented five included - is a removal: the row is closed (`removedAt`, every number and number ending
cleared, as the unlink does) or the other number cleared. Anything else - rights still read, the re-read
unanswered or untrusted - is recorded as NOT confirmed (`revokeUnconfirmedAt` /
`previousRevokeUnconfirmedAt`, the row stays live), logged at ERROR and answered 502
`LYDIA_CASHIER_REVOKE_UNCONFIRMED`; repeating a removal is safe. The record applies only while the row
still holds the number removed, compared sealed-to-opened inside the locking transaction
(`LYDIA_CASHIER_NUMBER_CHANGED`). **The Responsable's current number is never removed**
(`LYDIA_CASHIER_RESPONSABLE_NUMBER`, also when the number to remove IS that number): it is managed by
its own step, below.

**Changing the Responsable's number** (the lot 2 route, the same person with another number). ON with
the gate since 1.7.1; OFF whenever `LYDIA_CASHIER_ADD_ENABLED` is off (typed 409 `LYDIA_RESPONSABLE_PHONE_LOCKED`, the code clients older
than lot 3 already word as "cannot be changed yet"; the claim released, Lydia never asked; the screen
then offers only "Renvoyer le SMS"). Once on, only the
Responsable themselves (the caller IS the row's `userId`) or a global admin may change it - a
`MANAGE_PAYOUT_ACCOUNT` holder alone gets the typed 403 `LYDIA_RESPONSABLE_NUMBER_CHANGE_FORBIDDEN`.
The claim answers `numberChange` (only when core asks for it, `allowNumberChange`, so an older core keeps
lot 2's refusal). The row's `previousPhoneSealed` / `previousPhoneEnd` (migration 119) is the
Responsable's OTHER number: the old one awaiting removal, or a new one Lydia has not confirmed. The
record, the row locked and the numbers compared there:

| Number asked | Lydia confirmed the 13 | Outcome |
| --- | --- | --- |
| the current one | either | a resend; confirms an unconfirmed row |
| a new one | yes | it becomes current, the old one the other number; core removes the other next (`removeOther`) |
| a new one | no | the OLD number stays current; the new one is only tracked as the other number |
| the other one | yes | the two swap (going BACK to the old number, or completing a retried new one); core removes the other next |
| the other one | no | nothing changes |
| a third one while another is tracked | - | `LYDIA_RESPONSABLE_PHONE_LOCKED` |
| a number another live cashier holds (its current or other number) | - | `LYDIA_CASHIER_PHONE_IN_USE`, claim and record alike - also for a new Responsable after an erasure |

So the old number is removed once the new one is confirmed: a new number that fails its confirmation never displaces the live Responsable, and "Retirer cet autre numéro" then
removes the unproven new one. Changing the Responsable to another PERSON is the hand-over, next.

#### Handing the Responsable over (owner, 2026-11-19)

The owner's decision: a Responsable may not leave while they are the Responsable - *"il doit d'abord
passer la main lui-même. C'est pour ça qu'il est important de pouvoir gérer les caissiers sur Canari"*
([decisions](../../decisions/owner-decisions-of-2026-11-19.md), item 31). Before this step, the cashier
screens could not name another person: one live Responsable per Business (`LYDIA_RESPONSABLE_ALREADY_SET`).

**Behind its own compiled switch, OFF**: `LYDIA_RESPONSABLE_HANDOVER_ENABLED` in core
(`lydia-payment-provider.ts`), social (`lydia-responsable-handover.ts`) and the frontend
(`lydiaCashiers.ts`), and `switches.responsableHandoverEnabled` in
`libs/contracts/lydia-refusal-codes.json`, asserted equal by each side's contract spec. It has never run
against Lydia. Off, core answers the typed 409 `LYDIA_RESPONSABLE_HANDOVER_DISABLED` before any claim,
the screen draws no button, and the departure refusal below is off too (refusing a departure while
nothing lets the Responsable hand over would trap them). It flips once the run on Lydia homologation is read
([homologation](../../device-verification.md));
the owner's own production trial is a closed reading ([closed readings](../../device-verification.md)).

**Who may hand over: the live Responsable themselves, or a platform admin** - the same rule as the
number change, the narrowest the wiki already holds. The route is the cashier screens'
(`POST /api/payments/lydia-cashiers/:associationId/responsable-handover`, body `{ userId, phone }`), so
the caller also passes `MANAGE_PAYOUT_ACCOUNT`; a payout manager who is not the Responsable is the
typed 403 `LYDIA_RESPONSABLE_HANDOVER_FORBIDDEN`, checked by social-service on the Responsable row the
claim locks (not by core on a read made earlier). A Responsable without `MANAGE_PAYOUT_ACCOUNT` does not
reach the screen: a manager grants it, or a platform admin hands over for them. The admin path is also
the way out for a Responsable who already left (the departed-Responsable card).

**To whom: a member holding `MANAGE_PAYOUT_ACCOUNT`** (owner, 2026-11-20), typed 400
`LYDIA_RESPONSABLE_HANDOVER_HEIR_NOT_PAYOUT_MANAGER` otherwise: an heir without it could never reach
these screens to hand over in turn, so could never leave. The member bitmask is the whole rule for that
flag (`mayAct` grants it to no BDE super-admin, and the kinds that exclude it hold no Business), so
social reads it in the claim's own transaction. The picker offers exactly those members
(`handoverHeirs`, from `payoutManagerIds` on the payout read, sent while the switch is on).

**An heir who already is a cashier is PROMOTED in one step** (owner, 2026-11-20): typically the
Tresorier. The hand-over replaces their rights with the 13, with THEIR OWN number - another number is
the typed 409 `LYDIA_RESPONSABLE_HANDOVER_CASHIER_NUMBER` (the first number would keep rights no row could
remove). Their cashier row is closed in the record's transaction, before the Responsable row is inserted,
so no statement sees two live rows for them nor a moment without their rights recorded.

**No acceptance step** (owner, 2026-11-20): the heir is told, and that is enough. A confirmed hand-over
writes ONE bell row to the heir alone, `lydia_responsable_handed_over` ("Vous êtes désormais Responsable
de X sur Lydia Pro", opening the Lydia Pro help page), built like the cashier notice
(`LydiaCashierNotifier.tellResponsable`, behind `LYDIA_CASHIER_NOTIFICATIONS_ENABLED`, no push - Lydia's
SMS reaches them too). Its client floor is `1.7.3` (`notification-client-floor.ts`): the `1.7.2`
pre-releases already out cannot draw it, and a floor compares the version core only.

**The step order never leaves the Business without a confirmed Responsable - add first, remove second:**

1. **Claim** (`lydia-responsable-handover-claim`, social `LydiaCashiersService.claimHandover`): the ONE
   cashier claim of the association, taken in the transaction that locks the association row and the
   live cashier rows, after `planHandover` (`lydia-responsable-handover.ts`, a pure function) checks, in
   order: a CONFIRMED Responsable (`LYDIA_CASHIER_NO_RESPONSABLE` - an unconfirmed one resends first),
   the asker (`..._HANDOVER_FORBIDDEN`), a target who is someone else
   (`LYDIA_RESPONSABLE_HANDOVER_SAME_PERSON`), a member (`LYDIA_CASHIER_NOT_A_MEMBER`, read in the same
   transaction) holding `MANAGE_PAYOUT_ACCOUNT` (`..._HEIR_NOT_PAYOUT_MANAGER`), a cashier heir's own
   number (`..._CASHIER_NUMBER`), a number that is not the Responsable's nor another live row's
   (`LYDIA_CASHIER_PHONE_IN_USE`), and the Responsable's OTHER number slot free or holding exactly this
   number (`LYDIA_RESPONSABLE_PHONE_LOCKED`: a number change, or an earlier hand-over's leftover, is
   removed first). Then `LYDIA_CASHIER_IN_FLIGHT` while another operation holds the claim; an integration
   spec races two hand-overs. Social refuses its own two routes while ITS switch is off (409
   `LYDIA_RESPONSABLE_HANDOVER_DISABLED`, defence in depth behind core's).
2. **Add** the heir's number with the 13 rights (`addLydiaBusinessHolder`, the Responsable's own add:
   `business/addcashier`, Lydia's SMS on, then the `getpermission` READ-BACK of all 13). A typed refusal
   (signature, rights format, Business token) releases the claim - nothing changed at Lydia. No usable
   answer (`LYDIA_UNREACHABLE`) KEEPS it: the add may have happened, and every next attempt is
   `LYDIA_CASHIER_IN_FLIGHT` until a global admin who checked clears it (`lydia-enrolment-clear`, the
   same as an unknown add of lot 2). Not tracking that number is deliberate: Lydia answered `getpermission` for a never-added number with an error on dev (2026-11-18), so the removal of a number Lydia never added could not be confirmed.
3. **Record** (`lydia-responsable-handover`, `recordHandover`), ONE transaction under the claim token
   (`LYDIA_CASHIER_CLAIM_LOST` otherwise, nothing written), the Business re-read
   (`LYDIA_BUSINESS_CHANGED`), the heir's membership, `MANAGE_PAYOUT_ACCOUNT` and own cashier row
   re-read, and the association's name read for the heir's notice - nothing after the commit can fail
   the answer. `handoverOutcome` decides, and a refused heir WINS over Lydia's answer (left first, then
   no payout permission, then unconfirmed): a number for someone who may not hold it is never left
   tracked with nothing to remove it. The record answers the number core removes next (`remove`:
   `previous`, `current` or none):
   - **confirmed** - a promoted heir's cashier row and the old Responsable row are CLOSED (as a removal
     closes one), then the heir INSERTED as the live, confirmed Responsable, the old number moved to the
     new row's OTHER number (`previousPhoneSealed`, the slot every removal path, the departure debt and
     the delete/unlink guard already read; `remove: previous`). Close first, insert second: the partial
     unique indexes keep one live Responsable and one live row per member at every statement. The old
     holder has no live row any more. The heir is told (above).
   - **not confirmed** (the read-back short of the 13, or unreadable) - nothing moves: the old
     Responsable stays. A new number is TRACKED as their other number (Lydia holds it, rights unknown):
     the card shows it; a retry with the SAME number is planned as one (`retry`) and, confirmed, hands
     over; "Retirer cet autre numéro" removes it instead. A promoted cashier's row is marked UNCONFIRMED
     instead (its rights are unknown now, as after a role change Lydia did not confirm), and the hand-over
     may be asked again.
   - **the heir left meanwhile, or lost `MANAGE_PAYOUT_ACCOUNT`** (`target-left`, `heir-ineligible`;
     confirmed or not) - the same tracking, and its removal next: a number with every right, or unknown
     rights, for someone who may not hold the role (`previous` on the old Responsable, or `current` on a
     promoted cashier's own row). Core removes it, then answers the typed 409 `LYDIA_CASHIER_NOT_A_MEMBER`
     or `LYDIA_RESPONSABLE_HANDOVER_HEIR_NOT_PAYOUT_MANAGER`, WARN in its log, before Lydia's own
     unconfirmed answer. A promoted cashier who lost the permission loses their cashier seat with it
     (their own number may hold the 13 rights, so it is removed): core answers its own
     `LYDIA_RESPONSABLE_HANDOVER_HEIR_CASHIER_REMOVED` instead, and the screen says they are no longer a
     cashier - only once that removal is CONFIRMED. A removal that did not complete (another operation
     `IN_FLIGHT`, Lydia refusing it, or its re-read short of 0 rights) leaves the row live, unconfirmed
     or flagged: core answers `LYDIA_RESPONSABLE_HANDOVER_HEIR_CASHIER_ON_CARD`, and the screen says the
     number is still on the card, to remove there.
   - **no old row left** (an account erasure took it while the step ran) - the heir is recorded as the
     Responsable, confirmed or not, as lot 2 records one, whatever else the record read: no other
     Responsable number remains to remove theirs with (a removal needs one as its context, and the
     Business needs a manager). If the heir left too, the outcome is `target-left` and the row is a
     DEPARTED Responsable's: the departed-Responsable card asks a platform admin to hand over, which
     removes the number. If the heir is still a member but lost `MANAGE_PAYOUT_ACCOUNT`, the answer is
     what was recorded (`handed-over` or `unconfirmed`, never "not made" over a row that says
     otherwise; social logs it at ERROR), and the card names the missing right on the Responsable's row
     (`withoutPayout`, from `payoutManagerIds`): a manager grants it, or a platform admin hands over.
     The same line shows whenever a manager takes the right from a live Responsable later.
4. **Remove** the number the record names through the existing verified path (`LydiaCashierOps.revoke`:
   its own claim, `revokeTarget`'s checks with the live Responsable's number as the confirmed context,
   Lydia's removal, the re-read at 0 rights, `recordRevoke`). Only 0 rights clears it.
5. The claim is released by the record itself (step 3), and the removal's by its own record (step 4).

**Every failure leaves a state the next attempt or the card names**, never a clock and never a silent
half-hand-over:

| Where it stopped | State left | What happens next |
| --- | --- | --- |
| the claim refused | nothing claimed | the typed refusal on the screen |
| the add refused, typed | claim released, nothing at Lydia | retry |
| the add unanswered | claim KEPT | `IN_FLIGHT` for everyone until a global admin clears it |
| the read-back short of the 13 | old Responsable stays; the number tracked as their other number (a promoted cashier's row marked unconfirmed) | the card names it; retry the same number, or remove it |
| the record failed (no answer from social, or a 5xx) | claim KEPT; core's ERROR names the heir (8 characters) and the number's last two digits, and Lydia holds that number with every right (or unknown rights); its advice: "the claim KEPT - a global admin clears it first" | a global admin clears the claim (`lydia-enrolment-clear`), then the SAME hand-over again with the same number, or the number removed in the Lydia Pro app |
| the record REFUSED, typed, after Lydia added (`CLAIM_LOST`, `BUSINESS_CHANGED`, a lock, or a unique index answered as `ALREADY_SET`: the cashiers changed meanwhile) | nothing recorded, claim released; Lydia holds the number with no row; core's ERROR names the heir, the last two digits and the refusal's code ("refused the record (CODE), the claim released") | the SAME hand-over again with the same number (re-adding is safe, the read-back decides), or the number removed in the Lydia Pro app |
| the Responsable's stored number unreadable at the record | social logs an ERROR, then the 503; nothing written, claim kept | as "the record failed" |
| core stopped after the record, before the removal | the heir is Responsable; the old number is their other number, untried | the card names it; "Retirer cet autre numéro"; a new hand-over is `PHONE_LOCKED` until it is gone |
| the removal not confirmed (rights still read) | the old number flagged NOT confirmed on the heir's row | the card shows the flag; "Retirer cet autre numéro" asks again |
| another operation took the claim before the removal | the old number untried on the heir's row | the card names it (WARN, not ERROR) |

A successful hand-over answers `{ outcome: 'handed-over', previousNumberRemoved }`: an old number whose
removal is not confirmed never turns a done hand-over into a failure - the screen says the role is
handed over and that the old number still holds rights. Refusals are classified on the typed code
(`LYDIA_UNREACHABLE` versus any other `HttpException`), never on a message; core's record-failure advice
(`recordFailureAdvice`) follows the status social answered (a 4xx refusal, or no answer), never its text.

**The old holder is REMOVED, not demoted to Tresorier**: the simplest reversible option. Their row is
closed by the record and their number removed at Lydia; they stay a member and can be added back as a
cashier with any role afterwards. Keeping them as Tresorier would mean a second add (another set of
rights to prove) inside the same step, for a case a manager covers with "Ajouter" in one more gesture.

**After the hand-over, the departure rule applies to the heir**: while the switch is on, removing the
membership of the person holding the live, CONFIRMED Responsable row of the association's MANAGED
Business - the hand-over's own predicate, so the rule never holds someone the hand-over could not take
the role from (an unconfirmed Responsable leaves freely) - is the typed 409
`LYDIA_RESPONSABLE_MUST_HAND_OVER`: leaving, or being removed by a member or a manager
(`AssociationsService.assertNotLydiaResponsable`, read under the association lock that both the removal
and the hand-over's record take, so a removal cannot slip between the hand-over's checks and its
record). The old holder, no longer Responsable, leaves freely. The "Quitter" button and the roster
editor word the code. **A platform admin may remove a live Responsable without a hand-over** (owner,
2026-11-20): the roster editor answers the refusal with a confirmation the admin must TYPE (the
association's name) under *"La retirer sans passation laisse à son numéro tous ses droits Lydia, jusqu'à
ce qu'il soit retiré"*, then sends the removal again with `?lydiaResponsableAcknowledged=true`
(`removeRosterMember`, `lydiaResponsableRemoval.ts`); the server honours it for a platform admin only and
says it at ERROR. The departure then keeps the current number, said at ERROR, and the card asks for a new
Responsable, as before the switch.

**What the departure rule never blocks**: an **account erasure** (a GDPR right, Art. 17) and the
**deletion of the association** do not go through `removeMember`, so the rule never reaches them. The
association's deletion has its own typed refusal while a number other than the Responsable's current one
is live (`LYDIA_CASHIERS_LIVE`, above). An erasure of the Responsable removes their OTHER number if any
(`revokeBeforeErasure`), but their CURRENT number stays live at Lydia - the Business needs a manager, and
no other Responsable number exists to remove it with: Lydia keeps listing it with every right, under no
row, until a platform admin enrols a new Responsable and removes it in the Lydia Pro app. That is the
p2 entry's item 6 ([p2](../../backlog.d/forms-payments-and-shop.md#p2---a-lydia-cashier-add-binds-the-person-and-not-the-number)),
and the hand-over does not change it.

**The screen** (`LydiaCashiersSection.svelte`): "Transférer le rôle" on the Responsable's row
(`canHandOver` in `lydiaCashiersView`: gate on, the row confirmed, the reader the Responsable or a
platform admin) opens a member picker - the payout managers other than the Responsable, a cashier among
them included (`handoverHeirs`) - and a number field; then a confirmation states the consequence, *"X
deviendra Responsable ; votre numéro perdra ses droits Lydia"* (a platform admin reads which number, by
its last two digits). Every string is Paraglide; the refusals are worded from their codes
(`lydiaHandoverErrorText`).

**One claim for every cashier operation of an association**: `associations."lydiaResponsableStartedAt"`
(migration 118) plus a random token, `"lydiaCashierClaimToken"` (migration 119;
`apps/social-service/src/associations/lydia-cashier-claim.ts`). It is taken by the Responsable's step and
by every add, role change, removal and erasure, IN the transaction that locks the association row
(`FOR UPDATE`) and the cashier rows its checks read and open - so what was checked is what is acted on
(`LYDIA_CASHIER_IN_FLIGHT` / `LYDIA_RESPONSABLE_IN_FLIGHT` while held). The token travels with core's
request; ONLY a release or a record carrying it clears the claim (`LYDIA_CASHIER_CLAIM_LOST` otherwise,
nothing written), so a late answer can never clear a claim another operation took after a global admin
cleared the first (`lydia-enrolment-clear`, which clears both columns). A record takes `confirmed` only as
an explicit boolean (`LYDIA_CASHIER_CONFIRMED_REQUIRED`, 400); that 400, like any malformed record
carrying its token, releases the claim. One live row per member
(`lydia_cashiers_one_live_member`, migration 119) refuses two records of the same member, typed
(`LYDIA_CASHIER_ALREADY_SET`). Integration specs on PostgreSQL race two adds, two records under one
claim, and an add with a removal, and walk the number change, the unconfirmed new number and the way back.

**core-service and social-service DEPLOY TOGETHER for lot 3.** The claim token is written by social
and carried by core: a core older than this lot never sends it back, so its releases and records are
refused and the claim stays held (every cashier step of that association answers `IN_FLIGHT`). The
global admin's clear (`lydia-enrolment-clear`) lifts such a stuck claim.

**The account's erasure** first asks Lydia to remove the account's cashier numbers, best effort
([account-erasure](../../account-erasure.md)), through core's INTERNAL route
`POST /api/internal/lydia-cashiers/revoke` (not routed by nginx, `X-Internal-Secret` guarded): per
association it takes the claim WITHOUT waiting (an operation in flight: that association is skipped, at
ERROR), never targets the Responsable's current number nor a number another live row holds, and
releases the claim after.

**A cashier row that outlives its person's erasure is DETACHED (owner, 2026-12-28, migration 260)**:
Lydia may still list a Tresorier's or Vendeur's number when their account is erased, and a deleted row
would leave Canari not knowing which number to remove. So the erasure keeps that live row, WITHOUT the
person: `userId` NULL (the column lost its NOT NULL), `detachedAt` set, `phoneEnd` and `previousPhoneEnd`
cleared, `addedByUserId` anonymised; only the sealed phone stays. `lydia_cashiers_one_live_member` needs
no change (NULLs are distinct in a unique index: any number of detached rows coexist, none is ever "the
member"), and `CASHIER_DEPARTED_SQL` is true for it (no membership matches a NULL), so every departure
path already owns it. It ends by a PROOF, never a clock: `settleDepartures` pays it like any departure
(card read, release), `recordRevoke` DELETES a detached row once Lydia's re-read confirms 0 rights, the
DAILY `sweepDetached` (cron `35 4 * * *` in `PaidNotGrantedScheduler`, trigger `detached-sweep`) asks again
even for a number already flagged, and the owner's CEILING of `DETACHED_CASHIER_RETENTION_DAYS` = 30 days
deletes the row anyway with `[AUDIT] [LYDIA] a detached cashier row of association X expired ...` at
ERROR (association, never a person: a human removes the number in the Lydia console). A row closed some
other way (an unlink) is deleted by the same sweep. The card draws it as "Ancien caissier (compte
supprime) - retrait chez Lydia en attente" (`asso_lydia_cashier_detached_title`), no name, no digits, still
with "Retirer". **A Responsable's row is NOT detached** (reversible choice): the verified path never removes
a Responsable's current number (it needs a Responsable's own number as context) and a detached one would
hold the `lydia_cashiers_one_responsable` slot and be read as
the Business's Responsable; it is deleted as before with its ERROR line. Local dev: migration 260 is
classified OTHER by `migration-class.mjs` (`DROP NOT NULL`), so a replayed local database keeps the old
constraint. Register C23 and the privacy policy carry the retention line (sealed number of an erased
cashier: until Lydia confirms its removal, 30 days at most).

**Two consequences of keeping the sealed number** (review of #5502). (1) A detached row's number still
counts as held by a live row, so adding the SAME number again (to anyone) is refused with
`LYDIA_CASHIER_PHONE_IN_USE` for up to 30 days, or until Lydia confirms the removal: Lydia still lists
it, and a re-add would overwrite or confuse its rights. (2) A detached row is retried only while its
Business is the association's managed one (`managedVendorTokenSql` in `settleDepartures`): on an
unlinked or replaced Business nothing is asked, and the row only EXPIRES at 30 days with its ERROR line
naming the association. The detached log line names the association and no account.

**Migration 119's rollback is guarded**: it drops the columns only when no row still tracks another number
or an unconfirmed removal (`previousPhoneSealed`, `revokeUnconfirmedAt` and `previousRevokeUnconfirmedAt`
all null) - otherwise it RAISEs, since dropping them would lose a number Lydia may still list.

**The screen**: a "Caissiers" section of the payments area, drawn once the Business is linked and the
Responsable confirmed (`LydiaCashiersSection.svelte`, its view model `lydiaCashiersView` in
`lydiaCashiers.ts`): each live cashier with role, number ending, state (confirmed / not yet confirmed by
Lydia / removal not confirmed), date added and by whom; Ajouter and Changer le rôle behind the gate,
Retirer with a confirm dialog, never on the Responsable's current number. Every string is Paraglide, in
plain words. The help page `/help/lydia-pro` explains Lydia Pro and what each role allows.

## Enrolment goes through Canari, and only through it (2026-10-23)

**The user's decision, 2026-10-23:** every association's Lydia Business is CREATED by Canari's
onboarding (`business/create` under Canari's Provider). Linking an account the association already holds
with Lydia is not offered, because the partnership with Lydia rests on the Businesses Canari's Provider
creates; a direct database edit could still link one, and is not to be done. Lydia does accept such an
older account under our Provider ([lydia-api](../../lydia-api.md#1-the-four-credentials-and-what-each-is-for)),
which is exactly why the rule has to be written rather than enforced by Lydia.

**The first production payment (2026-10-23)**, run by the user and the lead session: one real payment of
the minimum amount through an association's older Business, linked by hand for the test and unlinked
afterwards. The `confirm` callback reached Canari's route and verified with the pasted Business key. The
same day, two Businesses were created through the onboarding in production; neither is validated yet.

**What that run found, and where each stands** (the work package is in
[lydia-api](../../lydia-api.md)):

- The card said "En attente" and offered a console link that answered 404: since lot 2 it is a step
  screen, and the link is gone.
- A NEW Business's holder reaches Lydia's activation once added by the Provider-signed
  `business/addcashier`: Canari calls it since lot 2 (the Responsable, above).
- "Pending" could not tell "waiting for Lydia" from "validated, not yet marked": since lot 2 the
  `BUSINESS_VALIDATED` webhook marks the Business ready, and error 5 / 2701 on a real `request/do`
  reverts it (above). The Tresorier and Vendeur roles, changing and removing a cashier: lot 3
  ([above](#the-cashiers-enrolment-lot-3)).

## A shop manager edits a product's name, description and price; past purchases keep their price (owner, 2026-12-10)

The Boutique screen's per-product settings panel (`EditBoutiqueTab`) now edits the NAME, the
DESCRIPTION and the base PRICE in the same form and the same save as the limits, through the
existing `PATCH /associations/:id/products/:productId` (`MANAGE_PRODUCTS`); only the fields that
changed are sent (`productIdentityEdits`). Rules kept: a pricing grid REPLACES the base price, so the
price field is hidden while one is on and never sent; a pay-what-you-want product has no base price
to edit; membership tiers are edited only in the Cotisations tab and `balance_topup` (Cercle) only by
a platform admin - this tab lists neither, and the server still refuses the latter.

**Past purchases are never rewritten** (verified in the code, not assumed). A checkout row freezes
`amountCents` and `productName` when it is opened; settlement (`settlePaidCheckout`) writes the
purchase record from the ROW, so an attempt opened at the old price and paid after the edit settles at
the amount Lydia was asked for, under the name it had. Refunds, the purchases screen and the Excel
export read the purchase record's own `amountCents`, never the product. A cash sale quotes the price at
the time of the sale. Only the NEXT purchase pays the new price. Guarded by `products.service.spec.ts`
(`settles a base-price edit made while the buyer is at Lydia at the amount REQUESTED`).

**Audited.** `ProductsService.update` logs one `[AUDIT] [SHOP]` line per edit: the actor, and the names
of the fields that really changed (a price as `amountCents(old->new)`), never the text of a
description. Decision: [decisions](../../decisions/2026-12-10/a-product-is-editable-past-purchases-keep-their-price.md).

## A product checkout is a row, one per attempt (2026-10-21)

**What broke (measured on dev, sandbox, 2026-10-21).** A boutique checkout sent Lydia the order_ref
`product:<productId>:<userId>`, the SAME string every time, and Lydia refuses a second `request/do`
carrying an order_ref it has seen (error 3, "order_ref deja utilise"). So after one declined or
expired attempt a product could never be bought again (a repeatable one only once), Canari's own
"already purchased" check never fired - nothing was ever recorded to fire it - and the shop showed
Lydia's raw error. Nothing on Canari's side held the request a purchase was waiting on, which is
also why a verified product callback fulfilled nothing (above).

**The attempt row** (`product_checkouts`, social-service migration `101`): product, buyer, the
product's association, the association whose account the request was issued to
(`paymentAssociationId` - itself, or its approved parent at the time) and that account's Lydia
Business (`vendorToken`, a snapshot: the request is read, cancelled and its callback checked with the
Business that HOLDS it, even after the association relinks another one), the amount in cents resolved
at checkout, a name snapshot, Lydia's `request_uuid` and numeric `request_id` (NULL until the issuing
call answers them), `expiresAt`, and `status` `open | paid | declined | expired | cancelled`. Only
`paid` counts as a purchase.

**The order_ref names the attempt, and no buyer**: `product:<productId>:<checkoutId>`, 81 characters,
parsed by core's `parseLydiaOrderRef` (`lydia-order-ref.ts`). It is shorter than the 109-character
two-part form Lydia was measured to accept, so its length is inside what was measured; the buyer is
the row's. The old `product:<productId>:<64-hex userId>` is NOT parsed and has no shim: the old parser
demanded a UUID user id, so no request ever issued with it was parseable either. The request is sent
`expire_time` = 30 min (`PRODUCT_REQUEST_LIFETIME_SECONDS`), so an abandoned attempt closes at Lydia
instead of staying payable at an old price.

**Reading an attempt at Lydia** (`readAndApplyRequestState`, through `payments/request-state`): by its
`request_uuid`, or - when the issuing call never answered one - by its order_ref, which Lydia's
`request/state` also finds (measured 2026-10-15, [above](#requeststate-the-payers-own-cancel-and-a-callback-that-is-parsed-2026-10-15-1830z)).
Only a lookup by order_ref may answer `not-found` (Lydia's error 2 "Requete introuvable", measured on
an unknown order_ref): that attempt's request/do never reached Lydia, and it closes `cancelled`.
`request-state` accepts only Canari's own product grammar there, never a free string. `paid` is
settled, state 5 closes `declined` (measured 2026-10-21), state 6 `expired` past `expiresAt` and
`cancelled` before it (the state alone cannot tell them apart), `open` and `unknown` change nothing.
The states are #2210's ONE typed mapping (`toRequestState` in `forms/seat-hold.ts`); `not-found` is
read before it because it answers a lookup, not a request. That closure is logged at WARN with the
order_ref.

**Opening an attempt** (`ProductsService.createCheckoutSession`), in this order:

1. **The buyer's previous OPEN attempt of this product is settled at Lydia** - cancelled by its
   numeric id (`payments/cancel-request`), or, when the cancel answers `already-settled` (error 2) or
   there is no numeric id, read: paid is RECORDED (no second request is issued), closed / declined /
   not found closes the row. An open row naming no request and written less than 3 minutes ago
   (`CHECKOUT_ISSUE_WINDOW_MS`, over social's 120 s call timeout) is being issued right now:
   `CHECKOUT_IN_PROGRESS` (409). Anything still unproven - Lydia answers open, the cancel or the read
   fails - refuses `PREVIOUS_CHECKOUT_OPEN` (409, "at most 35
   minutes"), and **that refusal ends**: past `expiresAt` + 5 min (`CHECKOUT_EXPIRY_MARGIN_MS`) the
   request was sent an `expire_time` that has run out, so the attempt is closed `expired` at ERROR and
   the buyer may retry. The margin covers Lydia's expiry being counted from the request's creation,
   a little after `expiresAt`.
2. **"Already purchased" is decided by Canari**, from `purchase_records`, before any request:
   `PRODUCT_ALREADY_PURCHASED` (409). A declined, expired or cancelled attempt is not a purchase.
3. **The row is written `open`**; a second open row for one product and buyer loses on the partial
   unique index `product_checkouts_one_open` (a double click) and is answered `CHECKOUT_IN_PROGRESS`.
4. **The request is issued.** A 4xx from core is an ANSWER (nothing was issued) and releases the row
   `cancelled` - an HTTP 4xx from Lydia itself included, which core answers as the same typed
   `PAYMENT_PROVIDER_REFUSED` 400 as an `error` code. Except 408, 409, 425 and 429
   (`LYDIA_HTTP_NOT_A_REFUSAL`): after those Lydia may have created the request, so they stay a LOST
   call - releasing an attempt that is then paid would be a second charge. A LOST call - a timeout, a 5xx, a 2xx without the ids - leaves it `open` with no ids,
   logged at ERROR. Core bounds its own call to Lydia at 60 s (`LYDIA_CALL_TIMEOUT_MS`, under the
   120 s social waits), so core always answers - a 5xx - before social gives up on it;
   Lydia may hold the request all the same, so it is read by its order_ref at the
   buyer's next attempt, return or confirm callback, never closed on a guess. The return URLs carry
   `checkout_id`, `association_id` and `productId`.

**Settling** is ONE path, `settlePaidCheckout`: the row is locked (`FOR UPDATE`), and its move to
`paid`, the purchase record and the granted tag commit together - a second `paid` answer (the
callback and the return, or two return reads) finds `paid` under the lock and records nothing.
**Measured against a real PostgreSQL** (`product-checkout.integration.spec.ts`, gated on
`SOCIAL_IT_DATABASE_URL`): eight concurrent settlements of one attempt write ONE record, and with the
lock removed the same test wrote three. Product, buyer and amount are the ROW's, never the callback's
or the return query's. A `paid` answer over a CLOSED row is still recorded (the money was taken) and
logged at ERROR: the buyer may have paid a later attempt too, so for a non-repeatable product it is
very probably a second charge for a human to refund. **A top-up's Cercle credit is an OUTBOX row** (decided 2026-12-13): the `pending` `webhook_deliveries`
row is written INSIDE the settlement's transaction (`enqueueTopUpDelivery`; the completion of an id-less
record writes it in its own), so the payment and the duty to credit commit together. The send happens
right after the commit (`deliverQueued`) and again, for any row still `pending`, in the five-minute sweep.
A process killed between the two leaves the row, never a paid top-up nobody knows is owed. Who is sending
is told by a CLAIM, never a clock: a session-level PostgreSQL advisory lock on the delivery, held for the
whole send on a connection of its own, which the database releases when the process dies. A sender takes
it with `pg_try_advisory_lock`, re-reads the row UNDER it and sends only while it is still `pending`, so
the live send and the sweep never both send. The daily `[CERCLE_UNQUEUED]` line counts paid online top-ups
with NO delivery row (the old recovery query), the proof the invariant holds. A top-up product with NO
webhook configured is EXCLUDED from that count (decided 2026-12-13): nothing is ever queued for it, so
counting it would raise the daily warning forever, which is noise; the settlement already logs that
product once per sale. A claim whose lock query throws, or whose unlock answers false, has its
connection destroyed rather than pooled, so no session carries a lock the pool cannot see.

**The payment id** recorded (`purchase_records.stripePaymentIntentId`, the tag's `paymentIntentId`,
the top-up's) is the numeric `request_id`, which `request/state` never answers. A lost request/do
leaves the row without it, so a verified callback STORES its `request_id` on the row before the row is
settled (`storeCallbackRequestId`, conditional on the column being NULL; a row holding another id is
refused at ERROR). An attempt the payer's return settled first, with no id yet, is recorded with none
and - for a top-up - logged at ERROR, "top-up NOT dispatched"; the callback then completes it
(`completePaidWithoutRequestId`, run on EVERY paid outcome of a callback: its row read is unlocked,
so the return may settle the attempt between that read and the callback's own settlement, which then
finds it paid and records nothing - a real-PostgreSQL test drives exactly that interleaving): the record takes the id while it is still NULL, and only the call
that wrote it dispatches the top-up - eight racing completions against a real PostgreSQL write it
once (the control without `IS NULL` wrote it eight times). The tag's `manualGrant` says how the
purchase was PAID (cash or online), never inferred from a missing id.

**Who triggers it.** The reconciliation sweep, for an attempt still `open` once its request has
ended, on a VERIFIED answer only ([lydia-api](../../lydia-api.md#7-reconciliation---the-sweep-lydias-documentation-asks-for):
`applyRequestState`, the one mapping the return and the callback use) - an attempt whose read gave
a FINAL answer it cannot act on (a mismatch, unsigned, no usable key, a refusal on the allowlist) is
closed `expired` (`expireUnprovenCheckout`), which only a later callback still records over; one Lydia
says is still open is cancelled there first; no answer, a fault of core, a refusal not known final or a
failed write leaves it open for the next tick. The payer's return: the shop page polls
`POST /api/associations/:id/products/:productId/checkouts/:checkoutId/confirm` while the attempt
is open (at most 10 reads, 3 s apart, throttled per user and attempt like the form's
`confirm-payment`) and says paid / still waiting / declined / not completed through Paraglide
(`$lib/shop/checkoutReturn.ts`). Only the buyer's own attempt of that product of that association
is found. **And Lydia's verified confirm callback** (`webhook.controller.ts`, changed by this lot:
the product branch that logged "NOT fulfilled" now hands the attempt over) - core posts
`{ checkoutId, requestId, vendorToken }` to social's internal `products/:productId/purchase-completed`.
A TRIGGER ONLY: the attempt is found by the id its order_ref carries, so one whose ids were never
stored is found too; it must be of that product, the verified Business must be the account the
attempt was issued to (the row's `vendorToken` - an authentic callback of association A never settles
B's attempt, and neither does a Business the association linked after the issue), and `requestId` must
not be another request than the one the attempt stored. Each refusal is logged at ERROR and reads nothing. Then the attempt is read at
Lydia like the return does, even when closed. No buyer and no amount cross. A read that fails answers
`unreadable`, which core turns into the 503 Lydia retries. A verified product cancel or expire is
logged and applies nothing: the attempt is read at its next return, retry or confirm.

**Not measured:** the
confirm callback of a PAID boutique request end to end, the 81-character order_ref itself at Lydia
(only the 109-character form was), and the deep-link return on a phone. **Known and not closed
here:** a request/do that reaches Lydia after core's 60 s bound (Lydia's own processing, not
Canari's wait) may still create a request after the 3-minute window; if that attempt was meanwhile
read `not-found` and closed, a payment for it is still recorded by its callback (paid over a closed
row, at ERROR). What a confirmed callback answered `open` leaves is the sweep's
([migration 219](#a-confirm-callback-lydias-state-lags-behind-migration-219)).
Concurrent attempts of DIFFERENT buyers can still oversell `maxPurchasesTotal`, as before this lot.

## A confirm callback Lydia's state lags behind (migration 219)

Lydia can answer `open` to a state read of a request whose callback already said confirmed. The callback
is never the payment (a payout manager who knows the key they typed can sign a confirm for an unpaid
checkout), so a verified confirm that still reads `open` changes no money:

- `handlePurchaseCompleted` re-reads the attempt from the database (the payer's return may have settled
  it meanwhile: the record then takes the callback's request id) and, if still `open`, stamps
  `product_checkouts."confirmCallbackAt"` once (`keepConfirmEvidence`).
- `LydiaReconciliationService.sweepConfirmedCallbacks` (5-minute tick, behind `LYDIA_RECONCILE_ENABLED`
  like the rest of the sweep) reads each such attempt at Lydia again once the evidence is a minute old,
  with the signature verified over the row's amount, and settles ONLY on a verified `paid` through
  `applyRequestState`. `open`, unsigned, mismatched or refused answers leave the attempt untouched; the
  end-of-life sweep still owns the cancel and the close.
- ON in production since 2026-12-17 (the signed amount format was measured, [lydia-api](../../lydia-api.md#7-reconciliation---the-sweep-lydias-documentation-asks-for)).
- Proven in `lydia-confirmed-callback.spec.ts` (a forged confirm that Lydia keeps answering `open` grants
  nothing; a verified paid records once, the one writer being `settlePaidCheckout` under its row lock).

## A form answer sends one order_ref per request (2026-10-27)

**What broke.** The boutique's defect above, on forms: a paid answer's retry (after a declined,
cancelled or expired request) REUSES its live pending row (`FormsService.submit`), and every request
of that row carried the same order_ref `form:<submissionId>`, which Lydia refuses on the second
`request/do` (error 3, measured 2026-10-21, [lydia-api](../../lydia-api.md#requestdo---ask-a-payer-for-money)).

**The fix needs no migration.** `formOrderRef` (social-service `forms/form-order-ref.ts`) sends
`form:<submissionId>:<8 hex digits>`, 50 characters (`FORM_ORDER_REF_MAX_LENGTH`, pinned by a test),
32 random bits per request. Lydia documents no maximum length, so the string is kept short and well
inside the 109 characters measured accepted ([lydia-api](../../lydia-api.md#requestdo---ask-a-payer-for-money));
the submission id keeps it unique across answers, and the attempt part only has to differ between the
few requests of one answer. The attempt part is NOT
stored, because nothing reads a form request by its order_ref: every read, cancel and settle goes
through the row's own stored ids (`paymentRequestId`, `stripeSessionId`), unlike a boutique attempt
whose issuing call may never have answered them. Core's `parseLydiaOrderRef` returns only the
submission for both this grammar and the legacy `form:<submissionId>` (requests open at the deploy
still call back with it), so a callback about an OLD request names the same row and is decided as
before: a cancel for a request the row no longer names is `other-request`, a confirm reads the row's
CURRENT request and accuses at ERROR the request it does not name. `markPaid` stays the one writer
of `paid`. Proven on PostgreSQL by `form-order-ref.integration.spec.ts`.

**Not measured at Lydia:** a sandbox run on 2026-10-27 could not reach the order_ref check - a fresh
sandbox Business answers error 5 first ([lydia-api](../../lydia-api.md#requestdo---ask-a-payer-for-money)) -
so the 50-character form order_ref and the second request of one submission are owed a run with a
validated sandbox Business.

## Refunds from Canari (enrolment lot 4)

**Who.** A `MANAGE_PAYOUT_ACCOUNT` holder of the association whose Lydia Business took the payment
(`RefundsService.assertPayoutManager`), through Canari and never through the Lydia console - and
only of a payment that is the association's OWN or one of an association whose payments it serves by
an APPROVED delegation (`approvedDelegateIds`); any other payment is `404`, whatever its Business. The
purchases screen (`EditAchatsTab`, itself a `MANAGE_PRODUCTS` screen) asks `GET
/associations/:id/refunds`; a 403 hides every refund control and the statement, never the list.

**Which payments.** Only a payment Lydia CONFIRMED (`paid` or `paid_not_granted`, method `online`)
whose Lydia transaction Canari can name, on a Business the association holds NOW - its active one, or
the historical account a [bridge](#a-historical-account-collects-until-the-enrolled-business-is-validated-owner-2026-11-13) switched away from, kept for exactly this
(`vendorTokensHeldBy`):

| Reason a payment shows no "Rembourser" | What it means |
| --- | --- |
| `not-online` | cash, or before Lydia: nothing at Lydia to refund |
| `not-received` | not money kept (already refunded in full, cancelled, waiting for cash) |
| `untraceable` | Canari never kept the transaction: a form answer paid before migration 120 (its `order_ref` was never stored), a boutique purchase before migration 101 |
| `other-business` | the payment went to a Business this association does not hold now (a delegated child's payment, or a Business replaced since) |

A boutique purchase is traced through its paid `product_checkouts` row (`order_ref`
`product:<productId>:<checkoutId>`, the checkout's `vendorToken`); a form payment through
`purchase_records.submissionId` to `submissions.lydiaOrderRef` / `lydiaVendorToken`, written by the
issuing call from migration 120 on. An answer keeps ONE `order_ref`, the last request's, and that is
the one the money came through: a retry first settles the request before it at Lydia (cancelled, or
found paid and nothing new issued) and is refused while it cannot, so an answer never holds two
payable requests.

**Idempotence from durable state.** A refund is a `lydia_refunds` row written `pending` BEFORE core
asks Lydia, in one transaction holding the payment record's row lock, unique per (payment, client
key): the dialog draws the key once, so a resent request finds its own row and calls nothing. At most
ONE `pending` row per payment (a partial unique index): another refund is `LYDIA_REFUND_IN_FLIGHT`.
The sum of `pending` and `confirmed` refunds is checked under the same lock and never exceeds the
amount paid (`LYDIA_REFUND_EXCEEDS_PAID`, with `remainingCents`); a TOTAL refund is the whole payment
with nothing refunded before. Proven on PostgreSQL with eight racing refunds
(`refunds.integration.spec.ts`).

**An unknown outcome is never retried blind.** Lydia's `transaction/refund` takes no idempotency
key, and Lydia offers Canari NO read of a refund ([lydia-api](../../lydia-api.md#refunds---transactionrefund-measured-on-homologation-2026-10-31)).
So core's answer is classified on its STATUS and typed code: a 409 is a refusal Lydia answered (the
row `refused`, its code recorded); a 400, 403 or 503 `PAYMENT_SERVICE_NOT_READY` means nothing was
sent (`refused`, `not-sent`); anything else - a 504, another 5xx, no response - may have refunded, and
the row STAYS `pending` with `outcome = 'no-answer'`: the route answers 504
`LYDIA_REFUND_UNCONFIRMED`. A 2xx counts as a refund only when its body says so - core's `{ ok: true
}`, itself given only for Lydia's `error: "0"` - and any other 2xx body is `no-answer` too, logged at
ERROR. **The re-check is the manager's**: the row offers "Vérifier", the manager reads the
association's own history in the Lydia Pro app and declares what they see (`POST
/associations/:id/refunds/:refundId/resolve`, `{ refunded }` - a boolean or `400
LYDIA_REFUND_INVALID`, never read as "no"), audited as `declared-refunded` / `declared-not-refunded`
with who and when. Only then can a new refund of the payment be asked.

**In progress is not unconfirmed.** While the call runs the row is `pending` with NO outcome: the
screen says "Remboursement en cours", offers no check, and `resolve` answers `LYDIA_REFUND_IN_FLIGHT`
- declaring a refund still being asked "not refunded" would free the payment for a second refund that
could overtake the first. Only `no-answer` is checkable.

**One refund, one connection.** The claim, the call stamp, the outcome and its fallback mark all run
on the refund's own query runner (`runner.manager` is passed down to `settle` and `markUnrecorded`):
a refund that held one pool connection while asking for a second (pool max 10, 10 s connect timeout,
`app.module.ts`) starved the service at about ten concurrent refunds, and a confirmed refund could
then not even be marked unrecorded. Proven by an integration spec that refunds on a pool of ONE.

**A running call is told from a dead one by a lock AND a termination bound.** The refund takes a
session-level advisory lock on its row (`REFUND_CALL_LOCK_KEY`) INSIDE the transaction that writes
the row, holds it on the same connection until the outcome is written, and stamps `calledAt` (the
DATABASE clock) on that connection just before core is asked - nothing is sent if the stamp fails.
`sweepAbandoned` marks a `pending` row with no outcome `no-answer` (an ERROR line each) only when its
lock is FREE **and** its call never started or started more than `REFUND_CALL_BOUND_MS` ago, read
with the database's `now()`. The bound is a termination proof, not a guess: it is the timeout
`askLydia` puts on core (`CORE_REFUND_TIMEOUT_MS`, 90 s, axios `timeout`), itself over core's own
bound on Lydia (`LYDIA_CALL_TIMEOUT_MS`, 60 s). The lock alone was not enough: a connection lost
while its process lives frees it with the call still running. Such a call can no longer write its
answer either - its connection is the one that died - so once the bound has passed it is over, and
the row is checked against Lydia like any unanswered one. The sweep runs at boot, and before the
refunds are read or checked. **Replicas:** social-service is `overlap` (a deploy runs the old and the
new replica side by side, [cicd](../../cicd.md)); the lock is held by whichever replica makes the
call and the bound counts on the database clock, so the sweep is right on either. A connection whose
lock cannot be released is DESTROYED (`releasePostgresConnection(err)`), never returned to the pool
still holding it.

**A late answer is kept and shown, never dropped.** When Lydia's own answer reaches a row already
settled, it is logged at ERROR naming both outcomes and stored in `lateOutcome` beside the first.
When it CONTRADICTS the settlement (`lateAnswerOf` / `CONTRADICTED_SQL`), the managers' view says so
in plain words ("Lydia a répondu plus tard : remboursement effectué, à vérifier") and the hourly
report counts it: `[LYDIA_REFUND_CONTRADICTED] count=N` at ERROR in `PaidNotGrantedScheduler`, the
job that already reports payments not delivered. Nothing closes such a row: it stays counted.

**Lydia refunded and Canari failed to record it** (the transaction writing the outcome threw): the
row is marked `outcome = 'refunded-unrecorded'` in a transaction of its own, still `pending` - it
blocks every new refund of the payment and counts in the sum cap - and the route answers its view,
`state: 'unrecorded'`. The screen says "Remboursé par Lydia, à enregistrer" and offers "Enregistrer",
which may only record it (`resolve` with `refunded: true`; `false` is `LYDIA_REFUND_NOT_PENDING`),
keeping Lydia's own `refunded` as the outcome beside the manager's name. If that mark fails too, the
row keeps no outcome and the sweep makes it `no-answer`.

**A replay answers 200 with the first refund as it stands** - refused, in progress, unconfirmed or
unrecorded included - so the dialog reads the refund's `state`, never the HTTP status.

**What a TOTAL refund withdraws**, in the same transaction that records Lydia's confirmation (the
buyer's tier lock first, then the rows), recorded in `sideEffect`:

| Payment | Withdrawn |
| --- | --- |
| a boutique membership | the tier THIS payment delivered (`metadata.paymentIntentId`); one renewed by another payment since is kept (`cotisation-not-held`) |
| a form answer | its seat (`paymentStatus` `refunded`, under `lockFormSeats`; `refunded` is a settled status, so a late confirmation is a replay), and the tier it granted (`metadata.submissionId`) |
| another boutique product | the purchase is marked `refunded` |
| a Cercle top-up (`association_products.type = 'balance_topup'`, the test the top-up dispatch uses) | **the money only**: the balance at the Cercle and every tier are untouched (`topup-balance-unchanged`), and the confirmation tells the manager to correct the balance at the Cercle |
| a product deleted since | no tier and no seat: what it was cannot be told (`not-applied-unidentified`); the record still becomes `refunded` |

Every payment refunded in TOTAL has its record become `refunded` (`LISTED_PURCHASE_STATUSES`: still
listed, never counted as received). A PARTIAL refund withdraws nothing, and **partial refunds that
add up to the whole payment withdraw nothing either**: the record stays `paid`, the tier and the
seat stay - only a TOTAL refund, asked on a payment nothing was refunded from, withdraws. A manager
who wants both refunds the whole at once.

**The audit** is the row itself - who asked, when, the payment, total or partial, the amount, the
reason, Lydia's answer and when, what it withdrew, and who checked an unconfirmed one - plus an
`[AUDIT]` line when it settles. Register entry C24
([register](../../compliance/register-of-processing.md)); the managers' ids are anonymised at their
erasure.

**The payer's notice** (`lydia_refund_issued`) is sent since 2026-12-12 (`LYDIA_REFUND_NOTIFICATIONS_ENABLED =
true`, kept as the kill switch; the floor check is in [legacy-compatibility](../../legacy-compatibility.md)); Lydia's own
e-mail to the payer (`notify_payer`, on by default) tells them as well.

**The statement** (`GET /associations/:id/statement`) is Canari's own records only: every payment
listed and every confirmed refund (a negative amount), with the totals, as DATA. A refund sits on the
statement of the association whose PAYMENT it gives back, beside that payment - a parent refunding a
delegate's payment does not see it on its own statement, which lists none of the delegate's payments
(the line would name nothing and the balance would go negative). The refund's reason, typed by the
manager, is exported as written and may name a person (register C24). The client writes
the file (`statementCsv`, `refundWording.ts`): `;`-separated UTF-8 with a BOM, every word in its own
language, a text cell a spreadsheet would run as a formula prefixed with `'`. It names no payer.
**Why not a server-built file like the forms' and bookings' exports:** those take their words in the
request, and a CSV - text, unlike their xlsx - built from request words is request text echoed back
(CodeQL `js/reflected-xss` on this pull request); data in, words on the client, removes that path.

**Not built:** a refund screen for a delegated child's payments in the parent's delegation tab (the
route works for the parent, which holds the Business); refunding a booking (bookings take no payment).

## A historical account collects until the enrolled Business is validated (owner, 2026-11-13)

**TEMPORARY** ([legacy-compatibility](../../legacy-compatibility.md#removal-once-no-association-is-left-with-a-historical-active-account---the-lydia-account-bridge-owner-2026-11-13)).
Some associations (the BDE and Le Cercle today) collected through a Lydia account they held before
Canari's enrolment existed. They enrol through Canari like everyone else
([above](#enrolment-goes-through-canari-and-only-through-it-2026-10-23)), and Canari keeps collecting
on the historical account until Lydia VALIDATES the new Business, then switches by itself. A Business
Lydia has not validated answers every `request/do` with error 5, so its tokens never collect before
then. Generic: nothing names an association; a person opens the bridge (below).

**The model** (migration 167, `lydia_account_bridges`, `lydia-account-bridge.ts`). The association's
`lydiaAccountId` and its columns (key, dashboard URL, readiness) stay THE ACTIVE collecting Business,
so every collection path still resolves through ONE function, `resolvePaymentTarget`
(`payment-delegation.util.ts`), unchanged - a delegate of an approved parent included. One bridge row
per association holds the OTHER Business, the "standby": the enrolled one while `state =
'historical'`, the historical one once `'switched'`. Three questions, each answered once:

| Question | Answer |
| --- | --- |
| Which Business COLLECTS | the association's columns (`resolvePaymentTarget`) |
| Which Business the MANAGERS manage (enrolment, Responsable, cashiers, readiness shown) | `managedVendorTokenSql`: the enrolled one on a bridge, NEVER the historical account |
| Which Business a ROW's vendor token names (callback key, `request/state`, refund, the sweep's key check) | `HELD_BUSINESSES_SQL`: every Business held, `active`, `pending` or `retired` |

**The transitions**, in `AssociationsService.setLydiaReadiness`'s ONE transaction, under the lock
every readiness write, cashier claim and purchase decision already takes - the association row
`FOR UPDATE`, then its bridge row `FOR UPDATE` (always that order, so two never deadlock):

- **Enrolment while the historical account collects.** The claim is allowed (no Business is managed
  yet); the link writes the new Business into the bridge as PENDING, never into the association's
  columns. A second enrolment while it waits is the typed 409 `LYDIA_BUSINESS_PENDING_VALIDATION`.
- **Switch.** `BUSINESS_VALIDATED` (or a global admin's "Valider l'onboarding", which names the
  managed Business) for the PENDING Business swaps the two (`swapBridge`): the enrolled Business's
  token, sealed key, URL and readiness go into the association's columns, the historical account's
  into the bridge. The ordinary ready transition then runs on it - the withheld products of the
  association and its approved delegates released, a replay a replay. The managers are NOT told
  "active" at the switch, which an unsigned VALIDATED can make: they are told ONCE, when the enrolled
  Business PROVES itself - the first `request/do` Lydia issues on it (`noteLydiaRequestIssued`,
  products and forms, stamping `enrolledProvenAt`, which every swap clears). The delegates are told "resumed" only if the historical account was NOT collecting (their
  collecting did not change otherwise). N concurrent VALIDATED: the losers find the Business active
  and are replays. Logged WARN `[LYDIA-BRIDGE] ... SWITCHED`.
- **A forged VALIDATED costs nothing.** The webhook is unsigned (accepted 2026-10-30). If a switched
  Business answers a real `request/do` with **error 5**, the same transaction SWITCHES BACK
  (`switchBackOnRefusal`): the historical account returns with the readiness it had, the enrolled
  Business goes back to PENDING (`request-refused`), every global admin gets the bell row
  `lydia_payments_paused` with `meta.bridge = 'switched-back'` (worded as a switch back); the
  delegates are told nothing unless the historical account was not ready, the managers "paused" if
  the Business had proven itself (the counter-notice to their "active") or the historical account was
  not ready.
- **Lydia's refusal is not overruled by an unsigned VALIDATED** (review of #3470). Lydia has no read
  of a Business's validation state ([lydia-api](../../lydia-api.md)), so a VALIDATED cannot be
  verified. Once Lydia itself answered error 5 (a switch back) or 2701 for the standby Business
  (`standbyReadinessCause` `request-refused` / `request-blocked`), a webhook VALIDATED for it is
  HELD - the outcome `held-by-lydia`, a WARN, nothing written - so a stream of forged ones cannot
  flap the routing, and the bridge never switches onto a blocked Business. Only a global admin's
  "Valider l'onboarding" (who re-checked with Lydia) switches it: the same rule `held-by-lydia`
  applies to an active Business. A Business enrolled anew starts with no cause, so its first real
  VALIDATED switches.
- **The re-issue is the OWNER'S EXPLICIT DECISION (2026-11-13), scoped to error 5 on a just-switched
  Business. It is NOT a general fallback.** The SAME payment is re-issued at once, ONCE, on the
  historical account: the shop re-opens the purchase from the start (`openCheckoutAttempt(...,
  bridgeReissue = true)`: re-resolved and re-decided, a new attempt row and `order_ref`), a form
  re-issues its answer with a new `order_ref` on the re-resolved account. Each is logged
  (`[LYDIA-BRIDGE]` WARN at the re-issue, ERROR at the switch back) and counted (`reissueCount`,
  `switchBackCount` on the bridge row). `reissueCount` counts re-issues ATTEMPTED: both rules
  (`switchBackOnRefusal`, `countReissueAfterSwitchBack` below) write it when the re-issue is
  decided, before the re-entry runs, so a re-entry that then ends refused is counted, and none goes
  uncounted. **No double charge:** Lydia answers error 5 BEFORE any request
  exists, so the first attempt holds nothing payable (it is released, `cancelled`), and a re-issued
  purchase that meets a second switch back is refused, never issued a third time. A purchase whose
  error 5 is answered after a CONCURRENT refusal already switched back finds the Business pending
  again and is re-issued the same way.
- **A purchase PREPARED on the switched Business and DECIDED after a concurrent switch back is
  re-issued too (lead, 2026-11-14, under the owner's absence delegation; reversible).** Before, it got
  the typed 409 `PAYMENT_ROUTING_CHANGED` (below) and the payer tapped again, while a purchase
  decided a moment earlier was re-issued by the server; the same switch back now costs both the
  same. The conditions, each in the code: the refusal is caught by its TYPE
  (`PaymentRoutingChangedException`, carrying both routings), never a message; the bridge's durable
  state must prove it is ITS switch back - same payee association, provider and delegation, the
  prepared routing naming the bridge's ENROLLED Business, the routing read under the lock its
  HISTORICAL account, and the bridge reading `historical` (`countReissueAfterSwitchBack`, ONE
  `UPDATE ... RETURNING` that is both the proof and the `reissueCount`); exactly ONE re-entry
  (`openCheckoutAttempt(..., bridgeReissue = true)`, which a second refusal of any kind propagates
  from); logged `[LYDIA-BRIDGE]` WARN by `openCheckoutAttempt` after the attempt's transaction rolled
  back, just before it re-enters (the proof itself logs a LOG line). Any other routing change - a forward switch,
  a delegation that ended, a relinked account - keeps the 409. **Safe because nothing used the stale
  routing:** the refusal is thrown inside the attempt's transaction, before its row is saved, and
  the request to Lydia is sent only after that transaction commits; the rollback leaves no row and
  no request, so the re-entry is the purchase's first and only attempt at Lydia. When the
  historical account is NOT ready, the decision reads the readiness before the routing and answers
  the payments-not-ready refusal (`PAYMENTS_NOT_ACTIVATED` / `PAYMENTS_BLOCKED`): nothing re-enters.
  Neither this re-issue nor the withheld product's not-ready answer (below) has been read on a dev
  estate yet: both are proven by the integration spec on PostgreSQL only.
- **A switch back onto a historical account that is not ready withholds the products**
  (`withholdOnSaleProductsOf`, `isActive = false, activationWithheld = true`). The re-issue, and
  every retry, then answers the typed payments-not-ready refusal, never "Product not found": the
  purchase's preparation (`preparePurchase`) judges a WITHHELD product after the readiness, as its
  decision under the lock does, carrying the fact (`activationWithheld`) the revert wrote. A
  product a manager took off sale stays "not found" whatever the readiness, and so does a withheld
  one whose association reads ready again before the release reached it. The check that the caller
  may reach the association (`assertReviewerReachesAssociation`) runs before any of this. Until
  2026-11-14 the preparation checked `isActive` first and the payer read a 404 for a product that
  was only waiting for its payments (any revert, not only the bridge's). **What the changed answer
  tells:** a caller who holds a withheld product's id and reaches its association now reads the
  payments-not-ready refusal where it read a 404 - a product CREATED while payments were not ready,
  and so never on sale, included. Nothing becomes buyable: a withheld product of an association
  that reads ready again is still the 404, and `decidePurchase` still refuses an inactive product
  under the lock. **Rows from before migration 057:** that migration marked every then-inactive
  product withheld, so a product a manager took off sale BEFORE it answers the not-ready refusal
  while its association is not ready, and the 404 once it is.
- **What the integration spec proves** (`lydia-account-bridge.integration.spec.ts`), with each
  interleaving forced rather than hoped for: three purchases DECIDED on the switched Business and
  answered error 5 together (the fake core holds the three refusals until all three arrived) make
  ONE switch back and three re-issues, one request at Lydia each; a purchase prepared before
  another's error 5 and decided after it is re-issued once on the historical account, counted,
  own and delegated; a forward switch keeps the 409, and a second change during the re-entry
  propagates it; and a switch back onto a historical account that is not ready answers the
  re-issue, a straddling purchase and the retries (own and delegated) with the typed not-ready
  refusal, one request at Lydia in all (the error 5).
- **Why the spec forces the interleaving (flake of 2026-11-14).** The first version of the
  three-purchase test fired three purchases with `Promise.all` and asserted all three issued on the
  historical account. That holds only when no purchase's preparation precedes, and its decision
  follows, another purchase's switch back; in one CI run of 1574 tests one did, and the routing
  check under the lock refused it `PAYMENT_ROUTING_CHANGED` - the documented outcome of a switch
  racing a purchase, not a defect: no row, no request, nothing payable. The race was in the TEST's
  assertion, which demanded one interleaving out of three. That outcome is now re-issued by the
  server (above), and the spec forces each interleaving.
- **2701** on a switched Business is the ordinary revert (a pause), never a switch back: routing
  around Lydia's block onto another account is not the bridge's to decide. A 2701 naming a PENDING
  Business (after a switch back) is recorded on it, nothing re-issued, and holds it (above).
- **`BUSINESS_UNVALIDATED`** for a pending Business changes nothing and logs a WARN naming its role
  (core-service `webhook.controller.ts`), as for any Business.
- **A switch racing a purchase.** The purchase decision re-reads the routing under a SHARE lock on the
  payee row (the parent's too, for a delegate): a switch committed between the preparation and the
  decision is the typed 409 `PAYMENT_ROUTING_CHANGED`, no row and no request - the payer retries and
  the retry goes to the new Business (a bridge's switch back alone is re-issued by the server,
  above). Every request issued names the Business its row names.

**The platform's Lydia flux counts a historical account's payments too** (Lydia's confirmation to the
owner, 2026-12-08, superseding the 2026-11-14 exclusion) and shows how much of each association's flux
came from one ([lydia-contract-flux](../../lydia-contract-flux.md#enrolled-or-historical-the-discriminator)).

**After the switch** the historical account's tokens are KEPT, sealed, ONLY to refund the payments
taken on it and to verify their callbacks: a refund resolves the key by the ROW's vendor token
(`vendorTokensHeldBy`, `lydiaCallbackKey`). No new payment goes to it, except the switch-back re-issue.
The same holds the other way: an enrolled Business that collected between a switch and a switch back
cannot be UNLINKED while a checkout it took (not `cancelled`, `expired` or `declined`) or a form
answer names it - the typed 409 `LYDIA_BUSINESS_HOLDS_PAYMENTS`, passed through core-service's
disconnect route and worded on the admin's screen. Refusing, rather than keeping the key in a
"retired" role, because the bridge has ONE standby slot: a new enrolment would need it.

**Who sees what.** The managers see ONLY the new Business and its enrolment: while it is pending, the
payout account shows it not validated (no readiness change), the historical account nowhere. A global
admin's read adds `bridge` (state, whether the historical account is ready, whether the enrolment
linked, the switch date and the three counts), drawn as a panel on the payments screen.

**Opening a bridge, by hand** (generic; production values never in the repository). In order:
validate the historical account through the admin route first if it is not ready (once the row exists
that button names the enrolled Business); then `INSERT INTO lydia_account_bridges ("associationId",
"historicalVendorToken") VALUES (<id>, <its current lydiaAccountId>)`. A Business already created
outside a live enrolment can be put PENDING directly: `UPDATE lydia_account_bridges SET
"enrolledVendorToken" = <token>, "standbyKeyCiphertext" = <its sealed key, bound to <id>:<token>>,
"standbyDashboardUrl" = <url>, "standbyReady" = false WHERE "associationId" = <id> AND state =
'historical' AND "enrolledVendorToken" IS NULL`, its cashier rows re-inserted under its token, and,
in the same transaction, its row in the platform's flux ledger (`INSERT INTO lydia_enrolled_businesses
("vendorToken", "associationId") VALUES (<token>, <id>) ON CONFLICT DO NOTHING`, migration 168,
[lydia-contract-flux](../../lydia-contract-flux.md#enrolled-or-historical-the-discriminator)) - the link
writes it for an enrolment, a hand edit must.
**Removing the historical account**, later, by an admin: `DELETE FROM lydia_account_bridges WHERE
"associationId" = <id> AND state = 'switched'`, once no payment it took can still be refunded. A copy
of production empties the table (`copy-strips.sh`).
