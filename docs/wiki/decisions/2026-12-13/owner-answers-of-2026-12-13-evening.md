# The owner's answers of 2026-12-13, evening

Three decisions, taken by the owner on 2026-12-13 and applied in one pull request.

1. **An UNPRICED tier ranks LOWEST** (the open question of the shop and form follow-ups). Charter
   principle 7 (simplicity): the entry level needs no price to be the entry level. Its holders may
   rise to any priced tier and a preferential price linked to it ("Etudiant 5 EUR for holders of
   Cotisation") is offered to them. This was already what `rankPriceCents` decides since #2710
   (the unpriced BASE tier ranks as 0; a NAMED unpriced tier or a grid stays unrankable, so two
   unpriced tiers never tie: the base is the only one that ranks, and a rise to or from a named
   unpriced one is refused as `unranked`); the question was filed before it landed and never closed.
   Pinned by the `tierRelation` and `pickHeldTier` specs of `tier-pricing.spec.ts`; the entry is
   deleted. [cotisations](../../cotisations.md)
2. **The carte de la vie asso redesign leaves 1.10.2**, later, until the owner gives his brief. The
   tiers hold real versions only ([backlog.d](../../backlog.d/README.md)), so the tier `1.11.0` is
   opened after `1.10.2` (`TIERS` in `tools/backlog-plan/plan.mjs`, logged in the roadmap) and the
   entry targets it, with the dated line.
3. **A case-colliding wipe is reported to the server, then the entry closes.** Nothing is wiped
   automatically; the marker stays owed, and the server now hears of it once per marker, with
   evidence that separates the causes. [auth](../../frontend/modules/auth.md#an-account-deletion-wipes-that-accounts-local-database-and-vault-slot-wp-del-local-2026-10-18)
