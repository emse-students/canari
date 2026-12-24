# Recurring calendar events

Decision and charter: [recurring-calendar-events](../../decisions/2026-12-24/recurring-calendar-events.md). Code: `apps/social-service/src/associations/calendar-recurrence.ts` (rule, validation, expansion), `calendar-series-read.ts` (how a read serves a series), `calendar-series-write.ts` (what changing one session means), `calendar-series-ics.ts` (RRULE export), migration `246_calendar_event_recurrence.sql`; client `frontend/src/lib/calendar/recurrence.ts`, `eventKey.ts` and the "Repeat" block of `EventFormModal.svelte`. Tests: `calendar-recurrence.spec.ts`, `calendar-series.spec.ts`, `calendar-series.integration.spec.ts` (real PostgreSQL), `recurrence.test.ts`.

## The model, and why it is the simplest deterministic one

- **ONE row per series.** `association_calendar_events` keeps the FIRST session in `startsAt`/`endsAt` and the rule in `recurrence` (`{weekdays: [1..7 ISO], intervalWeeks: 1..12, until: 'YYYY-MM-DD'}`), plus `recurrenceUntil` (the same date, so the window query keeps a series that began long ago; a CHECK says the two are set together). Everything that takes an event id (validation, deletion, the poster, co-organisers, the linked form, a post's link) takes the series id and needed no change.
- **Sessions are computed on read, inside a window, never stored.** The end date is mandatory and a series holds at most 200 sessions over at most 400 days, so an expansion is bounded and the table never grows with the calendar.
- **Wall time in Europe/Paris.** Each session is built from a local date and the first session's local time of day, then converted to an instant: 18:00 stays 18:00 across both DST changes (a fixed UTC step would drift an hour twice a year). A series spans weeks counted from the Monday of the first session, `intervalWeeks` at a time.
- **Exceptions are rows keyed by the session's ORIGINAL instant** (`association_calendar_event_exceptions`, `ON DELETE CASCADE`): `scope = one` (this session) or `following` (a patch applied to it and every later one, the later row winning field by field). A patch holds a cancel, a title, a description, a wall-clock shift in minutes (at most a week either way) and a length. Cancelling "this and the following" is not a row: it ends the series the day of the last kept session. Cancelling the first session onward is refused (that is deleting the event).
- **Identity: `t<ms>` of the original instant**, the scheme of the personal layer. Moving a session changes its shown time, never its key.
- **Changing the rule, the first session or the end date** sends a validated series back to the queue (it is a different series) and drops the exceptions (their keys name instants of the old rule). An exception does not demote.

## What a read serves

`calendar-series-read.ts`, one place for every route. `?occurrences=1` on `GET calendar/feed` and `GET :id/events` is the opt-in of a client that keys its lists by `eventKey(row)` (`occurrenceKey ? id~key : id`):

| Mode | Who | What |
| --- | --- | --- |
| `expand` | the agenda and the association page of this build | one row per live session in the window, all with the series `id`, each with `occurrenceKey`, `originalStartsAt`, `occurrenceChanged` and `series` (the stored first session and text, which an editor seeds its form from) |
| `next` | every older build, and every route that did not opt in | the FIRST live session in the window as an ordinary event row of that id, so a keyed list never meets a duplicate id |
| `raw` | the `.ics` export | the series row with its changes attached |

The promo cutoff cuts sessions one by one. The window query keeps a series that began before `from` (`recurrenceUntil >= from`). Not yet expanded (they serve `next`): the month sheets of `calendar-months`, `GET calendar/events/:eventId` (by id), the search and the post picker.

## The iCal export

`.ics` (subscription, one-event link) writes ONE VEVENT with `DTSTART;TZID=Europe/Paris`, `RRULE:FREQ=WEEKLY;INTERVAL=n;BYDAY=..;UNTIL=..` (UNTIL in UTC, the last minute of the last day in Paris), an `EXDATE` per cancelled session, and one VEVENT with the same UID and a `RECURRENCE-ID` per moved or reworded session (a "following" patch is written session by session), plus the VTIMEZONE block. The rest of the feed stays UTC. The calendar app expands the rule itself.

## Old clients

An older build never asks for `occurrences`, so it reads a series as its next session: an ordinary event, no duplicate id, no new field it must understand ([legacy-compatibility](../../legacy-compatibility.md#2026-12-24---a-recurring-event-is-served-as-its-next-session-to-a-client-that-did-not-ask-for-sessions)). It cannot create or edit a series (it has no "Repeat" block, and it sends no `recurrence`, so editing a series from it leaves the rule alone).

## Typed refusals

`RECURRENCE_UNTIL_REQUIRED`, `_UNTIL_INVALID`, `_UNTIL_BEFORE_START`, `_UNTIL_TOO_FAR`, `_WEEKDAYS_INVALID`, `_INTERVAL_INVALID`, `_START_NOT_ON_WEEKDAY`, `_TOO_MANY_SESSIONS`, `_NOT_FOR_BREAK`; for a session `OCCURRENCE_KEY_INVALID`, `_NOT_FOUND` (404), `_NOT_RECURRING`, `_SHIFT_TOO_FAR`, `_DURATION_INVALID`, `_CANCEL_ALL`. The client words each by code (`calendarErrors.ts`), never by the sentence.

## The exception routes

`PUT /api/associations/:id/events/:eventId/occurrences/:key` (`{scope, cancelled?, title?, description?, shiftMinutes?, durationMinutes?}`; an empty change restores the session) and `DELETE` of the same path (`?scope=one|following`) put a session back. Same right as the event's PATCH (the organiser's `PROPOSE_EVENT` members and its accepted co-organisers). The screens that call them are the next step ([backlog](../../backlog.d/calendar-recurrence-exception-screens.md)).
