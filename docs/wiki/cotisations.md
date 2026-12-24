# Cotisations (membership dues)

Cotisation is how an association records that a user paid their membership dues. It is not a boolean
on the user or the association: it is a possibly time-bounded **tag** (`user_tags`) granted to the
user by the issuing association. This page is the model, the grant paths and the gating rules; the
rest of the area is split in four:

| Page | Holds |
| --- | --- |
| [cotisations-tiers](cotisations-tiers.md) | tiers, the tier editor, key derivation, withheld products, tier deletion and orphans |
| [cotisations-checkout-and-closing](cotisations-checkout-and-closing.md) | grid pricing, rising to a higher tier, settlement, the buyer lock |
| [cotisations-paid-not-granted](cotisations-paid-not-granted.md) | `paid_not_granted`, closing a marked payment, erasure ordering |
| [cotisations-legacy-seeding](cotisations-legacy-seeding.md) | `legacy_cotisations`: the import, the claim, the admin screen |
| [cotisations-cercle-topups](cotisations-cercle-topups.md) | the Le Cercle link: outbound top-up webhook, inbound `cotisant-status` |

**Do not confuse two "member" concepts.** `association_members` is the staff / bureau roster (roles
and permission bitmask, shown in the trombinoscope), unrelated to dues. The cotisant status is
`user_tags`.

Payments are Lydia only, shown as "Paiement Canari", or cash where the association allows it
([payments](frontend/modules/payments.md)); Stripe left the product ([stripe-archive](stripe-archive.md)).

## Where it lives

- Backend: `apps/social-service/src/associations/` (products, checkout, tier pricing),
  `apps/social-service/src/users/` (user tags, locks, legacy claim).
- Frontend: `frontend/src/lib/components/associations/edit/` (`EditCotisationsTab.svelte`,
  `EditBoutiqueTab.svelte`, `EditAchatsTab.svelte`), `frontend/src/routes/shop/`,
  `frontend/src/routes/admin/cercle/`, `frontend/src/lib/pricing/viewerPrice.ts`.

## Data model

### `user_tags` - the cotisant status

Entity `UserTag` (`users/entities/user-tag.entity.ts`): `userId`, `tagName`, `issuingAssocId` (the
granting association), `grantedBy`, `expiresAt` (`null` = permanent), `metadata` (jsonb). Unique on
`(userId, tagName)`. A user is a cotisant of an association when they hold an **active** (unexpired)
tag it issued.

### A tag counts only for the association that issued it

One invariant, enforced at four points:

- **A raw grant names one of the grantor's own tiers.** `POST :id/tags` (`grantTagForAssociation`)
  accepts a name only when it is one of the association's own cotisation tier tags for the current
  academic year (`listCotisationTiers`) and answers `403 TAG_NOT_ISSUER_TIER` otherwise, because a
  slug prefix says nothing about who issues a tag. It is then granted like the roster's manual add
  (`grantCotisant`): buyer lock, sibling-tier XOR, unranked as a manager's decision; an explicit
  `expiresAt` replaces the derived expiry.
- **A grant never crosses issuers.** `grantOrRenew`'s upsert updates an existing `(userId, tagName)`
  row only when the same association issued it (`DO UPDATE ... WHERE "issuingAssocId" IS NOT DISTINCT
  FROM EXCLUDED."issuingAssocId"`); otherwise it writes nothing and throws
  `TagHeldByAnotherIssuerError` (`409 TAG_HELD_BY_ANOTHER_ISSUER`). A settlement records the payment
  `paid_not_granted`; a paid form's grant answers it as a refusal; the cash sale, manual add, legacy
  claim and raw grant surface the 409. No grant is ever reported for a row the reads would
  not count.
