# An association can file a recurring event (owner, 2026-12-24)

Charter: **principle 7** (simplicity: weekdays and a step in weeks, nothing monthly or daily) and **principle 2** (the essential is never lost: a moved session keeps the identity a member's note hangs on). A user asked for it: the BDA runs theatre every Monday and drawing one Wednesday in two, and the calendar could only hold single dates. Mechanism and numbers: [calendar-recurrence](../../frontend/modules/calendar-recurrence.md).

## What the owner decided

1. **Repetition**: chosen weekdays, every N weeks (1, 2, 3...). Nothing monthly, nothing daily.
2. **A series has a MANDATORY end date**, proposed by default at the end of the school year (30 June).
3. **Exceptions work like a phone calendar**: edit or cancel "this session only" or "this session and the following" (move it, cancel it, change its text). A moved session keeps its identity.
4. **Canari has no registration (RSVP)**: an event may carry an optional `linkedFormId`, and a post may link an event (`linkedCalendarEventId`).

## What the lead chose, reversible (not the owner's words)

- **One linked form per series**, shared by every session; a post linking a series links the series (the event id is the series id everywhere: links, validation, deletion, the form). Per-session forms are a later, separate question.
- **The BDE validates the series once.** An exception (a cancelled session, a text change, a move of at most one week) does NOT send a validated series back to the queue: the BDE judged the owner, the slot pattern and the audience, and sending a whole series back to validation for a holiday would hide it from the school for days. Changing the RULE, the first session or the end date does (it is a different series), and drops the exceptions.
- **A partner co-organiser may reword a session, never move or cancel it** (E2: the date is the organiser's).
- **The first session must fall on a chosen weekday**: a series never opens with a session its rule would not have produced.
- **At most 200 sessions and 400 days** per series, so nothing unbounded can be stored or expanded.
- **Older builds see the NEXT session** of a series as an ordinary event (see the page), instead of a forced update: the floor already is `1.12.0`, and an unmoved client is not worth a new gate.

## Compatibility with the personal layer

A session is named by its ORIGINAL instant, `t<ms>`: the identity of [calendrier-personal-layer-in-mes-notes](../2026-12-19/calendrier-personal-layer-in-mes-notes.md). The iCal export writes the same instant as `RECURRENCE-ID`, so a note or a hide a member put on a session survives its move.
