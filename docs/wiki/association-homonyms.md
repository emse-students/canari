# Association homonyms: one name, several entities (owner, 2026-12-24)

Two associations may share a name (the BDA of Saint-Etienne and the BDA of Gardanne). The server
refuses only two ACTIVE entities that nothing could tell apart; the clients tell the allowed
homonyms apart with one small secondary line and campus sections. The owner's words are in
[the decisions](decisions/2026-12-24/association-homonyms-the-label-and-the-rule.md).

## The server rule: no two indistinguishable entities

`apps/social-service/src/associations/association-name-space.ts`, error `ASSOCIATION_NAME_TAKEN_IN_SPACE`
(409, Paraglide sentence `audience_err_name_taken`). Two entities, association, list or institution,
collide when ALL of these hold:

- both are **active** (not archived);
- their **normalised name** is equal: trimmed, inner whitespace collapsed, case and accents folded
  with the catalogue search's own table (`search-fold.ts`), so `BDE - Bureau des Eleves` and
  ` bde -  bureau des Eleves` are one name;
- their **reach signature** is equal: the SET of their audience rules (`formation|campus`, a NULL side
  is `*`), order and repeats ignored;
- and, for two lists, **not separated by the promo year**: two lists that both carry a year, different,
  do not collide ("Iron Mines" 2013 and 2018).

**Overlapping reaches are allowed** (owner: the BDE ICM reaches all of Saint-Etienne and is still told
from the BDE FISA). The first reading, "no shared formation x campus space", was replaced the same day.
An entity with **no rule** (it reaches nobody, an institution before its audience is ticked included) is never
judged when it is created; it is judged at its FIRST audience write. A NULL rule is an ordinary part of the
signature: `* | saint-etienne` (the whole campus) differs from `FISA | saint-etienne`.

Where it is judged, inside the write's own transaction, under a per-name advisory lock (two concurrent
writes of one name are ordered; the second sees the first):

| Write | Judged |
| --- | --- |
| create (any placement or default audience) | after the row and its rules are written; a refusal rolls it all back |
| rename, unarchive, promo change (`AssociationsService.update`) | after the update |
| audience change (`SpacesService.setAudiences`) | only a collision the write ADDS is refused |

An entity that already collided (data older than the rule) is never auto-renamed and never blocked:
an audience write is charged only with the homonyms it did not already collide with, so it can be
narrowed to cure itself. The one known exact duplicate, two "Iron Mines" lists, is told by the year.

The renames the owner asked for on 2026-12-24 (`BDA - ISMIN` to `BDA - Bureau des Arts`, `BDS - ISMIN`
to `BDS - Bureau des Sports`, `BDE - ISMIN` and `BDE FISA - Bureau des Eleves` to
`BDE - Bureau des Eleves`, `Gala - ISMIN` to `Gala`) are a test case of the integration spec: none is refused.

## The display: one util, `frontend/src/lib/associations/disambiguate.ts`

`disambiguationLabels(items)` returns, for the entities of ONE shown list that share a normalised name
with another shown entity, a quiet secondary line. Alone, a name has no label. Levels, the first that
makes every homonym of the group distinct:

1. the **campus** ("Saint-Etienne", "Gardanne", "Saint-Etienne, Gardanne", "Tous campus");
2. campus **and formation** ("Saint-Etienne - FISA"; a whole-campus rule reads "Toutes formations", shown
   only because the campus alone tied);
3. every rule spelt out (campuses and formations tie but their pairing differs).

Then, only for a **list without a logo**, the promo year ("Promo 2018") when the level reached still
leaves a tie the year breaks. A list WITH a logo never prints its year: the logo tells it apart (owner).
**Never the parent BDE.** The campus and formation line is shown on every surface, with or without logo.

`campusSections(items)` heads a picker by campus when its rows span more than one section; with one
only, no heading. Sections follow the campus order, alphabetical inside. An entity reaching several
campuses, all of them or none goes ONCE under "Plusieurs campus" (never duplicated under each campus,
so a name is never offered twice). Archived rows keep their own muted "Archivees" group.

`reach` (the audience rules) is served on the member list reads (`GET /api/associations`, `me/list`)
by `AssociationsService.reachMap`, one query. It carries ONLY `formation` and `campus` of each rule, nothing
else: this narrow reach is deliberately readable by anyone who can already see the entity (a reversible
choice, the lead's under the owner's delegation, [decisions](decisions/2026-12-24/association-homonyms-the-label-and-the-rule.md)).

## Surfaces wired

The shared option builder `associationPickerOptions` (selectGroups.ts) feeds: "Publier en tant que"
(`PostIdentityPicker`, so CanaReels publish too), the comment composer's identity, the event form's
association, the profile role history, the admin Cercle page, the parent pickers of the edit tabs.
`CoOwnerPicker` (co-organisers and partners), `RepublishDialog`, and the tiles of `/associations`,
`/lists`, `/institutions` (`AssociationTile` `sublabel`).

The universal search's association rows (`associationsProvider`) are wired too: they read the same
directory endpoint, which already serves `reach`, and the label is computed over the rows SHOWN only (after
the limit), ahead of the description in the grey line.

Not wired, and why: mention suggestions list PEOPLE only.
