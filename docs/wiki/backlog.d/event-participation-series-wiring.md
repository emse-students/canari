## Event participation: the series shortcut "toutes les seances" and the per-session re-plan

target: 1.12.4

Built on `main` before the recurring events of #5331 landed (owner, 2026-12-24; [decision](../decisions/2026-12-24/event-participation-and-reminders.md)).
The storage already keys by `(eventId, occurrenceKey)` with `t<ms>` for a session. Left to do once #5331 is merged:

- the "toutes les seances" shortcut (one gesture joining every upcoming session, and leaving them);
- re-arming the reminder of the ONE session that moved (today only the single-event key `''` is re-armed);
- the session picker in `EventParticipationPanel` (it already takes an `occurrence` prop).

Delete this entry when it ships ([event-participation](../event-participation.md)).