- **Tier-holding reads count only rows issued by the tier's own association.** `hasActiveTag` and
  `getActiveTag` take the issuer, so `heldVariantKeys`, `holdsAnyCotisation`,
  `listHeldCotisationTiers`, `heldCotisationTiersByAssociation`, the shop's `tierFactsOf`, the
  renewal check and the Cercle status all ask "issued by THIS association". The sibling-tier XOR
  (`revokeByName`) deletes only the association's own rows. A product's `requiredTags`, a gate that
  names tags across associations by design, is the one reader of `hasActiveTagFromAnyIssuer`.
- **Two associations' tag names never coincide.** A tier's tags are `cotisant:<stem>` or
  `cotisant:<stem>-<academicYear>`, the stem being `<slug>` or `<slug>-<variantKey>`
  (`cotisationStem`). Two stems collide when equal or when one is the other plus `-<academicYear>`
  (`cotisationStemsCollide`). `assertCotisationStemFree` (`associations/cotisation-namespace.ts`,
  `409 COTISATION_TAG_COLLISION`) refuses a new stem colliding with another association's slug or tier
  stem, on every path that creates one: association creation, tier creation, tier retag. **A future
  path that derives a slug or tier key calls it with the derived value.** It takes no lock: no lock
  order spans two associations, and a race between two creations is bounded by the points above (a
  collision can refuse a grant, never let one association's row count for another's tier). A retag is
  also refused (`409 TIER_TAG_NAME_TAKEN`) when a holder of the old tag already holds a row of the
  new name.

`tag-issuer-scope.integration.spec.ts` proves each point against PostgreSQL;
`tools/read-only-sql/tier-tags-without-a-consistent-issuer.sql` counts rows violating it (expected 0).

### The canonical cotisation tag

`deriveCotisationTag(slug, mode)` (`associations/cotisation-tag.util.ts`) is the **only** place the tag
string is built, for provisioning the membership product and for gating and pricing alike. An
association's `cotisationMode` is:

- **`lifetime`** - buy once. Tag `cotisant:<slug>`, `expiresAt = null`.
- **`dated`** - renewed every academic year. Tag `cotisant:<slug>-<academicYear>` (e.g.
  `cotisant:bde-2026-2027`), `expiresAt` = 31 August of the end year. `getAcademicYear()` returns
  `<year>-<year+1>` from August on, else `<year-1>-<year>`, so each year's roster stays clean.

Expiry is **always derived server-side**, never picked by an admin. The tag is re-derived at
**fulfillment** (`resolveGrantTag`, `products.service.ts`), so a purchase landing after the year
rollover grants the new year's tag.

### The membership product

Each cotisation is sold as one or more boutique products of `type: 'membership'`
(`entities/association-product.entity.ts`). Enabling a cotisation auto-provisions the base
(single-tier) product; the Membership section edits its label and price and adds tiers
([cotisations-tiers](cotisations-tiers.md)).

- `ProductsService.create` derives `grantedTagName`/`tagExpiresAt` for any membership product from the
  association's `slug`/`cotisationMode` and the product's `variantKey`; `update` drops both fields
  the same way. A client-supplied tag is always ignored, because the tag string must never drift from
  `deriveCotisationTag`. Creating one requires the mode to be set already.
- `resolveGrantTag` derives nothing for a membership product whose association has no
  `cotisationMode`: a stored tag string is never granted as typed.
- **Disabled mode.** With cotisations disabled, the checkout opening and the cash sale are refused
  `409 COTISATION_DISABLED`; a legacy product storing no `grantedTagName` is refused
  `409 MEMBERSHIP_PRODUCT_UNGRANTABLE` (logged at ERROR: a manager re-provisions it), before any
  payment is requested or recorded. ONE check decides, `cotisationGrantRefusal`
  (`product-checkout.ts`); the shop listing flags `cotisationDisabled` from it (no buy button the
  checkout refuses), and a paid form that grants a cotisation asks it too (submit refused
  `COTISATION_DISABLED`, `FormsService.get` answers `cotisationDisabled`). A grant meeting a disabled
  mode at settlement is decided under the buyer's tier lock: `grantCotisantIfARise` answers the typed
  `{ refused: 'COTISATION_NOT_ENABLED' }`, final, recorded `paid_not_granted`, never retried (an
  unlocked pre-read would race the switch). A payment from an attempt opened before the switch is
  recorded `paid_not_granted` with an ERROR line like any paid tier not granted.
  An association that does not exist reads as no mode.
