# A new association or list takes its BDE's audience, and a BDE may narrow it

Owner, 2026-12-17: *"on peut appliquer a la creation la meme audience que l'association liee ? Ca me
semble plus coherent"*, *"Je propose que le BDE cree des asso qui ont les memes audiences que lui"*.
Charter principle: community ([principes](../../../principes.md)) - what a BDE creates is seen by the
people the BDE itself addresses.

**Why.** The default was the spaces the parent GOVERNS. The main BDE addresses its whole campus but
governs four of its five formations (FISA has its own BDE), so an association created under it was
hidden from the FISA students while every older one was shown to them, and nothing said so on screen.

**The rules.**

- **At creation** an association or a list gets a copy of its parent BDE's audience rules
  (`defaultRulesFromParent`, `apps/social-service/src/spaces/audience-policy.ts`). A parent addressing
  two campuses hands down those of the creator's campus. A parent with no audience hands down none,
  and the creation says so at WARN. With no parent, the creator's campus, as before.
- **A copy, never a link.** Changing the BDE's audience, or the parent, rewrites no child. If the
  BDE's audience later shrinks, the child keeps its own; a rule then beyond the BDE is shown to it
  read-only and is the platform admin's to change, and the Dependencies panel lists the mismatch.
- **Editing** (owner, same day, amends D1 and G8 of the
  [reform](../../spaces-and-audiences-reform.md)): for its CHILDREN a BDE adds or removes rules inside
  the spaces it governs OR those its own audience reaches, so it can narrow an inherited whole-campus
  rule and put it back. Its OWN audience stays bounded by the spaces it governs, so it never widens
  itself. One bound, read by every BDE write (`ENTITY_GOVERNOR_SPACE_STANDINGS_SQL`); the platform
  admin is not bounded.
- **On screen**: the creation form says who will see the entity, and a list's profile page has the
  audience block an association's already had, for its BDE and the platform admin.

**Gardanne** (owner, same day: *"BDE - ISMIN, les 5 espaces. MINITEL etait un choix temporaire"*,
reverses G4): BDE - ISMIN governs the five Gardanne spaces and is MINITEL's parent.

**Applied to production the same day on the owner's answers above**, in a session the owner signed in
for it, through the application and its journal, no migration: the four ungoverned Gardanne spaces,
MINITEL's parent, and the 83 existing lists, which now hold the main BDE's audience (the whole of
Saint-Etienne). The previous values are kept outside the repository.
