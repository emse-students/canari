# Taking part in an agenda event, and a reminder before it (owner, 2026-12-24)

Charter: **principle 3** (your attention is not for sale: a reminder exists only because the person chose it, and a
default delay exists only if the person set it), **principle 1** (the list of who comes is the organisers' alone) and
**principle 7** (simplicity: one list, one count, one reminder mechanism whatever the mode). Mechanism and numbers:
[event-participation](../../event-participation.md).

## What the owner decided

1. **"Je participe"** on an agenda event, no form needed. The association sees the count and the list. An optional
   **seat limit**: a full event refuses a new participant with a typed error, **enforced by the database, never by a
   client check**. A linked form stays for events that need answers or a payment.
2. **A reminder before the event, each person chooses the delay**: none, 1 h, 1 day, 1 day and 1 h, with a **default in the
   person's settings**. It reuses the mechanism of the room-booking reminders ([bookings](../../bookings-chantier.md)): idempotence from
   durable state, never from a clock; sent once, survives a restart, cancelled when the person leaves or the event is
   cancelled, re-planned when the event moves.
3. **The list is visible to the organisers only** (the association's managers, [permissions](../../association-permissions.md)); everyone
   else sees the count.
4. **Recurring events** (PR #5331): participation is per session, with a "toutes les seances" shortcut; seats and
   reminders count per session. The key is `(eventId, occurrenceKey)`, `occurrenceKey` being `''` for a single event
   and the ORIGINAL instant `t<ms>` for a session of a series
   ([identity scheme](../2026-12-19/calendrier-personal-layer-in-mes-notes.md)).
5. **Registration is an ORGANISER CHOICE**, one setting "Inscription" at creation or edit, three values: **Aucune**
   (default), **Simple** (the button, optional limit), **Par formulaire** (the button opens the linked form). In the form
   mode a person counts as registered exactly as a seat counts in a form with limited places - **that predicate is reused**
   (`seatHoldingSql` is the SQL twin of `seatHoldingWhere`), there is no second count or limit. Whatever the mode: ONE list
   for the organisers, ONE count for the others, ONE reminder mechanism per participant.

## Reversible defaults taken without the owner (written here, changeable)

- **Leaving "Simple" while people are registered is refused** (409 `EVENT_PARTICIPATION_MODE_HAS_PARTICIPANTS`) until the
  organiser has removed or told them; a silent drop would erase what people did.
- **A limit below the busiest session's count is refused** (`LIMIT_BELOW_COUNT`).
- **A client that does not send the setting never clears it**: an absent field is left as it is (the series PATCH lesson of #5331);
  an old client editing an event does not reset the mode.
- **In "Par formulaire" a registrant with no reminder row but a default delay is reminded** from that default, once, counted
  from the moment of the answer (a default is the person's standing choice; a person with no default is never reminded).
- **A partner association's side of a co-organised event cannot set it** (the organiser's setting, like the form link).
- **Organisers** are those who may PROPOSE_EVENT for the event's association or an accepted co-owner; a platform admin who is
  neither is not listed.
- **No new push category**: the reminder rides `events`. A new bell type `event_reminder` and push key
  `social_event_reminder`, client floor **1.12.4**.
- A pending or refused event sends no reminder; it resumes when the event is validated.

## Series wiring (built after #5331)

The shortcut "toutes les seances", the session picker and the per-session re-plan of a moved session are built
([event-participation](../../event-participation.md#series-recurring-events-5331)). Reversible defaults taken without the owner:
a write names its session (no silent "next session"); a full session is skipped by the shortcut and reported, never an
all-or-nothing refusal; a "form" series keeps its one registration.
