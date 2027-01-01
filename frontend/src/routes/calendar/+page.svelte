<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import Button from '$lib/components/ui/Button.svelte';
  import { routineFailure, swallowed } from '$lib/utils/swallowed';
  import { rewriteRouteOf } from '$lib/calendar/rewriteRoute';
  import { internalPath } from '$lib/utils/internalPath';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import { onDestroy, onMount } from 'svelte';
  import { SvelteURLSearchParams } from 'svelte/reactivity';
  import { afterNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    listAggregatedCalendarFeed,
    listAgendaReachedSpaces,
    listAssociations,
    listPendingCalendarEvents,
    listMyAssociations,
    listAssociationLinkCandidates,
    createAssociationCalendarEvent,
    hasPermissionFlag,
    findBdeAssociationWithFlag,
    AssociationPermissionFlag,
    agendaSubscriptionIcsAbsoluteUrl,
    type AssociationCalendarFeedEvent,
    type UpdateAssociationCalendarEventPayload,
    type Association,
    ensureAssociationSuperAdmin,
    getMyBdeReach,
    listEventCoOrganisers,
    getEventWriteSide,
  } from '$lib/associations/api';
  import { saveEventEdit } from '$lib/associations/eventEditWritesOwed';
  import { currentUserId } from '$lib/stores/userState.svelte';
  import {
    isGlobalAdmin,
    isAssociationSuperAdmin,
    fetchMyProfile,
    getSavedUserId,
  } from '$lib/stores/user';
  import {
    agendaSpaceOptions,
    coerceAgendaSpaceValue,
    narrowingOf,
    readRememberedSpaceValue,
    rememberSpaceValue,
  } from '$lib/calendar/agendaSpaceFilter';
  import AgendaSelectionFields from '$lib/components/calendar/AgendaSelectionFields.svelte';
  import {
    defaultAgendaSelection,
    EMPTY_AGENDA_SELECTION,
    isAgendaSelected,
    type AgendaReader,
    type AgendaSelection,
  } from '$lib/calendar/agendaSelection';
  import { createSubscriptionLink } from '$lib/calendar/subscriptionLink.svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { tapEventDelete } from '$lib/associations/eventDeleteWritesOwed';
  import Card from '$lib/components/ui/Card.svelte';
  import MonthCalendarGridRich from '$lib/components/calendar/MonthCalendarGridRich.svelte';
  import AgendaUpcoming from '$lib/components/calendar/AgendaUpcoming.svelte';
  import AgendaDetailPane from '$lib/components/calendar/AgendaDetailPane.svelte';
  import AgendaDrawer from '$lib/components/calendar/AgendaDrawer.svelte';
  import AgendaModerateButton from '$lib/components/calendar/AgendaModerateButton.svelte';
  import AgendaPhone from '$lib/components/calendar/AgendaPhone.svelte';
  import AgendaAssociationList from '$lib/components/calendar/AgendaAssociationList.svelte';
  import FloatingSurface from '$lib/components/ui/FloatingSurface.svelte';
  import { OverflowMenuState } from '$lib/components/ui/overflowMenuState.svelte';
  import { AGENDA_SHAPE_QUERIES, agendaShape, type AgendaShape } from '$lib/calendar/agendaShape';
  import {
    applyAssociationFilter,
    associationsWithEvents,
    coerceHiddenAssociations,
    readRememberedHiddenAssociations,
    rememberHiddenAssociations,
    toggleHiddenAssociation,
  } from '$lib/calendar/agendaAssociationFilter';
  import { onViewportChange } from '$lib/utils/viewport';
  import CalendarEventDetailModal from '$lib/components/calendar/CalendarEventDetailModal.svelte';
  import CalendarSubscribeModal from '$lib/components/calendar/CalendarSubscribeModal.svelte';
  import MenuList from '$lib/components/ui/MenuList.svelte';
  import { PublishedMonthSheets } from '$lib/calendar/publishedMonthSheets.svelte';
  import {
    downloadSections,
    parseActionKey,
    subscribeSection,
  } from '$lib/calendar/calendarMenuSections';
  import Picker from '$lib/components/ui/Picker.svelte';
  import type { PickerOption } from '$lib/components/ui/picker';
  import { guideAnchor } from '$lib/guidance/guideAnchors.svelte';
  import EventFormModal from '$lib/components/calendar/EventFormModal.svelte';
  import {
    blankEventFormValues,
    eventFormValuesFrom,
    loadCoOrganiserFields,
    toCreatePayload,
    toUpdatePayload,
    type EventFormValues,
  } from '$lib/calendar/eventForm';
  import { getParticipationState } from '$lib/calendar/eventParticipation';
  import { daySquareDate } from '$lib/calendar/feedEvents';
  import { isToday } from '$lib/utils/dates';
  import { createAgendaMonth } from '$lib/calendar/agendaMonth.svelte';
  import SavedCopyNotice from '$lib/components/layout/SavedCopyNotice.svelte';
  import {
    ChevronLeft,
    ChevronRight,
    CalendarCheck,
    CalendarPlus,
    Download,
    Filter,
    Ellipsis,
    ListTodo,
    Plus,
  } from '@lucide/svelte';
  import { createEventPoster } from '$lib/calendar/eventPoster.svelte';
  import { institutionReachOffered } from '$lib/posts/institutionReach';
  import {
    eventParamOf,
    fromPostOf,
    openEventById,
    openEventLinkedToPost,
  } from '$lib/calendar/postEventLink';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import { intlLocale } from '$lib/utils/intlLocale';

  let associations = $state<Association[]>([]);
  /** Set only by a deep link (`?association=`); no control sets it any more. */
  let filterAssociationId = $state('');
  /**
   * The space the VIEW is narrowed to ({@link agendaSpaceOptions} values), remembered per reader.
   * A view setting: the server restricts the feed to what the reader may see regardless.
   */
  let spaceValue = $state('');
  let reachedSpaces = $state<{ formation: string; campus: string }[]>([]);
  /**
   * THE ASSOCIATIONS THE READER HID (owner, 2026-12-18), remembered per reader like the space. It
   * narrows what is DRAWN, client-side: the month is already loaded and the feed asks for one
   * association at most. Read at mount, once the user id is known.
   */
  let hiddenAssociations = $state<Set<string>>(new Set());

  /** phone / drawer / column, from the viewport alone - see `calendar/agendaShape.ts`. */
  let shape = $state<AgendaShape>('column');
  let drawerOpen = $state(false);
  const assocMenu = new OverflowMenuState();
  const moreMenu = new OverflowMenuState();
  const downloadMenu = new OverflowMenuState();
  const published = new PublishedMonthSheets(() => agenda.focusDate);

  /** Empty - and the filter not drawn - unless the reader's agenda reaches several spaces. */
  const spaceOptions = $derived<PickerOption[]>(agendaSpaceOptions(reachedSpaces));

  /**
   * The month itself - shared with an association's calendar tab, which draws the same thing from
   * another endpoint.
   *
   * `includePending` is always sent and the server filters: it only returns pending events to
   * submitters, BDE admins and global admins.
   */
  const agenda = createAgendaMonth({
    copyKey: () => `feed:${filterAssociationId || ''}:${filterAssociationId ? '' : spaceValue}`,
    load: ({ from, to }) => {
      // A deep-linked association is asked for whole: the remembered space is ignored meanwhile.
      const { campus, formation } = narrowingOf(filterAssociationId ? '' : spaceValue);
      return listAggregatedCalendarFeed({
        from,
        to,
        associationId: filterAssociationId || undefined,
        campus: campus || undefined,
        formation: formation || undefined,
        includePending: true,
        occurrences: true,
      });
    },
  });

  /**
   * The options arrive after the first month was asked for with the REMEMBERED choice. A choice the
   * reader's spaces no longer offer (or any choice, for a one-space reader) is dropped and the month
   * re-read, so what is drawn always matches what the control says.
   */
  async function loadReachedSpaces() {
    try {
      reachedSpaces = await listAgendaReachedSpaces();
    } catch (err) {
      Log.d('calendar.spaceFilter: spaces unavailable, filter hidden', err);
      reachedSpaces = [];
    }
    const coerced = coerceAgendaSpaceValue(spaceValue, spaceOptions);
    if (coerced !== spaceValue) {
      spaceValue = coerced;
      void agenda.reload();
    }
  }

  function onSpaceChange(value: string) {
    Log.d(`calendar.spaceFilter: narrowed to "${value || 'all'}"`);
    spaceValue = value;
    rememberSpaceValue(getSavedUserId(), value);
    agenda.selectedDay = null;
    void agenda.reload();
  }

  /** Leaves a deep-linked association: back to the whole agenda (the space filter still applies). */
  function clearAssociationFilter() {
    filterAssociationId = '';
    // Both reset: back to the whole agenda, the remembered space forgotten too.
    spaceValue = '';
    rememberSpaceValue(getSavedUserId(), '');
    agenda.selectedDay = null;
    void goto(resolve('/calendar'), { replace: true, reset: false });
    void agenda.reload();
  }

  function setHiddenAssociations(next: Set<string>) {
    Log.d(`calendar.associationFilter: ${next.size} hidden`);
    hiddenAssociations = next;
    rememberHiddenAssociations(getSavedUserId(), next);
    // A hidden day is not a selected one: the list and the cell must not point at nothing.
    agenda.selectedDay = null;
  }

  async function loadAssociations() {
    try {
      const list = await listAssociations();
      // Sorted for `associations[0]`, the default deposit target - NOT for the two association
      // choices, whose order is `groupAssociationsForSelect`. A default that moved with the API
      // response order would be a different association on two loads of the same page.
      associations = [...list].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
      // A remembered choice naming an association that is gone is dropped, never kept invisible.
      const kept = coerceHiddenAssociations(
        hiddenAssociations,
        associations.map((a) => a.id)
      );
      if (kept.size !== hiddenAssociations.size) setHiddenAssociations(kept);
    } catch (err) {
      Log.d('calendar.associationFilter: associations unavailable, menu empty', err);
      associations = [];
    }
  }

  /**
   * The controls the reader may be offered, resolved BEHIND the month rather than in front of it.
   *
   * Every one of these decides whether a button exists. None of them decides what the page shows,
   * so none of them belongs on the path to the first paint - and four of them ran one after
   * another, each a full round trip on a bad link.
   */
  async function loadPermissions() {
    /**
     * THE PDF TOOL IS ADMIN-ONLY, SO THE LINK TO IT IS TOO (user, 2026-09-14). A link that leads to
     * a page which immediately sends the reader back is a dead end offered on purpose, and this is
     * the SAME predicate `/calendar/export` gates on - system admin, or a BDE super-admin - which
     * is narrower than `canModerateAgenda` just below: an ordinary association admin moderates the
     * agenda and does not build the school's PDF.
     */
    canExportPdf = isGlobalAdmin() || isAssociationSuperAdmin();

    {
      // The platform admin reads the SAME memberships as anyone (owner, 2026-12-24: elevation): they
      // post as an association only where they hold PROPOSE_EVENT. What they keep is the agenda's
      // moderation and the PDF tool, set after the probes below.
      // The two probes read the same endpoint and no longer chain: `ensureAssociationSuperAdmin`
      // derives its flag from the very list beside it, which `listMyAssociations` holds for both.
      const [superAdmin, mine, reach] = await Promise.all([
        canExportPdf ? Promise.resolve(true) : ensureAssociationSuperAdmin().catch(() => false),
        listMyAssociations().catch((error: unknown) => {
          // `null` withdraws every agenda right below, so the reason is on record.
          swallowed(
            'CALENDAR',
            'reading my associations - agenda rights withdrawn',
            'w',
            routineFailure
          )(error);
          return null;
        }),
        getMyBdeReach(),
      ]);
      canExportPdf = superAdmin;
      if (mine === null) {
        canModerateAgenda = false;
        canDepositEvent = false;
        proposeAssocIds = new Set();
        validatedAssocIds = new Set();
      } else {
        // A BDE validator may deposit on behalf of the associations ITS SPACES reach - the
        // server's own list (WP6c step 2), never "every association because I am a BDE". The
        // deposit is routed through their BDE association, kept as the authorisation :id.
        validatedAssocIds = new Set(reach.validateEvents);
        const authority = findBdeAssociationWithFlag(
          mine,
          AssociationPermissionFlag.VALIDATE_EVENTS
        );
        canModerateAgenda = validatedAssocIds.size > 0;
        depositAuthorityAssoId = authority?.id ?? '';
        canDepositEvent = !!authority && validatedAssocIds.size > 0;
        proposeAssocIds = new Set(
          mine
            .filter((a) =>
              hasPermissionFlag(a.permissions ?? 0, AssociationPermissionFlag.PROPOSE_EVENT)
            )
            .map((a) => a.id)
        );
      }
    }
    if (isGlobalAdmin()) {
      canModerateAgenda = true;
      canExportPdf = true;
    }
    if (canModerateAgenda) {
      try {
        const pending = await listPendingCalendarEvents();
        pendingCount = pending.events.length;
      } catch {
        pendingCount = 0;
      }
    }
  }

  /** Opens the event a link names; the server shows nothing it may not, and then the reader is told. */
  async function openNamedEvent(eventId: string, search: string) {
    // The parameter is spent once read: a reload or a return would otherwise reopen a detail the
    // reader closed and repeat the toast. Tapping the same notice again is a new navigation to the
    // same address, which arrives here again.
    const rest = new SvelteURLSearchParams(search);
    rest.delete('event');
    const kept = rest.toString();
    void goto(`${resolve('/calendar')}${kept ? `?${kept}` : ''}`, { replace: true, reset: false });
    if (await openEventById(agenda, eventId, { showItsMonth: true })) return;
    showToast(m.calendar_event_link_unavailable(), 'info');
    void agenda.reload();
  }

  onMount(() => {
    filterAssociationId = page.url.searchParams.get('association')?.trim() ?? '';
    /**
     * THE MONTH IS WHAT THE READER CAME FOR, SO IT IS ASKED FOR FIRST AND ALONE.
     *
     * It used to be THIRD: the association list, awaited, then the month, then four permission
     * probes one after another. The list fills a filter select and the probes decide which buttons
     * exist - neither is the page, and on a bad link the reader watched a spinner through both.
     * Nothing below depends on anything beside it, so nothing below awaits anything beside it.
     */
    // The REMEMBERED choice is applied to the first month at once; `loadReachedSpaces` drops it if
    // this reader's spaces no longer offer it.
    spaceValue = readRememberedSpaceValue(getSavedUserId());
    hiddenAssociations = readRememberedHiddenAssociations(getSavedUserId());
    shape = agendaShape();
    const stops = AGENDA_SHAPE_QUERIES.map((query) =>
      onViewportChange(query, () => {
        const before = shape;
        shape = agendaShape();
        Log.d(`calendar.shape: ${shape}`);
        // A menu hangs from a toolbar anchor that exists in one shape only: crossing phone/wide
        // would leave its surface floating on a detached element.
        if ((before === 'phone') !== (shape === 'phone')) {
          Log.d('calendar.shape: crossed phone/wide, the action menus close');
          moreMenu.close();
          downloadMenu.close();
        }
      })
    );
    onDestroy(() => stops.forEach((stop) => stop()));
    // A post's event chip names the POST: resolve it first so the first load is the event's month
    // (one load, no race), and fall back to the plain agenda when it opens nothing.
    const fromPost = fromPostOf(page.url);
    // A notification or a push names its event (`?event=`): same first-load rule, plus a sentence
    // when the server shows the reader nothing (deleted, refused, or not theirs to see).
    const eventId = eventParamOf(page.url);
    if (eventId) {
      void openNamedEvent(eventId, page.url.search);
    } else if (fromPost) {
      void openEventLinkedToPost(agenda, fromPost, { showItsMonth: true }).then((opened) => {
        if (!opened) void agenda.reload();
      });
    } else {
      void agenda.reload();
    }
    void loadReachedSpaces();
    void loadAssociations();
    // The only one of the three with no catch of its own - and a permission probe that throws
    // leaves controls hidden, which looks exactly like not being allowed to use them.
    loadPermissions().catch((err) => Log.d('calendar.loadPermissions failed', err));
  });

  afterNavigate((n) => {
    if (!n.to) return;
    // A shallow `goto` replaces `replaceState` and is not an arrival at the agenda: nothing on this
    // page writes one, so a shallow update comes from shared chrome and says nothing about the filter.
    if (n.shallow && n.type === 'goto') {
      Log.d('calendar: a shallow update, filter and named event left alone');
      return;
    }
    const path = n.to.url.pathname;
    if (!path.startsWith('/calendar')) return;
    const next = n.to.url.searchParams.get('association')?.trim() ?? '';
    // A tap on a notice while the agenda is already open: the mount above handled a first arrival.
    const namedEvent = eventParamOf(n.to.url);
    if (n.type !== 'enter' && namedEvent) {
      filterAssociationId = next;
      void openNamedEvent(namedEvent, n.to.url.search);
      return;
    }
    if (next !== filterAssociationId) {
      filterAssociationId = next;
      void agenda.reload();
    }
  });

  let showSubscribeModal = $state(false);

  /**
   * THE PUBLIC FEED IS ONE PER SELECTION (D40) and the server refuses a bare one. It starts from the
   * reader's own campus and formation; a reader with no space starts with nothing and must choose.
   * One association's feed needs none: the association IS the selection.
   */
  let feedSelection = $state<AgendaSelection>(EMPTY_AGENDA_SELECTION);
  /** Whose own campus and formations the selector offers (and nothing else, user 2026-10-06). */
  let feedReader = $state<AgendaReader | null>(null);
  onMount(() => {
    fetchMyProfile()
      .then((profile) => {
        feedReader = profile;
        feedSelection = defaultAgendaSelection(profile);
      })
      .catch((err) =>
        Log.d('calendar.feedSelection: profile unavailable, choice stays required', err)
      );
  });

  /**
   * The reader's own subscription link for the selection (2026-11-14): the server binds it to their
   * account and serves what they see - only their own spaces, or one association, may be asked.
   * Made when the reader asks for it in the modal, never on sight; the URL carries the token alone.
   */
  const subscriptionLink = createSubscriptionLink(() => {
    if (!showSubscribeModal) return null;
    if (filterAssociationId) return { associationId: filterAssociationId };
    if (!isAgendaSelected(feedSelection)) return null;
    return { campus: feedSelection.campus, formation: feedSelection.formation };
  });

  /** https:// URL to the reader's `.ics` link; `CalendarSubscribeModal` derives webcal/Google variants. */
  const calendarIcsUrl = $derived.by(() => {
    if (typeof window === 'undefined') return '';
    if (!filterAssociationId && !isAgendaSelected(feedSelection)) return '';
    if (!subscriptionLink.token) return '';
    return agendaSubscriptionIcsAbsoluteUrl(subscriptionLink.token);
  });

  /** The filter menu lists only associations with an event in the period, computed BEFORE the hide filter. */
  const listedAssociations = $derived(associationsWithEvents(associations, agenda.events));

  const sortedEvents = $derived(
    applyAssociationFilter(
      [...agenda.events].sort(
        (a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime()
      ),
      hiddenAssociations
    )
  );

  /** The day the "A venir" list starts from: the selected day, else today in this month, else the 1st. */
  const upcomingFrom = $derived.by(() => {
    const f = agenda.focusDate;
    if (agenda.selectedDay !== null)
      return new Date(f.getFullYear(), f.getMonth(), agenda.selectedDay);
    const t = new Date();
    if (t.getFullYear() === f.getFullYear() && t.getMonth() === f.getMonth()) {
      return new Date(t.getFullYear(), t.getMonth(), t.getDate());
    }
    return new Date(f.getFullYear(), f.getMonth(), 1);
  });
  const monthEnd = $derived(
    new Date(agenda.focusDate.getFullYear(), agenda.focusDate.getMonth() + 1, 0)
  );
  function closeDetail() {
    agenda.detailModalOpen = false;
    agenda.detailEvent = null;
  }

  /** A session of a series was changed from its detail: the open detail is stale, so it closes and the month reloads. */
  async function handleOccurrenceChanged() {
    closeDetail();
    await agenda.reload();
  }

  function goToday() {
    Log.d('calendar: back to today');
    agenda.focusDate = new Date();
    agenda.selectedDay = null;
    void agenda.reload();
  }

  const monthName = $derived(
    new Intl.DateTimeFormat(intlLocale(), { month: 'long' }).format(agenda.focusDate)
  );
  const monthYear = $derived(agenda.focusDate.getFullYear());

  let canModerateAgenda = $state(false);
  let canExportPdf = $state(false);
  let pendingCount = $state(0);

  // ── Editing from the global agenda ────────────────────────────────────────
  // Mirrors the server rules on `/associations/:id/events/:eventId`: PATCH (rewrite) needs
  // PROPOSE_EVENT held as a member of the association that owns it; DELETE (regulate) is also open to a
  // global admin and to a BDE VALIDATE_EVENTS holder of the associations its spaces reach
  // (WP6c step 2). Without this the buttons only existed on the owning association's page, so touching an
  // event meant first finding who filed it.

  /** Associations where the user holds PROPOSE_EVENT (empty for a global admin - they bypass it). */
  let proposeAssocIds = $state<Set<string>>(new Set());
  /** Associations whose events the user validates as a BDE - the server's `me/bde-reach`. */
  let validatedAssocIds = $state<Set<string>>(new Set());

  /** May the viewer validate - and so edit, deposit on, declare a break for - `associationId`? */
  function mayValidateFor(associationId: string): boolean {
    return isGlobalAdmin() || validatedAssocIds.has(associationId);
  }

  /**
   * The pencil is the organiser's own (decision 8, `moderation-authority.md`): PROPOSE_EVENT held as
   * a member. A validator and the platform admin regulate - the bin below - and never rewrite.
   */
  function canEditEvent(ev: AssociationCalendarFeedEvent): boolean {
    return rewriteRouteOf(ev, proposeAssocIds) !== null;
  }

  /** The bin: the rewriting member, a validator of its space, the platform admin (recourse). */
  function canDeleteEvent(ev: AssociationCalendarFeedEvent): boolean {
    return mayValidateFor(ev.associationId) || proposeAssocIds.has(ev.associationId);
  }

  const canEditDetailEvent = $derived(
    agenda.detailEvent ? canEditEvent(agenda.detailEvent) : false
  );
  const canDeleteDetailEvent = $derived(
    agenda.detailEvent ? canDeleteEvent(agenda.detailEvent) : false
  );

  function handleDetailEdit(ev: AssociationCalendarFeedEvent) {
    agenda.detailModalOpen = false;
    agenda.detailEvent = null;
    void openEditEvent(ev);
  }

  async function handleDetailDelete(id: string) {
    const target = agenda.detailEvent;
    if (!target) return;
    if (
      !(await showConfirm(m.asso_calendar_confirm_delete(), {
        danger: true,
        confirmLabel: m.common_delete_button(),
      }))
    ) {
      return;
    }
    agenda.detailModalOpen = false;
    agenda.detailEvent = null;
    const userId = currentUserId();
    if (!userId) {
      console.warn(`[CALENDAR] delete of event ${id.slice(0, 8)} not taken: no signed-in account`);
      showToast(m.asso_calendar_delete_failed(), 'error');
      return;
    }
    // An OWED write: kept on the device, sent now, replayed at the reconnect. The server's permission
    // and co-organiser answers decide at replay; a refusal is told by the handler (never a silent drop).
    const result = await tapEventDelete(userId, target);
    console.log(`[CALENDAR] delete of event ${id.slice(0, 8)}: ${result}`);
    if (result === 'pending') showToast(m.asso_calendar_delete_pending(), 'info');
    // A refused delete reloads the agenda by itself (the handler tells it, and told the member).
    if (result !== 'dropped') await agenda.reload();
  }

  // ── Event deposit (global admins + BDE validators) ────────────────────────
  // What these users can do is deposit an event on ANOTHER association's calendar (a BDE: the ones
  // its spaces reach) - not publish one.
  // Since 2026-09-14 no creation path validates, theirs included, so a deposit lands in the same
  // pending queue every proposal does and the badge above counts it. A global admin and a PROPOSE_EVENT
  // holder both post directly on the target association, because that is where their right lives; a
  // BDE validator posts via their BDE association and redirects with `targetAssocId`.

  /**
   * Whether the current user may deposit an event on ANOTHER association's calendar: a global admin
   * (any), or a BDE validator (the associations of `validatedAssocIds`).
   */
  let canDepositEvent = $state(false);
  /** BDE association id (with VALIDATE_EVENTS) used as the URL :id for non-global-admins. */
  let depositAuthorityAssoId = $state('');

  /**
   * WHO MAY REACH THIS FORM AT ALL, which is a WIDER question than `canDepositEvent`.
   *
   * `canDepositEvent` means "may deposit on ANOTHER association" - a BDE holder of
   * VALIDATE_EVENTS. Gating the button on it sent everyone else to their association's page to do
   * a thing the server would have accepted here: `POST :id/events` asks for PROPOSE_EVENT on `:id`
   * and nothing more, and the association section has always posted exactly that request. So the
   * button was hiding a permission the user already had (user, 2026-09-16).
   */
  const canCreateEvent = $derived(canDepositEvent || proposeAssocIds.size > 0);

  /**
   * The associations the picker may offer - everyone's, or only the user's own.
   *
   * A proposer may create FOR their own associations and no others, so the list is narrowed here
   * rather than left whole and refused by the server. A platform admin sees the ones they are
   * seated in (elevation, 2026-12-24) and a BDE validator those its spaces reach, which is what that grant is.
   */
  const depositableAssociations = $derived(
    associations.filter(
      (a) => proposeAssocIds.has(a.id) || (canDepositEvent && validatedAssocIds.has(a.id))
    )
  );

  let depositModalOpen = $state(false);
  let depositValues = $state<EventFormValues>(blankEventFormValues());
  /** Non-null when the modal is editing an existing event instead of depositing a new one. */
  let editingEventId = $state<string | null>(null);
  /** The update payload the open edit form started from: what an owed edit is diffed against. */
  let seedUpdate: UpdateAssociationCalendarEventPayload = {};
  /** Owning association of the event being edited, shown read-only (an event never changes owner). */
  let editingOwnerName = $state('');

  /**
   * This surface chooses WHO an event belongs to, and nothing else. `kind`, a linked form and the
   * poster are the association's own to decide, and a capability left unset is what keeps them out
   * of the payload rather than a comment asking the next reader to remember.
   */
  /**
   * WHAT THIS SURFACE MAY DECIDE - and it was granting itself the least of the three.
   *
   * `canSetKind` follows `mayValidateFor(target)`, which is exactly `mayValidate` on the server
   * (`assertMayDecideKind`): a global admin, or VALIDATE_EVENTS in the BDE governing the TARGET
   * association (WP6c step 2). Anyone else reaching this form for that target would be refused the
   * field - so it is not offered, rather than offered and refused.
   *
   * `canLinkForm` needs the forms of the TARGET association, and `GET :id/link-candidates` wants
   * `PROPOSE_EVENT` on that association. That is knowable here, from the list already loaded, so
   * the control appears only where the request would succeed instead of being sent to find out.
   */
  /** The association the event is filed in the name of (or belongs to, when editing). */
  const reachOwner = $derived(associations.find((a) => a.id === depositValues.targetAssociationId));

  const capabilities = $derived({
    canTargetAnotherAssociation: depositableAssociations.length > 1,
    canSetKind: mayValidateFor(depositValues.targetAssociationId),
    // The form link is the organiser's (D39, E2): an unknown or partner side offers no picker, whose
    // change `toUpdatePayload` would silently drop.
    canLinkForm:
      mayLinkFormOn(depositValues.targetAssociationId) && depositValues.writeSide === 'organiser',
    // NEUTRAL ("Campus", owner 2026-11-08): the target is a BDE and the viewer manages its agenda -
    // files its events or validates them - which is what the server checks (`event-presentation.ts`).
    canSetPresentation: mayPresentNeutralOn(depositValues.targetAssociationId),
    // AN INSTITUTION'S EVENT CHOOSES ITS REACH (owner, 2026-11-13): "Au nom de" is an institution.
    canSetReach: institutionReachOffered(reachOwner?.type),
  });

  /** Whether the viewer may file a neutral event on `associationId`: a BDE whose agenda they manage. */
  function mayPresentNeutralOn(associationId: string): boolean {
    if (!associationId) return false;
    const target = associations.find((a) => a.id === associationId);
    if (!target?.isBDE) return false;
    return mayValidateFor(associationId) || proposeAssocIds.has(associationId);
  }

  /** Whether the viewer may list - and therefore link - the forms of `associationId`. */
  function mayLinkFormOn(associationId: string): boolean {
    if (!associationId) return false;
    return proposeAssocIds.has(associationId);
  }

  /**
   * The target's forms, refetched when the target changes: the picker is per-association, and this
   * surface is the one that can move an event from one association to another mid-form.
   */
  let linkCandidates = $state<{ id: string; title: string }[] | null>(null);
  let linkCandidatesFor = $state('');

  async function ensureLinkCandidates(associationId: string) {
    if (linkCandidatesFor === associationId) return;
    linkCandidatesFor = associationId;
    linkCandidates = null;
    if (!mayLinkFormOn(associationId)) return;
    try {
      const loaded = await listAssociationLinkCandidates(associationId);
      if (linkCandidatesFor === associationId) linkCandidates = loaded.forms;
    } catch (e) {
      // The right was checked before the call, so a refusal here is the transport or a rule that
      // moved - either way the picker is empty and the reason must not vanish with it.
      Log.d('calendar', 'link candidates failed', e);
    }
  }

  // The target is chosen inside the modal, so the candidate list follows the VALUE rather than the
  // opening: picking another association mid-form must repopulate the picker under it.
  $effect(() => {
    if (depositModalOpen) void ensureLinkCandidates(depositValues.targetAssociationId);
  });

  /**
   * The poster, on the same terms as the association's own page. It addresses an existing row, so
   * the owning association is the event's - `targetAssociationId` holds it while editing.
   */
  const poster = createEventPoster({
    associationId: () => depositValues.targetAssociationId,
    eventId: () => editingEventId,
    onChanged: () => agenda.reload(),
  });

  function openDeposit(day: number | null = agenda.selectedDay) {
    Log.d(`calendar.deposit: opened${day === null ? '' : ` on day ${day}`}`);
    editingEventId = null;
    editingOwnerName = '';
    depositValues = {
      // The square the user clicked seeds the date - see `blankEventFormValues`.
      ...blankEventFormValues(daySquareDate(agenda.focusDate, day)),
      // The month filter seeds the target only when the user may post there; otherwise the first
      // association they may post on does, so the form never opens aimed at a refusal.
      targetAssociationId: depositableAssociations.some((a) => a.id === filterAssociationId)
        ? filterAssociationId
        : (depositableAssociations[0]?.id ?? ''),
    };
    poster.set(null);
    depositModalOpen = true;
  }

  async function openEditEvent(ev: AssociationCalendarFeedEvent) {
    editingEventId = ev.id;
    editingOwnerName = ev.associationName;
    // Routed through the association that holds the right (`rewriteRouteOf`): the saving and the poster read it.
    const via = rewriteRouteOf(ev, proposeAssocIds) ?? ev.associationId;
    depositValues = { ...eventFormValuesFrom(ev), targetAssociationId: via };
    seedUpdate = toUpdatePayload(depositValues, capabilities);
    poster.set(ev.imageUrl ?? null);
    depositModalOpen = true;
    // D39: the co-organisers' states arrive after the form opens; the list stays unsent until they
    // do. Through the owning association - the route `submitEvent` saves through.
    const fields = await loadCoOrganiserFields(
      depositValues,
      () => listEventCoOrganisers(via, ev.id),
      () => getEventWriteSide(via, ev.id),
      () => getParticipationState(ev.id)
    );
    if (editingEventId === ev.id) {
      depositValues = { ...depositValues, ...fields };
      seedUpdate = toUpdatePayload(depositValues, capabilities);
    }
  }

  /**
   * The endpoint, which is the ONE thing this surface decides that the association's page does not.
   * Validation, the saving flag and the sentence a refusal reads as belong to the modal.
   */
  async function submitEvent(values: EventFormValues) {
    const target = values.targetAssociationId;
    if (editingEventId) {
      // The event keeps its owner, so the URL :id is the owning association.
      await saveEventEdit(
        currentUserId(),
        target,
        editingEventId,
        toUpdatePayload(values, capabilities),
        seedUpdate,
        values.title
      );
    } else {
      // Proposer (a platform admin once seated): posts directly on the target association. BDE validator: posts through
      // their BDE association with targetAssocId toward the target. Both land `pending`.
      // WHOSE :id CARRIES THE RIGHT, which is the whole of the choice. `POST :id/events` asks for
      // PROPOSE_EVENT on `:id`, so a proposer, a seated admin included, posts straight at the target.
      // A validator holds nothing on the target and posts through their BDE association instead,
      // which is the only case `targetAssocId` is read from (`associations.service.ts`). Keying
      // this on `isGlobalAdmin()` alone sent a proposer's event to `''`.
      const postsOnTarget = proposeAssocIds.has(target);
      const urlAssocId = postsOnTarget ? target : depositAuthorityAssoId;
      await createAssociationCalendarEvent(urlAssocId, {
        ...toCreatePayload(values, capabilities),
        ...(postsOnTarget ? {} : { targetAssocId: target }),
      });
    }
    depositModalOpen = false;
    agenda.detailEvent = null;
    await agenda.reload();
  }

  const downloadItems = $derived(
    downloadSections(
      published.sheets,
      new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric' }).format(
        agenda.focusDate
      ),
      canExportPdf
    )
  );

  /** One entry of either menu: closes it, then acts. */
  function onActionSelect(key: string) {
    Log.d('calendar.menu: select', { key });
    moreMenu.close();
    downloadMenu.close();
    const action = parseActionKey(key);
    if (action.kind === 'subscribe') {
      showSubscribeModal = true;
    } else if (action.kind === 'export') {
      void goto(resolve(internalPath(exportHref)));
    } else if (action.kind === 'download') {
      const sheet = published.sheets.find((x) => x.id === action.sheetId);
      if (sheet) void published.download(sheet, action.format);
      else Log.w('calendar.menu: the sheet is gone', { key });
    } else {
      Log.w('calendar.menu: unknown entry', { key });
    }
  }

  const exportHref = $derived.by(() => {
    const monthKey = `${agenda.focusDate.getFullYear()}-${String(agenda.focusDate.getMonth() + 1).padStart(2, '0')}`;
    const parts = [`month=${encodeURIComponent(monthKey)}`];
    if (filterAssociationId) parts.push(`association=${encodeURIComponent(filterAssociationId)}`);
    return `/calendar/export?${parts.join('&')}`;
  });
