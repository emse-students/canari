# Owner decision of 2026-12-24: communities are autonomous

> Charter: principle 5 (community: people decide for themselves) and principle 7 (simplicity).

## The decision

The owner, verbatim: *"Il ne doit y avoir aucun lien entre communaute et association. retire dans la doc
tout ce qui peut faire penser ca. C'est utile pour les associations, mais pas que. Les communautes sont
autonomes."*

- **A community is an autonomous group.** Anyone creates one. It is useful to associations (a gala, a
  club, a list's campaign) and to anyone else (a class, a project, friends).
- **No link of any kind with an association**: it is not created by one, does not belong to one, is not
  "the association's workspace", and does not change hands when an association's board changes. The
  question the owner was asked - "when the bureau changes, the community stays in the former
  president's hands: what do we do?" - is answered by removing the premise: a community's owner is its
  own administrators, whoever they are.
- Nothing in the code joins them (no foreign key, no route, no right): this decision is a wording and
  documentation change. **No community code was changed.**

## What was rewritten

The guides that spoke of "the association's workspace" or sent a member to "the association's manager"
to join a community (`docs/user-guide/index.md`, `membre.md`, `responsable-association.md`,
`prise-en-main/quest-ce-que-canari.md`), the store texts (`store/listings/fr.json`, `en.json`: "find your
class, your campus or your association" became "autonomous groups anyone can create"), the service README, the
glossary, the communities page ([social-service-communities](../../services/social-service-communities.md))
and four strings (`assoc_list_subtitle`, `list_subtitle` said "la communaute" for the school, and the
community-name placeholder suggested "BDE 2026").

## What was left, and why

- **The backdrop theme key `communities`** still colours `/associations` and `/institutions`
  (`frontend/src/lib/backdrop/`): a visual grouping, a code name only, noted in
  [section-backdrops](../../frontend/section-backdrops.md). Renaming it touches code and tutorial screenshots.
- **The tutorial PDF** `docs/user-guide/tutoriels/communautes-et-salons/` is a binary export: it is regenerated
  from its source by the owner's tooling, not edited here.
- **Dated decision records** (`docs/wiki/decisions/`) are history and are not rewritten.
- **The owner's other remark** ("the server should not read community names in clear") is a separate
  piece, the sealed community state ([the sealed state](../2026-12-16/the-sealed-state-hides-names-from-the-server-only.md)).
