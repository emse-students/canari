# Stripe - what it did, why it left, and the names it left behind

Stripe left the product (owner: *"Stripe va disparaitre"*). Payments run on Lydia, shown to members as
"Paiement Canari", or on cash. Nothing in the code reads a Stripe key, calls the Stripe API or answers
a Stripe webhook. This page explains the names that still say "stripe" and the rules that keep them
safe. The live payment model is [payments](frontend/modules/payments.md).

## What it did

What Stripe did and how Lydia differs, so a reader of old data or old code is not misled:

- **Connect onboarding.** An association linked a Connect Express account and its status was polled
  live. Lydia has no live status poll: its account is a stored profile.
- **Checkout.** Forms and the shop created a Checkout session with `{CHECKOUT_SESSION_ID}` in the
  return URL. Lydia does not substitute it, so Canari carries the return key itself
  (`withSubmissionReturnKey`, `apps/social-service/src/forms/return-url-key.ts`).
- **Saved cards.** A per-user customer plus a stored payment method. Lydia has no saved methods and no
  customer object, so the flow does not exist.
- **The webhook.** Signature-verified. Lydia's own `lydia-request-callback` is the only confirmation
  route.

Everything Stripe-specific is gone: the `stripe` dependency of `apps/core-service`, the routes, the
frontend modal and settings panels, the `STRIPE_*` environment rows, the CSP hosts and the Paraglide
keys. The provider choice is `'lydia' | 'disabled'` (default `disabled`); core-service migration
`011_platform_config_drop_stripe.sql` moved a stored `stripe` to `disabled`.

## The names that outlived the processor - what 2026-10-09 renamed, and what stays

**Renamed, nothing persisted by name.** The permission is `MANAGE_PAYOUT_ACCOUNT` (bit `1 << 9`): only
the BIT is stored, never the name, so a rename needs no data migration. The same holds for
`canManagePayoutAccount`, the Paraglide key `asso_flag_manage_payout_account`, the editor right
`payoutAccount`, and the internal wire field `connectAccountId` between social and core-service (the two
deploy together).

**Rules in force:**

- The delegation state and its approval read only `lydiaOnboardingComplete` and `lydiaAccountId`, and
  `payment-delegation.util.ts` rejects a provider id it does not know, `stripe` included, because a
  parent onboarded on Lydia must be able to approve a request. An association onboarded on Stripe only
  is not ready until it onboards on Lydia.
- A form total is checked against Lydia's confirmed range, mirrored from core-service (see
  [payments](frontend/modules/payments.md)); the 50-cent floor was Stripe's.
- A checkout return is `fr.emse.canari://payment/...`; the removed `stripe` host is named nowhere and
  `deepLinkHostsDeclared.test.ts` pins `payment`.
- An applied migration is never edited (the ledger warns on a changed checksum): the `stripe` names in
  old migrations (social-service 004, 017, 037, 054, 057, 063, 084; core-service 004, 011) stay.

## The last removal (owner, 2026-11-19: "Tu peux tout supprimer en ce qui concerne Stripe")

Two held migrations (`-- canari:hold-for-owner`) dropped the dead columns:

| Name | Migration |
| --- | --- |
| `associations."stripeAccountId"`, `"stripeOnboardingComplete"` | `apps/social-service/src/migrations/177_drop_stripe_leftovers.sql` |
| `users."stripeCustomerId"` | `apps/core-service/src/migrations/027_drop_users_stripe_customer_id.sql` |

The three copy strips of those columns (`infrastructure/lib/copy-strips.sh`) went with them. A dump taken
before an estate ran 177 and 027 still carries the historic Stripe ids into the copy; no Stripe key
exists anywhere, so nothing can address them.

**What still says "stripe", and why** (do not "clean up" these):

| Mention | Why it stays |
| --- | --- |
| `paymentMethod = 'stripe'` stored on `purchase_records` and `submissions`, the `'stripe'` arm of `PurchasePaymentMethod` and of the client types | historic data, never written again. Live readers tell it apart: the refund target answers `not-online`, the Lydia contract flux counts only `online`, the responses table shows a paid NULL without a method; on a form-source purchase it is the only processor marker. See [legacy-compatibility](legacy-compatibility.md#no-date-yet---a-stored-paymentmethod-of-stripe-written-before-the-stripe-removal) |
| `submissions."stripeSessionId"`, `purchase_records."stripePaymentIntentId"` and every read, write, test and copy strip of them | LIVE: they hold the Lydia `request_uuid` and order reference. Renaming is expand then contract over two releases (add `paymentRef`, backfill, read and write it, drop the old column a release later), for no functional gain; not started |
| `.github/scripts/tests/local-copy-guards.test.sh` (`(stripe\|lydia)` in its column parser) | it derives the copy strips from the entity properties, and the two live columns are still named `stripe*` |
| `submission.projection.spec.ts`'s leak regex | it asserts that no internal column name (the live `stripeSessionId` among them) reaches a member |
| `paymentProviderCopy.test.ts`'s copy regex, `tools/store-listings/listings.mjs` and its test | they assert that member-facing copy and store texts name no removed processor or card brand |
| `session_id={CHECKOUT_SESSION_ID}` in `checkoutCallbacks.ts` and `return-url-key.ts` | the placeholder every client at the floor sends; the server swaps it for `submission_id`. Changing it is a client change plus a floor-gated shim |
| migrations 177 and 027 themselves, and `apps/core-service/README.md` | they name what they drop and point here |
| "striped", "a stripe" in `ProductGridQuestion`, `MonthCalendarGridRich`, `CardTile`, `calendarExport` | the English word, not the processor |

## What stays outside the code

The Stripe webhook endpoint and the account closure on Stripe's side (nothing in this repo purges
Stripe-side customers), the Lydia contract and the payer e-mail proof. None is tracked as owed.

## See also

[payments](frontend/modules/payments.md), [legacy-compatibility](legacy-compatibility.md).
