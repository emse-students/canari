## P2 - Recurring events: the screens to move or cancel one session, and the other readers of a series

target: 1.12.4

The server side is built and tested ([calendar-recurrence](../frontend/modules/calendar-recurrence.md), [decision](../decisions/2026-12-24/recurring-calendar-events.md)): creation with a repetition, the agenda and the association page reading one row per session, the iCal export with RRULE, EXDATE and RECURRENCE-ID, and the two routes that change one session, `PUT /api/associations/:id/events/:eventId/occurrences/:key` and `DELETE /api/associations/:id/events/:eventId/occurrences/:key` (no caller in the app until the screens below). What is left:

- **The exception screens** (owner: "cette séance seulement" or "cette séance et les suivantes"): from the event detail of a session, a menu to cancel it, move it (date, hour, length), reword it, each asking the scope first, and a way to put a changed session back. The client calls (`setCalendarOccurrence`, `clearCalendarOccurrence` in `frontend/src/lib/associations/api.ts`) are not written yet; the detail already shows the rule in words.
- **A "changed" mark on a moved or cancelled session** in the agenda and the detail (`occurrenceChanged`, `originalStartsAt` are served).
- **The readers that still serve a series as its next session** (`next` mode): the month sheets (`calendar-months`), `GET calendar/events/:eventId` opened from a notification (it should open the session the notification names), the search, and the post picker.
- **Local "add to my calendar"** of one session builds a UTC VEVENT with the session's own UID (`eventKey`); the server link adds the whole series. Decide whether the detail should offer both.
- **A reading on a phone** of the creation form and of a series in the agenda.
