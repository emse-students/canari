# Cotisation checkout: pricing, rises, settlement and closing

Part of [cotisations](cotisations.md). What a tier sale charges, when it is refused, how a payment
settles, and how a payment taken but not delivered is reported and closed.

## A product prices on the same grid a form does

`association_products.priceMatrix` is the SAME document a form carries, resolved by the same
`src/pricing/` module ([forms](frontend/modules/forms.md#pricing-is-a-matrix-so-no-priority-rule-exists-to-get-wrong)).
Criteria on a product: **promo, formation and cotisation tier** (not `answer`: a product has no
questions).

- **A grid REPLACES the fixed pricing outright.** While `priceMatrix` is set, `amountCents`,
  `amountCentsMember` and `memberPriceTag` decide nothing (`decidePurchase` and `grantProductPurchase`
  branch on the matrix first) and both editors hide those fields. Hence no priority rule exists
  between the two mechanisms: only one is ever live.
- **A null cell is a REFUSAL, not a price of zero**: checkout is rejected "not available for your
  situation" and listings disable the button.
- **`viewerPrice` shows a gridded price.** Only the server can price a grid (it holds the viewer's
  promo and formation), so `listAllActive` and `listByAssoc` annotate each product with `{ kind:
  'fixed' | 'grid', amountCents, dependsOnProfile }`. `kind` is a discriminator, not a nicety: "no
  grid" and "the grid closed this combination" would both arrive as a null price and only the second
  must stop the sale. `lib/pricing/viewerPrice.ts` is the only reader. Profiles are batched (one
  `cursusFor` per distinct user across the listing, skipped when no product prices on promo or
  formation). A buyer with two cursus pays the cheaper cell (`cheapestCell`) at checkout, at the till
  and in the listing, and the log of a grid price names the cursus.
- **Upgrade pricing (`memberPriceTag`)**: a tier-upgrade product sets `memberPriceTag` to a sibling
  tier's tag and `amountCentsMember` to the reduced price. The reduced price applies **iff the buyer
  holds that specific tier**; unlike plain `amountCentsMember` it does not fall back to the generic
  asso-wide cotisant check.
- **XOR**: granting one tier's tag revokes the user's tags for the association's other tiers in the
  same transaction, so a cotisant holds exactly one tier at a time. `UserTagService.revokeSiblingTierTags`
  is the single implementation, called by paid fulfillment and manual grant alike. The base tier
  participates, and inactive tiers are swept too. Because the XOR REPLACES the held tier, a buyer may
  only buy a sibling that is a rise.

## Rising to a higher tier

A holder of a lower tier pays only the complement to rise; a holder of the highest tier is not offered
membership.

**The complement IS the admin's preferential price; nothing is computed.** It is the stored pair
`memberPriceTag` (which sibling tier qualifies) + `amountCentsMember` (what its holders pay) on the
dearer tier. A rise to a tier with NO pair set is charged in FULL; an automatic `target - held` was
rejected because it would duplicate or contradict the admin's setting. `tier-pricing.ts`
`fixedPriceFor` is the ONE function picking the amount, called by the checkout (`decidePurchase`) and
the listings alike. **The complement price freezes when the checkout opens**: the attempt row stores
the amount asked and settlement records that amount, never a re-read of the product.

**`memberPriceTag` names a TIER, read at use time.** A `dated` association's tags change every year, so
an exact match on the saved string would stop at the first rollover. `linkedTierKey` reads the string
as the sibling tier whose tag STEM it carries (with or without a year suffix); the buyer qualifies
when they hold that tier's CURRENT tag. Save time enforces what read time assumes: the tag must name
another tier of the same association, and `amountCentsMember` must be above zero and below the full
price (checked only when a request touches one of the three columns). Renaming a tier's `variantKey`
re-points the siblings linked to it in the same transaction. A link naming no tier applies no
preferential price and logs WARN once per product per process (`memberPriceTierKeyOf`), judged only
when the viewer's tiers were read (a guest holds nothing).

**A `memberPriceTag` that prices nothing is refused at save**: `400 MEMBER_PRICE_TAG_NOT_A_TIER` when
the tag names no OTHER tier of the product's own association, because such a link would charge every
buyer full price silently. Two kinds of row can still carry one and are charged in full with a WARN:
a row older than the rule, and a sibling whose linked tier product was DELETED (the admin re-points or
clears by hand).

### What the server refuses

`assertTierIsARise` runs on every `membership` checkout. Rank comes from DATA, no stored ordinal:
`tierRelation` compares the target's PRODUCT price (`amountCents`, never what the holder paid) with the
held tier's through ONE function, `rankPriceCents` (`tier-pricing.ts`). An unpriced BASE tier ranks
LOWEST, as 0, so its holder is offered the preferential price a sibling links to it; a rise to any
priced tier, never a rise over one (`TIER_NOT_A_RISE`). A named unpriced tier or a grid stays
unrankable. A buyer holding several tier tags is ranked against ONE, picked deterministically by
`pickHeldTier`: an unrankable one first, else the dearest, ties broken by key (named tiers in
code-point order, base last). The verdict is taken BEFORE the purchase records are read.

| Relation | When | Checkout |
| --- | --- | --- |
| `none` | nothing held | sold |
| `higher` | target price `>` held price | sold at `fixedPriceFor`'s amount; the XOR swaps at settlement |
| `held` | the target is a held tier, any of them (`tierRelationOf`) | 409 `PRODUCT_ALREADY_PURCHASED` |
| `lower` | target price `<=` held price | 409 `TIER_NOT_A_RISE` (equal counts) |
| `unranked` | a tier is held and either side has no fixed price (grid, free amount) | 409 `TIER_NOT_RANKABLE`; no rank is guessed |

**A paid form that grants a tier is held to the same rule before any payment.** `submit` asks
`UserTagService.rankCotisationTier` (the same `rankTier` decision the ranked grant takes) for every
answer that owes money, online or cash, and refuses through `formTierRefusal` (`tier-pricing.ts`).
`lower` and `unranked` answer the shop's codes; a tier already held answers `409
FORM_TIER_ALREADY_HELD`; a form whose `cotisationVariantKey` names a tier whose product was DELETED
(a tier only taken off sale stays in the catalogue) answers `409 FORM_TIER_NOT_SOLD` to EVERY
submitter, checked against the catalogue before any rank. It is a pre-check outside any lock; the
grant re-ranks under the buyer's lock when the money lands (`grantCotisantIfARise`), and a refusal
there is the [`paid_not_granted`](cotisations-paid-not-granted.md) case. **A paid form's grant never revokes a dearer tier**:
`grantCotisantIfARise` ranks against the ONE tier `pickHeldTier` picks, so a user holding two legacy
tier tags who pays to renew the CHEAPER one gets `lower`/`unranked`.

**Two attempts, one tier.** Opening a checkout first settles the buyer's open attempts of EVERY
sibling tier (`productsToSettleBefore`: cancelled at the provider, or recorded if already paid). That
runs before the lock, so two tabs could both pass; under the lock the opening also refuses
`CHECKOUT_IN_PROGRESS` while ANY open sibling attempt exists (`assertNoSiblingAttemptOpen`), because
the partial unique index covers only the same product.

### The settlement grants on what the opening decided, never on a price

The opening freezes WHICH tier it ranked against: `product_checkouts.heldTierProductId` (migration
112), the product id of `pickHeldTier`'s choice, null when nothing was held. A product id, not a key,
because a retag renames the key between opening and settlement while the id stays. The settlement
re-reads, under the buyer's lock, only WHICH tiers the buyer holds now, and `settlementVerdict`
(`tier-pricing.ts`) decides with no price:

| Held now | Verdict | Granted |
| --- | --- | --- |
| nothing, and the opening froze nothing | `nothing-held` | yes |
| nothing, where the opening froze a tier (expired, revoked, product deleted) | `frozen-gone` | no: the price paid was a rise over a tier no longer held |
| only the frozen tier (by product id, so a retag still matches) | `as-opened` | yes |
| the target itself | `held` | no |
| any other tier: obtained since, held where the opening saw none, or a second beside the frozen one | `held-changed` | no |

A tier price edited between opening and payment therefore changes nothing. A row opened before
migration 112 carries NULL and settles as "nothing was held", the cautious reading (a buyer holding a
tier lands in `paid_not_granted`, reported and closed by a person, rather than having it replaced).
No `status` value was added: a paid rise not granted is still a `paid` attempt.

- **Two tier products sharing the held key** (a catalogue from before keys were unique) freeze the
  smallest product id and log WARN; if it is deleted before settlement the settlement reads
  `held-changed`.
- **A buyer holding TWO tiers is refused at the OPENING** (`TIER_NOT_RANKABLE`, WARN), because ranked
  against one and frozen on it, every settlement would read the other as `held-changed` and take the
  money for nothing. The rule lives in `relationOf`, shared with the listings, so such a buyer sees
  every other tier `unranked` and no button.
- **A paid form is NOT covered by the freeze**: it has no checkout row, and `grantCotisantIfARise`
  ranks on the prices at settlement.

## One lock per buyer per association

Every per-buyer path takes, in `lockBuyerTiers` (`users/buyer-tier-lock.ts`, the one implementation),
`pg_advisory_xact_lock_shared` on `tier:<associationId>` then `pg_advisory_xact_lock` on
`tier:<associationId>:<userId>` (the one-key `hashtextextended(key, 0)` form chat-service uses). A tier
retag or delete takes the association key EXCLUSIVE (`lockAssociationTiers`) and never a buyer key.
**THE ORDER, for every path: association lock -> buyer lock -> checkout row (`FOR UPDATE`) ->
`user_tags`.** The second comer on a buyer blocks until the first COMMITS; every path reads the
products, tier keys and the buyer's tags only AFTER both locks, so under READ COMMITTED it sees the
earlier commit. No clock, no retry.

| Path | Takes |
| --- | --- |
| Checkout opening (rank, amount, attempt row) | association shared + buyer |
| Settlement (verdict, grant, XOR) | association shared + buyer |
| Cash sale (`grantProductPurchase`; product re-read after the locks) | association shared + buyer |
| `grantCotisant` (roster picker; tiers and tag derived after the locks) | association shared + buyer |
| A paid form's grant (`grantCotisantIfARise`: ranked on current prices, where a settlement judges on the frozen tier; refused -> `paid_not_granted`) | association shared + buyer |
| Legacy claim (`grantCotisantUnlessHeld`) | association shared + buyer |
| Raw tag grant (`grantTagForAssociation`) | association shared + buyer |
| Tag revocation (`revoke`) | association shared + buyer |
| Closing a `paid_not_granted` payment (`closePaidNotGranted`: record `FOR UPDATE`, then a `granted` grant) | association shared + buyer |
| Tier retag (`update` changing a `variantKey`) | association EXCLUSIVE only |
| Tier delete | association EXCLUSIVE only |

- **The retag is ONE transaction under the exclusive lock**: it re-reads the product, checks the key,
  saves the renamed tier, re-points the sibling `memberPriceTag` links and renames every holder's tag,
  and moves every form granting the OLD key to the new one in the same commit. A per-buyer path that
  derived the OLD tag before the rename and wrote it after would leave a tag the rename never saw; the
  shared lock makes it wait. Manual grants, the cash sale and the raw tag grant are a manager's decision
  and are NOT ranked: a manager may downgrade someone on purpose.
- **Every read inside a locked transaction goes through that transaction's `manager`.** A read on
  another pool connection would hold the lock while waiting for a free connection: ten such
  transactions fill the default pool (10), each waits for an eleventh, and the service hangs for good.
  `TypeOrmModule` also sets `extra.connectionTimeoutMillis: 10_000` (`app.module.ts`), because
  node-postgres waits forever by default, so a request that cannot get a connection fails alone.
- **Nothing that calls another service runs under the lock.** A checkout opening is split in two:
  `preparePurchase` fetches the active payment provider, its routing and, for a grid priced on promo or
  formation, the buyer's profile, all before the lock; `decidePurchase`, under it, reads only this
  database. It reloads the association and product and recomputes the routing with the provider already
  fetched; if ANY field changed (`sameRouting`: provider, account, receiving association, readiness,
  delegation) it refuses `409 PAYMENT_ROUTING_CHANGED` (no retry, nothing opened; trying again uses the
  new account). If the product re-read under the lock has a grid pricing on promo or formation and the
  preparation did not fetch the profile, it refuses `409 PURCHASE_PRICING_CHANGED` rather than price on
  the "everyone else" cell or call out under the lock.
- The provider's own floor (`LYDIA_MIN_AMOUNT_CENTS` in core-service) still answers
  `AMOUNT_OUT_OF_RANGE` before any request is issued. In `dated` mode the previous year's tag no longer
  counts as held at rollover.

## What the listings get

`/products/all` and the per-association listing annotate every product with `viewerTierRelation` (the
checkout's `relationOf`; `none` for a non-tier or a guest), `viewerDueCents` (what a checkout would
charge THIS viewer now: null for a refused tier, a grid's cell for a gridded product, null for a free
amount), `cotisationDisabled` (its `viewerDueCents` is null too) and `memberPriceTierKey` (the tier the
`memberPriceTag` names, via `linkedTierKey`, absent when there are no tier facts). Purchase caps and tag
gates are not folded in. `/shop` and the association page display them through the SAME helpers
(`lib/pricing/viewerPrice.ts`) and never recompute money; `paymentRefusal.ts` words each refusal code.

## How to verify

`product-tier-lock.integration.spec.ts` proves the locks against PostgreSQL, asserting every wait
through `pg_locks` rather than a timer: two concurrent settlements; a settlement and a checkout opening
each blocked then re-reading the grant made under the lock; a manual grant and a settlement on one buyer
ending on one tier; two tabs opening two sibling tiers, one refused; a retag and a settlement never
leaving the old tag; every locked path on a pool of ONE connection; migrations 112 and 113 running
twice; the frozen tier; a price lowered between opening and payment still granted; a payment closed
once, two concurrent closings leaving one row and one typed refusal; the hourly count dropping by
exactly the closed payment; a paid form's pre-check against real tables; a payment for a deleted
product. With the lock, the sibling check or the manager-bound read removed, the matching case fails.

## The shop and association page surfaces

- **`/shop`**: buy a membership product. Tiers of an association are sorted base-first
  (`compareTiers`). The price is the server's: a preferential price is struck-through beside the full
  one exactly when `viewerDueCents < amountCents` (`preferentialDueCents`, `lib/pricing/viewerPrice.ts`).
  A tier whose `viewerTierRelation` is `held`, `lower` or `unranked`, or a membership whose
  association disabled cotisations (`cotisationDisabled`), gets no button, only the sentence saying
  why (`tierNotOffered`, `tierNotOfferedText`), because the checkout would refuse it with a 409.
  Nothing on the page decides who qualifies for a member price; the "for holders of" suffix names
  the tier the server read (`memberPriceTierKey`, `linkedTierName`). A viewer paying full price
  still reads what the linked tier's holders pay (`memberOfferLabel`: the stored `amountCentsMember`,
  shown only when the server named the tier and that tier has a single price), as information, never
  as what they are charged. A product with NO price (no grid, fixed or free amount: the unpriced
  base tier) has no row or card (`hasAPrice`, `lib/shop/productCards.ts`), because the checkout
  refuses it; such a cotisation is granted by hand in Achats. `viewerActiveTier` (the `variantKey`
  the viewer holds, `null` for a single-tier association or a non-cotisant) lights the "current
  tier" badge. The association page renders the same price, suffix and refusal through the same
  helpers.
- **`/forms/[id]`**: member pricing is resolved by the form's price grid.
