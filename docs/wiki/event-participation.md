# Taking part in an agenda event, and its reminder (2026-12-24)

Decision and charter: [decision](decisions/2026-12-24/event-participation-and-reminders.md). Code:
`apps/social-service/src/event-participation/`, migration `250_event_participation.sql` , UI
`frontend/src/lib/components/calendar/EventParticipationPanel.svelte`.

## The model

- `association_calendar_events."participationMode"` (`none` default, `simple`, `form`) and `"participantLimit"` (simple only).
- `event_participants(eventId, occurrenceKey, userId, reminderMinutes, reminderSetAt, reminderSentAt)`, UNIQUE per
  `(eventId, occurrenceKey, userId)`. `occurrenceKey` is `''` for a single event and `t<ms>` (the ORIGINAL instant) for a series session.
  In `simple` the row IS the participation. In `form` a row holds ONLY the reminder choice: membership is the linked
  form's own seat predicate (`seatHoldingSql`, parity with `seatHoldingWhere` asserted by the integration spec).
- `user_event_reminder_default(userId, reminderMinutes)`: no row means no default.
- Delays: 60, 1440 or 1500 minutes; null is none. Never a free value.

## The seat limit is the database's

A BEFORE INSERT trigger on `event_participants` locks the event row (`FOR NO KEY UPDATE`), lets a row through when the person is already in the session (an upsert or a double tap takes no seat), counts the session's rows and
raises SQLSTATE 23514 `event_participant_limit_reached`; the service maps it to the typed 409 `EVENT_PARTICIPATION_FULL`.
Two concurrent joins on the last seat serialise on that lock: exactly one wins (integration test, real PostgreSQL).
The client only draws what the server answered.

## The reminder (the bookings mechanism)

