# The associations' agenda: the poster, one "A venir" column, a drawer, a mini month

Decisions of the owner, 2026-12-18, for `/calendar` (1.12.0). Charter: principle 7 (simplicity: one list,
one navigation, one subscribe) and principle 5 (community: every association has its colour). Mechanism:
[calendar](../../frontend/modules/calendar.md#the-agenda-page-is-a-poster-one-column-a-drawer-and-a-mini-month-2026-12-18).

1. **The reference is the PDF sheet**, because people know it. The screen keeps its spirit: full-colour
   event blocks, logos, the cell rhythm, the big month title, a lone event on the half its hour names.
   The sheet itself did not move: `calendarExport.sheetGolden.test.ts` pins its HTML by SHA-256, taken on
   `origin/main` before the redesign.
2. **Desktop, direction "C affine".** The poster grid and ONE aligned "A venir" column, the only list on
   the page. The Semaine and Liste views and the old selected-day panel are gone; there is one month
   navigation (title, arrows, "Aujourd'hui") and one "S'abonner". The exports keep their permissions and
   sit in the "..." menu.
3. **Narrow desktop.** Below 1240px the column is a drawer opened by an "A venir" button. A cell never goes
   below 124px: under that the grid scrolls sideways instead of squeezing.
4. **Opening an event.** On a wide screen the detail replaces the list in the right column, "<- A venir"
   gives the list back; in the drawer likewise; on a phone it is a bottom sheet (the shared `Modal`, which
   is bottom-anchored there). The notification link `?event=` still goes through `openEventById` ->
   `agenda.detailEvent`, which every one of the three places reads.
5. **Association filter.** An "Associations" menu with a colour dot per association, remembered per
   reader like the space filter (what is HIDDEN is stored, so a new association shows by default). It
   narrows the drawn view client-side. A co-owned event stays while any owner is shown; breaks and neutral
   "Campus" events never hide. The `?association=` deep link still asks the server for that one
   association and replaces the menu by its way out.
6. **"+ ajouter"** on a day (hover, keyboard focus, selected day), only for a reader who `canCreateEvent`,
   with the date seeded. The deposit is still "en attente", as before.
7. **Phone.** *(Amended 2026-12-21: the phone is now list first, see [agenda-phone-list-first](../2026-12-21/agenda-phone-list-first.md).)* A mini poster month (colour bars, "+N" past three, today = its number in an accent circle),
   the list of the selected day below, a handle that folds the month onto the selected week. "S'abonner",
   the association filter and the exports are in the "..." menu; a round "+" appears for who may deposit.
8. **A calmer look (owner's remark of the same day: "chargé, beaucoup de contours").** No dark frame
   around cells, hairline low-contrast dividers, no border on blocks or column rows, weekends very lightly
   tinted, today marked by its number alone, the selected day by a light tint. Separation by space and
   surface contrast.

## Not decided here (left out)

- The hover-following "A venir" of the mock-up (the list tracking the hovered day) was not built: a list
  that moves under the pointer fights with reading it. The list starts at the selected day, else today.
- The "Calendrier" section (ICS links) is a separate piece of work and is not part of this change.
