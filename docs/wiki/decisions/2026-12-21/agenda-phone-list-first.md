# The phone agenda is a list first, and the two calendars get two names

Decisions of the owner, 2026-12-21, for `/calendar` on a phone and for the names of the two calendar
surfaces. Charter: principle 7 (simplicity: the answer to "what is on" is a list under your thumb, not
a month of mute colour bars; one name per thing). **This amends point 7 of
[agenda-redesign](../2026-12-18/agenda-redesign.md)** (the phone: mini month, selected-day list, fold
handle); the desktop shapes (points 1-6, 8) stand. Mechanism:
[calendar](../../frontend/modules/calendar.md#the-phone-agenda-is-a-list-first-2026-12-21).

The remark that started it, with a phone screenshot: *"Celle-là mériterait pas mal de polish, c'est peu
lisible et peu pratique par rapport au planning d'avant. J'aime le calendrier mais la c'est un peu
bizarre."* The mini month filled the screen with colour bars that said nothing, and the day's list fell
below the fold.

1. **Layout, "list first".** At the top a compact WEEK STRIP (L..D, a number, up to three colour dots per
   day with events), the month title and the arrows `<` `>` that change WEEK. Under it the days to come,
   grouped under day headers ("Lundi 8 mars"), scrolling like the old planning. A row is a colour dot, the
   title, then the time and the association. A tap on a day of the strip scrolls the list to that day (to
   the next day that has events when it has none).
2. **The month poster is kept, one tap away.** The month title opens it as a bottom sheet (the shared
   `Modal`): the same mini month as before, with its own month arrows; a tapped day closes the sheet and
   scrolls the list to it. The fold handle is gone: a sheet does not need to give room to a list.
3. **On opening, TODAY and what follows.** The list starts at today (a "nothing planned today" line when
   today is empty, so it never starts on a later day without saying so) and loads more as it scrolls. The
   data is the rolling window the association's schedule list already used: three months per request,
   twelve at most, no way back (the past is a desktop question, owner 2026-09-20). The server returns every
   event overlapping the requested range in ONE answer (no page size, no cursor); the window merges chunks
   by event id.
4. **Moderation is an icon.** The "Modérer les événements en attente" banner becomes a small shield button
   with the pending count, beside the "..." menu. Only moderators see it, as before, and it opens the same
   queue (`/admin/agenda`). **The desktop follows** (decided here, reversible): the banner cost a full row
   above the poster for the few who moderate, on every shape, and two ways to draw one control is the
   opposite of principle 7.
5. **Two names, to stop the confusion.** The associations' agenda is now "Événements" / "Events"; the
   personal timetable (route `/timetable`, formerly "Calendrier" / "Calendar") is "Emploi du temps" /
   "Timetable". Each has its own Lucide icon wherever it is named: Events is `PartyPopper` (the navigation,
   the dashboard grid, the admin shortcut, the association's tab, the search group, the welcome tour),
   the timetable keeps `CalendarRange`. Internal names and routes (`/calendar`, `/timetable`, `calendar_*`
   message keys) are left alone: a route is an address, not a label.

## Not decided here (left out)

- The strip does not follow the list while it scrolls (the strip tells where you jumped, not where you are);
  following would need an observer per day header and has no owner request behind it.
- The link-preview card of an event or of `/calendar` keeps its generic `calendar` glyph: that icon says
  "a date" in a vocabulary shared with other cards, and the card's TEXT now says "Événements".
- The store listings still call the feature "Agenda" until the lead pushes the next store texts.
