<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { intlLocale } from '$lib/utils/intlLocale';
  import Button from '$lib/components/ui/Button.svelte';
  import { resolve } from '$app/paths';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import PageHeader from '$lib/components/layout/PageHeader.svelte';
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { isGlobalAdmin, isAssociationSuperAdmin, fetchMyProfile } from '$lib/stores/user';
  import AgendaSelectionFields from '$lib/components/calendar/AgendaSelectionFields.svelte';
  import {
    defaultAgendaSelection,
    EMPTY_AGENDA_SELECTION,
    isAgendaSelected,
    type AgendaReader,
    type AgendaSelection,
  } from '$lib/calendar/agendaSelection';
  import { Log } from '$lib/utils/Log';
  import {
    listAggregatedCalendarFeed,
    ensureAssociationSuperAdmin,
    getMonthEditorState,
    listMonthSpaces,
    listSavedMonths,
    publishMonth,
    listMonthSheetEvents,
    saveMonthProject,
    unpublishMonth,
    type AssociationCalendarFeedEvent,
    type MonthEditorState,
    type MonthListItem,
    type MonthPhotoSource,
    type MonthSpace,
  } from '$lib/associations/api';
  import {
    buildPreviewInnerHtml,
    exportCalendarMonth,
    renderCalendarMonthFiles,
    DEFAULT_EXPORT_OPTIONS,
    VIGNETTE_MAX,
    SCRIM_MAX,
    CELL_BORDER_WIDTHS,
    CELL_BORDER_COLORS,
    BLUR_MAX_PX,
    CALENDAR_CONTAINER_HEIGHT,
    CALENDAR_CONTAINER_WIDTH,
    fileToDataUrl,
    type CalendarExportFormat,
    type CalendarExportOptions,
  } from '$lib/utils/calendarExport';
  import {
    absorbedSheetsLabel,
    dateOfMonthKey,
    eventsFingerprint,
    keyOfSpaces,
    monthKeyOf,
    monthSpaceLabel,
    monthSpacesLabel,
    monthWriteFailureText,
    photoSourceOf,
    publicationStaleness,
    sameSettings,
    settingsFingerprint,
    sheetSettingsOf,
    type PublicationStaleness,
    type SheetSettings,
  } from '$lib/calendar/monthProject';
  import {
    sheetPhotoDataUrl,
    uploadSheetMedia,
    type SheetMediaRef,
  } from '$lib/calendar/monthMedia';
  import { prepareQuestionImage, questionImageUploadError } from '$lib/forms/questionImage';
  import { uploadFailureText } from '$lib/utils/mediaRequestLimits';
  import {
    ChevronLeft,
    ChevronRight,
    FileDown,
    FileImage,
    ImagePlus,
    X,
    RotateCcw,
    Save,
    Send,
    CloudOff,
  } from '@lucide/svelte';
  import ColorPicker from '$lib/components/ui/ColorPicker.svelte';
  import { paletteFromImage } from '$lib/calendar/sheetPalette';
  // The sheet's two display faces, loaded by the ONE page that renders it. `calendarExport` is also
  // imported by the on-screen month grid, which draws neither of them and must not fetch them.
  import '@fontsource/leckerli-one/400.css';
  import '@fontsource/chewy/400.css';
  import { m } from '$lib/paraglide/messages';
  import { composerDropZone } from '$lib/utils/composerDropZone';
  import { showToast } from '$lib/stores/toast.svelte';
  import { showConfirm } from '$lib/stores/confirm.svelte';

  // ── Month navigation ─────────────────────────────────────────────
  let focusDate = $state(new Date());
  let year = $derived(focusDate.getFullYear());
  let month = $derived(focusDate.getMonth());
  const monthKey = $derived(monthKeyOf(focusDate));
  let filterAssociationId = $state('');

  const titleMonth = $derived(
    new Intl.DateTimeFormat(intlLocale(), {
      month: 'long',
      year: 'numeric',
    }).format(focusDate)
  );

  /** A month key as its reader names it: `novembre 2026`. */
  function monthName(key: string): string {
    const d = dateOfMonthKey(key);
    return d
      ? new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric' }).format(d)
      : key;
  }

  // ── Events ───────────────────────────────────────────────────────
  let events = $state<AssociationCalendarFeedEvent[]>([]);
  let loading = $state(false);

  /**
   * THE AGENDA IS ONE PER SELECTION (D40): the sheet is a campus's and/or a formation's, so the page
   * ALWAYS sends one. With spaces the caller manages ticked, the selection IS those spaces (one
   * saved month covers the ticked spaces, owner 2026-12-16); without one - a caller who manages no space -
   * the reader's own spaces by default, a required choice when they have none, and nothing is saved.
   * One association's sheet needs none: the association IS the selection.
   */
  let selection = $state<AgendaSelection>(EMPTY_AGENDA_SELECTION);
  /** Whose own campus and formations the selector offers (and nothing else, user 2026-10-06). */
  let reader = $state<AgendaReader | null>(null);

  function selectionChanged(next: AgendaSelection) {
    selection = next;
    void loadMonth();
  }

  /**
   * WHICH sheet the events on screen are - `spaces|month`, the spaces empty without any - or null
   * while none is loaded. The staleness check and the publish read it: between two months, or two
   * sets of spaces, the events on screen are not the target's.
   */
  let eventsTarget = $state<string | null>(null);
  /** Bumped by every events load, so a slower answer for a month left behind is dropped. */
  let eventsSeq = 0;

  /** The key `eventsTarget` compares: one set of spaces' one month. */
  function targetKey(spacesKey: string, month: string): string {
    return `${spacesKey}|${month}`;
  }

  /**
   * Loads the month: its project and its events. `adopt` (a month opened, not a space ticked) lets
   * the project's own spaces replace the ticked ones - all of them by default for a month never
   * saved - and reloads once if that changed the set.
   */
  async function loadMonth(adopt = true) {
    void loadProject(adopt);
    const seq = ++eventsSeq;
    const askedMonth = monthKeyOf(focusDate);
    // With spaces, the sheet is the SPACES' (review of #4342): the events their students are shown,
    // the same for every editor - never the editor's own agenda.
    const askedSpaces = projectMode ? [...ticked] : [];
    const askedSpace = keyOfSpaces(askedSpaces);
    if (!askedSpace && !filterAssociationId && !isAgendaSelected(selection)) {
      events = [];
      eventsTarget = null;
      loading = false;
      return;
    }
    loading = true;
    let found: AssociationCalendarFeedEvent[] = [];
    let loaded = false;
    try {
      const start = new Date(focusDate.getFullYear(), focusDate.getMonth(), 1, 0, 0, 0, 0);
      const end = new Date(focusDate.getFullYear(), focusDate.getMonth() + 1, 0, 23, 59, 59, 999);
      const range = { from: start.toISOString(), to: end.toISOString() };
      found =
        askedSpaces.length > 0
          ? await listMonthSheetEvents(askedSpaces, range)
          : await listAggregatedCalendarFeed({
              ...range,
              // A sheet draws EVERY session of a series, as the spaces branch above does.
              occurrences: true,
              associationId: filterAssociationId || undefined,
              campus: filterAssociationId ? undefined : selection.campus || undefined,
              formation: filterAssociationId ? undefined : selection.formation || undefined,
            });
      loaded = true;
    } catch (err) {
      Log.w('calendar.export: events load failed, sheet drawn empty', { month: askedMonth, err });
    }
    if (seq !== eventsSeq) return;
    events = found;
    // A failed load draws an empty sheet, never one the staleness check or a publish may use.
    eventsTarget = loaded ? targetKey(askedSpace, askedMonth) : null;
    loading = false;
  }

  /**
   * NOTHING MOVES WHILE A WRITE IS IN FLIGHT (review of #4342): a publish renders and uploads for
   * seconds, and the month it was asked for must stay the month on screen - so every navigation
   * waits for `busy` to clear, and its control is disabled meanwhile.
   */
  function prevMonth() {
    if (busy) return;
    focusDate = new Date(focusDate.getFullYear(), focusDate.getMonth() - 1, 1);
    void loadMonth();
  }

  function nextMonth() {
    if (busy) return;
    focusDate = new Date(focusDate.getFullYear(), focusDate.getMonth() + 1, 1);
    void loadMonth();
  }

  /** Opens a saved month from the list: the past is reopened as it was saved. */
  function openMonth(key: string) {
    if (busy) return;
    const d = dateOfMonthKey(key);
    if (!d) return;
    focusDate = d;
    void loadMonth();
  }

  // ── Export options ───────────────────────────────────────────────
  let opts = $state<Required<CalendarExportOptions>>({
    ...DEFAULT_EXPORT_OPTIONS,
    bgDataUrl: null,
  });

  /**
   * Back to the one starting point there is, keeping the uploaded background.
   *
   * THERE WERE THREE CURATED PRESETS HERE AND THEY ARE GONE (user, 2026-09-14: *"supprime tes
   * themes 'Rentree, Canari sombre, Minimal' par defaut, c'est juste moche et inutile"*), and the
   * twenty fine-grained pickers that replaced them went the same way on 2026-09-23 (*"ce truc la
   * est quand meme une vraie usine a gaz"*) - along with the header bar, the weekday bar and the
   * grid rules they were colouring. What composes a look now is the image, and the palette follows
   * it.
   */
  function resetOptions() {
    opts = { ...DEFAULT_EXPORT_OPTIONS, bgDataUrl: opts.bgDataUrl };
  }

  // ── The month as a saved project (owner, 2026-12-01) ─────────────
  /**
   * A MONTH IS SAVED, THEN PUBLISHED, ON THE CARTE'S MODEL (docs/wiki/frontend/modules/calendar.md,
   * "A month is a saved project, and publishing it freezes two files"). The controls above stay
   * page state until "Enregistrer"; opening a month never writes it ("Opening a project is not
   * editing it", carte-vie-asso.md), and nothing republishes by itself.
   */
  let spaces = $state<MonthSpace[]>([]);
  /** The spaces the month covers: every offered one by default (owner, 2026-12-16), never none. */
  let ticked = $state<string[]>([]);
  const tickedKey = $derived(keyOfSpaces(ticked));
  const projectMode = $derived(!filterAssociationId && ticked.length > 0);
  let monthState = $state<MonthEditorState<SheetSettings> | null>(null);
  let savedMonths = $state<MonthListItem[]>([]);
  /**
   * The photo the editor shows - its media reference - and the EARLIER month it is pre-filled from
   * when this month was never saved: a save then makes the server take that month's photo.
   */
  let photo = $state<{ ref: SheetMediaRef | null; fromMonth: string | null }>({
    ref: null,
    fromMonth: null,
  });
  /** The one write in flight: every action waits for none, so two never race. */
  let busy = $state<'photo' | 'save' | 'publish' | 'unpublish' | null>(null);
  /** What the published files are older than, or null while unknown or unpublished. */
  let staleness = $state<PublicationStaleness | null>(null);
  /** Bumped by every load, so an answer for a month the editor already left is dropped. */
  let loadSeq = 0;

  const project = $derived(monthState?.project ?? null);
  const publication = $derived(monthState?.publication ?? null);
  /**
   * Whether the month on screen IS the one the server state describes (review of #4342, M1): a
   * save or a publish acts on the state it read, so neither is offered between a navigation and
   * the load that answers it.
   */
  const onTarget = $derived(
    monthState !== null &&
      monthState.month === monthKey &&
      keyOfSpaces(monthState.spaces.map((s) => s.id)) === tickedKey
  );
  /**
   * A SAVED PHOTO THE SHEET ON SCREEN DOES NOT DRAW (review of #4342, M2): its decryption failed,
   * so publishing now would freeze a sheet without the photo the month says it has. Publishing is
   * refused, and the panel says why, until the photo is chosen again or removed.
   */
  const photoMissing = $derived(photo.ref !== null && opts.bgDataUrl === null);
  /** Whether the ticked spaces differ from the ones the saved project covers. */
  const spacesDiffer = $derived(
    project !== null &&
      keyOfSpaces(project.spaceIds.filter((id) => !sharedIds.has(id))) !== tickedKey
  );
  /** The spaces of the saved sheet the caller does not manage: kept by a save, never ticked here. */
  const sharedIds = $derived(new Set((monthState?.sharedSpaces ?? []).map((s) => s.id)));
  /** Whether what the editor shows differs from what the server holds for this month. */
  const dirty = $derived(
    projectMode &&
      monthState !== null &&
      (project === null ||
        spacesDiffer ||
        !sameSettings(sheetSettingsOf(opts), project.settings) ||
        (photo.ref?.mediaId ?? null) !== (project.photo?.mediaId ?? null))
  );

  /** Loads the caller's spaces and ticks every one: one publication covers them all by default. */
  async function loadSpaces() {
    try {
      spaces = await listMonthSpaces();
    } catch (err) {
      Log.w('calendar.export: month spaces unavailable, nothing can be saved', err);
      spaces = [];
    }
    ticked = spaces.map((s) => s.id).sort();
    Log.d('calendar.export: month spaces', { count: spaces.length });
  }

  /** Ticks or unticks one space; the last ticked one stays (a sheet covers at least one). */
  function toggleSpace(id: string, box: HTMLInputElement) {
    if (busy) {
      box.checked = ticked.includes(id);
      return;
    }
    const next = ticked.includes(id) ? ticked.filter((t) => t !== id) : [...ticked, id];
    if (next.length === 0) {
      Log.d('calendar.export: the last ticked space stays', { id });
      // The native box already flipped: put it back, the state did not change.
      box.checked = true;
      return;
    }
    ticked = next.sort();
    Log.d('calendar.export: spaces ticked', { count: ticked.length });
    void loadMonth(false);
  }

  function tickAllSpaces() {
    if (busy) return;
    ticked = spaces.map((s) => s.id).sort();
    void loadMonth(false);
  }

  /** Loads the month's project (or its pre-fill) into the controls, and the list of saved months. */
  async function loadProject(adopt: boolean) {
    if (!projectMode) return;
    const seq = ++loadSeq;
    const [askedSpaces, askedMonth] = [[...ticked], monthKey];
    try {
      const [state, months] = await Promise.all([
        getMonthEditorState<SheetSettings>(askedSpaces, askedMonth),
        listSavedMonths(askedSpaces),
      ]);
      if (seq !== loadSeq) return;
      savedMonths = months;
      await applyLoadedState(state, seq);
      if (seq === loadSeq && adopt) adoptSpacesOf(state, askedSpaces);
    } catch (err) {
      Log.w('calendar.export: month load failed', { month: askedMonth, err });
      if (seq === loadSeq) showToast(m.calendar_month_load_failed(), 'error');
    }
  }

  /**
   * A month OPENED takes the spaces its project covers (the ones the caller manages), or every
   * offered space when it was never saved, and reloads once when that changes the ticked set: the
   * events on screen are the new set's. The reload does not adopt, so this cannot loop.
   */
  function adoptSpacesOf(state: MonthEditorState<SheetSettings>, asked: string[]) {
    const offered = new Set(spaces.map((s) => s.id));
    const wanted = state.project
      ? state.project.spaceIds.filter((id) => offered.has(id))
      : [...offered];
    if (wanted.length === 0 || keyOfSpaces(wanted) === keyOfSpaces(asked)) return;
    Log.d('calendar.export: the month opens on its own spaces', {
      month: state.month,
      count: wanted.length,
    });
    ticked = wanted.sort();
    void loadMonth(false);
  }

  /** Puts a freshly OPENED month into the controls: its own state, else its pre-fill, else defaults. */
  async function applyLoadedState(state: MonthEditorState<SheetSettings>, seq: number) {
    const source = state.project ?? state.prefill;
    const nextPhoto = {
      ref: source?.photo ?? null,
      fromMonth: state.project ? null : (state.prefill?.month ?? null),
    };
    let bgDataUrl: string | null = null;
    let photoFailed = false;
    if (nextPhoto.ref) {
      try {
        bgDataUrl = await sheetPhotoDataUrl(nextPhoto.ref);
      } catch (err) {
        photoFailed = true;
        console.error(
          `[calendar.export] the photo of ${state.month} could not be decrypted - publishing is refused until it is replaced or removed:`,
          { mediaId: nextPhoto.ref.mediaId, err }
        );
      }
    }
    // Only the load still asked for, and only for the month and spaces still on screen.
    if (
      seq !== loadSeq ||
      state.month !== monthKey ||
      keyOfSpaces(state.spaces.map((s) => s.id)) !== tickedKey
    ) {
      return;
    }
    monthState = state;
    photo = nextPhoto;
    opts = { ...DEFAULT_EXPORT_OPTIONS, ...source?.settings, bgDataUrl };
    if (photoFailed) showToast(m.calendar_month_photo_load_failed(), 'error');
    Log.d('calendar.export: month opened', {
      month: state.month,
      saved: !!state.project,
      prefilledFrom: nextPhoto.fromMonth,
      published: !!state.publication,
      photoFailed,
    });
  }

  /**
   * Takes the server's answer to a WRITE. The list of saved months follows it whatever is on
   * screen; the controls take it only when it IS the month and spaces on screen - a write that
   * answers after the editor moved never puts the old month into the new one (review of #4342).
   */
  function applyWrittenState(state: MonthEditorState<SheetSettings>) {
    if (keyOfSpaces(state.spaces.map((s) => s.id)) !== tickedKey) {
      Log.w('calendar.export: a write answered for spaces no longer on screen, dropped', {
        month: state.month,
      });
      return;
    }
    const known = savedMonths.find((s) => s.month === state.month);
    const publishedAt = state.publication?.publishedAt ?? null;
    savedMonths = known
      ? savedMonths.map((s) => (s.month === state.month ? { ...s, publishedAt } : s))
      : [...savedMonths, { month: state.month, publishedAt }].sort((a, b) =>
          b.month.localeCompare(a.month)
        );
    if (state.month !== monthKey) {
      Log.w('calendar.export: a write answered for a month no longer on screen, list only', {
        month: state.month,
        onScreen: monthKey,
      });
      return;
    }
    monthState = state;
    photo = { ref: state.project?.photo ?? null, fromMonth: null };
  }

  /** Bumped by every staleness computation, so an older one finishing late is dropped. */
  let stalenessSeq = 0;

  /**
   * Recomputes whether the published files are older than the SAVED settings or the LIVE events,
   * when either settles - never on a slider frame (the carte's rule). Only when the events on screen
   * are THIS month's: between two months the comparison would name a difference that is not there.
   */
  async function refreshStaleness() {
    const seq = ++stalenessSeq;
    const pub = monthState?.publication;
    const saved = monthState?.project;
    const month = monthState?.month;
    const target = monthState
      ? targetKey(keyOfSpaces(monthState.spaces.map((s) => s.id)), monthState.month)
      : null;
    if (!pub || !saved || !month || loading || target !== eventsTarget) {
      staleness = null;
      return;
    }
    const [s, e] = await Promise.all([
      settingsFingerprint(saved.settings, saved.photo?.mediaId ?? null),
      eventsFingerprint(month, events),
    ]);
    if (seq !== stalenessSeq) return;
    staleness = publicationStaleness(pub, { settingsFingerprint: s, eventsFingerprint: e });
    Log.d('calendar.export: publication staleness', { month, ...staleness });
  }

  /**
   * The notice is re-read when what it compares SETTLES: the month's state after a load or a write,
   * and the events once their load ends (`refreshStaleness` reads both before its first await, so
   * this effect tracks them). Never on a slider frame: the controls are not the saved settings.
   */
  $effect(() => {
    void refreshStaleness();
  });

  /** What the server holds for this month, in one line. */
  const projectStatus = $derived.by(() => {
    if (busy === 'photo') return m.calendar_month_photo_saving();
    if (!project) {
      return monthState?.prefill
        ? m.calendar_month_prefilled_from({ month: monthName(monthState.prefill.month) })
        : m.calendar_month_not_saved();
    }
    return dirty ? m.calendar_month_unsaved() : m.calendar_month_saved();
  });

  /** When the live sheet was published, as its reader says a date. */
  const publishedOn = $derived(
    publication
      ? new Intl.DateTimeFormat(intlLocale(), { dateStyle: 'long', timeStyle: 'short' }).format(
          new Date(publication.publishedAt)
        )
      : ''
  );

  /** One set of spaces' one month: what a write is about, fixed when it is asked. */
  interface MonthTarget {
    spaceIds: string[];
    month: string;
  }

  /**
   * Saves `target` with `settings` and the photo `source` names, and answers the server's state -
   * null when the save did not reach it (a toast already said so).
   */
  async function saveMonth(
    target: MonthTarget,
    settings: SheetSettings,
    source: MonthPhotoSource
  ): Promise<MonthEditorState<SheetSettings> | null> {
    try {
      const state = await saveMonthProject<SheetSettings>(
        target.spaceIds,
        target.month,
        settings,
        source
      );
      applyWrittenState(state);
      Log.d('calendar.export: month saved', { month: target.month, photoSource: source });
      return state;
    } catch (err) {
      Log.w('calendar.export: month save failed', { month: target.month, err });
      showToast(monthWriteFailureText(err, m.calendar_month_save_failed()), 'error');
      return null;
    }
  }

  /** The photo source of a save, from what the editor shows. */
  function editorPhotoSource(): MonthPhotoSource {
    return photoSourceOf({ mediaId: photo.ref?.mediaId ?? null, fromMonth: photo.fromMonth });
  }

  async function handleSave() {
    if (busy || !projectMode || !onTarget) return;
    busy = 'save';
    try {
      const target = { spaceIds: [...ticked], month: monthKey };
      if (await saveMonth(target, sheetSettingsOf(opts), editorPhotoSource())) {
        showToast(m.calendar_month_saved_toast(), 'info');
      }
    } finally {
      busy = null;
    }
  }

  /**
   * PUBLISHING SAVES FIRST, THEN FREEZES TWO FILES: the PDF and the PNG rendered once from what was
   * just saved and the space's events, encrypted and uploaded to the media service, then cited by
   * one small commit - so what readers download is exactly what was validated, and reopening the
   * month reproduces it. A failed save abandons the publish.
   *
   * EVERYTHING IT USES IS READ AT THE CLICK (review of #4342, M1): the space, the month, the events
   * and the options are a snapshot, and nothing after an await reads the page again - the render
   * and the uploads take seconds, and what they freeze is what was on screen when it was asked.
   */
  async function handlePublish() {
    // Only the events of THIS month of THIS space, loaded: a failed or late load would freeze a
    // wrong sheet.
    if (busy || !projectMode || !onTarget || eventsTarget !== targetKey(tickedKey, monthKey))
      return;
    const snap = {
      target: { spaceIds: [...ticked], month: monthKey },
      focusDate: new Date(focusDate),
      events: $state.snapshot(events) as AssociationCalendarFeedEvent[],
      opts: $state.snapshot(opts) as Required<CalendarExportOptions>,
      photoSource: editorPhotoSource(),
      photoRef: photo.ref,
      saved: monthState?.project ?? null,
      dirty,
    };
    if (snap.photoRef && !snap.opts.bgDataUrl) {
      console.error(
        `[calendar.export] publish of ${snap.target.month} refused: its saved photo is not drawn on the sheet`,
        { mediaId: snap.photoRef.mediaId }
      );
      showToast(m.calendar_month_photo_load_failed(), 'error');
      return;
    }
    busy = 'publish';
    try {
      let saved = snap.saved;
      if (snap.dirty) {
        const state = await saveMonth(snap.target, sheetSettingsOf(snap.opts), snap.photoSource);
        if (!state) return;
        saved = state.project;
      }
      if (!saved) return;
      const files = await renderCalendarMonthFiles(snap.events, snap.focusDate, snap.opts);
      const name = `canari-agenda-${snap.target.month}`;
      const [pdf, png, s, e] = await Promise.all([
        uploadSheetMedia(files.pdf, `${name}.pdf`, 'application/pdf'),
        uploadSheetMedia(files.png, `${name}.png`, 'image/png'),
        settingsFingerprint(saved.settings, saved.photo?.mediaId ?? null),
        eventsFingerprint(snap.target.month, snap.events),
      ]);
      const state = await publishMonth<SheetSettings>(
        snap.target.spaceIds,
        snap.target.month,
        { pdf, png },
        { settingsFingerprint: s, eventsFingerprint: e }
      );
      applyWrittenState(state);
      Log.i('calendar.export: month published', {
        month: snap.target.month,
        pdfBytes: files.pdf.size,
        pngBytes: files.png.size,
      });
      showToast(m.calendar_month_published_toast(), 'info');
    } catch (err) {
      Log.w('calendar.export: month publish failed', { month: snap.target.month, err });
      showToast(
        monthWriteFailureText(err, uploadFailureText(err, m.calendar_month_publish_failed())),
        'error'
      );
    } finally {
      busy = null;
    }
  }

  async function handleUnpublish() {
    if (busy || !projectMode || !onTarget) return;
    const target = { spaceIds: [...ticked], month: monthKey };
    const confirmed = await showConfirm(
      m.calendar_month_unpublish_confirm({ month: monthName(target.month) }),
      { danger: true, confirmLabel: m.calendar_month_unpublish() }
    );
    if (!confirmed || busy) return;
    busy = 'unpublish';
    try {
      applyWrittenState(await unpublishMonth<SheetSettings>(target.spaceIds, target.month));
      Log.i('calendar.export: month unpublished', { month: target.month });
    } catch (err) {
      Log.w('calendar.export: month unpublish failed', { month: target.month, err });
      showToast(monthWriteFailureText(err, m.calendar_month_unpublish_failed()), 'error');
    } finally {
      busy = null;
    }
  }

  /**
   * A new background re-derives the three colours, because a palette that outlived its image is the
   * thing this page existed to make somebody fix by hand.
   *
   * It does NOT re-derive on a reset: a reset is a request for the defaults, and silently putting
   * the picture's colours back would make the button do nothing visible.
   *
   * WITH A SPACE, CHOOSING A PHOTO SAVES THE MONTH: the picture is encrypted and uploaded to the
   * media service (never a data URL in the project), and the month is saved citing it and the
   * colours just derived - the save claims it for the spaces.
   */
  async function handleBgChange(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0] ?? null;
    input.value = '';
    await takeBackground(file);
  }

  /** True while an image is dragged over the background chooser. */
  let bgDropActive = $state(false);

  /** ONE background photo, picked or dropped: the same preparation and the same save. */
  async function takeBackground(file: File | null) {
    if (!file || busy) return;
    if (!file.type.startsWith('image/')) {
      Log.d('CALENDAR-EXPORT', `background refused: ${file.type || 'untyped'} is not an image`);
      return;
    }
    if (!projectMode) {
      const dataUrl = await fileToDataUrl(file);
      opts.bgDataUrl = dataUrl;
      const palette = await paletteFromImage(dataUrl);
      if (palette) opts = { ...opts, ...palette };
      return;
    }
    if (!onTarget) return;
    const target = { spaceIds: [...ticked], month: monthKey };
    busy = 'photo';
    try {
      const prepared = await prepareQuestionImage(file);
      const dataUrl = await fileToDataUrl(prepared);
      const palette = await paletteFromImage(dataUrl);
      const next = { ...opts, ...palette, bgDataUrl: dataUrl };
      const ref = await uploadSheetMedia(prepared, prepared.name || 'photo');
      const state = await saveMonth(target, sheetSettingsOf(next), { upload: ref });
      if (
        state &&
        keyOfSpaces(state.spaces.map((s) => s.id)) === tickedKey &&
        state.month === monthKey
      ) {
        opts = next;
      }
      Log.d('calendar.export: month photo set', { month: target.month, saved: !!state });
    } catch (err) {
      Log.w('calendar.export: month photo failed', { month: target.month, err });
      showToast(questionImageUploadError(err), 'error');
    } finally {
      busy = null;
    }
  }

  /** Drops the photo from what the editor shows; with a space, the next save drops it too. */
  function clearBg() {
    opts.bgDataUrl = null;
    photo = { ref: null, fromMonth: null };
  }

  // ── Live preview ─────────────────────────────────────────────────
  // Rendered in-document (not an iframe) so it uses the app's real fonts and matches the export.
  let previewHtml = $derived(buildPreviewInnerHtml(events, year, month, opts));
  let previewContainerWidth = $state(0);
  let previewScale = $derived(
    previewContainerWidth > 0 ? previewContainerWidth / CALENDAR_CONTAINER_WIDTH : 0
  );

  // ── Cell border ──────────────────────────────────────────────────
  /** The label of each frame width and ink, in the order the constants list them. */
  const borderWidthLabel = {
    0: m.calendar_export_border_none,
    1: m.calendar_export_border_thin,
    2: m.calendar_export_border_medium,
    3: m.calendar_export_border_thick,
  } as const;
  const borderColorLabel = {
    dark: m.calendar_export_border_dark,
    light: m.calendar_export_border_light,
  } as const;

  // ── PDF / PNG export ─────────────────────────────────────────────
  /** The format being generated, or null. One at a time: both rasterise the same offscreen sheet. */
  let exporting = $state<CalendarExportFormat | null>(null);

  /**
   * Saves the month as `format`. Both formats go through the ONE render path in
   * `exportCalendarMonth`, so the PNG is the PDF's sheet, never a second layout.
   */
  async function handleExport(format: CalendarExportFormat) {
    if (exporting) return;
    exporting = format;
    try {
      await exportCalendarMonth(events, focusDate, opts, format);
    } catch (err) {
      Log.d('calendar.export: generation failed', { format, err });
      showToast(m.common_download_failed(), 'error');
    } finally {
      exporting = null;
    }
  }

  /**
   * WHO MAY BUILD AN AGENDA PDF - OR ITS PNG, THE SAME SHEET BEHIND THE SAME GATE (user, 2026-09-14: *"Exporter le calendrier en pdf ne doit etre
   * possible que pour les admins (systeme ou BDE)"*).
   *
   * `null` until the answer is known, which is NOT the same as `false`: drawing the tool and then
   * yanking it, or flashing a refusal at an admin whose membership request has not landed yet, are
   * both the page answering a question it cannot answer. The two tiers resolve exactly as `/admin`
   * resolves them - the synchronous flag first, then ONE membership request for the BDE half, warm
   * already if the layout asked before us.
   *
   * THIS IS A UI GATE AND IT IS NOT THE ONLY THING THAT MATTERS. The month itself comes from
   * `listAggregatedCalendarFeed`, the same public feed `/calendar` draws, so this takes a TOOL out
   * of a non-admin's reach rather than data they could not already read. Saving and publishing a
   * month are judged by the server, per space (`calendar-months.service.ts`).
   */
  let mayExport = $state<boolean | null>(null);

  // ── Init ─────────────────────────────────────────────────────────
  onMount(async () => {
    if (isGlobalAdmin() || isAssociationSuperAdmin()) {
      mayExport = true;
    } else {
      mayExport = await ensureAssociationSuperAdmin().catch(() => false);
      if (!mayExport) {
        await goto(resolve('/calendar'));
        return;
      }
    }
    filterAssociationId = page.url.searchParams.get('association')?.trim() ?? '';
    const monthParam = page.url.searchParams.get('month');
    if (monthParam) {
      const d = dateOfMonthKey(monthParam);
      if (d) focusDate = d;
    }
    if (!filterAssociationId) await loadSpaces();
    if (!projectMode) {
      try {
        reader = await fetchMyProfile();
        selection = defaultAgendaSelection(reader);
      } catch (err) {
        Log.d('calendar.export: profile unavailable, the selection stays a required choice', err);
      }
    }
    void loadMonth();
  });

  const backHref = $derived(
    filterAssociationId
      ? `/calendar?association=${encodeURIComponent(filterAssociationId)}`
      : '/calendar'
  );

  /** The publish button's words: a first publication, or an update of what is live. */
  const publishLabel = $derived(
    busy === 'publish'
      ? m.calendar_month_publishing()
      : publication
        ? m.calendar_month_republish()
        : m.calendar_month_publish()
  );
