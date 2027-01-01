<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { browser } from '$app/env';
  import {
    listAssociationCalendarEvents,
    updateAssociationCalendarEvent,
    validateAssociationCalendarEvent,
    listAssociationLinkCandidates,
    agendaSubscriptionIcsAbsoluteUrl,
    listEventCoOrganisers,
    getEventWriteSide,
    type AssociationCalendarEvent,
    type AssociationCalendarFeedEvent,
    type AssociationLinkCandidates,
    type UpdateAssociationCalendarEventPayload,
  } from '$lib/associations/api';
  import { saveEventEdit } from '$lib/associations/eventEditWritesOwed';
  import { saveEventCreate } from '$lib/associations/eventCreateWritesOwed';
  import { currentUserId } from '$lib/stores/userState.svelte';
  import {
    buildIcsCalendar,
    downloadTextFile,
    type AgendaExportEvent,
  } from '$lib/calendar/agendaExport';
  import MonthCalendarGridRich from '$lib/components/calendar/MonthCalendarGridRich.svelte';
  import CalendarDayEventsPanel from '$lib/components/calendar/CalendarDayEventsPanel.svelte';
  import CalendarEventDetailModal from '$lib/components/calendar/CalendarEventDetailModal.svelte';
  import CalendarSubscribeModal from '$lib/components/calendar/CalendarSubscribeModal.svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import {
    ChevronLeft,
    ChevronRight,
    CalendarPlus,
    Pencil,
    Trash2,
    CalendarSync,
    Download,
    Check,
  } from '@lucide/svelte';
  import EventFormModal from '$lib/components/calendar/EventFormModal.svelte';
  import {
    blankEventFormValues,
    eventFormValuesFrom,
    loadCoOrganiserFields,
    withdrawalCoOwnerIds,
    toCreatePayload,
    toUpdatePayload,
    type EventFormValues,
  } from '$lib/calendar/eventForm';
  import { getParticipationState } from '$lib/calendar/eventParticipation';
  import { toDatetimeLocalValue } from '$lib/utils/dates';
  import { daySquareDate, formatEventDateTimeRange } from '$lib/calendar/feedEvents';
  import { createAgendaMonth } from '$lib/calendar/agendaMonth.svelte';
  import SavedCopyNotice from '$lib/components/layout/SavedCopyNotice.svelte';
  import CalendarScheduleList from '$lib/components/calendar/CalendarScheduleList.svelte';
  import { createEventPoster } from '$lib/calendar/eventPoster.svelte';
  import { institutionReachOffered } from '$lib/posts/institutionReach';
  import { createSubscriptionLink } from '$lib/calendar/subscriptionLink.svelte';
  import { fromPostOf, openEventLinkedToPost } from '$lib/calendar/postEventLink';
  import { Log } from '$lib/utils/Log';
  import { showToast } from '$lib/stores/toast.svelte';
  import { tapEventDelete } from '$lib/associations/eventDeleteWritesOwed';
  import { m } from '$lib/paraglide/messages';
  import EventSlicesLine from './EventSlicesLine.svelte';
  import { isPartlyValidated } from '$lib/associations/eventSlices';
  import { eventKey, onePerEvent } from '$lib/calendar/eventKey';

  interface Props {
    associationId: string;
    /** Used in exported / subscribed ICS (`URL` field). */
    associationSlug?: string;
    canEdit?: boolean;
    /** The pencil (decision 8): PROPOSE_EVENT held as a member - not the platform admin's reach. */
    canRewrite?: boolean;
    /**
     * Whether the viewer may declare a school-wide `break` band. A band is a statement about the
     * SCHOOL, not about this association, so the control belongs to the authority that speaks for
     * it - the server refuses `kind` from anyone else (`assertMayDecideKind`), and offering a
     * field the API will refuse is how a control comes to look broken rather than forbidden.
     */
    canDeclareBreak?: boolean;
    /**
     * Whether the viewer may file a NEUTRAL event here ("Campus", no association; owner,
     * 2026-11-08): this association is a BDE and the viewer files its events. The server refuses
     * anyone else (`CALENDAR_NEUTRAL_NOT_A_BDE`, and the route's PROPOSE_EVENT).
     */
    canPresentNeutral?: boolean;
    /** This association's name: the reach picker names it. */
    associationName?: string;
    /**
     * This association's type. An INSTITUTION chooses each event's spaces and public (owner,
     * 2026-11-13); every other type files to its whole audience.
     */
    associationType?: string | null;
  }

  let {
    associationId,
    associationSlug,
    canEdit = false,
    canRewrite = false,
    canDeclareBreak = false,
    canPresentNeutral = false,
    associationName = '',
    associationType = null,
  }: Props = $props();

  /**
   * The month itself - shared with `/calendar`, which draws the same thing from another endpoint.
   *
   * `includePending` is always sent: the backend only returns pending events to proposers, BDE
   * validators and admins (and ignores the flag for everyone else), so they see them greyed-out on
   * every club's calendar, not only the ones they edit. Rejected events are for editors of THIS
   * club, and appear in the management section below rather than on the grid.
   */
  const agenda = createAgendaMonth({
    copyKey: () => `association:${associationId}:${canEdit}`,
    load: ({ from, to }) =>
      listAssociationCalendarEvents(associationId, {
        from,
        to,
        includePending: true,
        includeRejected: canEdit,
        occurrences: true,
      }),
  });

  let modalOpen = $state(false);
  let editingId = $state<string | null>(null);
  /** The update payload the open edit form started from: what an owed edit is diffed against. */
  let seedUpdate: UpdateAssociationCalendarEventPayload = {};
  let formValues = $state<EventFormValues>(blankEventFormValues());
  let linkCandidates = $state<AssociationLinkCandidates | null>(null);
  /** The poster of the event being edited - its state and its two endpoints, shared with the
   *  global agenda so the same control behaves the same on both surfaces. */
  const poster = createEventPoster({
    associationId: () => associationId,
    eventId: () => editingId,
    // The cards below carry the poster too, so the month is reloaded rather than patched.
    onChanged: () => agenda.reload(),
  });

  /**
   * What this surface may DECIDE, which is the only thing that ever differed between the two event
   * forms. A band speaks for the SCHOOL, so it needs the authority that speaks for it; a linked form
   * is this association's own, so it needs the right to edit this association.
   */
  const capabilities = $derived({
    canSetKind: canDeclareBreak,
    canLinkForm: canEdit && formValues.writeSide === 'organiser',
    // Only this BDE's OWN events: one it co-organises belongs to another association, which is
    // never a BDE's to present as "Campus".
    canSetPresentation: canPresentNeutral && formValues.targetAssociationId === associationId,
    // Only this institution's OWN events: one it co-organises is another owner's to reach.
    canSetReach:
      institutionReachOffered(associationType) && formValues.targetAssociationId === associationId,
  });

  let showSubscribeModal = $state(false);

  /** The reader's own link to this association's agenda (2026-11-14): made when they ask, in the modal. */
  const subscriptionLink = createSubscriptionLink(() =>
    showSubscribeModal ? { associationId } : null
  );
  const calendarIcsUrl = $derived(
    browser && subscriptionLink.token
      ? agendaSubscriptionIcsAbsoluteUrl(subscriptionLink.token)
      : ''
  );

  function associationPageUrl(): string {
    if (!browser || !associationSlug?.trim()) return '';
    return `${window.location.origin}/associations/${encodeURIComponent(associationSlug.trim())}`;
  }

  function toAgendaExport(ev: AssociationCalendarEvent): AgendaExportEvent {
    return {
      id: ev.id,
      title: ev.title,
      description: ev.description,
      startsAt: ev.startsAt,
      endsAt: ev.endsAt,
      sourceUrl: associationPageUrl() || undefined,
    };
  }

  function exportMonthIcs() {
    if (validatedEvents.length === 0) return;
    const y = agenda.focusDate.getFullYear();
    const mo = String(agenda.focusDate.getMonth() + 1).padStart(2, '0');
    downloadTextFile(
      `agenda-${associationSlug ?? associationId}-${y}-${mo}.ics`,
      buildIcsCalendar(validatedEvents.map(toAgendaExport)),
      'text/calendar;charset=utf-8'
    );
  }

  async function ensureLinkCandidates() {
    if (!canEdit) return;
    try {
      linkCandidates = await listAssociationLinkCandidates(associationId);
    } catch (e) {
      // An empty picker is what the editor sees; without this line it is also all anyone would
      // ever know about it.
      Log.d('asso-calendar', 'link candidates failed', e);
      linkCandidates = { forms: [] };
    }
  }

  onMount(() => void agenda.reload());

  /**
   * A post's "see the event" link names the POST rather than the event, because that is the only
   * id it had (`resolvePostCalendarEventLink` never wrote the fact back onto the event). Fetched
   * independently of `agenda.reload()`'s own month window - `openDetail` only ever sets local
   * state, so the two do not need to be sequenced.
   */
  onMount(() => {
    const fromPost = fromPostOf(page.url);
    if (fromPost) void openEventLinkedToPost(agenda, fromPost);
  });

  const validatedEvents = $derived(
    agenda.events.filter((e) => (e.status ?? 'validated') === 'validated')
  );
  // One entry per EVENT: a series is validated once, whatever its number of sessions.
  const pendingEvents = $derived(onePerEvent(agenda.events.filter((e) => e.status === 'pending')));
  const rejectedEvents = $derived(
    onePerEvent(agenda.events.filter((e) => e.status === 'rejected'))
  );

  // The calendar shows validated + pending events (pending rendered greyed-out via MonthCalendarGridRich),
  // never rejected ones (those only appear in the management section below).
  // THE OWNER TRAVELS WITH THE EVENT, AND THIS SECTION MUST NOT STAMP ITS OWN ASSOCIATION ONTO IT.
  // The list includes events this association only CO-OWNS: naming itself the owner put it in both
  // the owner slot and the co-owner slot of the same event, and the grid - keyed on that identity -
  // threw `each_key_duplicate` and crashed the page (prod, 2026-09-14).
  const feedEvents = $derived(
    agenda.events.filter((e) => (e.status ?? 'validated') !== 'rejected')
  );

  // A validated event that one campus has not published yet (or refused): shown with its slice line.
  const partlyValidatedEvents = $derived(
    onePerEvent(agenda.events.filter((e) => isPartlyValidated(e))).sort(
      (a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
    )
  );

  const sortedPendingEvents = $derived(
    [...pendingEvents].sort(
      (a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
    )
  );

  const sortedRejectedEvents = $derived(
    [...rejectedEvents].sort(
      (a, b) =>
        new Date(b.rejectedAt ?? b.createdAt).getTime() -
        new Date(a.rejectedAt ?? a.createdAt).getTime()
    )
  );

  /** Closes the detail and hands over to `removeEvent`, which owns the ONE confirmation. */
  async function handleDetailDelete(id: string) {
    agenda.detailModalOpen = false;
    agenda.detailEvent = null;
    await removeEvent(id);
  }

  function handleDetailEdit(ev: AssociationCalendarFeedEvent) {
    const raw = agenda.events.find((e) => eventKey(e) === eventKey(ev));
    if (raw) void openEdit(raw);
  }

  async function openCreate() {
    editingId = null;
    // The target is this association, and saying so is what keeps it out of its own co-owner list.
    // The square the user clicked seeds the date - see `blankEventFormValues`.
    formValues = {
      ...blankEventFormValues(daySquareDate(agenda.focusDate, agenda.selectedDay)),
      targetAssociationId: associationId,
    };
    poster.set(null);
    modalOpen = true;
    await ensureLinkCandidates();
  }

  async function openEdit(ev: AssociationCalendarEvent) {
    editingId = ev.id;
    formValues = eventFormValuesFrom(ev);
    seedUpdate = toUpdatePayload(formValues, capabilities);
    poster.set(ev.imageUrl ?? null);
    modalOpen = true;
    // D39: the co-organisers' states (accepted / pending / refused) arrive after the form opens; the
    // list stays unsent until they do. Through THIS association, the route the save will use.
    const fields = await loadCoOrganiserFields(
      formValues,
      () => listEventCoOrganisers(associationId, ev.id),
      () => getEventWriteSide(associationId, ev.id),
      () => getParticipationState(ev.id)
    );
    if (editingId === ev.id) {
      formValues = { ...formValues, ...fields };
      seedUpdate = toUpdatePayload(formValues, capabilities);
    }
    await ensureLinkCandidates();
  }

  /** The form is a `Modal`: it holds its own history entry, so closing is just clearing the flag. */
  function dismissEventModal() {
    modalOpen = false;
  }

  function closeModal() {
    dismissEventModal();
  }

  /**
   * The endpoint, which is the ONE thing the two event surfaces genuinely disagree about. Validation,
   * the saving flag and the sentence a refusal reads as all belong to the modal.
   */
  async function submitEvent(values: EventFormValues) {
    if (editingId) {
      await saveEventEdit(
        currentUserId(),
        associationId,
        editingId,
        toUpdatePayload(values, capabilities),
        seedUpdate,
        values.title
      );
    } else {
      await saveEventCreate(
        currentUserId(),
        associationId,
        toCreatePayload(values, capabilities),
        values.title
      );
    }
    dismissEventModal();
    await agenda.reload();
  }

  /**
   * A PARTNER's withdrawal (E2): the co-organiser list without this association, the one list change
   * the server lets a partner make. The event stays with its organiser, so it leaves this agenda.
   */
  async function withdrawFromEvent() {
    if (!editingId) return;
    // Withdrawing ends this association's part in the event and is not undone from here: asked,
    // like the delete it sits beside.
    if (
      !(await showConfirm(m.asso_calendar_partner_withdraw_confirm(), {
        danger: true,
        confirmLabel: m.common_leave_button(),
      }))
    )
      return;
    Log.d('asso-calendar', 'withdrawing from event', editingId);
    await updateAssociationCalendarEvent(associationId, editingId, {
      coOwnerIds: withdrawalCoOwnerIds(formValues.coOwnerStates, associationId),
    });
    dismissEventModal();
    await agenda.reload();
  }

  async function removeEvent(id: string) {
    if (
      !(await showConfirm(m.asso_calendar_confirm_delete(), {
        danger: true,
        confirmLabel: m.common_delete_button(),
      }))
    )
      return;
    const userId = currentUserId();
    const target = agenda.events.find((e) => e.id === id);
    if (!userId || !target) {
      Log.w('AssociationCalendar', `delete of ${id.slice(0, 8)} not taken: no account or event`);
      agenda.loadError = m.common_delete_error();
      return;
    }
    const result = await tapEventDelete(userId, target);
    Log.d('AssociationCalendar', `delete of ${id.slice(0, 8)}: ${result}`);
    if (result === 'pending') showToast(m.asso_calendar_delete_pending(), 'info');
    // A refused delete reloads the agenda by itself (the handler tells it, and told the member).
    if (result !== 'dropped') await agenda.reload();
  }

  async function validateEvent(id: string) {
    try {
      await validateAssociationCalendarEvent(associationId, id);
      await agenda.reload();
    } catch (e) {
      agenda.loadError = m.common_generic_error_label();
    }
  }
</script>

<div class="space-y-5">
  <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
    <div>
      <h2 class="text-text-main text-lg font-bold">{m.asso_tab_calendar()}</h2>
      <p class="text-text-muted text-sm">
        {m.asso_calendar_subtitle()}
        {#if canEdit}
          {m.asso_calendar_pending_note()}
        {/if}
      </p>
    </div>
    <div class="flex flex-wrap gap-2">
      <Button variant="secondary" onclick={() => (showSubscribeModal = true)}>
        <CalendarSync size={18} />
        {m.asso_calendar_subscribe_button()}
      </Button>
      <Button
        variant="secondary"
        onclick={exportMonthIcs}
        disabled={agenda.loading || validatedEvents.length === 0}
      >
        <Download size={18} />
        {m.asso_calendar_export_ics_button()}
      </Button>
      {#if canEdit}
        <Button onclick={openCreate}>
          <CalendarPlus size={18} />
          {m.asso_calendar_propose_event_button()}
        </Button>
      {/if}
    </div>
  </div>

  {#snippet monthNav()}
    <div class="flex items-center justify-between gap-2">
      <Button
        variant="secondary"
        icon
        onclick={agenda.prevMonth}
        aria-label={m.asso_calendar_prev_month_label()}
      >
        <ChevronLeft size={20} />
      </Button>
      <p class="text-text-main flex-1 text-center text-base font-bold capitalize">
        {agenda.titleMonth}
      </p>
      <Button
        variant="secondary"
        icon
        onclick={agenda.nextMonth}
        aria-label={m.asso_calendar_next_month_label()}
      >
        <ChevronRight size={20} />
      </Button>
    </div>
  {/snippet}

  {#if agenda.fromCopy}
    <SavedCopyNotice />
  {/if}
  {#if agenda.loadError}
    <div class="border-red-err/30 bg-red-err/10 text-red-err rounded-xl border px-4 py-3 text-sm">
      {agenda.loadError}
    </div>
  {/if}

  {#if agenda.scheduleLayout && agenda.rolling}
    {const rolling = $derived(agenda.rolling)}
    <!-- THE PHONE GETS THE SAME ANSWER AS `/calendar`, AND HAD NONE AT ALL. Seven columns of 48px
         say which days exist and nothing about what is on them, and this section drew that grid on
         every screen: the association's agenda was unreadable on the device most people open it on,
         while the global one had been a schedule list since 2026-09-09. `CalendarScheduleList`
         takes its own window out of the events themselves, so there is no selected day to carry and
         no day panel to place.

         THE MONTH NAV GOES WITH IT (user, 2026-09-20): the list rolls forward from today rather
         than drawing one month, so there is no month for the arrows to step. The desktop rail below
         keeps them, because a grid has to be a month. -->
    <CalendarScheduleList
      events={feedEvents}
      {rolling}
      loading={agenda.loading}
      ownAssociationId={associationId}
      onEventClick={agenda.openDetail}
    />
  {:else}
    <!-- AND THE DESKTOP GETS `/calendar`'S SHAPE, FOR THE SAME REASON THE PHONE GOT ITS LIST: ONE
         AGENDA MAY HAVE TWO SHAPES, NEVER FOUR. The rail and its 360px track are copied from
         `/calendar` deliberately, down to `minmax(0,1fr)` - a track written `1fr` is
         `minmax(auto,1fr)` and may not shrink below the seven-column grid's min-content width,
         which is what made this page's sibling overflow its column.

         What made the rail possible here is the tab's width, not a new idea about layout: this
         section used to be stacked because it lived in a 1024px `tool` column, where a 360px rail
         left 640px for a month - 91px a day. The tab is `grid` (1600px) since 2026-09-14 (user:
         *"les pages doivent utiliser l'espace disponible. Donc si on a besoin de la largeur, on
         prend la largeur"*), so the rail costs the month nothing it could not spare. -->
    <div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
      <div
        class="border-cn-border bg-cn-surface space-y-5 rounded-2xl border p-5 shadow-sm lg:sticky lg:top-4"
      >
        {@render monthNav()}

        <hr class="border-cn-border/60" />

        <!-- The day you clicked belongs BESIDE the month you clicked it in. The panel draws its
             own "pick a day" state, so the rail never collapses as you navigate. -->
        <CalendarDayEventsPanel
          focusDate={agenda.focusDate}
          selectedDay={agenda.selectedDay}
          events={feedEvents}
          ownAssociationId={associationId}
          onEventClick={agenda.openDetail}
        />
      </div>

      <div class="min-w-0">
        <MonthCalendarGridRich
          focusDate={agenda.focusDate}
          events={feedEvents}
          loading={agenda.loading}
          bind:selectedDay={agenda.selectedDay}
        />
      </div>
    </div>
  {/if}

  <CalendarEventDetailModal
    open={agenda.detailModalOpen}
    event={agenda.detailEvent}
    canEdit={canRewrite}
    canDelete={canEdit}
    showAssociation={
      agenda.detailEvent !== null && agenda.detailEvent.associationId !== associationId
    }
    onClose={() => {
      agenda.detailModalOpen = false;
      agenda.detailEvent = null;
    }}
    onEdit={handleDetailEdit}
    onDelete={agenda.detailEvent?.associationId === associationId ? handleDetailDelete : undefined}
    onOccurrenceChanged={async () => {
      agenda.detailModalOpen = false;
      agenda.detailEvent = null;
      await agenda.reload();
    }}
  />

  {#if canEdit && !agenda.loading && sortedPendingEvents.length > 0}
    <div class="space-y-3">
      <h3 class="text-amber-warn-text text-sm font-bold">
        {m.asso_calendar_pending_section_title({ count: sortedPendingEvents.length })}
      </h3>
      {#each sortedPendingEvents as ev (ev.id)}
        <div
          class="border-amber-warn/30 bg-amber-warn/10 flex flex-col gap-3 rounded-2xl border px-4 py-3 sm:flex-row sm:items-start"
        >
          <div class="min-w-0 flex-1">
            <p class="text-text-main flex flex-wrap items-center gap-2 font-bold">
              {ev.title}
              <span
                class="text-amber-warn-text bg-amber-warn/20 text-2xs rounded-full px-2 py-0.5 font-bold"
              >
                {m.asso_calendar_pending_badge()}
              </span>
            </p>
            <p class="text-text-muted mt-0.5 text-xs">{formatEventDateTimeRange(ev)}</p>
            <EventSlicesLine slices={ev.slices} />
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <Button
              variant="secondary"
              size="compact"
              onclick={() => validateEvent(ev.id)}
              title={m.asso_calendar_validate_title()}
            >
              <Check size={14} />
              {m.common_validate_button()}
            </Button>
            {#if canRewrite}
              <Button
                variant="secondary"
                icon
                onclick={() => openEdit(ev)}
                title={m.common_edit_label()}
              >
                <Pencil size={16} />
              </Button>
            {/if}
            {#if ev.associationId === associationId}
              <Button
                variant="danger-outline"
                icon
                onclick={() => removeEvent(ev.id)}
                title={m.common_delete_button()}
              >
                <Trash2 size={16} />
              </Button>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/if}

  {#if canEdit && !agenda.loading && partlyValidatedEvents.length > 0}
    <div class="space-y-3">
      <h3 class="text-amber-warn-text text-sm font-bold">
        {m.asso_calendar_partly_section_title({ count: partlyValidatedEvents.length })}
      </h3>
      {#each partlyValidatedEvents as ev (ev.id)}
        <div class="border-amber-warn/30 bg-amber-warn/10 rounded-2xl border px-4 py-3">
          <p class="text-text-main font-bold">{ev.title}</p>
          <p class="text-text-muted mt-0.5 text-xs">{formatEventDateTimeRange(ev)}</p>
          <EventSlicesLine slices={ev.slices} />
        </div>
      {/each}
    </div>
  {/if}

  {#if canEdit && !agenda.loading && sortedRejectedEvents.length > 0}
    <div class="space-y-3">
      <h3 class="text-red-err text-sm font-bold">
        {m.asso_calendar_rejected_section_title({ count: sortedRejectedEvents.length })}
      </h3>
      {#each sortedRejectedEvents as ev (ev.id)}
        <div
          class="border-red-err/30 bg-red-err/10 flex flex-col gap-3 rounded-2xl border px-4 py-3 sm:flex-row sm:items-start dark:bg-red-950/20"
        >
          <div class="min-w-0 flex-1">
            <p class="text-text-main flex flex-wrap items-center gap-2 font-bold">
              {ev.title}
              <span class="text-red-err bg-red-err/20 text-2xs rounded-full px-2 py-0.5 font-bold">
                {m.asso_calendar_rejected_badge()}
              </span>
            </p>
            <p class="text-text-muted mt-0.5 text-xs">{formatEventDateTimeRange(ev)}</p>
            <EventSlicesLine slices={ev.slices} />
            {#if ev.rejectionReason?.trim()}
              <p class="text-red-err mt-1 text-xs">
                {m.asso_calendar_rejection_reason_prefix()}{ev.rejectionReason}
              </p>
            {/if}
          </div>
          <div class="flex shrink-0 items-center gap-1">
            {#if ev.associationId === associationId}
              <Button
                variant="danger-outline"
                icon
                onclick={() => removeEvent(ev.id)}
                title={m.common_delete_button()}
              >
                <Trash2 size={16} />
              </Button>
            {/if}
          </div>
        </div>
      {/each}
    </div>
  {/if}
</div>

<EventFormModal
  open={modalOpen}
  heading={editingId ? m.asso_calendar_modal_edit_title() : m.asso_calendar_modal_create_title()}
  note={editingId ? null : m.asso_calendar_modal_pending_note()}
  editing={!!editingId}
  bind:values={formValues}
  {capabilities}
  linkableForms={linkCandidates?.forms ?? null}
  poster={poster.controls}
  submitLabel={m.common_save_button()}
  savingLabel={m.asso_calendar_saving_label()}
  onSubmit={submitEvent}
  onWithdraw={formValues.writeSide === 'partner' ? withdrawFromEvent : null}
  ownerName={associationName}
  onClose={closeModal}
/>

<CalendarSubscribeModal
  open={showSubscribeModal}
  onClose={() => (showSubscribeModal = false)}
  icsUrl={calendarIcsUrl}
  signing={subscriptionLink.status}
  onAsk={subscriptionLink.ask}
  revokeStatus={subscriptionLink.revokeStatus}
  onRevoke={subscriptionLink.revoke}
  intro={m.asso_calendar_subscribe_intro()}
/>
