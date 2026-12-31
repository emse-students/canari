# Cotisation tiers: editor, keys, withheld products, deletion

Part of [cotisations](cotisations.md). A tier is a `membership` product with a `variantKey`; the
base tier has a null key. This page covers how tiers are created, named and removed.

## Multi-tier cotisations

A membership product can carry a `variantKey` (e.g. `avec-alcool`); `deriveCotisationTag(slug, mode,
now, variantKey)` suffixes it onto the tag (`cotisant:cercle-avec-alcool`), so each tier has its own
tag namespace. `variantLevel` is a reserved ordinal, unused (it only sorts the shop); rank comes from
price ([checkout](cotisations-checkout-and-closing.md#rising-to-a-higher-tier)). Tiers are managed
from the Membership section (`EditCotisationsTab.svelte`).

`tierVariantKeys()` returns named tiers before the base one, so a user holding a legacy base tag
beside a named tier is reported at the named tier, not at `tier: null`.

### `isActive` gates buying, never recognizing

Every enumeration of an association's tiers (`listCotisationTiers`, `revokeSiblingTierTags`,
`isBuyerCotisant`, `cotisantStatusFor`, `getCotisantStatusBySlug`) covers all `membership` products
regardless of `isActive`, because a tier is inactive either when withdrawn from sale or when the
association could not take payments at creation, and neither says anything about its holders.
Filtering on it once reported a whole roster as non-cotisant with the tags intact. Only the boutique
listings (`listByAssoc`, `listAllActive`) filter on `isActive`.

## The tier editor

- **The key is a TECHNICAL id: never shown, typed or edited by a person.** A new tier is created from
  a label and a price; the server derives the key. The edit form never sends `variantKey`. The add
  button is offered only when `cotisation-options` publishes `tierKeyFromLabel` (`mayCreateTier`);
  against an older server the tab says creation needs a server update.
- **The order is visible**: tiers are listed cheapest first, numbered (`tiersInPriceOrder`,
  `lib/associations/cotisationTiers.ts`), because the product price is what a rise is ranked by. A
  gridded tier, or a named tier with no price, cannot be ranked and is listed last; the base tier
  with no price ranks LOWEST (`tierRankCents`, the twin of the server's `rankPriceCents`).
- **A rise is a sentence**: "Un detenteur de [tier] qui passe a X paie [15] EUR au lieu de 30 EUR",
  edited by `TierRiseEditor.svelte` over the stored pair `memberPriceTag` + `amountCentsMember`, with a
  preview of the sentence and of the shop line. Switched off, it says a holder of another tier pays
  the FULL price; nothing computes a complement. The pair is saved whole or not at all (a source tier
  with no amount is cleared, because the checkout would charge full price anyway).
- A create or save the server refuses is explained through ONE seam, `tierSaveRefusal(err)`
  (`lib/associations/tierKeyRefusal.ts`), classified by the body `code`, never by text. From this
  editor only `MEMBER_PRICE_TAG_NOT_A_TIER` can arrive; `TIER_KEY_YEAR_SHAPED` answers only a client
  that still types a key.
- No screen turns the base tier into a named one.

## A new tier's key is derived from its label

`POST /api/associations/:id/products` accepts `deriveVariantKey: true` on a `membership` product sent
WITHOUT a `variantKey`; `ProductsService.create` then derives the key from `name` with
`variantKeyFromLabel` (`cotisation-tag.util.ts`): lowercase, ASCII-folded, every other run one hyphen,
a year-shaped tail dropped, `palier` for a label with no letter or digit, then `-2`, `-3`... until
free among the association's tiers (the base tier's null key never collides).

- **Two creates at once get two keys.** Nothing in the table makes a key unique, so the sibling read
  and the insert run in ONE transaction under `lockAssociationTiers` EXCLUSIVE (the retag's lock,
  `users/buyer-tier-lock.ts`, `pg_advisory_xact_lock(hashtextextended('tier:<associationId>', 0))`),
  every read on that transaction's manager; anything calling another service (payment routing) runs
  BEFORE the lock. `tier-key-derivation.integration.spec.ts` fails with the lock removed. A unique
  index would be a migration, proposed in
  [the backlog](backlog.d/held-migrations-and-dead-schema.md#p3---post-stable-proposal-for-the-user-a-partial-unique-index-on-tier-keys-2026-10-26).
- **The key fits the tag.** A tag is `varchar(100)` and the dated form
  `cotisant:<slug>-<key>-YYYY-YYYY` is the longest, so `variantKeyCap(slug)` is 100 minus that form's
  fixed part minus room for `-999`, at most 60. A slug leaving no room is refused with a 400, never
  truncated.
- **No key ends in a year**: a dated tag already ends in the academic year, so a key such as
  `cotisation-2026-2027` would read like another tier's dated tag. "Cotisation 2026-2027" derives
  `cotisation`; a year INSIDE a label ("Gala 2026 VIP") stays, and so does a single year
  ("Promo 2024" -> `promo-2024`).
- **A derived key is never refused.** The derivation AVOIDS every shape a typed key is refused for,
  rather than refusing a label for a key the manager never saw: it never matches
  `YEAR_SHAPED_VARIANT_KEY` (the pattern behind `TIER_KEY_YEAR_SHAPED`; the year tail is removed again
  after the length cap, and a suffix of at most three digits cannot form a year), and a candidate
  whose stem collides with another association's (`stemCollidesElsewhere`) steps to the next suffix.
  It stays a pure, deterministic function of the label and the existing stems. The one refusal left
  is the exhaustion of `-2`..`-999` (409 `TIER_KEY_EXHAUSTED`).
- **A derived key never re-adopts a deleted tier's holders.** A candidate whose stem the association
  still has an active `user_tags` row of (`heldTierTagNames`, read in the same locked transaction) is
  skipped like a taken key: "Avec alcool" recreated over an orphan derives `avec-alcool-2`. A TYPED
  key (older clients) is not checked and can still re-adopt those holders.
- **Older clients keep working**: an explicit `variantKey` is honoured on create and update. Sending
  both is refused (400), and so is `deriveVariantKey` on a non-membership product.
- **The schema keeps the key unique too** (migration `271`, held): two partial unique indexes on
  `association_products` for `type = 'membership'`, `("associationId", "variantKey")` and
  `("associationId") WHERE "variantKey" IS NULL` for the base tier. The lock and `assertVariantKeyFree`
  stay the first line; the indexes close the race between two typed-key writes, which hold no lock.
  `ProductsService.guardTierKeyRace` answers the driver's refusal (SQLSTATE `23505` plus the index name,
  never the message) as the same `TIER_VARIANT_EXISTS` / `TIER_BASE_EXISTS` 400. Both estates held 0
  duplicates on 2026-12-31 (`tools/read-only-sql/membership-tier-key-duplicates.sql`).
- **A label edit never changes the key**: `update` changes it only when `variantKey` itself is sent
  (`planTierRetag`).
- **The client reads a CAPABILITY before offering creation** (`GET .../cotisation-options` answers
  `tierKeyFromLabel: true`), because the global `ValidationPipe` (`whitelist: true`) STRIPS an unknown
  field, so an older social-service would silently create a BASE tier. **social-service is never
  rolled back below the first release publishing the field.**
- **A tier key is never shaped like an academic year** (`2024-2025`, or ending `-2024-2025`;
  `assertVariantKeyFree`, at creation and retag): its tag would be the very name of another tier's
  `dated` tag, so `linkedTierKey` could not tell them apart and a deleted tier's holders would read as
  the base tier's. Refused with a 400 `TIER_KEY_YEAR_SHAPED`, which the Membership section words
  (`tierKeyRefusalMessage`). A tier already carrying such a key keeps it until retagged; a retag AWAY
  from it is accepted.

## Getting rid of the base tier

Enabling cotisation always provisions a base tier whose un-suffixed tag answers `tier: null` on
`cotisant-status`, which a consumer such as Le Cercle reads as "no tier". A multi-tier association
gets rid of it two ways:

- **Convert it** (API only). `variantKey` is editable on an existing tier: `ProductsService.update`
  re-derives `grantedTagName`/`tagExpiresAt` and, in the SAME transaction, renames the tag on every
  `user_tags` row the association issued under the old name, so nobody loses their cotisation. A key
  used by a sibling is refused (`assertVariantKeyFree`): two tiers deriving one tag would make the
  tier a coin flip. A retag renames only the CURRENT tag of the old stem; a `lifetime` tag or another
  year's tag of the old key becomes an orphan (the hourly `[ORPHAN_TIER_TAGS]` count shows it and the
  next grant's swap clears it).
- **Delete it**, once another tier exists. The LAST membership product of an association with
  cotisations enabled is never deletable, because with no tier left nothing grants or recognizes the
  tag. Deleting a tier people hold is refused (below): convert rather than delete.

## A product withheld for want of a payment account releases itself

`isActive = false` is written by two decisions that must never be confused: an admin taking a product
off sale, and creation refusing to put one on sale because the association had no usable payment
target. **`activationWithheld` is the evidence and an ALLOWLIST**: true only on a product whose
creation asked for `isActive: true` and was refused for want of a payment target. Releasing sweeps
`{ associationId, activationWithheld: true }` and nothing else, so a product an admin took off sale is
never resurrected, and any explicit `isActive` write from the admin UI clears the flag (the admin's
decision is then the one on record).

Release fires on three events, all composed in `associations.controller.ts` (the service cannot inject
`AssociationsService`: `FormsModule` already imports `AssociationsModule`):

| Event | Handler | Scope |
| --- | --- | --- |
| Lydia onboarding completes | `markLydiaComplete` | the association and its approved delegating children |
| A payment delegation is approved | `approvePaymentDelegation` | the child that gained a payment route |
| The platform `paymentProvider` is saved as active (core `PlatformService.updateConfig`) or a global admin presses "Release withheld products" (`POST /api/users/admin/platform/release-withheld-products`) | social `POST internal/payments/provider-activated` -> `releaseWithheldForAllAssociations` | every association holding a withheld product |

- **The platform-wide sweep answers `{ released, failed }` and core refuses a partial one** with a 502
  carrying the typed code `WITHHELD_RELEASE_INCOMPLETE` and the SAVED config: the provider IS
  switched, only the release is missing, and the admin screen says so by code, never by message. The
  retry is the explicit button, never re-saving the form (the form PATCHes only what changed since its
  snapshot).
- **An orphaned withheld product is skipped, not failed**: `association_products` has no foreign key
  to `associations`, and counting one as a failure would make every activation answer 502. The skip is
  logged with the ids.
- **The canonical cotisation is withheld like any other product** when payments are not ready.
- Each release re-resolves `resolvePaymentTarget` instead of trusting the event, because readiness
  depends on the ACTIVE provider and on delegation. The cascade catches per child, so one failing child
  cannot lose the releases behind it.
- A canonical cotisation created before `activationWithheld` was set for it (`isActive = false,
  activationWithheld = false`) has the signature of a hand withdrawal and is **never backfilled**: its
  association's admin puts it on sale from the boutique. To re-run the count if one is reported:

```sql
SELECT count(*) FROM association_products
WHERE type = 'membership' AND name = 'Cotisation'
  AND "isActive" = false AND "activationWithheld" = false
  AND "createdAt" >= '2026-08-31';
```

The per-tier **on-sale switch** in the Membership section carries the reason a tier is off sale,
because "inactive" alone does not say who decided it.

## A tier deleted while people still hold it

Every rank derives a holder's tier from the membership products that EXIST. Deleting a tier product
left its holders with a tag naming nothing: ranked `none`, they could buy any tier (a cheaper one
included) and the sibling XOR never dropped it. Two halves close it; both are needed (the first stops
new orphans, the second handles written ones and any path bypassing the first).

**Deleting a tier people hold is refused.** `ProductsService.delete` of a `membership` product answers
`409 TIER_HAS_HOLDERS` with `holderCount` while anyone holds the tier ACTIVE
(`UserTagService.countActiveTierHolders`: an unexpired row whose name is the tier's tag stem, alone or
with a year suffix, so both modes and every year count).

- It counts only rows THIS association issued, the rows every tier read counts and the only ones its
  revoke reaches: another association's row, or one no association issued, is held for nobody here, and
  counting it could block a delete for ever or return a count crossing associations.
- It is asked with cotisations switched off too: the tags stay held and switching the mode back on must
  not find them orphaned.
- The count and the delete run in ONE transaction under the association's tier lock EXCLUSIVE (the
  retag's lock, no new order), so a grant cannot land between them.
- The same transaction refuses `409 TIER_CHECKOUT_OPEN` while an attempt of the tier may still be paid
  (open, not past `expiresAt` + `CHECKOUT_EXPIRY_MARGIN_MS`, about 35 minutes at most) or an answer to
  one of the association's forms granting the tier still waits for its money (`pending` within its
  hold, `PENDING_HOLD_CUTOFF_SQL`, or `pending_cash`; `assertNoOpenTierFormPayment`), because the
  payment would deliver nothing and owe a refund. A form submit takes no tier lock, so an answer opened
  in that very instant lands `paid_not_granted` and the hourly report names it.
