# An association can file a recurring event (owner, 2026-12-24)

Charter: **principle 7** (simplicity: weekdays and a step in weeks, nothing monthly or daily) and **principle 2** (the essential is never lost: a moved session keeps the identity a member's note hangs on). A user asked for it: the BDA runs theatre every Monday and drawing one Wednesday in two, and the calendar could only hold single dates. Mechanism and numbers: [calendar-recurrence](../../frontend/modules/calendar-recurrence.md).

## What the owner decided

1. **Repetition**: chosen weekdays, every N weeks (1, 2, 3...). Nothing monthly, nothing daily.
2. **A series has a MANDATORY end date**, proposed by default at the end of the school year (30 June).
3. **Exceptions work like a phone calendar**: edit or cancel "this session only" or "this session and the following" (move it, cancel it, change its text). A moved session keeps its identity.
4. **Canari has no registration (RSVP)**: an event may carry an optional `linkedFormId`, and a post may link an event (`linkedCalendarEventId`).
5. **A moved session of a validated series goes back to the BDE's queue, ALONE** ("La séance déplacée repasse en validation"; the rule of 2026-09-14 that an event is never validated automatically, applied to the session). The other sessions stay validated and visible. Cancelling or rewording a session needs no new validation.

## What the lead chose, reversible (not the owner's words)

- **One linked form per series**, shared by every session; a post linking a series links the series (the event id is the series id everywhere: links, validation, deletion, the form). Per-session forms are a later, separate question.
- **The BDE validates the series once; only a MOVE asks again.** A cancelled session or a text change does not touch the validation. A move (a shift or a new length, "this session" or "this and the following") is a per-exception `move_status`: `pending` until a validator answers in the existing agenda queue, then `validated` (applied for everyone) or `rejected` (kept with its reason, never applied: the session stays at its ORIGINAL time, the organiser reads why). While pending, readers of pending work (the proposer, the validators) see the moved session greyed at its new time; everyone else sees it at the original time. Resending an identical accepted move keeps it accepted. A move filed while the series itself is still pending rides on the series validation (validating the series validates its pending moves). Changing the RULE, the first session or the end date sends the whole series back (a different series) and drops the exceptions. The queue counts a validated series with a pending move as ONE item, listing its moved sessions with their own validate and reject buttons.
- **A partner co-organiser may reword a session, never move or cancel it** (E2: the date is the organiser's).
- **The first session must fall on a chosen weekday**: a series never opens with a session its rule would not have produced.
- **At most 200 sessions and 400 days** per series, so nothing unbounded can be stored or expanded.
- **An old client editing a series cannot damage it**: its PATCH carries no `recurrence`, so only the text applies (dates and rule are left alone, logged).
- **Never cancel the last live session one by one, nor end the series before its first live session**: that is deleting the event (typed `OCCURRENCE_CANCEL_ALL`).
- **A session whose wall time falls in the spring clock-change gap is refused at creation** (`RECURRENCE_TIME_IN_DST_GAP`), so the iCal `DTSTART`, `EXDATE` and `RECURRENCE-ID` always agree; a repeated October time takes its first reading.
- **Older builds see the NEXT session** of a series as an ordinary event (see the page), instead of a forced update: the floor already is `1.12.0`, and an unmoved client is not worth a new gate.

## Compatibility with the personal layer

A session is named by its ORIGINAL instant, `t<ms>`: the identity of [calendrier-personal-layer-in-mes-notes](../2026-12-19/calendrier-personal-layer-in-mes-notes.md). The iCal export writes the same instant as `RECURRENCE-ID`, so a note or a hide a member put on a session survives its move.