</script>

<!--
  NO BACK LINK AND NO LOGO (user, 2026-09-09).

  The agenda is a top-level destination reached from the navigation, not a sub-page of
  `/associations`, so a back arrow to that route sent the reader somewhere they had not come from.
  The `CalendarDays` glyph beside the word "Agenda" (now "Evenements") went with it, along with the shop's and the
  dashboard's - the navigation already carries those icons.
-->
<PageContainer width="grid">
  <!-- THE SUBTITLE IS AN INSTRUCTION ABOUT THE POSTER, so a phone, which draws a list first, has none. -->
  <PageHeader
    title={m.calendar_heading()}
    subtitle={shape === 'phone' ? undefined : m.calendar_subtitle()}
  >
    {#snippet actions()}
      {#if canCreateEvent && shape !== 'phone'}
        <Button
          variant="bare"
          type="button"
          onclick={() => openDeposit()}
          {@attach fromAction(guideAnchor, () => 'calendar.deposit')}
          class="bg-accent text-on-accent hover:bg-accent-hover inline-flex max-w-full min-w-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-center text-sm font-bold shadow-sm transition-colors"
        >
          <CalendarPlus size={18} />
          {m.calendar_deposit_button()}
        </Button>
      {/if}
    {/snippet}
  </PageHeader>

  <div class="space-y-5">
    <!-- THE MONTH NAVIGATION, ONCE. The month's name is the poster's big title, the year beside it
         lighter; the arrows and "today" are quiet. -->
    {#snippet monthNav()}
      <div class="flex shrink-0 items-center gap-1.5">
        <h2
          class="text-text-main shrink-0 text-xl font-bold whitespace-nowrap capitalize sm:text-3xl"
        >
          {monthName}
          <span class="text-text-muted font-medium">{monthYear}</span>
        </h2>
        <Button
          variant="ghost"
          icon
          onclick={agenda.prevMonth}
          aria-label={m.calendar_prev_month()}
        >
          <ChevronLeft size={20} />
        </Button>
        <Button
          variant="ghost"
          icon
          onclick={agenda.nextMonth}
          aria-label={m.calendar_next_month()}
        >
          <ChevronRight size={20} />
        </Button>
        <Button variant="ghost" size="compact" class="text-accent-text" onclick={goToday}>
          {m.calendar_today_button()}
        </Button>
      </div>
    {/snippet}

    <!-- THE SPACE FILTER NARROWS THE VIEW AND NOTHING ELSE (owner, 2026-11-10), and exists only for a
         reader whose agenda reaches several spaces. A deep-linked association (`?association=`) has
         no menu, so it gets a way out instead. -->
    {#snippet spaceFilter()}
      {#if spaceOptions.length > 0 && !filterAssociationId}
        <Picker
          id="calendar-space-filter"
          value={spaceValue}
          options={spaceOptions}
          label={m.calendar_space_filter_label()}
          triggerClass="text-text-main hover:bg-cn-bg flex items-center justify-between gap-2 rounded-xl bg-(--cn-surface) px-3 py-2 text-left text-sm font-medium"
          onValueChange={onSpaceChange}
        />
      {/if}
      {#if filterAssociationId}
        <Button variant="secondary" onclick={clearAssociationFilter} class="max-w-full">
          {m.calendar_association_filter_active()}
        </Button>
      {/if}
    {/snippet}

    {#snippet associationList()}
      <AgendaAssociationList
        associations={listedAssociations}
        hidden={hiddenAssociations}
        onToggle={(id) => setHiddenAssociations(toggleHiddenAssociation(hiddenAssociations, id))}
        onShowAll={() => setHiddenAssociations(new Set())}
      />
    {/snippet}

    <!-- THE ACTIONS OF THE CALENDAR (owner, 2026-12-22): "Subscribe" and "Download" sit in the
         toolbar when there is room, drawn like the association filter beside them; only a phone,
         which has no room, folds them behind the "..." (with the association filter). Both
         surfaces draw ONE MenuList, so an entry is the same row everywhere. -->
    {#snippet moreMenuBody()}
      <div class="flex w-72 max-w-full flex-col gap-2">
        {#if shape === 'phone' && !filterAssociationId && associations.length > 0}
          <!-- Aligned on the MenuList rows below (12px text inset): the list keeps its own padding
               on the standalone filter, so the sheet insets it here instead. -->
          <div
            class="px-1 [&_[data-agenda-association-list]>div:first-child]:px-2"
            data-calendar-sheet-associations
          >
            {@render associationList()}
          </div>
        {/if}
        <MenuList
          sections={[subscribeSection(), ...downloadItems]}
          label={m.calendar_more_options()}
          onSelect={onActionSelect}
        />
      </div>
    {/snippet}

    {#snippet downloadMenuBody()}
      <div class="w-72 max-w-full">
        <MenuList
          sections={downloadItems}
          label={m.calendar_download_button()}
          onSelect={onActionSelect}
        />
      </div>
    {/snippet}

    {#snippet moreButton()}
      <div bind:this={moreMenu.anchor} class="relative">
        <Button
          variant="ghost"
          icon
          onclick={() => moreMenu.toggle()}
          aria-expanded={moreMenu.open}
          loading={published.downloading !== null}
          aria-label={m.calendar_more_options()}
        >
          <Ellipsis size={20} />
        </Button>
      </div>
    {/snippet}

    {#snippet moderateButton()}
      <AgendaModerateButton canModerate={canModerateAgenda} {pendingCount} />
    {/snippet}

    {#snippet toolbarActions()}
      {@render spaceFilter()}
      {#if shape !== 'phone' && !filterAssociationId && associations.length > 0}
        <div bind:this={assocMenu.anchor} class="relative">
          <Button
            variant={hiddenAssociations.size > 0 ? 'soft' : 'ghost'}
            size="compact"
            onclick={() => assocMenu.toggle()}
            aria-expanded={assocMenu.open}
            data-agenda-association-button
          >
            <Filter size={16} />
            {m.calendar_association_filter_button()}
          </Button>
        </div>
      {/if}
      {#if shape !== 'phone'}
        <Button
          variant="ghost"
          size="compact"
          onclick={() => (showSubscribeModal = true)}
          data-calendar-subscribe
        >
          <CalendarCheck size={16} />
          {m.calendar_subscribe_short()}
        </Button>
        {#if downloadItems.length > 0}
          <div bind:this={downloadMenu.anchor} class="relative">
            <Button
              variant="ghost"
              size="compact"
              onclick={() => downloadMenu.toggle()}
              aria-expanded={downloadMenu.open}
              loading={published.downloading !== null}
              data-calendar-download
            >
              <Download size={16} />
              {m.calendar_download_button()}
            </Button>
          </div>
        {/if}
      {/if}
      {#if shape === 'drawer'}
        <Button
          variant="ghost"
          size="compact"
          onclick={() => (drawerOpen = true)}
          data-agenda-drawer-button
        >
          <ListTodo size={16} />
          {m.calendar_upcoming_title()}
        </Button>
      {/if}
      {@render moderateButton()}
    {/snippet}

    {#snippet loadErrorBox()}
      <div class="bg-red-err/10 text-red-err rounded-xl p-4 text-sm">
        {agenda.loadError}
      </div>
    {/snippet}

    {#if shape === 'phone'}
      <!-- THE PHONE, LIST FIRST (owner, 2026-12-21): a week strip and the days to come, opening on
           today; the month poster is a sheet behind the month title. An event opens as a sheet.
           The space filter, which has a label of its own length, sits on a line of its own. -->
      {#if spaceOptions.length > 0 || filterAssociationId}
        <div class="flex min-w-0 flex-wrap items-center gap-2" data-agenda-phone-filter>
          {@render spaceFilter()}
        </div>
      {/if}
      {#if agenda.fromCopy}
        <SavedCopyNotice />
      {/if}
      {#if agenda.loadError && !agenda.rolling?.stalled}
        {@render loadErrorBox()}
      {:else if agenda.loading || !agenda.rolling}
        <div class="flex justify-center py-8">
          <div
            class="border-accent-icon h-6 w-6 animate-spin rounded-full border-4 border-t-transparent"
          ></div>
        </div>
      {:else}
        <AgendaPhone
          rolling={agenda.rolling}
          events={sortedEvents}
          onEventClick={agenda.openDetail}
        >
          {#snippet actions()}
            {@render moderateButton()}
            {@render moreButton()}
          {/snippet}
        </AgendaPhone>
      {/if}
      {#if canCreateEvent}
        <Button
          variant="bare"
          onclick={() => openDeposit()}
          aria-label={m.calendar_deposit_button()}
          class="bg-accent text-on-accent hover:bg-accent-hover fixed right-4 bottom-[calc(var(--bottom-nav-reserve)+1rem)] z-20 flex h-14 w-14 items-center justify-center rounded-full shadow-lg"
          data-agenda-fab
        >
          <Plus size={24} />
        </Button>
      {/if}
    {:else}
      <!-- ONE GRID OF THE PAGE: the poster, and the "A venir" column beside it when there is room
           (from AGENDA_COLUMN_MIN_WIDTH). The column is the only list; with none, a drawer. -->
      <div
        class="grid items-start gap-x-8 gap-y-4 {shape === 'column'
          ? 'grid-cols-[minmax(0,1fr)_20rem]'
          : 'grid-cols-1'}"
        data-agenda-shape={shape}
      >
        <div
          class="flex min-w-0 flex-wrap items-center justify-between gap-3 {shape === 'column'
            ? 'col-span-2'
            : ''}"
        >
          {@render monthNav()}
          <div class="flex flex-wrap items-center gap-1">{@render toolbarActions()}</div>
        </div>

        <div class="min-w-0 space-y-4">
          {#if agenda.fromCopy}
            <SavedCopyNotice />
          {/if}
          {#if agenda.loadError}
            {@render loadErrorBox()}
          {:else}
            <MonthCalendarGridRich
              focusDate={agenda.focusDate}
              events={sortedEvents}
              loading={agenda.loading}
              showTitle={false}
              bind:selectedDay={agenda.selectedDay}
              onEventClick={agenda.openDetail}
              onAddDay={canCreateEvent ? (day) => openDeposit(day) : undefined}
            />
            {#if !agenda.loading && sortedEvents.length === 0}
              <Card class="text-text-muted p-8 text-center text-sm">{m.calendar_empty()}</Card>
            {/if}
          {/if}
        </div>

        {#if shape === 'column'}
          <aside class="min-w-0" aria-label={m.calendar_upcoming_title()}>
            {#if agenda.detailEvent}
              <AgendaDetailPane
                event={agenda.detailEvent}
                canEdit={canEditDetailEvent}
                canDelete={canDeleteDetailEvent}
                onBack={closeDetail}
                onEdit={handleDetailEdit}
                onDelete={handleDetailDelete}
                onOccurrenceChanged={handleOccurrenceChanged}
              />
            {:else}
              <h2 class="text-text-main mb-3 px-1 text-lg font-bold">
                {m.calendar_upcoming_title()}
              </h2>
              <AgendaUpcoming
                events={sortedEvents}
                fromDay={upcomingFrom}
                toDay={monthEnd}
                onEventClick={agenda.openDetail}
                emptyText={m.calendar_upcoming_empty()}
              />
            {/if}
          </aside>
        {/if}
      </div>
    {/if}

    <!-- Below the column width the list, and an opened event, live in a drawer. -->
    <AgendaDrawer
      open={shape === 'drawer' && (drawerOpen || agenda.detailEvent !== null)}
      title={m.calendar_upcoming_title()}
      onClose={() => {
        drawerOpen = false;
        closeDetail();
      }}
    >
      {#if agenda.detailEvent}
        <AgendaDetailPane
          event={agenda.detailEvent}
          canEdit={canEditDetailEvent}
          canDelete={canDeleteDetailEvent}
          onBack={closeDetail}
          onEdit={handleDetailEdit}
          onDelete={handleDetailDelete}
          onOccurrenceChanged={handleOccurrenceChanged}
        />
      {:else}
        <AgendaUpcoming
          events={sortedEvents}
          fromDay={upcomingFrom}
          toDay={monthEnd}
          onEventClick={agenda.openDetail}
          emptyText={m.calendar_upcoming_empty()}
        />
      {/if}
    </AgendaDrawer>

    <!-- A PHONE OPENS AN EVENT AS A SHEET: the modal is one there (bottom-anchored). -->
    <CalendarEventDetailModal
      open={shape === 'phone' && agenda.detailEvent !== null}
      event={agenda.detailEvent}
      canEdit={canEditDetailEvent}
      canDelete={canDeleteDetailEvent}
      onClose={closeDetail}
      onEdit={handleDetailEdit}
      onDelete={handleDetailDelete}
      onOccurrenceChanged={handleOccurrenceChanged}
    />

    <FloatingSurface
      open={assocMenu.open}
      asSheet={assocMenu.asSheet}
      anchor={assocMenu.anchor}
      label={m.calendar_association_filter_title()}
      popoverWidth="content"
      onClose={(refocus) => assocMenu.close(refocus)}
    >
      {@render associationList()}
    </FloatingSurface>

    <FloatingSurface
      open={downloadMenu.open}
      asSheet={downloadMenu.asSheet}
      anchor={downloadMenu.anchor}
      label={m.calendar_download_button()}
      popoverWidth="content"
      onClose={(refocus) => downloadMenu.close(refocus)}
    >
      {@render downloadMenuBody()}
    </FloatingSurface>

    <FloatingSurface
      open={moreMenu.open}
      asSheet={moreMenu.asSheet}
      anchor={moreMenu.anchor}
      label={m.calendar_more_options()}
      popoverWidth="content"
      onClose={(refocus) => moreMenu.close(refocus)}
    >
      {@render moreMenuBody()}
    </FloatingSurface>

    <CalendarSubscribeModal
      open={showSubscribeModal}
      onClose={() => (showSubscribeModal = false)}
      icsUrl={calendarIcsUrl}
      signing={subscriptionLink.status}
      onAsk={subscriptionLink.ask}
      revokeStatus={subscriptionLink.revokeStatus}
      onRevoke={subscriptionLink.revoke}
      intro={m.calendar_subscribe_intro()}
    >
      {#snippet selector()}
        {#if !filterAssociationId}
          <AgendaSelectionFields
            selection={feedSelection}
            reader={feedReader}
            onChange={(next) => (feedSelection = next)}
          />
        {/if}
      {/snippet}
    </CalendarSubscribeModal>
  </div>
</PageContainer>

<EventFormModal
  open={depositModalOpen}
  heading={editingEventId ? m.asso_calendar_modal_edit_title() : m.calendar_deposit_modal_title()}
  note={
    editingEventId
      ? m.calendar_edit_owner_note({ association: editingOwnerName })
      : m.calendar_deposit_pending_note()
  }
  editing={!!editingEventId}
  bind:values={depositValues}
  {capabilities}
  associations={depositableAssociations}
  linkableForms={linkCandidates}
  poster={poster.controls}
  submitLabel={editingEventId ? m.common_save_button() : m.calendar_deposit_submit()}
  savingLabel={editingEventId ? m.asso_calendar_saving_label() : m.calendar_deposit_submitting()}
  onSubmit={submitEvent}
  ownerName={reachOwner?.name ?? editingOwnerName}
  onClose={() => (depositModalOpen = false)}
/>
