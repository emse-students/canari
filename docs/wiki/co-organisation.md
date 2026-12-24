# Co-organisation of events (D39, E2, WP-Q2)

**Purpose.** Several associations share one calendar event: the organiser proposes, the partner accepts,
and only then does the partner hold rights and reach. Built on the generic proposals mechanism
([republication](republication-and-proposals.md)). Not covered: an institution's per-event reach
([institution reach](institution-reach.md)), who sees the agenda ([agenda](agenda-access.md)).

## Where it lives

social-service `coorganisation/` (`CoorganisationService`, `co-organisers.port.ts`), `associations/`
(`assertMayWriteEvent`, `event-write-side.ts`, `event-reopen.ts`, `withEventLock`), migration
`074_coorganise.sql`; frontend `lib/calendar/eventForm.ts`, `EventFormModal`.

## How it works today

- **The model.** Naming a co-organiser is a `coorganise` proposal (subject = the event).
  `association_calendar_event_co_owners` now means **accepted**: its row is written only by the acceptance
  (`apply`), so both readers of the table read consent: the rights (`findCalendarEventForAssociation`) and the
  reach (`eventVisibleToUserSql`). A pending or refused co-organiser lives only in `proposals`.
- **Flags.** Sender: the organiser's `PROPOSE_EVENT`; acceptors: the receiver's `POST_AS_ASSO` holders (the
  repost rule, no new grant), notified `coorganise_proposed` (push key `social_coorganise_proposed` in the
  Android, iOS and NSE tables).
- **Reach.** An event is visible to a signed-in reader when its organiser OR an accepted co-organiser is
  visible to them (D21 membership included): the union, since an event has no rules of its own. ONE predicate,
  used by `restrictToViewerSpaces` for the aggregated feed and the per-association `/events` (the only two
  server reads that filter events per reader; event announcements to readers do not exist).
- **Through the event form** (`coOwnerIds`, `CoorganisationService.sync`, against the current state): a new
  name is proposed; a pending one left out is withdrawn; an accepted one left out is ENDED (its row goes, its
  proposal moves `accepted -> withdrawn` so the pair may be asked again); a refused one is NOT asked again
  (logged). Because `AssociationsModule` cannot import the proposals, the module registers a port at boot.
  A co-organiser that refuses or leaves: the event stays with its organiser, the audience is recomputed on
  the next read; no expiry.
- **States.** `GET /api/associations/:id/events/:eventId/co-organisers` (accepted, pending, refused) for
  whoever may write the event through `:id`. The form sends `coOwnerIds` only once the states have loaded,
  since the event's own `coOwners` names only the accepted ones and a list seeded from it would withdraw every
  pending proposal.
- **Migration 074** is replay-safe: adds `coorganise` to the kind CHECK, removes duplicate pairs and orphans,
  creates a unique index on `(event_id, association_id)`, BACKFILLS existing co-owners as `accepted` (decided
  by `migration-074`, keeping their rights and reach) and adds an `AFTER DELETE` trigger on
  `association_calendar_events` removing co-owner rows and `coorganise` proposals.

## Rules in force

- **The cap is FOUR associations in total** (the organiser and three co-organisers): accepted and pending both
  count, a refused one holds nothing. `CoorganisationService.sync` refuses an ADDITION past three and
  `createCalendarEvent` checks the same before saving (a refusal after the save would leave an event the
  caller was told failed): `CALENDAR_COORGANISER_CAP`, named by `calendarErrorMessage`. The DTO's
  `@ArrayMaxSize(10)` stays a transport bound ON PURPOSE (a DTO at 3 would answer a generic validation error
  and make the typed code unreachable). Only an addition is refused. The picker shows `n / 4`.
