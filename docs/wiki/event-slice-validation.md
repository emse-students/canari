# Events validated per space slice (reform section 4: B6, D3, D4)

Split out of [spaces-and-audiences-reform](spaces-and-audiences-reform.md) (section 4) on 2026-12-29 to keep that page under its word ceiling; the decisions table, the partnerships of section 5 and the work packages stay there. The section numbers 4.1 to 4.4 are kept so every reference reads the same.


### 4.1 The model

- **An event's spaces** are the spaces of its ceiling - the union of the organiser's audience and each
  ACCEPTED co-organiser's (section 5) - narrowed by its own rows if the organiser is an institution.
- **A slice is the set of the event's spaces under one governor** (2.3); spaces with no governor form
  the platform admin's slice. **The slices are DERIVED at read time** from the event's spaces and
  `spaces."bdeAssociationId"`, never stored.
- **Only the decisions are stored**: `association_calendar_event_decisions(event_id, governor_id |
  NULL, verdict validated|rejected, decided_by, decided_at, reason)`, unique per `(event_id,
  governor)`. **A slice with no decision row is pending.** So a partner accepting, an audience edit
  or a space changing governor produces a pending slice by construction, with no copy to keep in
  sync; and a decision whose governor no longer has a space in the event is inert.
- **The event appears in a space once that space's governor has validated it.** Reader rule: a member
  of the organiser or an accepted co-organiser (D21), OR one of their spaces is among the event's
  spaces AND its governor's decision is `validated`. Same for the anonymous selection, the `.ics`, a
  read grant's spaces.
- **Nothing is auto-validated** (user, 2026-09-14).
- The governor's queue: events with a space it governs and no decision of it. Under the correlated
  case (an association under BDE X addressing X's spaces) there is ONE slice, X's: today's single
  validation.

### 4.2 Changes after a decision (D4, "selon le changement")

| Change | Effect |
| --- | --- |
| a DATE moves | every decision row is deleted, refusals included (owner, 2026-12-28): every slice back to pending |
| the event's spaces change (an institution's narrowing edited, a partner joins or leaves, a partner's or the organiser's audience edited) | the validations of governors whose set GAINED a space are deleted (a refusal stays; a set that only shrank keeps its validation); a governor newly reached has none, so is pending |
| a space changes governor | the new governor has no decision: pending on live events (ended ones carry the previous decision) |
| title, description, poster, form | nothing |

Each deletion is logged with its cause. **Whenever a slice returns to pending (F7), the organiser and every
accepted partner are notified with the reason, and so are the validators concerned**
(`notifyEventValidatorsOfProposal`, per slice). The reason is a typed cause carried from the write that
deleted the decision, never a sentence parsed afterwards. A read-time-only change (a governor
reassigned) is announced by the admin action that made it, with the same two notifications.

### 4.3 The rest

| Topic | Rule |
| --- | --- |
| Partly validated | the organiser's and partners' people see one line per slice ("Validé : X - En attente : Y - Refusé : Z, motif"); a reader sees the event only where validated; by link, 404 outside any validated slice and membership. **The refusal REASON is read by exactly three groups** (built 2026-12-29, `redactSliceReasons`): the members of the organiser and of an accepted partner, the validators (`VALIDATE_EVENTS`) of the governor that decided the slice, and the platform admin. Any other viewer of the line keeps the governor's name and the verdict with `reason` null |
| Summary `status` | kept, recomputed in the same transaction: `validated` if any decision is, `rejected` if every slice is rejected, `pending` otherwise |
| Declining, deleting | a governor DECLINES its slice; it never deletes the event (B3) |
| Breaks (`kind = 'break'`) | declared by a governor's validator on its own spaces: one slice |
| Existing events (owner's yes) | backfilled, 4.4: every reader sees what they see today |

### 4.4 As built (WP-E, 2026-12-28)

- **Migration 261** (held): `association_calendar_event_decisions`, two partial unique indexes (a governor, and the
  admin's NULL slice), and the backfill. **The backfill argument:** a reader reaches an event only through a space of
  its ceiling, and that space's governor now carries the very decision the whole event carried (author, date, reason
  copied; an event with no reachable space gets the admin's slice; a pending event gets none; it runs once: the `schema_migrations` ledger holds a
  re-run off). Members read the summary. Rollback: drop the two tables.
- Code: `spaces/event-slices.ts` (every predicate), `associations/event-decisions.ts` (decide, clear, recompute, compare).
- **Owner, 2026-12-28:** a DATE move puts EVERY decision back to pending, refusals included (a recurring series: only
  the moved session goes back); a partner LEAVING keeps the remaining validations. **Decided here, each reversible:** a
  platform admin decides EVERY slice in one gesture (overwriting a governor's refusal, as today), a governor only its own; a re-opening by a GAINED space (partner joining, audience edit, governor designated, a couple attached in the
  grid, a governor released) spends validations only, a refusal stays; every such path snapshots and compares under the event lock (order: [lock order](republication-and-proposals.md#lock-order-every-decision-ask-hide-delete-erasure)). **Ended events keep their visibility:** when a space changes
  governor the new one inherits the previous governor's decision on every ended event (`carryPastDecisions`), so history
  is never hidden nor shown undecided. A series' moved session is decided PER SLICE (`association_calendar_exception_decisions`,
  no backfill): applied once every slice that SHOWS the event validated, refused on any refusal; a slice that refused the
  event is left out of the move (it shows it to nobody), and a refusal of the event settles the moves it blocked.
- **Guards:** the event card on a post always ANDs the event predicate (an anonymous reader gets what the public agenda
  gives: a public event a validated slice reaches); a reminder goes only to someone who still sees the event; the queue and badge count LIVE events only
  (index `(status, "startsAt")`); the migration runs while the old image serves, so a no-op validate
  still recomputes the summary and logs a disagreement as `[EVENT_SLICE_SUMMARY_ANOMALY]` (ERROR). A rollback leaks: a partly validated event shows to its refusing slices.
- **Notices:** the validators concerned (governors of the pending slices; the admins when none is active) are told for
  every cause (`event_proposed` / `event_pending_coorganiser`, `meta.reason`). **The organiser and partners are told for
  every cause that re-opens a slice** (built 2026-12-31): `event_pending` for a date move, `event_pending_coorganiser`
  for a partner joining, and ONE key, `event_pending_spaces` (floor 1.12.6, the three native tables, the bell row), for
  an audience or reach edit, a governor change and a couple attached - one sentence is true of the four ("the spaces the
  event reaches changed"), told without the actor (it may be a platform admin), `meta.reason` keeps the cause. A partner LEAVING re-asks nothing, so it tells nobody. Pinned by
  `event-reopen.spec.ts` (and `NotificationRow.svelte.test.ts` for the sentence).
- **Web view (built 2026-12-29):** `EventSlicesLine` draws "Validé : X - En attente : Y - Refusé : Z (motif)" under each pending and refused event of the association agenda, and a "Publiés en partie" list shows a validated event some slice has not published (`frontend/src/lib/associations/eventSlices.ts`, pinned by `eventSlices.test.ts`). A one-slice event draws no line.
- **Not built, by design:** one type per space cause (the decided shape in the first draft): the four share `event_pending_spaces`, a reversible choice - split it if the owner wants a sentence per cause.
- **Measured** (`event-slices.explain-bench.ts`, by hand; synthetic seed of 20 000
  events, two thirds live, no production figure): backfill 2.7 s; agenda 0.8 s before, 2.4 s after; anonymous selection
  and `.ics` 0.09 s; validators' queue 4 ms before, 1.6 s after (live bound, `(status, "startsAt")` index); badge 1.1 s.