- The Membership section words both refusals (`asso_cotisations_tier_delete_has_holders` with the count
  and the right that can act: the delete needs `MANAGE_PRODUCTS`, moving holders `MANAGE_MEMBERS`;
  `asso_cotisations_tier_delete_checkout_open`). Holders are moved first: a manual grant of another tier
  swaps the tag out, a retag renames it for everybody (the way to drop a held base tier), a revoke
  removes it.

**A tier tag name is derived by the server, never taken from a typed field**
([the issuer rules](cotisations.md#a-tag-counts-only-for-the-association-that-issued-it): the raw
grant's `403 TAG_NOT_ISSUER_TIER`, the product edit dropping a membership product's tag fields,
`resolveGrantTag` granting nothing without a mode), otherwise a typed name would be read as a deleted
tier of the granter and refuse its holder every tier.

**A row no association issued** (written before issuers were recorded) is held for nobody, blocks no
delete and is out of every manager's reach: removing one is an operator's job.

**A tag of a tier already gone is read by NAME, as a held tier with no price.** An orphan is an ACTIVE
row the association itself ISSUED, in its namespace (`cotisant:<slug>` or `cotisant:<slug>-...`), that
`linkedTierKey` matches to none of its current tiers (`orphanTierTags`, `tier-pricing.ts`; read by
`UserTagService.heldOrphanTierTags` and, from loaded tags, by the listings). Scoping to the issuer keeps
another association whose slug merely extends this one out of it.

- An orphan is handed to `pickHeldTier` as a held tier whose product is null; an unrankable held tier
  wins, so every purchase of another tier is `unranked` -> `409 TIER_NOT_RANKABLE`: at the checkout, at
  settlement (recorded `paid_not_granted`), in a paid form's pre-check and its ranked grant, and when a
  manager closes a payment as `granted` (`held-tier-deleted`, its own sentence naming the repair, read
  for a whole list by `heldOrphanTierTagsOf`).
- The sibling XOR (`revokeSiblingTierTags`) revokes orphans with the other siblings, scoped to the
  issuer, so a manager's grant of any tier is the repair, logged at WARN.
- The legacy claim COUNTS an orphan as held (`unless-holding-any`): granting would run the XOR and
  DELETE it, possibly the only record of what a dearer paid tier cost the holder, on a claim no manager
  made. The claim grants and swaps nothing; the row is closed `already-held` for good (a later regrant
  does not reopen it, the next sign-in does not retry it).
- An orphan is NOT added to `heldKeys`: a tier that is gone grants no member price and opens no gate.
- The estate's count is ONE line an hour, `[ORPHAN_TIER_TAGS] count=N` (`countOrphanTierTags`, in the
  `PaidNotGrantedScheduler` run, its own `try`): `log` at zero, WARN while any is held.

**Why refuse, not rank or revoke on purchase.** A deleted tier has no price, so no rank can be
defended; ranking it `none` is the defect itself; revoking at a purchase would let a holder of a
deleted DEAR tier replace it with a cheap one. `unranked` is deterministic, costs nothing on the money
path (refused before any payment request), and is resolved by the one person entitled to decide what
the holder now holds: a manager.

`tier-orphan-holders.integration.spec.ts` proves both halves against PostgreSQL (refusal with count,
the wait asserted through `pg_locks`, a delete racing a settlement, `TIER_CHECKOUT_OPEN` for live
online and cash answers, an orphan refusing a lower tier, the legacy claim leaving an orphan,
the closing refused `PURCHASE_HELD_TIER_DELETED` then accepted after the roster grant, the year-shaped
retag rules).
