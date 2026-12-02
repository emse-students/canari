## The owner's decision of 2026-12-02 - an institution manages its own members

Recorded so the question is not asked again. Item 1 is the owner's, relayed from the people who use
Canari; items 2-4 are the lead's readings of it, taken under the absence rule (reversible, each one
code change and no data). The mechanism is in
[association-permissions](../association-permissions.md#an-institution-manages-its-own-members-owner-2026-12-02).

1. **An institution manages its own members, as an association does** (owner, 2026-12-02,
   verbatim: *"Quelques retours qu'on me fait : les institutions devraient pouvoir se gérer
   elle-même au niveau de leurs membres, commes les associations."*). This REPLACES the rule of
   2026-11-02 (D20 as amended that day: an institution's members are the platform admin's alone,
   and none of them may hold `MANAGE_MEMBERS`). Its own `MANAGE_MEMBERS` holders add, rename,
   re-right and remove its members through the same roster editor, the same three server writers
   and the same rules as an association's bureau: the grant ceiling, the last-manager guard, the
   "Quitter" button. Charter principle **5, "Une communaute, pas une audience"**
   ([principes](../../principes.md)): the School and the ME run their own place as the associations
   run theirs, which is also the moderation principle of 2026-11-15, "Chaque lieu se regule seul"
   ([moderation-authority](../moderation-authority.md#the-principle---chaque-lieu-se-regule-seul-owner-2026-11-15)).
2. **Nothing above the institution changes** (lead). No BDE ever manages it
   (`holdsBdeFlagOverSql` never holds over an institution), so the only tiers are its own rows and
   the platform admin. Creating, deleting and placing an institution, and writing its audience, stay
   the platform admin's.
3. **The red line holds by construction: an institution never moderates students** (lead, checked
   against the code). Managing a member list is not moderation, and the ceiling means an
   institution's member can hand on only a right it holds itself, so nobody inside an institution
   can seat themself, or anyone, with `MODERATE` or `VALIDATE_EVENTS` unless the platform admin first
   gave it to one of them. And what those flags reach on an institution is unchanged: `MODERATE`
   there moderates the institution's OWN content only, never a person
   ([decisions 3 and 4 of 2026-11-15](../moderation-authority.md#the-decisions-of-2026-11-15-owner));
   `VALIDATE_EVENTS` reaches the agenda of a space the institution GOVERNS (D3, owner), which on
   2026-11-17 was no space at all. A holder may now pass those two on within the institution,
   exactly as a BDE's officers pass theirs on: a propagation of a right the platform admin seated,
   never an escalation. Charter principle **6, "Bienveillance d'abord"**: moderation stays human and
   local, and nothing here widens who a person answers to.
4. **No backfill, no migration** (lead). No institution member holds `MANAGE_MEMBERS` today (the old
   rule refused it to everyone), so nothing changes on deploy: the platform admin names each
   institution's first member manager from its roster, once, and from then on the institution runs
   itself.