- `ProductsService.provisionCotisationProduct` (after `PATCH /associations/:id` with
  `cotisationEnabled`) resyncs the tag of **every** membership product, so a slug rename or a
  `lifetime`/`dated` switch keeps all tiers aligned.

## How a user becomes a cotisant

**A grant or renewal is one statement, never a save of the tag it read.** Every path ends in
`grantOrRenew`, which reads nothing first: one `INSERT ... ON CONFLICT ("userId", "tagName") DO
UPDATE`. A tag not held is inserted with this grant's issuer; a held one has `expiresAt` replaced
when given and `metadata` merged in SQL (`user_tags.metadata || EXCLUDED.metadata`);
`RETURNING (xmax = 0)` tells the two apart for the log. Because a `save` of the tag read would write
back what changed since and re-insert a tag revoked in between, and read-then-insert would let two
first grants both insert. Proven by `users/user-grant-write-gone.integration.spec.ts`
([core-service](services/core-service-users.md#a-user-write-updates-columns)).

**A. Membership product (recommended).** `/shop` -> `ProductPurchaseButton` -> checkout
(`createProductCheckout`, which asks core-service for the payment) -> on payment `fulfillProductPurchase`
-> `resolveGrantTag` -> `grantOrRenew`. `assertCanPurchase` blocks re-buying while the tag is active.

**B. Paid form that grants a tier.** `forms.service.ts#markPaid` (online) or `#validateCashPayment`
(cash) grant through `grantCotisantIfARise`; `submit` refuses a non-rise before any payment
([checkout](cotisations-checkout-and-closing.md#rising-to-a-higher-tier)). Prefer the membership
product for selling dues; the form path exists for adhesion forms. Forms carry `priceMatrix`,
`grantsCotisation` and `cotisationVariantKey` (a TIER, never a tag); the literal-tag fields were
dropped by migrations `050` and `051`
([forms](frontend/modules/forms.md#pricing-is-a-matrix-so-no-priority-rule-exists-to-get-wrong)).
A cotisation tier is one dimension of a form's price grid, with promo, formation and the answer to
a question: `SubmitterFactsService` assembles the caller's facts and `pricing/price-matrix.ts`
resolves them to one cell, the same resolution the submission-status endpoint runs so the page shows
the real total before payment.

**C. Manual grant from the Membership section (cash or retroactive).**

- `POST /api/associations/:id/cotisants` -> `grantCotisant` (`MANAGE_MEMBERS`): grants a tier's tag
  only, no purchase recorded. Tag and expiry are derived from the optional `variantKey`, which must
  name one of the association's membership products (an arbitrary key would mint a tag no product
  grants and no gate checks). Omit it for a single-tier association; one that dropped its base tier
  refuses the empty choice. The grant and the sibling XOR revoke share one transaction, so a manual
  add never leaves two tiers.
- `GET /api/associations/:id/cotisation-tiers` backs the roster's tier picker, gated on
  `MANAGE_MEMBERS` and deliberately not `MANAGE_PRODUCTS`, because whoever manages the roster picks a
  tier without being allowed to edit the boutique.
- `POST /api/associations/:id/products/:productId/grant` -> `grantProductPurchase`
  (`MANAGE_PRODUCTS`): records a purchase and grants the tag like a sale, with an audit trail in
  "Achats". With no amount it records what the checkout would charge that beneficiary (their grid
  cell, or `fixedPriceOf` with the preferential price when `fixedPriceFor` says they qualify). The
  cashier sees that amount before the sale (`GET .../grant-quote?userId=`, from `cashSaleQuoteFor`,
  the one computation the sale itself runs: `priced` with `preferential`, `typed` for a free amount,
  `not-sold` when the grid closes the combination) and may type another, always sent as
  `amountCents` when filled. A free amount's bounds bind only an amount the cashier TYPES as an
  override: the resolved default is a price the checkout charges unchecked too. The default is
  quoted INSIDE the sale's transaction under the buyer's tier lock (`fulfillProductPurchase` takes
  the amount as a function of the transaction manager), so a concurrent tier change cannot leave it
  one tier off; only the beneficiary's profile read (a core-service call, which no lock may wait
  on) happens before the lock. The screen quote (`quoteCashSale`) is display only.
- `POST /api/associations/:id/tags` (raw grant, `MANAGE_MEMBERS`, see the issuer rules above) and
  `DELETE /api/associations/:id/tags/:tagId`. The revoke is scoped to `:id`, never the tag id alone,
  because `MANAGE_MEMBERS` is per association and an unscoped delete would let an admin of any
  association revoke another's cotisant.
- **Enumerating tiers ignores `isActive`**: `isActive` gates BUYING a tier, never recognizing one
  ([tiers](cotisations-tiers.md#isactive-gates-buying-never-recognizing)).

The legacy claim is the fourth grant path
([legacy seeding](cotisations-legacy-seeding.md)).

## Gating and pricing of any boutique product

- `membersOnly` - reserved to holders of **any** of the association's active tier tags
  (`isBuyerCotisant`, over every distinct `variantKey` from `tierVariantKeys()`).
- `requiredTags` - an arbitrary list of tag names, the buyer needing **any one** (`text[]`, OR). Not
  scoped to the owning association (a product may be gated on another association's tag). Takes
  **precedence** over `membersOnly` when set; null or empty falls back to it.
- `amountCentsMember` - reduced price in cents for cotisants (`null` = `amountCents`). Ignored, and
  hidden by both editors, while `priceMatrix` is set.

All three are enforced server-side (`isBuyerCotisant`, `hasAnyActiveTag`, `assertCanPurchase`); the
client mirrors the display only.

- **`membersOnly` means a COTISANT, never a member row.** `assertCanPurchase` takes `isCotisant` from
  `tierFactsOf`; an association with no `cotisationMode` has no cotisant. The refusal is a 403
  `PRODUCT_COTISANTS_ONLY`, mapped by the shop (`paymentRefusal.ts`); a `requiredTags` refusal
  carries no code.
- **`membersOnly` is refused at SAVE when there is no `cotisationMode`** (400
  `MEMBERS_ONLY_WITHOUT_COTISATION`, `assertMembersOnlyGateable`), because the product would be on
  sale to nobody. It is asked on create, and on update only on a TRANSITION into the gated state
  (`membersOnly` ticked and no `requiredTags`), because every editor sends `membersOnly` on every
  save: a product gated by a since-cleared mode can still be renamed or withdrawn. A product gated
  by `requiredTags` is not asked. A partnership card follows the same rule, through ONE
  implementation, `members-only-gate.ts`; the editors word it with `membersOnlySaveRefusalMessage`.
- **Clearing the mode is refused while a members-only row exists.** `cotisationMode: null` with a
  members-only product (no `requiredTags`) or card, active or not, answers `409
  COTISATION_MODE_IN_USE` naming the rows and writes nothing (`assertCotisationModeClearable`;
  `cotisationModeInUseMessage` words it). Why refuse rather than untick the rows: unticking silently
  changes what buyers see, and keeping the old behaviour leaves rows nobody can buy; a refusal is
  reversible. An inactive row counts too, because reactivating one already ticked passes no gate.
  **The lock order is the point**: the clear takes the association row `FOR UPDATE`, counts under it,
  and asks only when the mode really goes from set to null; every save that turns the gate on
  re-judges under the same row `FOR SHARE` and writes in that transaction, so a clear and a
  members-only save cannot both pass. Not covered: a members-only tier made through
  `saveTierWithDerivedKey` (a tier needs a mode to exist). Specs:
  `associations.service.cotisation-mode-clear.spec.ts`, and the lock modes in the products and
  partnerships specs.
- **An ARCHIVED association sells nothing** (409 `ASSOCIATION_ARCHIVED`, `assertNotArchived`),
  because an archived page stays reachable by link with its active products. Checked in
  `preparePurchase` (before the provider is asked) and again under the lock in `decidePurchase`;
  the shop words it. **The archive and a checkout are ordered on the association ROW**:
  `decidePurchase` reads it `FOR SHARE` inside the checkout transaction (under the buyer's lock),
  and `AssociationsService.update` writes `archived` after reading the row `FOR UPDATE`. So a checkout
  that read first commits before the archive lands, and one after it reads `archived` and is refused.
  SHARE, not UPDATE, so buyers of one association never queue; the archive takes no advisory lock, so
  it forms no cycle with the tier locks.

## Where it lives in the UI

Association admin panel `/associations/[slug]/edit`:

| Task | Tab / page | Component | Permission |
| --- | --- | --- | --- |
| Enable cotisation, `lifetime`/`dated`, membership label and price, tiers, roster | Membership (`membership`) | `edit/EditCotisationsTab.svelte` | config `MANAGE_PRODUCTS`; roster `MANAGE_MEMBERS` |
| Sell or gate ordinary products (`type: 'other'`), `membersOnly`, member price | Shop (`shop`) | `edit/EditBoutiqueTab.svelte` | `MANAGE_PRODUCTS` |
| Create or edit `balance_topup` products, retry failed webhooks | `/admin/cercle` | `routes/admin/cercle/+page.svelte` | global admin only |
| Member pricing on a form | form create/edit | `routes/forms/create/+page.svelte` | `MANAGE_FORMS` |

- The boutique has no product `type` dropdown: membership lives in the Membership section,
  `balance_topup` in `/admin/cercle` (with a beneficiary-association selector), and the boutique
  handles `type: 'other'` only.
- The **Achats** tab (`EditAchatsTab.svelte`) names every product through
  `lib/associations/productLabel.ts` (a top-up reads as its localized type, a cash sale of a
  cotisation names the tier, never the tag). No association admin screen shows a tag name or a tier
  key; the platform admin's legacy-cotisations page still does, on purpose (it debugs keys).

### The Membership section roster

`EditCotisationsTab.svelte` lists the association's **active** cotisants (`expiresAt IS NULL OR
expiresAt > NOW()`) with `firstName`/`lastName`/`promo` from `users`, promo-sorted (NULLS LAST, "Sans
promo" last), searchable, offset-paginated (infinite scroll) and exportable to `.xlsx` (Nom, Prenom,
Promo, Cotisation, Forfait, Date, Echeance). Manual add grants the tag only (no payment recorded);
revoke deletes it.

- **Changing a cotisant's tier** re-calls `grantCotisant` with the new `variantKey`. There is no
  "upgrade" endpoint and there must not be one, because granting already revokes the siblings in the
  same transaction: upgrade and downgrade are one operation and no state holds two tiers or none.
- **The tier label** (`UserTagService.buildTierLabelMap`) maps each active tiered product's derived
  tag to its name for the roster and the export. The base tier is left unlabeled, because a label
  would be noise for the common single-tier association.

### End-user surfaces

The shop, the association page and paid forms are described in [checkout](cotisations-checkout-and-closing.md#the-shop-and-association-page-surfaces).

## Permissions

- `MANAGE_MEMBERS` (per association): grant and revoke tags (`/tags`, `/cotisants`), read and export
  the roster, manage the staff roster. A revoke is scoped to `issuingAssocId`, because deleting by
  tag id alone would let a manager of one association strip another's tag.
- `MANAGE_PRODUCTS`: enable cotisation, edit the membership product, create boutique products,
  manual `grant` purchases, payment-account setup.
- **Global admin**: all of the above plus `balance_topup` product create and update, enforced
  server-side, not only by the `/admin/cercle` route.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/associations/:id/tags` | Active tags issued by the association (`MANAGE_MEMBERS`) |
| POST | `/api/associations/:id/tags` | Raw tag grant, one of the association's own tier tags (`MANAGE_MEMBERS`) |
| DELETE | `/api/associations/:id/tags/:tagId` | Revoke a tag issued by `:id` (`MANAGE_MEMBERS`) |
| GET | `/api/associations/:id/cotisants` | Paginated, searchable active roster (`MANAGE_MEMBERS`) |
| POST | `/api/associations/:id/cotisants` | Grant a tier's tag, no payment (`MANAGE_MEMBERS`) |
| GET | `/api/associations/:id/cotisation-tiers` | Tiers for the manual-add picker (`MANAGE_MEMBERS`) |
| GET | `/api/associations/:id/cotisants/export` | Roster `.xlsx` (`MANAGE_MEMBERS`) |
| GET | `/api/associations/:id/cotisation-options` | Capability flags, `tierKeyFromLabel` |
| GET | `/api/associations/products/all` | Active products with `viewerIsCotisant`, `viewerActiveTier`, `viewerTierRelation`, `viewerDueCents` |
| POST | `/api/associations/:id/products` | Create a product, incl. `type: 'membership'` (`MANAGE_PRODUCTS`) |
| POST | `/api/associations/:id/products/:productId/checkout` | Start a checkout |
| POST | `/api/associations/:id/products/:productId/grant` | Manual purchase and tag grant (`MANAGE_PRODUCTS`) |
| GET | `/api/associations/:id/products/:productId/grant-quote?userId=` | Amount that grant records when none is typed (`MANAGE_PRODUCTS`) |
| POST | `/api/associations/:id/purchases/:purchaseId/close` | Close a `paid_not_granted` payment, `refunded` or `granted`, once (`MANAGE_PRODUCTS`) |
| POST | `/api/associations/:id/webhook-failures/:deliveryId/retry` | Re-fire a failed top-up delivery (`MANAGE_PRODUCTS`) |
| DELETE | `/api/associations/:id/webhook-failures/:deliveryId` | Drop a failed delivery settled by hand (`MANAGE_PRODUCTS`) |
| POST | `/api/forms/:id/submit` | Submit a form: member pricing, may grant a tag |
| GET | `/api/public/cotisant-status` | Le Cercle's live status read (`X-Api-Key`) |
| POST | `internal/legacy-cotisations/claim` | Legacy claim at sign-in (`X-Internal-Secret`, core-service only) |
| GET | `/api/associations/admin/legacy-cotisations` | Staging table (global admin); under `associations/` because `/api/admin/*` is proxied to chat-gateway |

## How to verify

The integration specs of each area page (real PostgreSQL),
`associations.service.cotisation-mode-clear.spec.ts`,
and the hourly `[PAID_NOT_GRANTED]` and `[ORPHAN_TIER_TAGS]` log lines.

## Seeding from a legacy estate (`legacy_cotisations`)

Staged rows claimed at sign-in: see [cotisations-legacy-seeding](cotisations-legacy-seeding.md).

## Where the sections went

Migrations `112` and `113` cite sections of the old single page:

| Old section | Now |
| --- | --- |
| Rising to a higher tier (rank, settlement, locks) | [cotisations-checkout-and-closing](cotisations-checkout-and-closing.md) |
| `paid_not_granted`, closing a payment | [cotisations-paid-not-granted](cotisations-paid-not-granted.md) |
| A tier deleted while people still hold it, The tier editor, key derivation, withheld products | [cotisations-tiers](cotisations-tiers.md) |
| Seeding from a legacy estate | [cotisations-legacy-seeding](cotisations-legacy-seeding.md) |
| Cercle integration | [cotisations-cercle-topups](cotisations-cercle-topups.md) |

## See also

[associations](frontend/modules/associations.md), [social-service](services/social-service.md),
[admin](frontend/modules/admin.md) (`/admin/cercle`), [payments](frontend/modules/payments.md),
[cercle-link](cercle-link.md) (the link's lessons), the plain-language
[guide in French](../user-guide/cotisations.md) and [membre](../user-guide/membre.md).