`EventReminderScheduler` runs every minute (`remindOnce`). **The claim is the row**: an `UPDATE ... RETURNING` over
`FOR UPDATE SKIP LOCKED` stamps `reminderSentAt` and commits BEFORE the send, so a reminder goes out at most once, across
replicas and restarts. Due means: event `validated`, in the future, `startsAt - delay <= now`, and the choice was made before
that instant (`reminderSetAt < startsAt - delay`, so choosing "1 h" 20 minutes before the start never fires a stale reminder),
the account not erased. A second claim covers form registrants with a default and no row (stamped sent on insert, so it is
once too). **A person who lost the event to a re-opened space slice (WP-E: they would see it were every slice validated, and do not) is NOT claimed, and NOT consumed**: the row stays due and goes out once, late, when the slice validates before the start; the form-default claim writes no row for them either. Only the slice cause counts (`eventLostToSlicesSql`): a platform admin or a seat holder of a form shared by link keeps the reminder. A move of the start (`rearmReminders`, same transaction as the date change; a session of a series: [Series](#series-recurring-events-5331)) clears `reminderSentAt` and resets
`reminderSetAt`, so the reminder is re-planned; leaving a "simple" event deletes the row; leaving in "form" mode writes a NULL-delay row instead (the answer stays the form's, and the NULL row is the opt-out the default claim respects); deleting the event cascades. **A move AFTER the reminder was sent re-sends it at the new time** (the claim is cleared with the move). A reminder change in "simple" mode is an UPDATE of the existing row, never an insert, so it cannot create a participation or be refused as full.
The sent bell row is type `event_reminder` (meta: title, start, delay), push key `social_event_reminder`, category `events`.

## Who sees what

Everyone who can see the event sees the count (and the limit). The list (`GET .../participants`) is the organisers' alone:
`mayActOnAny(PROPOSE_EVENT)` on the event's association or an accepted co-owner ([permissions](association-permissions.md)).
A refusal is a typed 403 `EVENT_PARTICIPATION_ORGANISER_ONLY`.

## Series (recurring events, #5331)

Registration, seats and reminder are **per session** (owner, 2026-12-24); the key is `t<ms>` of the ORIGINAL instant, so a move never loses a registration. Pure rules: `event-sessions.ts`; the sessions are the agenda's own expansion (`expandSeries`), never stored.

- **Which key.** A single event takes `''` only. A series in "simple" mode takes a LIVE session key (cancelled or unknown: typed 400 `BAD_OCCURRENCE`); a WRITE with no key is refused, only `state` (a read) defaults to the next upcoming session and says which in `occurrence`. A series in "form" mode keeps ONE registration, the form's, key `''` (its reminder is not per session: left out, see below).
- **Started** is judged on the session's shown instant, not the series' first session. Seats are per session: the trigger already counts per `(eventId, occurrenceKey)`.
- **"Toutes les seances".** `PUT|DELETE .../participation/series` joins or leaves every UPCOMING session, idempotent. A full session does not stop the others: the answer counts `joined`, `alreadyIn`, `full` (the reader is NOT in those). `state.sessions` (upcoming sessions with count, full, joined) feeds the picker and decides which shortcut shows (`seriesShortcuts`). A single event answers 409 `NOT_A_SERIES`.
- **Reminder.** The scheduler's session branch reads the candidates whose key is within a week of now (SQL cannot judge "due": the shown instant is computed), judges them against the agenda's expansion in TypeScript (the same predicate as `DUE_WHERE`), then claims by id AND `reminderSetAt` text, so a re-plan between read and claim wins. A cancelled session, or one whose move is not accepted, is judged where the agenda shows it.
- **A moved session re-plans itself only.** `rearmMovedSessions` compares the public reading of the sessions before and after every write touching exceptions (a move, an undo, the BDE's verdict, the series' validation) and re-arms exactly the sessions whose shown instant changed: a FIRST move waiting for the BDE re-plans nothing, a validated one re-plans its session, siblings keep their claim. A NEW pending move over an earlier validated one replaces it, so the agenda reverts to the original time and the session re-plans at once, then again at the BDE's answer (the owner's "asks again").
- **Leaving needs no live session.** `leave` takes any well-formed key and deletes the reader's own row, so a person registered to a session cancelled since can drop it (and it does not come back if the session is restored); the answer is then about the default session. A join that the trigger refuses for a person who got in through a twin call reads as "already in", never as full.
- **Rule or first session edited.** Every key changes. `settleRegistrationsAfterRuleChange` (same transaction): a single event that BECOMES a series in "simple" mode loses its `''` rows (WARN with the count; the reminder claim also ignores a series' `''` rows), and registrations naming a session that no longer exists are counted at WARN.
- **Left out.** Registrations orphaned by a rule edit stay as inert rows (nothing reminds them, no live count includes them) and are not told: only logged; re-keying them to the nearest new session is not attempted. A "form" series has no per-session registration or reminder (its reminder fires from the first session only).

## Changing the setting

`applyParticipationUpdate` (one function, create and edit): absent fields stay; the partner side is refused; `form` needs a
linked form (409 `FORM_REQUIRED`); leaving `simple` with participants is refused (409 `MODE_HAS_PARTICIPANTS`); a limit below
the busiest session is refused (409 `LIMIT_BELOW_COUNT`).

## Personal data and compatibility

A participant row and a default delay are personal data, erased with the account (`ERASURE_STATEMENTS`, coverage test) and listed in
the Art. 30 register ([C46](compliance/register-canari-device-and-agenda.md)). The new type and push key carry the client floor `1.12.4`
([legacy-compatibility](legacy-compatibility.md)); native tables (Android, iOS, NSE) got the key. Old clients never see the
reminder and are never reset by an edit.

## Tests

Unit: helpers, settings rules, service, scheduler wording, push tables. Real PostgreSQL (`SOCIAL_IT_DATABASE_URL`):
seat limit under concurrency, claim idempotence, move re-plan, form-mode parity. Mutations proven: dropping the trigger fails
four tests, not stamping `reminderSentAt` fails four.
