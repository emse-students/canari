# Owner decisions of 2026-12-24 - campuses and formations become data

The owner revived WP-D1b ([spaces-and-audiences-reform](../../spaces-and-audiences-reform.md), section 8) on
2026-12-24 and settled it in one conversation. **This REVERSES the closure of 2026-12-13** ("Campus and
formation admin. Abandoned (owner): campus and formations stay code-managed",
[closures](../2026-12-13/backlog-closures-of-2026-12-13.md)). The design is in
[the reform page, WP-D1b](../../spaces-and-audiences-reform.md#wp-d1b-as-designed-2026-12-24). Charter: principle 7
(simplicity) and principle 2 (nobody loses the essential: an account outside the grid keeps working).

## The decisions, verbatim where the owner spoke

1. **Where, and who.** *"j'aimerais que ce soit dans les reglages plateformes, et que les formations soient
   rattachees a des campus."* Campuses and formations are DATA, edited in the platform settings by the
   **platform admin ONLY**, every change journaled (like `dependency_journal`). A formation is attached to one or
   more campuses; *"s'il y a doublon (ICM sur Gardanne et Saint-Etienne par exemple), on fera ICM sur les deux
   campus"*: ONE formation attached to two campuses, never two formations. A space stays one formation x campus
   pair with one optional governor, as today (this also confirms the 2026-12-06 answer in
   [open-questions](../../open-questions.md): one space per campus, a BDE each).
2. **Which couples exist.** *"Certains couples n'existent pas [...] et ne meritent pas d'exister."* Kept, because
   they have users in production: **saint-etienne: ICM, FISA, PDIS, Autre; gardanne: ISMIN, Autre.** Removed:
   ISMIN at saint-etienne, ICM, FISA and PDIS at gardanne (0 users each, measured 2026-12-24; three audience rules
   name ISMIN at saint-etienne, one each ICM and FISA at gardanne).
3. **Removing a couple that is still used: "Autoriser et nettoyer".** The removal deletes the audience rules that
   named EXACTLY that couple, clears the space's governor, and leaves its users with no space for it. Each deletion
   is journaled and logged. A rule with a NULL formation or NULL campus ("any") is NOT deleted: it still reaches
   other couples.
4. **A profile outside the grid** (MiConnect names a couple that is not attached, or an unknown formation): the
   account works with no space for that couple and the platform settings screen COUNTS such profiles. *"c'est ici
   qu'on controle l'admin MiConnect, il faut faire en sorte que ce choix soit impossible a l'inscription, et qu'un
   test verifie la parite."* So MiConnect's enrolment and Canari's profile edit offer only attached couples, and a
   test asserts the parity.
5. **A person may hold several couples.** *"si un admin veut, il peut mettre quelqu'un sur ISMIN Gardanne ET sur ICM
   Saint-Etienne (changement de campus/formation en cours de scolarite par exemple)"*. Each cursus entry carries its
   campus; reader spaces are the set of the person's couples. **This AMENDS D6** ([profiles-and-access](../../profiles-and-access.md)):
   `users.campus` stays as the person's HOME campus, no longer the only one.

## Choices taken by the builder, reversible, written here

- **Seed.** The grid migration seeds the TEN pairs that exist today (so every existing row keeps a valid foreign
  key); a SEPARATE HELD migration then removes the four couples and their rules. After it, six couples remain.
- **Slugs are immutable** (a slug is what profiles and rules store); a LABEL is renameable. Deleting a formation or a
  campus is refused while it is attached; detach first (with the cleanup), then delete. A cursus entry naming a
  deleted formation becomes an outside-grid profile, counted.
- **Content is never deleted silently.** A detach is REFUSED (typed 409 `GRID_COUPLE_HAS_CONTENT`, with the
  counts) while a poster map, a calendar month project whose only space is this one, a post whose only pin is here,
  or an institution event or post whose only reach is this space would lose its last audience (the hourly month
  reconcile would otherwise delete such a project with its media). The admin moves or removes that content first.
  What the detach DOES clean, journaled with its counts: exact-couple audience rules and read grants, the agenda
  subscriptions of the couple, the other elements of a reach array, month links and pins another space still keeps,
  the governor.
- **Deleting a formation** is refused (typed 409 `GRID_FORMATION_IN_FORMS`) while a form or price grid condition
  names it: the admin edits those forms, nothing is edited silently.
- **MiConnect never calls Canari (owner, 2026-12-24, after the review).** Canari PUSHES the grid into one
  blueprint-identified authentik object on every write, and reconciles at startup; the enrolment expressions read it
  locally. Why: a run-time fetch makes Canari a dependency of every sign-up on Sky, MiGallery, Le Cercle and the wiki.
  A failed push is a typed 502 the admin sees; a daily drift job compares both copies. See the parity mechanism in
  the design.
- **The one person on ICM at Gardanne** is switched by the owner by hand (admin profile edit) BEFORE he approves 248.
  No user change is ever written by a migration; 248 RAISES while any account still holds a couple it removes,
  under the legacy rule (`users.campus` plus the cursus formation) or the per-entry campus.
