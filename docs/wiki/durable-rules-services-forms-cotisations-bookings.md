# Rules: forms, cotisations (membership tiers) and bookings

Forms collect answers and may charge a price; a cotisation is a paid membership tier, granted as a tag on the buyer. Bookings reserve a space. All three move money or privacy through a few shared predicates, so the rules are about where a decision is evaluated and what may be stored.

## Where the code is

- `apps/social-service/src/forms/` - forms, `AudienceCondition` (shared with `bookings/booking-spaces.service.ts`).
- `apps/social-service/src/associations/` - `products.service.ts` (`revokeSiblingTierTags`, `toSafeProduct`), `product-checkout.ts` (`TIER_NOT_A_RISE`, `TIER_NOT_RANKABLE`, `TIER_HAS_HOLDERS`), `paid-not-granted.scheduler.ts`, `associations.controller.ts` (`cotisation-options`).
- `apps/social-service/src/migrations/` - `050_forms_cotisation_by_reference.sql`, `052` (submit label), `054` (collecting-association field removed), `087` (exclude constraint).

## Rules

### Privacy and money first

- **Stored data must not pair an account with an anonymous answer, including what the database keeps about the write.** System columns, physical order and a default clock pair rows too: two writes in one transaction are paired, two writes in sequence are neighbours. An anonymous answer is never written near its registry row; it waits and is stored with others in one write of its own (see [forms](frontend/modules/forms.md#an-anonymous-forms-answers-are-released-in-batches-2026-11-21)).
- **A tag counts only for the association that issued it, and the issuer is read from the tier catalogue, never from the name's shape.** A raw grant accepts only one of the grantor's own tier tags; the grant upsert never renews a row another issuer wrote (typed 409, `paid_not_granted` on a payment); every tier-holding read and the sibling XOR filter on the issuer; no slug or tier key may make two associations' derived tag names coincide. A tag revoke is scoped to `issuingAssocId`, or it is a cross-tenant IDOR.
- **The tier XOR has one implementation: `UserTagService.revokeSiblingTierTags`.**
- **A purchase that replaces what the buyer holds is ranked against it.** Because the XOR makes every sibling tier buyable and a cheaper one would silently remove a dearer one. Checkout refuses a non-rise (`TIER_NOT_A_RISE`, `TIER_NOT_RANKABLE`) and settlement re-checks the tier held against the one the opening froze (never against a price, which an admin can change). The price of a rise is the admin's preferential price. A stored reference to a tier is read as the tier, never as one year's tag string. A grant recorded by hand as the outcome is ranked too: first tier or a rise, never a renewal or a move down.
- **Money taken for a tier not granted is a durable status (`paid_not_granted`) and a report, never only a log line.** It leaves the report only when a person records its outcome, never by a clock.
- **When a holding is derived from a row, deleting the row erases the holding from every read.** Refuse the delete while held (`TIER_HAS_HOLDERS`, under the retag's exclusive lock) and read already-orphaned holdings by name as a tier with no price (`unranked`).
- **Inside a locked transaction every read goes through its `manager`, and everything decided is read after the lock.** Another pool connection deadlocks the pool. Lock order: association (shared; a retag exclusive) -> buyer -> checkout row -> `user_tags`.
- **A product entity carries `webhookSecret` and `/products/all` answers every logged-in user.** `toSafeProduct` is the one seam; a guard is a decorator nothing type-checks, so assert the metadata in a test.
- **The flag that guards an effect guards saving the setting that causes it.** `grantsCotisation` runs at payment time, so saving it demands `MANAGE_MEMBERS` at configuration time. Ask of every stored setting whose rights it spends, and when.

### Correctness

- **An exclude constraint guarantees one winner, not a typed answer for the losers.** Concurrent bare inserts on one booking slot give one winner and deadlocks (`40P01`) for the rest. A booking write takes `SELECT ... FOR UPDATE` on its resource first so each loser meets a committed row and gets `23P01`; never classify a deadlock as "slot taken". A CHECK that evaluates to NULL passes. See [databases](infrastructure/databases.md#extensions-and-an-exclude-constraint-migration-087-2026-10-16) and [bookings-chantier](bookings-chantier.md#wp-b1-as-built-2026-10-16).
- **Store the reference, never the result of a derivation something else owns.** A cotisation tag is derived from slug, mode and date; persist those inputs (migration `050`), because a stored derived string is a snapshot that bypasses the invariant of the deriving call.
- **When several attributes select a value, use dimensions and take the cross product, not an ordered rule list.** Exactly one cell then applies to anybody, and completeness is a save-time invariant.
- **A dimension is a partition, not a filter.** Every criterion generates an undeletable `others` bucket, or the unnamed cases go unpriced.
- **A value that selects a cell must not also add to it.** An answer used as a pricing dimension carries no additive supplement (enforced server-side), or it is charged twice.
- **Evaluate anything that decides "required" or "charged" on the server.** `dependsOn` evaluated only in the browser let the server require unseen questions and charge discarded modifiers.
- **Two conditions on one subject are anded, never chosen between.** Translate the legacy shape into the general one and merge, with one evaluator.
- **One predicate (`AudienceCondition`) serves price, visibility and access.** A second "who is this person" implementation lets a form reserved to one promo price a promo it excludes.

### Offering and wording

- **An option a screen offers and the save refuses is a defect.** Ship the caller's capability with the choices (`cotisation-options` returns `mayGrant`).
- **A user-visible sentence in a column is untranslatable.** If this code authored the text it is a message key (migration `052` removed `submitLabel`'s stored 'Envoyer'); if a human authors it, store a translated map.
- **A server refusal a manager can reach by flipping a switch is caught before the request.** The screen owes a localized message naming the form or the question; the 400's developer prose is not for users.

## See also

- [cotisations](cotisations.md), [frontend/modules/forms](frontend/modules/forms.md)
- [services/social-service](services/social-service.md)
- [association-permissions](association-permissions.md)