- **E2: a partner edits the text and the poster and may withdraw; only the organiser changes the date, the
  audience (reach), the partner list or the form link, and only the organiser deletes.**
  `assertMayWriteEvent` returns `{isGlobalAdmin, isBde, side}`; `side` comes from `eventWriteSide` (the one
  rule): the organiser when routed through the event's own association, `partner` when through an accepted
  co-organiser; the organiser is read from the event ROW, never the URL. One typed 403
  `CALENDAR_PARTNER_ORGANISER_ONLY` (`partnerOrganiserOnlyRefusal`), thrown before any write, for: a partner
  whose `startsAt`/`endsAt` actually MOVED (a resubmitted date is no change: both modals send every field), a
  partner-side list that adds anyone or removes anyone but itself, a delete (member branch), a reach change,
  and a CHANGE of `linkedFormId` (resending the loaded value is accepted; the client never sends it unless
  the side is `organiser`). A platform admin and a governing validator (`isBde`) are the organiser side
  through every route. `GET /api/associations/:id/events/:eventId/write-side` answers `{side}`; the form
  draws and sends the date and partner list for `organiser` only (a partner sees a note and "withdraw").
- **No partial write.** Every partner-side refusal and the cap are checked BEFORE the first write
  (`CoOrganiserPort.check` runs the read-only plan of `sync` ahead of the form-link detach).
- **One transaction, one lock, one connection.** `updateCalendarEvent`, `validateCalendarEvent`,
  `rejectCalendarEvent` and `createCalendarEvent` run inside `withEventLock`: the organiser and every
  association the edit names, `FOR KEY SHARE` in id order, THEN the event row `FOR NO KEY UPDATE` (the global
  lock order of [republication](republication-and-proposals.md#lock-order-every-decision-ask-hide-delete-erasure);
  `NO KEY UPDATE` so foreign-key inserts' `KEY SHARE` is not blocked). The checks, form ownership read,
  form-link detach, partner endings, k proposals (`ProposalsService.proposeWithin`) and the event save commit
  or none does; announcements run after the commit. A co-organisation ACCEPTANCE takes the same lock
  (`CoorganisationService.lockSubject`), so it is serialised with an edit, a validation and a rejection.
- **WP-Q2: an acceptance on a validated event reopens it.** `CoorganisationService.apply`, inside the
  acceptance's own transaction, sets a VALIDATED event back to `pending` (`status`, `validatedAt`,
  `validatedBy` cleared, logged `[COORG] ... back to pending`), once (the `WHERE status = 'validated'` guard
  leaves pending or rejected events alone; an acceptance that inserted no row does nothing), because an
  acceptance adds the partner's audience with nobody validating the new part. After commit,
  `AssociationsService.announceEventReopened(event, reason, actorId)` (reason `date_moved` |
  `coorganiser_joined`, typed in `associations/event-reopen.ts`) tells the validators FIRST
  (`notifyEventValidatorsOfProposal`; for an acceptance the type is `event_pending_coorganiser` with
  `meta.audience = 'validators'`) and then the organiser's and every accepted partner's `PROPOSE_EVENT` holders
  with the reason (`notifyEventReopenedParties`; the actor is never told their own act; somebody who is both
  gets ONE notice, the actionable one). It RE-READS `status = 'pending'` first and skips when a validator said
  yes meanwhile. The date-move path uses the same method. `event_pending_coorganiser` is a seventh social
  content key in the Android `values`/`values-en`, iOS app and NSE `Localizable.strings`, the Android service,
  the NSE, `canari_push.mm` and `push-category.ts` (`events`); native verification is owed
  ([device-verification](device-verification.md)). The whole-event demotion is deliberately blunt: per-slice
  reopening (WP-E of [spaces-and-audiences-reform](spaces-and-audiences-reform.md)) replaces it.
- When WP-I gives institutions an item audience, that write must call the same `eventWriteSide` and refuse a
  partner (done for events, [institution reach](institution-reach.md)).

## How to verify

`coorganisation/coorganisation.integration.spec.ts` (real `AssociationsService`, `ProposalsService`,
`CoorganisationService` over migrations 071-074: backfill and replay; propose/accept/refuse/withdraw; no right
and no agenda entry before acceptance; the union reach; the E2 refusals; text and poster allowed; a hook between
check and save proving the interleaving; organiser-delete vs partner-edit bounded by `lock_timeout`; rollback of
a failing k-th proposal; the Q2 demotion once, with notices once), `reader-spaces.integration.spec.ts` (the
event predicate; removing the co-organiser branch fails 2 cases), `eventForm.test.ts`,
`EventFormModal.coOwners.svelte.test.ts`.

## See also

[Republication](republication-and-proposals.md), [agenda](agenda-access.md),
[calendar](frontend/modules/calendar.md).