</script>

<!-- `grid` AND NOT `tool`, because what this page is mostly showing is A MONTH - the case
     `pageWidth.ts` names for that value, and the width `/calendar` itself already takes. The
     preview is a 1080px PDF page: at the 1024px tool measure its column was 616px and the month
     was rendered at 57%, which is a thumbnail of the thing the page exists to let you check. -->
<PageContainer width="grid">
  <PageHeader title={m.calendar_export_title()} {backHref} backLabel={m.calendar_export_back()} />

  <!--
    NOTHING IS DRAWN UNTIL THE ANSWER IS KNOWN. `mayExport` is `null` while the BDE half is in
    flight, and a non-admin is sent to `/calendar` instead - so this branch is the one that keeps
    the tool from existing for the fraction of a second before the redirect lands.
  -->
  {#if mayExport}
    <div class="space-y-6">
      <!-- `minmax(0,1fr)` AND NOT `1fr`, WHICH IS THE WHOLE OF THE OVERFLOW BUG (user, 2026-09-10:
         *"je suis trop large (et en plus il y a une marge inutile a gauche)"*).
         A grid track written `1fr` is `minmax(auto,1fr)`, and `auto` as a MINIMUM means the track
         may not shrink below its content's min-content width. The preview's inner element is a
         hard `width: 1080px` (`CALENDAR_CONTAINER_WIDTH`) - a PDF page is a fixed size - and the
         `transform: scale()` that shrinks it on screen does not change its LAYOUT size, so the
         track's floor was 1080 + the card's padding = 1114px, measured. The row therefore
         demanded 360 + 24 + 1114 = 1498px inside a 1024px column and simply stuck out of it,
         which is BOTH halves of the report at once: the page column is centred, so the part that
         fits looks pushed right and leaves a margin on the left while the rest runs off the
         right. `minmax(0,...)` says the track may be as narrow as the layout needs; the wrapper's
         `overflow: hidden` was already there to clip what the scale leaves over, and
         `previewScale` recomputes off `bind:clientWidth`, so the preview simply resizes. -->
      <div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
        <!-- ── Settings panel ── -->
        <div
          class="border-cn-border bg-cn-surface space-y-5 rounded-2xl border p-5 shadow-sm lg:sticky lg:top-4"
        >
          {#if projectMode}
            <!-- One month covers the spaces ticked here (owner, 2026-12-16), every one the caller
                 manages ticked by default, and is published ONCE for all of them. -->
            <fieldset class="space-y-2" data-testid="month-spaces">
              <legend class="text-text-muted text-xs font-bold">
                {m.calendar_month_spaces_label()}
              </legend>
              {#each spaces as sp (sp.id)}
                <label class="text-text-main flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    class="accent-cn-primary size-4"
                    data-testid="month-space-{sp.id}"
                    checked={ticked.includes(sp.id)}
                    disabled={busy !== null}
                    onchange={(e) => toggleSpace(sp.id, e.currentTarget)}
                  />
                  {monthSpaceLabel(sp)}
                </label>
              {/each}
              {#if spaces.length > 1}
                <p class="text-text-muted text-xs">{m.calendar_month_spaces_hint()}</p>
                {#if ticked.length < spaces.length}
                  <Button
                    variant="secondary"
                    size="compact"
                    data-testid="month-spaces-all"
                    onclick={tickAllSpaces}
                    disabled={busy !== null}
                  >
                    {m.calendar_month_spaces_all()}
                  </Button>
                {/if}
              {/if}
              {#if (monthState?.sharedSpaces.length ?? 0) > 0 && onTarget}
                <p class="text-text-muted text-xs" data-testid="month-shared">
                  {m.calendar_month_shared_spaces({
                    spaces: monthSpacesLabel(monthState?.sharedSpaces ?? []),
                  })}
                </p>
              {/if}
              {#if (monthState?.absorbed.length ?? 0) > 0 && onTarget}
                <p class="text-amber-warn-text text-xs font-semibold" data-testid="month-absorbs">
                  {m.calendar_month_absorbs_warning({
                    count: monthState?.absorbed.length ?? 0,
                    sheets: absorbedSheetsLabel(monthState?.absorbed ?? []),
                  })}
                </p>
              {/if}
            </fieldset>
            <hr class="border-cn-border/60" />
          {:else if !filterAssociationId}
            <AgendaSelectionFields {selection} {reader} onChange={selectionChanged} />
            <hr class="border-cn-border/60" />
          {/if}

          <!-- Month navigation -->
          <div>
            <p class="text-text-muted mb-2 text-xs font-bold">
              {m.calendar_export_month_label()}
            </p>
            <div class="flex items-center gap-2">
              <Button
                variant="bare"
                type="button"
                onclick={prevMonth}
                disabled={busy !== null}
                class="ui-icon-button border-cn-border text-text-main hover:bg-cn-bg rounded-xl border transition-colors"
                aria-label={m.calendar_prev_month()}
              >
                <ChevronLeft size={18} />
              </Button>
              <span class="text-text-main flex-1 text-center text-sm font-bold capitalize">
                {titleMonth}
              </span>
              <Button
                variant="bare"
                type="button"
                onclick={nextMonth}
                disabled={busy !== null}
                class="ui-icon-button border-cn-border text-text-main hover:bg-cn-bg rounded-xl border transition-colors"
                aria-label={m.calendar_next_month()}
              >
                <ChevronRight size={18} />
              </Button>
            </div>
            <!-- A past month is reopened as it was saved (owner, 2026-12-01). -->
            {#if projectMode && savedMonths.length > 0}
              <p class="text-text-muted mt-3 mb-1 text-xs font-bold">
                {m.calendar_month_saved_list()}
              </p>
              <div class="flex flex-wrap gap-1" data-testid="month-saved-list">
                {#each savedMonths as saved (saved.month)}
                  <Button
                    size="compact"
                    variant={saved.month === monthKey ? 'primary' : 'secondary'}
                    onclick={() => openMonth(saved.month)}
                    aria-current={saved.month === monthKey ? 'date' : undefined}
                    disabled={busy !== null}
                    class="first-letter:uppercase"
                  >
                    {saved.publishedAt
                      ? m.calendar_month_saved_chip_published({ month: monthName(saved.month) })
                      : monthName(saved.month)}
                  </Button>
                {/each}
              </div>
            {/if}
          </div>

          <hr class="border-cn-border/60" />

          <!-- Background image: the one thing that really changes from month to month. -->
          <div class="space-y-3">
            <p class="text-text-muted text-xs font-bold">
              {m.calendar_export_bg_label()}
            </p>
            {#if opts.bgDataUrl}
              <div class="flex items-center gap-2">
                <span class="text-text-muted flex-1 text-xs">{m.calendar_export_bg_loaded()}</span>
                <Button
                  variant="bare"
                  type="button"
                  onclick={clearBg}
                  class="ui-icon-button border-cn-border text-text-muted hover:bg-cn-bg rounded-lg border"
                  title={m.calendar_export_bg_remove()}
                >
                  <X size={14} />
                </Button>
              </div>
            {:else}
              <label
                {@attach fromAction(composerDropZone, () => ({
                  onFiles: (files) => void takeBackground(files[0]),
                  onActiveChange: (v) => (bgDropActive = v),
                  disabled: busy !== null,
                }))}
                class="border-cn-border bg-cn-bg text-text-muted inline-flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors hover:bg-(--cn-surface) {bgDropActive
                  ? 'border-accent-icon bg-accent/15'
                  : ''}"
              >
                <ImagePlus size={14} />
                {m.calendar_export_bg_choose()}
                <input type="file" accept="image/*" class="sr-only" onchange={handleBgChange} />
              </label>
            {/if}
            <!-- Every control below acts on the photograph, so none has anything to do without one. -->
            {#if opts.bgDataUrl}
              <label class="flex items-center justify-between gap-2">
                <span class="text-text-muted text-xs">
                  {m.calendar_export_image_intensity({ value: opts.bgOpacity })}
                </span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  bind:value={opts.bgOpacity}
                  class="accent-cn-dark w-28"
                />
              </label>
              <label class="flex items-center justify-between gap-2">
                <span class="text-text-muted text-xs">
                  {m.calendar_export_scrim({ value: opts.scrimOpacity })}
                </span>
                <input
                  type="range"
                  min="0"
                  max={SCRIM_MAX}
                  bind:value={opts.scrimOpacity}
                  class="accent-cn-dark w-28"
                />
              </label>
              <label class="flex items-center justify-between gap-2">
                <span class="text-text-muted text-xs">
                  {m.calendar_export_vignette({ value: opts.vignetteOpacity })}
                </span>
                <input
                  type="range"
                  min="0"
                  max={VIGNETTE_MAX}
                  bind:value={opts.vignetteOpacity}
                  class="accent-cn-dark w-28"
                />
              </label>
              <label class="flex items-center justify-between gap-2">
                <span class="text-text-muted text-xs">
                  {m.calendar_export_blur({ value: opts.bgBlur })}
                </span>
                <input
                  type="range"
                  min="0"
                  max={BLUR_MAX_PX}
                  bind:value={opts.bgBlur}
                  class="accent-cn-dark w-28"
                />
              </label>
            {/if}
          </div>

          <hr class="border-cn-border/60" />

          <!-- The two dosages that decide how much of the photograph survives the grid over it. -->
          <div class="space-y-2">
            <label class="flex items-center justify-between gap-2">
              <span class="text-text-muted text-xs">
                {m.calendar_export_cell_opacity({ value: opts.cellBgOpacity })}
              </span>
              <input
                type="range"
                min="0"
                max="100"
                bind:value={opts.cellBgOpacity}
                class="accent-cn-dark w-28"
              />
            </label>
            <!-- The day frame and the rule between stacked events, one setting for both (user,
                 2026-10-18: *"les bords noirs des cases sont reglables ?"*). Page state like every
                 other control here, so Reset brings back the 2px dark default. -->
            <div role="radiogroup" aria-labelledby="cell-border-label" class="space-y-1">
              <span id="cell-border-label" class="text-text-muted text-xs">
                {m.calendar_export_border_label()}
              </span>
              <div class="flex flex-wrap gap-1">
                {#each CELL_BORDER_WIDTHS as width (width)}
                  <Button
                    variant="bare"
                    type="button"
                    role="radio"
                    aria-checked={opts.cellBorderWidth === width}
                    data-testid="cell-border-width-{width}"
                    onclick={() => (opts.cellBorderWidth = width)}
                    class="border-cn-border text-text-main aria-checked:bg-accent aria-checked:text-cn-ink hover:bg-cn-bg min-h-11 flex-1 basis-16 rounded-lg border px-2 text-xs font-semibold transition-colors"
                  >
                    {borderWidthLabel[width]()}
                  </Button>
                {/each}
              </div>
            </div>
            {#if opts.cellBorderWidth > 0}
              <div role="radiogroup" aria-labelledby="cell-border-color-label" class="space-y-1">
                <span id="cell-border-color-label" class="text-text-muted text-xs">
                  {m.calendar_export_border_color_label()}
                </span>
                <div class="flex flex-wrap gap-1">
                  {#each CELL_BORDER_COLORS as color (color)}
                    <Button
                      variant="bare"
                      type="button"
                      role="radio"
                      aria-checked={opts.cellBorderColor === color}
                      data-testid="cell-border-color-{color}"
                      onclick={() => (opts.cellBorderColor = color)}
                      class="border-cn-border text-text-main aria-checked:bg-accent aria-checked:text-cn-ink hover:bg-cn-bg min-h-11 flex-1 basis-16 rounded-lg border px-2 text-xs font-semibold transition-colors"
                    >
                      {borderColorLabel[color]()}
                    </Button>
                  {/each}
                </div>
              </div>
            {/if}
            <label class="flex items-center justify-between gap-2">
              <span class="text-text-muted text-xs">
                {m.calendar_export_logo_strength({ value: opts.logoOpacity })}
              </span>
              <input
                type="range"
                min="0"
                max="100"
                bind:value={opts.logoOpacity}
                class="accent-cn-dark w-28"
              />
            </label>
          </div>

          <hr class="border-cn-border/60" />

          <!-- Three colours, pre-filled from the image by `paletteFromImage` and overridable. -->
          <div class="space-y-2">
            <p class="text-text-muted text-xs font-bold">
              {m.calendar_export_colors_label()}
            </p>
            {#if opts.bgDataUrl}
              <p class="text-text-muted text-2xs">{m.calendar_export_palette_hint()}</p>
            {/if}
            <div class="flex items-center justify-between gap-2">
              <span class="text-text-muted text-xs">{m.calendar_export_color_text()}</span>
              <ColorPicker bind:value={opts.textColor} label={m.calendar_export_color_text()} />
            </div>
            <div class="flex items-center justify-between gap-2">
              <span class="text-text-muted text-xs">{m.calendar_export_color_accent()}</span>
              <ColorPicker bind:value={opts.accentColor} label={m.calendar_export_color_accent()} />
            </div>
            <div class="flex items-center justify-between gap-2">
              <span class="text-text-muted text-xs">{m.calendar_export_color_cells()}</span>
              <ColorPicker bind:value={opts.cellBg} label={m.calendar_export_color_cells()} />
            </div>
          </div>

          <hr class="border-cn-border/60" />

          <!-- Save, then publish (owner, 2026-12-01), on the carte's model: the status says what the
               server holds, and the published sheet says when it is older than the saved settings
               or the live events. Nothing republishes by itself. -->
          {#if projectMode}
            <div class="flex flex-col gap-2" data-testid="month-project-panel">
              <p class="text-text-muted text-xs font-bold">{m.calendar_month_publish_heading()}</p>
              <p class="text-text-muted text-xs" data-testid="month-project-status">
                {projectStatus}
              </p>
              {#if photoMissing}
                <p class="text-red-err text-xs font-semibold" data-testid="month-photo-load-failed">
                  {m.calendar_month_photo_load_failed()}
                </p>
              {/if}
              {#if publication}
                <p class="text-text-main text-xs font-semibold" data-testid="month-published-on">
                  {m.calendar_month_published_on({ date: publishedOn })}
                </p>
                {#if staleness?.settings}
                  <p class="text-amber-warn-text text-xs font-semibold">
                    {m.calendar_month_stale_settings()}
                  </p>
                {/if}
                {#if staleness?.events}
                  <p class="text-amber-warn-text text-xs font-semibold">
                    {m.calendar_month_stale_events()}
                  </p>
                {/if}
              {:else}
                <p class="text-text-muted text-xs">{m.calendar_month_not_published()}</p>
              {/if}
              <div class="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  class="flex-1 basis-32"
                  data-testid="month-save"
                  onclick={handleSave}
                  disabled={busy !== null || !onTarget || !dirty}
                  aria-busy={busy === 'save'}
                >
                  <Save size={16} aria-hidden="true" />
                  {busy === 'save' ? m.calendar_month_saving() : m.common_save_button()}
                </Button>
                <Button
                  class="flex-1 basis-32"
                  data-testid="month-publish"
                  onclick={handlePublish}
                  disabled={
                    busy !== null ||
                    loading ||
                    !onTarget ||
                    photoMissing ||
                    eventsTarget !== targetKey(tickedKey, monthKey)
                  }
                  aria-busy={busy === 'publish'}
                >
                  <Send size={16} aria-hidden="true" />
                  {publishLabel}
                </Button>
              </div>
              {#if publication}
                <Button
                  variant="secondary"
                  size="compact"
                  data-testid="month-unpublish"
                  onclick={handleUnpublish}
                  disabled={busy !== null || !onTarget || spacesDiffer}
                >
                  <CloudOff size={14} aria-hidden="true" />
                  {m.calendar_month_unpublish()}
                </Button>
              {/if}
            </div>

            <hr class="border-cn-border/60" />
          {/if}

          <!-- Actions -->
          <div class="flex flex-col gap-2">
            <!-- PDF and PNG side by side, wrapping onto two rows when the text is large. The visible
                 label is the format alone - "Telecharger le PDF" broke onto two lines in a 360px
                 panel - and the accessible name is the full action, which contains it. -->
            <p class="text-text-muted text-xs font-bold">
              {m.calendar_export_download_label()}
            </p>
            <div class="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                class="flex-1 basis-32"
                data-testid="calendar-export-pdf"
                onclick={() => handleExport('pdf')}
                disabled={loading || exporting !== null}
                aria-busy={exporting === 'pdf'}
                aria-label={m.calendar_export_download_btn()}
              >
                <FileDown size={18} aria-hidden="true" />
                {exporting === 'pdf' ? m.common_generating_label() : m.calendar_export_format_pdf()}
              </Button>
              <Button
                variant="secondary"
                class="flex-1 basis-32"
                data-testid="calendar-export-png"
                onclick={() => handleExport('png')}
                disabled={loading || exporting !== null}
                aria-busy={exporting === 'png'}
                aria-label={m.calendar_export_download_png_btn()}
              >
                <FileImage size={18} aria-hidden="true" />
                {exporting === 'png' ? m.common_generating_label() : m.calendar_export_format_png()}
              </Button>
            </div>
            <Button variant="secondary" size="compact" onclick={resetOptions}>
              <RotateCcw size={14} />
              {m.calendar_export_reset()}
            </Button>
          </div>
        </div>

        <!-- ── Preview panel ── -->
        <div class="border-cn-border bg-cn-surface rounded-2xl border p-4 shadow-sm">
          <p class="text-text-muted mb-3 text-xs font-bold">
            {m.calendar_export_preview_label()}
          </p>
          <div bind:clientWidth={previewContainerWidth}>
            {#if loading}
              <div class="flex items-center justify-center py-16">
                <div
                  class="border-accent-icon h-6 w-6 animate-spin rounded-full border-4 border-t-transparent"
                ></div>
              </div>
            {:else if previewScale > 0}
              <div style="height: {CALENDAR_CONTAINER_HEIGHT * previewScale}px; overflow: hidden;">
                <div
                  style="width: {CALENDAR_CONTAINER_WIDTH}px; transform: scale({previewScale}); transform-origin: top left;"
                  aria-label={m.calendar_export_preview_title()}
                >
                  <!-- eslint-disable-next-line svelte/no-at-html-tags -- titles are HTML-escaped in buildCalendarHtml -->
                  {@html previewHtml}
                </div>
              </div>
            {/if}
          </div>
        </div>
      </div>
    </div>
  {/if}
</PageContainer>
