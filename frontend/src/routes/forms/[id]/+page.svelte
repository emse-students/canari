<script lang="ts">
  import { routineFailure, swallowed } from '$lib/utils/swallowed';
  import { playAppSound } from '$lib/utils/appSound';
  import { navigateToPayerPage } from '$lib/utils/paymentPage';
  import { safeInternalPath } from '$lib/utils/internalPath';
  import { gotoAppPath } from '$lib/navigation/gotoAppPath';
  import { resolve } from '$app/paths';
  import { Log } from '$lib/utils/Log';
  import { describeApiRefusal, refusalCode, refusalStatus } from '$lib/utils/apiRefusal';
  import { page } from '$app/state';
  import { onMount, tick, untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { getToken } from '$lib/stores/auth';
  import { showToast } from '$lib/stores/toast.svelte';
  import { currentUserId, getSavedDisplayName } from '$lib/stores/user';
  import {
    FormNotFoundError,
    getForm,
    getFormDraft,
    submitForm as submitFormService,
    checkSubmission,
    type CursusSlice,
    cancelPendingSubmission,
    confirmSubmissionPayment,
    editFormAnswer,
    getMyEditableAnswers,
    resumeSubmissionPayment,
    payBalance,
    leaveWaitlist,
    holdSeat,
    releaseSeatHold,
    switchSubmissionToCash,
    type CashSwitchReply,
    type EditableAnswer,
    type Form,
    type FormItem,
    type ResumableAnswer,
  } from '$lib/forms/api';
  import {
    clearAnswersDraft,
    keepAnswersDraft,
    loadAnswersDraft,
    selectionsTouched,
  } from '$lib/forms/answersDraft';
  import { globalSession } from '$lib/stores/globalChatSingleton.svelte';
  import { failedPaymentOffer, openPaymentRetryOffered } from '$lib/forms/paymentResume';
  import { overCapacityDescription } from '$lib/forms/paymentReturn';
  import { intlLocale } from '$lib/utils/intlLocale';
  import {
    PAYMENT_DUE_STATUS,
    WAITING_STATUS,
    offersWaitlistJoin,
    waitlistRankText,
    type WaitlistView,
  } from '$lib/forms/waitlist';
  import {
    holdCountdownText,
    holdEndsAt,
    holdSecondsLeft,
    seatHoldOffered,
    seatHoldDue,
    type SeatHoldView,
  } from '$lib/forms/seatHold';
  import { showConfirm } from '$lib/stores/confirm.svelte';
  import {
    cursusSlicesOf,
    fillPriceState,
    NO_PRICING_SLICE,
    optionModifierOf,
  } from '$lib/forms/fillPricing';
  import { appliedTierLabels, isProductGrid } from '$lib/forms/productGridFill';
  import {
    earlyBirdPercentNow,
    partyPayload,
    partyReady,
    partyTotal,
    seatsAllowed,
    SOLO,
    type Party,
  } from '$lib/forms/seats';
  import SeatsPicker from '$lib/components/forms/SeatsPicker.svelte';
  import { connectivity } from '$lib/stores/connectivity.svelte';
  import { formatFormOpensAt, formOpensAtIso } from '$lib/posts/postComposerDraft';
  import {
    getCalendarEventLinkedToForm,
    getAssociation,
    SocialApiError,
    type AssociationCalendarEvent,
  } from '$lib/associations/api';
  import {
    createPaymentReader,
    watchReturnsToApp,
    type PaymentReader,
  } from '$lib/forms/checkoutReturn';
  import { isMobileTauri } from '$lib/utils/checkoutCallbacks';
  import type { PaymentReturnOutcome } from '$lib/forms/paymentReturnPoll';
  import { useFormReminder } from '$lib/posts/useFormReminder.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import BackArrow from '$lib/components/layout/BackArrow.svelte';
  import FormHeader from '$lib/components/forms/FormHeader.svelte';
  import FormQuestion from '$lib/components/forms/FormQuestion.svelte';
  import { isGuestMenu, seatLabelsOf } from '$lib/forms/guestMenu';
  import FormBlock from '$lib/components/forms/FormBlock.svelte';
  import FormPager from '$lib/components/forms/FormPager.svelte';
  import { isFormBlock, questionItemsOf, questionNumbers } from '$lib/forms/formBlocks';
  import {
    confirmationOf,
    pageDomId,
    pageIndexOf,
    pageIndexOfRefusal,
    pagesOf,
    scrollBehavior,
  } from '$lib/forms/formPages';
  import { createPageTracker } from '$lib/forms/pageTracker.svelte';
  import FormViewerTier from '$lib/components/forms/FormViewerTier.svelte';
  import ProductGridQuestion from '$lib/components/forms/ProductGridQuestion.svelte';
  import SavedCopyNotice from '$lib/components/layout/SavedCopyNotice.svelte';
  import { copiedWindowState, readFormCopied } from '$lib/forms/formsCopy';
  import NeedsConnectionNote from '$lib/components/ui/NeedsConnectionNote.svelte';
  import { mayRunServerAction } from '$lib/utils/needsConnection';
  import ProductGridOrderBar from '$lib/components/forms/ProductGridOrderBar.svelte';
  import PaymentMethodChoice from '$lib/components/forms/PaymentMethodChoice.svelte';
  import DeclaredIdentityFields from '$lib/components/forms/DeclaredIdentityFields.svelte';
  import RespondentNotice from '$lib/components/forms/RespondentNotice.svelte';
  import {
    askedOfMember,
    joinedAccountFields,
    declaredPayload,
    emptyDeclaredValues,
    firstDeclaredProblem,
  } from '$lib/forms/respondentFields';
  import {
    allRequiredAnswered as allRequiredAnsweredOf,
    editedAnswers,
    firstMissingAnswer,
    formatAmount as formatCurrency,
    initialSelections,
    selectionsFromAnswers,
    isItemAnswered,
    missingAnswerMessage,
    visibleAnswers,
    visibleItems as visibleItemsOf,
    type MissingAnswer,
  } from '$lib/forms/fillAnswers';
  import { commentKey, otherKey } from '$lib/forms/answerText';
  import { errorShownWhileUploading, setUploadBusy } from '$lib/forms/uploadWait';
  import { useFormWindow } from '$lib/forms/useFormWindow.svelte';
  import {
    Check,
    CalendarDays,
    Bell,
    BellOff,
    CreditCard,
    Banknote,
    Link,
    Lock,
    Ban,
    QrCode,
    Pencil,
    Eye,
    ListOrdered,
  } from '@lucide/svelte';
  import { ownAnswersOf, shownOwnAnswer, type OwnAnswer } from '$lib/forms/ownAnswers';
  import {
    queueAnonymousAnswerCopy,
    readOwnAnonymousAnswerCopy,
  } from '$lib/forms/answerCopyRuntime';
  import type { AnswerCopyItem } from '$lib/forms/answerCopy';
  import { statusClass, statusLabel } from '$lib/forms/paymentStatus';
  import { formSharePath } from '$lib/forms/shareLink';
  import { copyPublicShareLink } from '$lib/utils/copyShareLink';
  import { publicAppUrl } from '$lib/utils/publicAppUrl';
  import QrCodeModal from '$lib/components/shared/QrCodeModal.svelte';
  import { m } from '$lib/paraglide/messages';
  import PayerEmailPrompt from '$lib/components/payments/PayerEmailPrompt.svelte';
  import {
    activePaymentProvider,
    loadActivePaymentProvider,
  } from '$lib/associations/activePaymentProvider.svelte';
  import { FORM_COTISATION_HELD } from '$lib/associations/paymentRefusal';
  import {
    FORM_RESPONDENT_FIELDS_CHANGED,
    formCodeMessage,
    formSubmitRefusalMessage,
  } from '$lib/forms/answerBounds';
  import { offersAnswerEdit } from '$lib/forms/answerEditGate';
  import { isOptionShutFor, OPTION_FULL, type FullOption } from '$lib/forms/optionQuota';
  import { FORM_PREVIEW_PARAM, isDraftForm, isPreview, offersOnlyCash } from '$lib/forms/publish';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import { PAGE_WIDTHS } from '$lib/components/layout/pageWidth';

  const formId = $derived(page.params.id);
  const redirectTo = $derived(safeInternalPath(page.url.searchParams.get('redirect'), '/posts'));

  /** Leaves the form for `redirectTo`; a navigation that rejects is logged, never dropped. */
  function leaveForm(): void {
    gotoAppPath(redirectTo).catch((err: unknown) =>
      console.error('[forms] leaving the form for its redirect target failed:', err)
    );
  }

  let form = $state<Form | null>(null);
  /** The window of the form: the server's verdict of the load, or of the last typed refusal. */
  const win = useFormWindow(() => form, 'FormView');
  const opensLaterIso = $derived(form?.opensAt ? formOpensAtIso(form.opensAt) : null);
  const isNotOpenYet = $derived(win.notYet);
  /** The end has passed (the manager's close or a date that came): the rule of the public page and the list. */
  const isClosed = $derived(win.closed);
  const reminder = useFormReminder(() => formId ?? '');
  let selections = $state<Record<string, any>>({});
  /**
   * The empty answers of the form being filled, once its typed ones are KEPT on the device (owner,
   * 2026-11-30, offline rule - `$lib/forms/answersDraft`); `null` while nothing may be kept (a preview,
   * an answer already given, a form not read). Set where the load decides the member is answering.
   */
  let answersDraftBase = $state<Record<string, any> | null>(null);
  let submitted = $state(false);
  let paymentPending = $state(false);
  /**
   * Set when the request a pending answer waited on is dead (declined by the payer, or cancelled /
   * expired): the server released the answer, and the pay button is the retry.
   */
  let paymentRetry = $state<'declined' | 'ended' | null>(null);
  /**
   * The pending answer this page watches: its reader, and Lydia's payer page when THIS page handed
   * the payer to it (null when the pending answer was found on load: the page never had its
   * address). While set and pending, every return of the app to the screen reads the answer once.
   *
   * RAW, AND ITS IDENTITY IS THE CHECKOUT'S GENERATION. A read answers about the checkout it was
   * asked for: when it lands after the page moved on (the answer released by another read, then
   * paid again under the SAME answer id), its checkout is no longer this one and it is dropped.
   */
  let pendingCheckout = $state.raw<{
    submissionId: string;
    checkoutUrl: string | null;
    reader: PaymentReader;
  } | null>(null);
  /** The phones only: a desktop window switch fires no return edge, so it is never promised there. */
  const updatesOnReturn = isMobileTauri();
  /** The payment landed after the form filled up: final, and the organiser owes a refund. */
  let paidOverCapacity = $state(false);
  /** That payer is on the form's waiting list: their place is kept, nothing more is charged. */
  let paidOverCapacityInLine = $state(false);
  /**
   * The caller's answer whose payment ended without money and may be paid again, as the server
   * named it (`GET forms/:id/check`), or null. "Reprendre le paiement" pays THAT answer, not a new one.
   */
  let resumable = $state<ResumableAnswer | null>(null);
  /**
   * The form's waiting list as the server named it (`check.waitlist`): whether a full form takes an
   * answer in line, and the caller's rank while theirs waits. Null from a server older than it.
   */
  let waitlist = $state<WaitlistView | null>(null);
  /** The status of the caller's own answer on a one-answer form (`waiting`, `payment_due`...), or null. */
  let ownStatus = $state<string | null>(null);
  /** The id of the caller's own answer, which "Quitter la liste" deletes. */
  let ownSubmissionId = $state<string | null>(null);
  /**
   * The caller's answer whose card payment failed and may be settled IN PERSON instead, as the
   * server named it (`cashSwitchable`), or null. "Payer en direct" moves THAT answer to cash.
   */
  let cashSwitchable = $state<ResumableAnswer | null>(null);
  /** The server says the pending answer's open request can be settled by a retry (`check`). */
  let openRetryable = $state(false);
  /** Which send the payer's e-mail prompt is for: a new answer, or the resume of the released one. */
  let payerPromptFor = $state<'submit' | 'resume' | 'balance'>('submit');
  /** The answer the resume's address prompt is for (the released one, or the pending one retried). */
  let resumePromptTarget = $state<string | null>(null);
  let formFull = $state(false);
  /** The limited options with no place left (G-QUOTA), from the server's `check`. */
  let fullOptions = $state<FullOption[]>([]);
  /**
   * The caller's seat hold ("Reserver ma place"): when it ends on the browser's monotonic clock
   * (`performance.now()`, from the seconds the server answered), or null with none. `holdLapsed` says
   * a hold this page had ran out, so the card offers it again and warns the seat may be gone.
   */
  let holdEndsAtMs = $state<number | null>(null);
  let holdLapsed = $state(false);
  /** A hold was taken on this visit and the person did not give it back (see `seatHoldDue`). */
  let holdTaken = $state(false);
  /**
   * The last request for a hold was REFUSED (offline, 5xx, a closed form...): further inputs do not
   * ask again, so typing against a failing server makes one request and one toast. Re-armed by a
   * reconnect (`connectivity.onReconnect`) or a lapse, never by a clock.
   */
  let holdRefused = $state(false);
  let holdBusy = $state(false);
  /** The monotonic "now" the countdown reads, advanced once a second while a hold is live. */
  let holdNowMs = $state(0);
  /**
   * This submitter's slices of the pricing grid, from the server: one per distinct cursus (D32), the
   * page showing the cheapest (`fillPriceState`). A slice's `pricing` is null when the form has one
   * price; its `productGridPrices` are this member's prices on each priced grid.
   *
   * The page derives no pricing RULE of its own: everything about who the person is has already been
   * resolved server-side (cotisation, promo, formation - none of which a browser can be trusted
   * with), and what is left is their own answers, which the page resolves as they click. The server
   * recomputes the whole thing at submit and that figure is what gets charged.
   */
  let slices = $state<readonly CursusSlice[]>(NO_PRICING_SLICE);
  /**
   * The required question the last send stopped on: its card says why, until it is answered. Kept
   * as the refusal rather than its sentence, so the card stops saying it the moment it is answered.
   */
  let missingAnswer = $state<MissingAnswer | null>(null);
  /**
   * What an ANONYMOUS form asks each respondent to declare (owner, 2026-11-16): its answers are
   * joined to no account, so the promo and formation, status and campus it wants are typed here.
   * A named form asks nothing: the server reads them from the account (`RespondentNotice`). The
   * cursus is left out when the form reads it from the account too (owner, 2026-11-21): one field,
   * one source.
   */
  const askedDeclared = $derived(form?.anonymous ? askedOfMember(form) : []);
  let declared = $state(emptyDeclaredValues());
  let declaredChecked = $state(false);
  /** Questions a profile criterion hides from this submitter, whatever they answer. */
  let hiddenItemIds = $state<string[]>([]);
  /** False when a `submitCondition` excludes them from the form entirely. */
  let maySubmit = $state(true);
  /**
   * True when what excludes them is a cotisation they already hold and the form is for people
   * without it - typed by the server (`refusalCode`), so the notice says so instead of "not for you".
   */
  let cotisationHeld = $state(false);
  let submitting = $state(false);
  /**
   * The caller's answers they may still change (forms.md, "A respondent changes their own
   * answer"): empty unless the form allows it, is not anonymous and is open - the server decides.
   */
  let editableAnswers = $state<EditableAnswer[]>([]);
  /** The answer being changed, or null: the questions then draw IT, its price-setting ones locked. */
  let editing = $state<EditableAnswer | null>(null);
  /**
   * The respondent's own answers, read-only (owner, 2026-11-21): the server's rows of this account
   * (`ownAnswers.ts`), none on an anonymous form; `null` until the check has been read.
   */
  let ownAnswers = $state<OwnAnswer[] | null>(null);
  /**
   * The own answer drawn read-only: a single-answer form's once answered, or the one a form taking
   * several opened from "Vos réponses". Null: nothing of theirs is drawn.
   */
  let shownAnswer = $state<OwnAnswer | null>(null);
  /** Nothing can be typed: an answer sent, or one of theirs opened to read. */
  const readOnly = $derived(!editing && (submitted || shownAnswer !== null));
  /**
   * An anonymous form this account answered (the registry's yes, `hasSubmitted`, which names no
   * answer): nobody can give the answer back - the server keeps no link between the account and it,
   * and no copy is kept on the device (owner, 2026-11-21) - so the page says "already answered"
   * instead of drawing an empty form that looks answerable.
   */
  const answeredAnonymously = $derived(
    !!form?.anonymous && !form.allowMultipleSubmissions && submitted && !editing
  );
  /** The copy of an anonymous answer read back from "Mes notes" (`answerCopy.ts`); null when none. */
  let anonymousCopy = $state<string | null>(null);
  /**
   * The questions that fixed the price of the answer drawn: shut while it is changed, and marked
   * with the lock line while it is read.
   */
  const lockedItems = $derived(
    new Set(editing?.lockedItemIds ?? (readOnly ? (shownAnswer?.lockedItemIds ?? []) : []))
  );
  /**
   * "Vos réponses" on a form taking several answers: each to read and, where the form allows, to
   * change. From the estate's own answers when served, else (an older estate) the changeable ones.
   */
  const answerRows = $derived(
    (ownAnswers ?? editableAnswers).map((a) => ({
      id: a.id,
      createdAt: a.createdAt,
      paymentStatus: a.paymentStatus,
      own: ownAnswers ? (a as OwnAnswer) : null,
      editable: editableAnswers.find((e) => e.id === a.id) ?? null,
    }))
  );
  let loading = $state(true);
  /** True while the form drawn is the device's saved copy (the server was unreachable). */
  let fromCopy = $state(false);
  let error = $state('');
  let successMessage = $state('');
  /** The line under the success banner: the redirect after a send, or what a confirmed payment means. */
  let successDetail = $state('');
  let userId = $state('');

  // Payment
  let askingPayerEmail = $state(false);
  let linkedAgendaEvent = $state<AssociationCalendarEvent | null>(null);
  let agendaAssociationSlug = $state('');
  let paymentMethodChoice = $state<'online' | 'cash'>('online');
  /** Whether the page draws an unpublished revision a manager read (never a respondent's view). */
  let revisionShown = $state(false);
  /**
   * A PREVIEW (a draft, or "Voir le formulaire" on unpublished changes): the questions are drawn and
   * nothing can be sent - the server would refuse a draft anyway (owner, 2026-11-08).
   */
  const preview = $derived(isPreview(form, revisionShown));
  /** Online is paused and cash is accepted: the answer is paid in cash, no online choice shown. */
  const cashOnly = $derived(offersOnlyCash(form));
  $effect(() => {
    if (cashOnly) paymentMethodChoice = 'cash';
  });

  // ── Submit bar: sits at the end by default, sticks for good once earned ─────
  /** Marks the bar's natural position - placed AFTER the bar (not before), so reaching it means
   * the submitter has scrolled PAST the whole bar, not merely up to its edge. */
  let barSentinel: HTMLDivElement | undefined = $state();
  /** One-way latch: true once the submitter has scrolled far enough to see the whole bar AND
   * every required question was answered at that moment. Never resets - reaching the end is a
   * milestone, not a live state. Once true, the bar sticks to the bottom of the screen FOR GOOD -
   * `position: sticky` (unlike `fixed`) never leaves the document flow, so it still settles back
   * into its own natural spot, right after the last question, once scrolled all the way down;
   * nothing needs to manually reserve space for it. */
  let reachedEnd = $state(false);
  /** BottomNav's real rendered height (mobile only; 0 on desktop where it does not mount) - the
   * sentinel must also clear this to count as "reached", not just its own edge. Measured in
   * $effect rather than as a top-level const: top-level script runs during construction, before
   * the DOM is mounted and laid out, so `clientHeight` would read 0 there regardless of CSS.
   *
   * AND THAT IS WHY `prefer-writable-derived` IS WRONG HERE, rather than unaddressed. A `$derived`
   * is evaluated on first READ, which happens during the first render - before mount - and it has
   * no reactive dependency on the DOM, so it would latch 0 and never recompute. Taking the lint's
   * advice would turn a working measurement into a constant zero. */
  // oxlint-disable-next-line svelte/prefer-writable-derived
  let bottomNavHeight = $state(0);
  $effect(() => {
    bottomNavHeight = document.querySelector('#bottom-nav')?.clientHeight ?? 0;
  });

  /** Whether the sentinel has scrolled far enough up to also clear `BottomNav` below it. Computed
   * fresh from the DOM every call, deliberately NOT cached in reactive state - see the effect
   * below for why that distinction is what makes this whole mechanism work. */
  function sentinelReached(): boolean {
    if (!barSentinel) return false;
    const root = barSentinel.closest('.page-scroll-wrap');
    if (!root) return false;
    // Tolerance, not exactness: `bottomNavHeight` (a measured `clientHeight`) and
    // `.page-scroll-wrap`'s own reserved end-of-content padding (a CSS `calc()` of nominally the
    // SAME `4rem + safe-area`) are computed independently and never land bit-for-bit identical -
    // measured on-device, the sentinel's own top sat 0.05px short of the threshold at the actual
    // maximum scroll position, meaning an exact comparison could never be satisfied at all, even
    // scrolled as far as the page physically allows. A few pixels of slack costs nothing semantic
    // (the sentinel still has to have scrolled essentially all the way up) and admits the
    // sub-pixel rounding every browser's layout engine introduces.
    const TOLERANCE_PX = 4;
    return (
      barSentinel.getBoundingClientRect().top <=
      root.getBoundingClientRect().bottom - bottomNavHeight + TOLERANCE_PX
    );
  }
  /** `totalCount` as of the last genuine scroll (or the initial mount check). Gates the reactive
   * fallback below: a form short enough to need only ONE scroll to see everything can have its
   * LAST required answer arrive as a click, with the submitter already parked at the bottom - no
   * further scroll ever happens to run the check above, so nothing would ever latch. But that
   * same click can ALSO be the one that reveals a further `showIf`-conditional question, and that
   * must still wait for a real scroll (the original bug this whole mechanism exists to avoid).
   * The two are told apart by whether `totalCount` moved since the last scroll: unchanged means
   * nothing new rendered, so it is safe to check immediately; changed means it is not. */
  let lastScrollTotalCount = $state(0);

  /**
   * The one place this screen says where the form lives, shared by both share controls. A public
   * form is shared by its GUEST address, the one that opens without an account; a member opening
   * that link is sent back here.
   */
  const formPath = $derived(form ? formSharePath(form) : `/forms/${formId}`);
  let qrOpen = $state(false);

  function copyFormLink() {
    void copyPublicShareLink(formPath);
  }

  /**
   * The unpublished revision of `f`, for a preview (owner, 2026-11-08), or `null`. Only a manager
   * reads a revision: anyone else is refused it, and the page stays the live form.
   */
  async function unpublishedRevision(f: Form): Promise<Partial<Form> | null> {
    try {
      const revision = await getFormDraft(f.id);
      return (revision.document as Partial<Form> | null) ?? null;
    } catch (e) {
      Log.d(
        'FormView',
        `preview of ${f.id}: no revision readable (${refusalStatus(e) ?? 'no answer'})`
      );
      return null;
    }
  }

  onMount(() => {
    void loadActivePaymentProvider();
    const savedUser = currentUserId();
    if (savedUser) {
      userId = savedUser;
      // NOT AWAITED, AND IT NEVER HAD TO BE. The comment below has always said the form loads fine
      // without a pre-fetched token, so awaiting it put a silent refresh - a full round trip -
      // in front of the form itself. `refresh()` holds one request in flight for every caller, so
      // the `apiFetch` right after joins this one rather than starting a second.
      void getToken().catch(
        swallowed(
          'FORMS',
          'the pre-fetched token (apiFetch retries on the first API call)',
          'w',
          routineFailure
        )
      );
    }
  });

  /** The form id the page last started loading: a load for any other id is stale. */
  let loadedFormId: string | undefined;

  /**
   * ONE FORM PER LOAD. The route reuses this component from one form to the next (`/forms/A` to
   * `/forms/B`), so everything a load or a checkout wrote about A is cleared before B is read.
   */
  function resetFormState(): void {
    form = null;
    win.clear();
    selections = {};
    tracker.reset();
    answersDraftBase = null;
    answersRestore = null;
    submitted = false;
    ownAnswers = null;
    anonymousCopy = null;
    shownAnswer = null;
    paymentPending = false;
    paymentRetry = null;
    pendingCheckout = null;
    paidOverCapacity = false;
    paidOverCapacityInLine = false;
    resumable = null;
    waitlist = null;
    ownStatus = null;
    ownSubmissionId = null;
    cashSwitchable = null;
    openRetryable = false;
    payerPromptFor = 'submit';
    formFull = false;
    fullOptions = [];
    holdEndsAtMs = null;
    holdLapsed = false;
    holdTaken = false;
    holdRefused = false;
    slices = NO_PRICING_SLICE;
    missingAnswer = null;
    hiddenItemIds = [];
    maySubmit = true;
    cotisationHeld = false;
    error = '';
    successMessage = '';
    successDetail = '';
    askingPayerEmail = false;
    linkedAgendaEvent = null;
    agendaAssociationSlug = '';
    revisionShown = false;
    paymentMethodChoice = 'online';
    reachedEnd = false;
    qrOpen = false;
    loading = true;
  }

  $effect(() => {
    const id = formId;
    untrack(() => {
      if (id === loadedFormId) return;
      Log.d('FormView', `loading form ${id ?? '(none)'}`);
      loadedFormId = id;
      resetFormState();
      void loadForm(id);
    });
  });

  /**
   * Reads the form again after `FORM_RESPONDENT_FIELDS_CHANGED`, replacing the form and nothing of
   * the member's work: the answers, the declared fields and the payment choice stay as typed.
   */
  async function reloadFormKeepingAnswers(): Promise<void> {
    if (!form) return;
    Log.d('FormView', 'what the form joins changed since the page loaded: form read again');
    try {
      form = await getForm(form.id);
    } catch (e: unknown) {
      // The form could not be read again, so the notice on screen is STILL the old one: the member is
      // told to reload (never "reloaded"), and the answer is not sent until they have read the new one.
      Log.w('FormView', 'reload after a changed join failed: the notice on screen is stale', e);
      error = m.form_refusal_respondent_fields_changed_reload();
    }
  }

  async function loadForm(id: string | undefined): Promise<void> {
    const stale = () => loadedFormId !== id;
    try {
      if (!id) {
        error = m.form_view_not_found();
        loading = false;
        return;
      }
      const read = await readFormCopied(id);
      const f = read.value;
      if (stale()) return;
      form = f;
      fromCopy = read.fromCopy;
      win.clear();
      selections = initialSelections(f.items);
      if (read.fromCopy) {
        // The server was unreachable: the questions open from the sealed copy, so the reader can read
        // them and keep what they type. Everything the server decides (open or closed, seats, price,
        // waitlist, whether they already answered) is unknown, and the send is gated by the same
        // verdict that says so (`NeedsConnectionNote`); a reconnect reads the form again.
        Log.d('FormView', `form ${f.id.slice(0, 8)} opened from the saved copy`);
        // A form the copy knows is closed (the manager's close, or an end date that has passed) or
        // not open yet is drawn as such; every other verdict (seats, price, audience) is the server's.
        const windowNow = copiedWindowState(f);
        form = { ...f, windowState: windowNow };
        maySubmit = windowNow === 'open';
        answersRestore = { formId: f.id, items: f.items, empty: initialSelections(f.items) };
        await restoreAnswersDraft(stale);
        return;
      }
      // A draft, or a link asking for the revision ("Voir le formulaire"): what the managers are
      // building is drawn when THIS reader may read it. The flag alone never shuts a published
      // form's send - a respondent handed such a link answers as usual.
      if (isDraftForm(f) || page.url.searchParams.get(FORM_PREVIEW_PARAM) === '1') {
        const revision = await unpublishedRevision(f);
        if (stale()) return;
        revisionShown = revision !== null;
        if (isPreview(f, revisionShown)) {
          // Nothing of the reader's own state is asked: a preview sends nothing, and a draft's
          // check answers as for an absent form (`respondentFormWhere`).
          const shown: Form = revision ? { ...f, ...revision } : f;
          form = shown;
          selections = initialSelections(shown.items);
          Log.d('FormView', `preview of ${f.id} (${f.status ?? 'published'})`);
          return;
        }
      }

      linkedAgendaEvent = null;
      agendaAssociationSlug = '';

      /**
       * THE BANNER AND THE FORM'S OWN STATE ARE INDEPENDENT, SO THEY ARE ASKED FOR TOGETHER.
       *
       * `getCalendarEventLinkedToForm` decides whether a "see the event" banner appears, and it
       * used to be awaited BEFORE `checkSubmission` - which decides whether the reader may submit
       * at all, what it costs and which items are hidden. A decoration was holding the form's
       * controls, and when the banner did exist it held them through a SECOND round trip for the
       * association's slug. That one still follows its event, because it needs its id - but it
       * follows it behind the page rather than in front of it.
       */
      const [linked, submission] = await Promise.all([
        // A decoration, so a failure draws no banner - but it is SAID, with its status: a refusal
        // (the reader is outside the event's audience is `null`, not this) or a transport failure.
        getCalendarEventLinkedToForm(f.id).catch((err: unknown) => {
          console.warn(
            `[FormView] linked event read failed status=${refusalStatus(err) ?? 'transport'}`,
            err
          );
          return { linkedEvent: null };
        }),
        checkSubmission(f.id, { withAnswers: true }),
      ]);
      if (stale()) return;
      linkedAgendaEvent = linked.linkedEvent;
      if (linked.linkedEvent) {
        void getAssociation(linked.linkedEvent.associationId)
          .then((asso) => {
            agendaAssociationSlug = asso.slug;
          })
          .catch((err: unknown) => {
            console.warn(
              `[FormView] linked event's association read failed status=${refusalStatus(err) ?? 'transport'}`,
              err
            );
            agendaAssociationSlug = '';
          });
      }

      const {
        hasSubmitted,
        paymentStatus,
        formFull: full,
        hiddenItemIds: hidden,
        maySubmit: allowed,
        refusalCode,
      } = submission;
      submitted = hasSubmitted;
      formFull = full;
      fullOptions = submission.fullOptions ?? [];
      resumable = submission.resumable ?? null;
      adoptSeatHold(submission.seatHold);
      adoptWaitlist(submission);
      cashSwitchable = submission.cashSwitchable ?? null;
      openRetryable = submission.openRetryable ?? false;
      slices = cursusSlicesOf(submission);
      hiddenItemIds = hidden ?? [];
      maySubmit = allowed ?? true;
      cotisationHeld = refusalCode === FORM_COTISATION_HELD;
      paymentPending = hasSubmitted && paymentStatus === 'pending';
      if (paymentPending && submission.submissionId) {
        watchCheckout(submission.submissionId, null);
        void readPending('load');
      }

      if (!hasSubmitted && formOpensAtIso(f.opensAt)) {
        void reminder.load();
      }
      if (offersAnswerEdit(f, !!userId)) void loadEditableAnswers(f.id);
      const own = ownAnswersOf(submission.myAnswers);
      ownAnswers = own;
      // An account that already answered keeps no draft of a new answer.
      if (hasSubmitted) clearAnswersDraft(f.id);
      if (hasSubmitted) {
        // Their own answer, read-only, whether or not the form lets them change it.
        shownAnswer = f.allowMultipleSubmissions
          ? null
          : shownOwnAnswer(own, submission.submissionId);
        if (shownAnswer) {
          selections = selectionsFromAnswers(f.items, shownAnswer.answers as Record<string, any>);
        } else {
          Log.d('FormView', `answered, no answer of theirs served (anonymous=${!!f.anonymous})`);
          if (f.anonymous && !f.allowMultipleSubmissions) {
            const copy = await readOwnAnonymousAnswerCopy(f.id);
            if (!stale()) anonymousCopy = copy;
          }
        }
      } else {
        // Answering: what was typed before and never sent comes back (a failed send, a kill). Nothing
        // is kept until a restore has been attempted WITH the device key: a cold start can load the
        // form before the key arrives, and a save then would overwrite the kept answers.
        answersRestore = { formId: f.id, items: f.items, empty: initialSelections(f.items) };
        await restoreAnswersDraft(stale);
      }
    } catch (e: any) {
      if (stale()) return;
      error =
        e instanceof FormNotFoundError
          ? m.form_view_not_found()
          : (describeApiRefusal(refusalStatus(e), m.form_view_load_action()) ??
            m.form_view_load_error());
    } finally {
      if (!stale()) loading = false;
    }
  }

  /**
   * Questions that pass their display check.
   *
   * The PROFILE half was already decided by the server (`hiddenItemIds`) - a browser cannot be
   * trusted with someone's cotisation or promo, and would have to be told them to evaluate it. What
   * is left is the answer half, which is what this page has always evaluated.
   */
  const visibleItems = $derived(
    // Nothing to fill in when the form is not open to this person - the questions would only
    // invite an answer the server is going to refuse.
    form && (maySubmit || editing) && !answeredAnonymously
      ? visibleItemsOf(form.items, selections, new Set(hiddenItemIds))
      : []
  );

  /**
   * Everything the page shows about the price, from the slices the server sent (`fillPriceState`,
   * shared with the guest's page): the cell their answers land on, whether it is decided or does
   * not exist, the options that would close it, and the total the pay button names.
   */
  const price = $derived(
    fillPriceState({
      basePrice: form?.basePrice ?? 0,
      slices,
      items: form?.items ?? [],
      visibleItems,
      selections,
    })
  );
  /** Whether the form holds a priced grid this member sees: the bar then totals the order. */
  const hasProductGrid = $derived(visibleItems.some(isProductGrid));
  /** The categories this member is charged under, for the read-only line under the header. */
  const tierLabels = $derived(appliedTierLabels(visibleItems, price.productGridPrices));
  const priceUnavailable = $derived(price.priceUnavailable);
  const appliedPricingLabel = $derived(price.appliedLabel);

  /** The supplement shown beside an option, in cents - zero where the grid prices the question. */
  function optionModifier(item: { id: string }, opt: { priceModifier: number }): number {
    return optionModifierOf(price, item, opt);
  }

  /** Whether choosing this option would land on a combination the manager marked as not existing. */
  function optionClosed(opt: { id?: string }): boolean {
    return !!opt.id && price.unavailableOptionIds.has(opt.id);
  }

  /** Whether an option has no place left for this person: full, and not one they already hold. */
  function optionFull(opt: { id?: string }, itemId: string): boolean {
    return isOptionShutFor(
      fullOptions,
      itemId,
      opt.id,
      editing?.answers as Record<string, unknown>
    );
  }

  /** The seats this answer takes and the guests' names (G-SEATS): one seat, no guest, by default. */
  let party = $state<Party>(SOLO);
  /**
   * The seat labels of a menu-per-guest question (`guestMenu.ts`): the party being typed, or, on an
   * answer being changed, the seats and guests it was sent with (the seats never change in an edit).
   */
  function seatLabelsFor(item: FormItem): string[] | undefined {
    if (!isGuestMenu(item)) return undefined;
    const seats = editing ? Math.max(1, editing.seats ?? 1) : party.seats;
    const names = editing ? (editing.seatNames ?? []) : party.names;
    return seatLabelsOf(seats, names, {
      you: m.form_guest_menu_you(),
      guest: (n) => m.form_seats_guest_label({ n }),
    });
  }
  /** The seats the form lets an answer take: the picker is drawn above one. */
  const seatsMax = $derived(form ? seatsAllowed(form) : 1);
  /** The early-bird percent shown now (a display; the server judges the send on its own clock). */
  const earlyBirdNow = $derived(form ? earlyBirdPercentNow(form, Date.now()) : null);

  function calculateTotal(): number {
    return form ? partyTotal(price.total, party.seats, earlyBirdNow) : 0;
  }

  /** The answer as the send would carry it: what a test of the send was run on. */
  const answerKey = $derived(JSON.stringify(visibleAnswers(visibleItems, selections)));
  /** The preview's last accepted test; shown only while the answer is still the one it judged. */
  let testSendReport = $state<{ key: string; total: number } | null>(null);
  const shownTestReport = $derived(testSendReport?.key === answerKey ? testSendReport : null);

  /** What a question's card says after a refused send: why, while it is still unanswered. */
  function questionError(item: { id: string }): string | null {
    if (!missingAnswer || missingAnswer.itemId !== item.id) return null;
    // A FORMAT fault is raised on an answer that IS typed: it stays said while that answer stands
    // (the edit clears it), where a missing-answer sentence goes once the question is answered.
    if (missingAnswer.kind === 'format') return missingAnswerMessage(missingAnswer);
    const answered = visibleItems.find((i) => i.id === item.id);
    return answered && isItemAnswered(answered, selections[item.id])
      ? null
      : missingAnswerMessage(missingAnswer);
  }

  /** The FILE questions whose file is still travelling: the answer is not sent while any is. */
  const uploadingFiles = new SvelteSet<string>();
  /** A send was refused for a file in flight; the sentence is derived (`shownError`), so it clears itself. */
  let uploadWaitRefused = $state(false);
  const shownError = $derived(
    errorShownWhileUploading(
      uploadWaitRefused,
      uploadingFiles.size,
      m.form_file_wait_upload(),
      error
    )
  );

  /** Starts watching a pending answer: a new checkout, so a new reader (its generation). */
  function watchCheckout(submissionId: string, checkoutUrl: string | null): void {
    Log.d(
      'FormView',
      `watching the pending answer (${checkoutUrl ? 'handed to Lydia here' : 'found on load'})`
    );
    pendingCheckout = {
      submissionId,
      checkoutUrl,
      reader: createPaymentReader(
        () =>
          confirmSubmissionPayment(submissionId).then((answer) => {
            paidOverCapacityInLine = answer.waitlisted === true;
            return answer;
          }),
        checkoutUrl !== null
      ),
    };
  }

  /**
   * ONE read of the pending answer, through its checkout's reader: on load, on each return of the
   * app to the screen, and on "Vérifier le paiement". A pending answer is asked about on load because
   * a payer who declined on Lydia's page gets no callback and no link back, so this read is what
   * releases the answer. One read at a time across the three (`readOnce` answers null while one is
   * in flight), and an outcome whose checkout is no longer the page's is dropped.
   */
  async function readPending(why: 'load' | 'return' | 'tap'): Promise<void> {
    const checkout = pendingCheckout;
    if (!checkout || !paymentPending) return;
    Log.d('FormView', `pending answer read (${why})`);
    let outcome: PaymentReturnOutcome | null;
    try {
      outcome = await checkout.reader.readOnce();
    } catch (err) {
      // Unknown is not a verdict: the page keeps "pending", and the next return asks again.
      console.warn(
        `[FormView] could not read the pending answer (${why}) status=${refusalStatus(err) ?? 'transport'}`,
        err
      );
      return;
    }
    if (outcome === null) return;
    if (pendingCheckout !== checkout) {
      Log.d('FormView', `pending answer read (${why}) answered a checkout that ended, dropped`);
      return;
    }
    await applyPaymentOutcome(outcome);
  }

  /**
   * What one read of the pending answer changes on the page. Worded as the return page words it
   * (`/forms/success`): paid is said as a confirmed payment, a dead request releases the answer and
   * the pay button is the retry, and anything that can still change keeps "pending" with the way
   * back to Lydia's page.
   */
  async function applyPaymentOutcome(outcome: PaymentReturnOutcome): Promise<void> {
    Log.d('FormView', `pending answer outcome: ${outcome}`);
    if (outcome === 'pending') return;
    const formShown = form?.id;
    paymentPending = false;
    pendingCheckout = null;
    if (outcome === 'confirmed') {
      submitted = true;
      successMessage = m.form_success_confirmed_heading();
      successDetail = m.form_success_confirmed_desc();
    } else if (outcome === 'overCapacity') {
      submitted = true;
      paidOverCapacity = true;
    } else if (outcome === 'cash') {
      // Switched to cash elsewhere (another tab, another device): recorded, waiting in person.
      submitted = true;
      successMessage = m.form_success_cash_heading();
      successDetail = m.form_success_cash_desc();
    } else {
      if (outcome === 'declined' || outcome === 'ended') {
        paymentRetry = outcome;
        submitted = false;
        // Released: the answer drawn is theirs to send again, no longer a read-only one.
        shownAnswer = null;
      } else {
        // A final state that is neither paid nor a dead request (cancelled elsewhere): the
        // in-progress block goes, and the server's own answer says whether this person answered.
        Log.d('FormView', 'the pending answer read a final unpaid state, the answer is re-read');
      }
      if (!formShown) return;
      // The released answer gave its seat back: "full" was counted with it.
      const check = await checkSubmission(formShown);
      if (form?.id !== formShown) return;
      formFull = check.formFull;
      fullOptions = check.fullOptions ?? [];
      // The released answer may now be paid again on itself (`resumable`), or settled in person
      // (`cashSwitchable`), rather than re-filled.
      resumable = check.resumable ?? null;
      cashSwitchable = check.cashSwitchable ?? null;
      openRetryable = check.openRetryable ?? false;
      if (outcome === 'error') {
        submitted = check.hasSubmitted;
        if (!submitted) shownAnswer = null;
      }
    }
  }

  /** Reads which of the caller's answers they may still change; a failure offers no change. */
  async function loadEditableAnswers(id: string) {
    try {
      editableAnswers = await getMyEditableAnswers(id);
      Log.d('FormView', `editable answers: ${editableAnswers.length}`);
    } catch (err) {
      console.warn(
        `[FormView] editable answers read failed status=${refusalStatus(err) ?? 'transport'}`,
        err
      );
      editableAnswers = [];
    }
  }

  /** Opens one of the caller's answers for change: its values drawn, its locked questions shut. */
  function startEdit(answer: EditableAnswer) {
    if (!form) return;
    Log.d('FormView', `edit opened: ${answer.lockedItemIds.length} locked question(s)`);
    // A form taking several answers: the one being read gives way to the one being changed.
    if (!submitted) shownAnswer = null;
    editing = answer;
    tracker.reset();
    selections = selectionsFromAnswers(form.items, answer.answers as Record<string, any>);
    error = '';
    successMessage = '';
    missingAnswer = null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /**
   * Leaves the change: a single-answer form keeps drawing the answer (as saved, or as it was), a
   * form taking several goes back to a blank answer.
   */
  function stopEdit(saved: Record<string, unknown> | null) {
    if (!form || !editing) return;
    Log.d('FormView', saved ? 'edit closed after a save' : 'edit cancelled');
    const shown = saved ?? editing.answers;
    if (saved) {
      // What is read back afterwards is what was saved.
      const id = editing.id;
      ownAnswers = ownAnswers?.map((a) => (a.id === id ? { ...a, answers: saved } : a)) ?? null;
      if (shownAnswer?.id === id) shownAnswer = { ...shownAnswer, answers: saved };
    }
    editing = null;
    // The next answer (or the one read back) opens on the first page, not wherever the edit ended.
    tracker.reset();
    missingAnswer = null;
    error = '';
    selections = submitted
      ? selectionsFromAnswers(form.items, shown as Record<string, any>)
      : initialSelections(form.items);
  }

  /** Opens one of the respondent's answers to READ (a form taking several): drawn, nothing typable. */
  function openOwnAnswer(answer: OwnAnswer) {
    if (!form) return;
    Log.d('FormView', 'own answer opened to read');
    shownAnswer = answer;
    selections = selectionsFromAnswers(form.items, answer.answers as Record<string, any>);
    error = '';
    missingAnswer = null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /** Closes the answer being read: the form is blank again, for a new answer. */
  function closeOwnAnswer() {
    if (!form) return;
    Log.d('FormView', 'own answer closed');
    shownAnswer = null;
    selections = initialSelections(form.items);
  }

  /** Sends the changed answer; nothing about the price or the payment moves (server-enforced). */
  async function saveEdit() {
    if (!form || !editing) return;
    const answer = editing;
    error = '';
    if (isClosed) {
      Log.d('FormView', 'answer change refused: the form is closed');
      error = m.form_refusal_closed();
      return;
    }
    submitting = true;
    try {
      const sent = editedAnswers(visibleItems, selections, answer.lockedItemIds);
      await editFormAnswer(form.id, answer.id, sent);
      Log.d('FormView', 'answer changed');
      showToast(m.form_view_edit_saved(), 'info');
      stopEdit({ ...selections });
      void loadEditableAnswers(form.id);
    } catch (e: unknown) {
      Log.d('FormView', `answer change refused status=${refusalStatus(e) ?? 'transport'}`);
      win.adopt(e);
      error = formSubmitRefusalMessage(e, m.form_guest_submit_failed());
    } finally {
      submitting = false;
    }
  }

  /** Lydia's payer page again, for a payer who came back before confirming. */
  async function reopenCheckout(): Promise<void> {
    const url = pendingCheckout?.checkoutUrl;
    Log.d('FormView', `reopen checkout: ${url ? 'yes' : 'no address kept'}`);
    if (!url) return;
    await navigateToPayerPage(url).catch((err: unknown) =>
      console.error('[FormView] reopening the payer page failed:', err)
    );
  }

  // While an answer is pending, each return of the app to the screen reads it once - the payer
  // confirms on Lydia's page or in the Lydia app and comes back BY HAND, so no return URL is relied on.
  $effect(() => {
    if (!paymentPending || !pendingCheckout) return;
    return watchReturnsToApp(() => {
      readPending('return').catch((err: unknown) =>
        console.warn('[FormView] applying the payment read failed:', err)
      );
    });
  });

  /**
   * The send's refusal while a file is still travelling, ONE implementation for the real send and the
   * preview's test. Refused, not queued: an optional file question would otherwise go out empty
   * while the member believes the file is attached. True when it refused (and said so).
   */
  function refusedWhileUploading(): boolean {
    if (uploadingFiles.size === 0) {
      uploadWaitRefused = false;
      return false;
    }
    Log.d('FormView', `submit refused: ${uploadingFiles.size} file(s) still uploading`);
    uploadWaitRefused = true;
    return true;
  }

  /**
   * Judges the answer as the send does - a required question, what an
   * anonymous form asks to be declared - and says the first problem where the reader is looking
   * (the question's own card, brought into view). ONE judgement for the real send and the preview's
   * "Tester l'envoi", so the test passes none of the answer-content refusals a send makes (the upload wait is
   * `refusedWhileUploading`, shared the same way). True when nothing holds the answer back.
   */
  async function answerHoldsNothingBack(): Promise<boolean> {
    const missing = firstMissingAnswer(visibleItems, selections);
    missingAnswer = missing;
    if (missing) {
      // Said on the question's own card, which is brought into view: the bar is far from it. The
      // card's page is shown first - a hidden card cannot be scrolled to.
      error = '';
      Log.d('FormView', `submit held: required question ${missing.itemId} (${missing.kind})`);
      const holder = pageIndexOf(pages, missing.itemId);
      if (holder >= 0 && holder !== pageNow) {
        await tracker.goTo(holder, false);
        await tick();
      }
      document
        .getElementById(`q-${missing.itemId}`)
        ?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      return false;
    }
    // What an anonymous form asks to be declared, said on its own fields, brought into view.
    const declaredMissing = firstDeclaredProblem(askedDeclared, declared);
    if (declaredMissing) {
      declaredChecked = true;
      error = '';
      Log.d('FormView', `submit held: declared ${declaredMissing} missing or invalid`);
      document
        .getElementById('declared-identity')
        ?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      return false;
    }
    return true;
  }

  /**
   * The preview's "Tester l'envoi" (owner, 2026-11-17): the send's own judgement on the answer as it
   * stands, and the total it would charge. Nothing is sent, stored or announced.
   */
  async function testSend() {
    if (!form || !preview) return;
    Log.d('FormView', 'test send in the preview');
    error = '';
    if (refusedWhileUploading() || !(await answerHoldsNothingBack())) {
      testSendReport = null;
      return;
    }
    testSendReport = { key: answerKey, total: calculateTotal() };
    Log.d('FormView', `test send accepted: total ${testSendReport.total}`);
  }

  /** The form being answered whose kept answers are not restored yet (see {@link restoreAnswersDraft}). */
  let answersRestore: { formId: string; items: FormItem[]; empty: Record<string, any> } | null =
    null;

  /**
   * Puts the kept answers back, once, and only with the device key in hand; until then nothing is
   * saved (`answersDraftBase` stays `null`). Re-run by the effect below when the key arrives.
   */
  async function restoreAnswersDraft(stale: () => boolean = () => false): Promise<void> {
    const pending = answersRestore;
    if (!pending) return;
    const key = globalSession.deviceKeyB64;
    if (!key) {
      Log.d('FormView', `answers of ${pending.formId}: device key not here yet - restore waits`);
      return;
    }
    answersRestore = null;
    const kept = await loadAnswersDraft(pending.formId, pending.items, pending.empty, key);
    if (stale() || form?.id !== pending.formId) return;
    if (kept && !selectionsTouched(pending.empty, $state.snapshot(selections))) {
      selections = kept;
      Log.d('FormView', `answers of ${pending.formId} restored from the device`);
      showToast(m.local_draft_restored(), 'info');
    } else if (kept) {
      Log.w(
        'FormView',
        `answers of ${pending.formId}: typed before the restore - the typed ones win`
      );
    }
    answersDraftBase = pending.empty;
  }

  $effect(() => {
    if (globalSession.deviceKeyB64 && answersRestore) void restoreAnswersDraft();
  });

  /** Every typed change is kept on the device while the member is answering (see `answersDraftBase`). */
  $effect(() => {
    const base = answersDraftBase;
    const current = $state.snapshot(selections);
    if (!base || !form || editing || submitted || preview) return;
    void keepAnswersDraft(form.id, base, current, globalSession.deviceKeyB64);
  });

  async function handleSubmit(payerEmail?: string) {
    if (!form || submitting) return;
    if (preview) {
      Log.d('FormView', 'submit held: a preview sends nothing');
      return;
    }
    if (!mayRunServerAction('form submit')) return;
    if (refusedWhileUploading()) return;
    if (isNotOpenYet) {
      error = form.opensAt
        ? m.form_view_error_not_open({ date: formatFormOpensAt(form.opensAt) })
        : m.form_view_not_open_yet();
      return;
    }
    if (isClosed) {
      Log.d('FormView', 'submit refused: the form is closed');
      error = m.form_refusal_closed();
      return;
    }
    if (!userId.trim()) {
      error = m.form_view_error_login_required();
      return;
    }

    if (!(await answerHoldsNothingBack())) return;
    if (editing) {
      // A change neither prices nor pays: the payment steps below are not reached.
      await saveEdit();
      return;
    }

    if (!partyReady(party)) {
      Log.d('FormView', 'send held back: a guest has no name');
      error = m.form_seats_names_missing();
      return;
    }

    // Lydia's request/do needs the payer's address and Canari stores none, so the payer types it.
    const total = calculateTotal();
    const paysOnline = total > 0 && !(form.allowCashPayment && paymentMethodChoice === 'cash');
    if (paysOnline && !payerEmail && activePaymentProvider.current === 'lydia') {
      askingPayerEmail = true;
      return;
    }

    error = '';
    submitting = true;
    try {
      const { formCheckoutCallbacks } = await import('$lib/utils/checkoutCallbacks');
      // What is SENT is what the copy keeps: read once, before the await, never re-evaluated after it.
      const sentAnswers = visibleAnswers(visibleItems, selections);
      const sentForm = form;
      const res = await submitFormService(form.id, {
        ...(payerEmail ? { payerEmail } : {}),
        answers: sentAnswers,
        ...partyPayload(party),
        ...declaredPayload(askedDeclared, declared),
        // What the notice above showed as joined to this answer: the server joins only that.
        announcedFields: joinedAccountFields(form.respondentFields),
        ...formCheckoutCallbacks(),
        ...(total > 0 && form.allowCashPayment ? { paymentMethod: paymentMethodChoice } : {}),
        // The form is full and its list open: the answer waits in line if no place freed meanwhile.
        ...(joinOffered ? { joinWaitlist: true } : {}),
      });
      // The server holds the answer now (sent, waiting or at the checkout): the device copy is done.
      answersDraftBase = null;
      clearAnswersDraft(form.id);
      if (form.anonymous) {
        // The server keeps no link to this answer: the only copy is the member's own, posted into
        // "Mes notes" by the leader tab (`answerCopy.ts`). Never awaited past its own failure.
        void queueAnonymousAnswerCopy(
          sentForm,
          sentForm.items as AnswerCopyItem[],
          sentAnswers,
          !sentForm.allowMultipleSubmissions
        );
      }
      if (res.waiting) {
        // In line, nothing charged: the page stays, with the rank and the way out of the list.
        Log.d('FormView', `answer put on the waiting list at rank ${res.waitlistRank}`);
        submitted = true;
        ownStatus = WAITING_STATUS;
        ownSubmissionId = res.submissionId ?? null;
        waitlist = { open: waitlist?.open ?? true, rank: res.waitlistRank ?? null };
        successMessage = m.form_waitlist_joined();
        successDetail = '';
      } else if (res.checkoutUrl) {
        // On a native app the page stays behind the browser: it says the payment is in progress,
        // keeps Lydia's page to reopen, and reads the answer when the payer comes back. On the web
        // the window has already left for Lydia, and the return page takes over. The watch starts
        // BEFORE the hand-off: the browser may open and the call still reject, or resolve after the
        // app already returned to the screen - neither may lose it.
        if (res.submissionId) {
          Log.d('FormView', 'payer handed to Lydia, the answer waits for the return');
          paymentRetry = null;
          submitted = true;
          paymentPending = true;
          watchCheckout(res.submissionId, res.checkoutUrl);
        } else {
          console.warn('[FormView] a checkout came back without its submission id');
        }
        await navigateToPayerPage(res.checkoutUrl);
      } else {
        submitted = true;
        playAppSound('confirm');
        // The answer took the seat the hold kept: the server spent the hold with it.
        holdEndsAtMs = null;
        holdLapsed = false;
        // The previous request of this answer was found PAID while settling it: no new one.
        successMessage = res.alreadyPaid
          ? m.form_view_submission_already_paid()
          : m.form_view_submission_success();
        successDetail = m.form_view_redirecting();
        setTimeout(leaveForm, 1500);
      }
    } catch (e: unknown) {
      Log.d('FormView', `submit refused status=${refusalStatus(e) ?? 'transport'}`);
      win.adopt(e);
      // Worded from the refusal's CODE, never from the server's English (D6).
      error = formSubmitRefusalMessage(e, m.form_guest_submit_failed());
      // A refusal naming one question (a format, a block) shows the page that holds it.
      const refused = pageIndexOfRefusal(
        pages,
        refusalCode(e),
        e instanceof SocialApiError ? e.itemId : null
      );
      if (refused >= 0 && refused !== pageNow) await tracker.goTo(refused);
      // The form's join changed since this page read it (principle 1): the form is read again so
      // the notice shows what WILL go with the answer, and what the member typed is kept.
      if (refusalCode(e) === FORM_RESPONDENT_FIELDS_CHANGED) await reloadFormKeepingAnswers();
      // An option filled while the member typed: the page is told which, and greys it.
      if (refusalCode(e) === OPTION_FULL) await refreshFullOptions();
    } finally {
      submitting = false;
    }
  }

  /** Re-reads which options have no place left, after a refusal that named one. */
  async function refreshFullOptions(): Promise<void> {
    if (!form) return;
    const shown = form.id;
    try {
      const check = await checkSubmission(shown);
      if (form?.id === shown) fullOptions = check.fullOptions ?? [];
    } catch (err) {
      console.warn(
        `[FormView] re-reading the full options failed status=${refusalStatus(err) ?? 'transport'}`,
        err
      );
    }
  }

  /** Adopts the hold the server named (`check.seatHold`): its seconds left, counted on this page's clock. */
  function adoptSeatHold(hold: SeatHoldView | null | undefined): void {
    if (hold) {
      holdNowMs = performance.now();
      holdEndsAtMs = holdEndsAt(hold.secondsLeft, holdNowMs);
      holdLapsed = false;
      holdTaken = true;
      Log.d('FormView', `a seat is held for the caller, ${hold.secondsLeft}s left`);
    } else {
      // The server says no hold is live: one that was drawn has lapsed (or was spent elsewhere), so
      // the expired line shows and the next input takes the seat again.
      if (holdEndsAtMs !== null) holdLapsed = true;
      holdEndsAtMs = null;
      holdTaken = false;
      Log.d('FormView', 'the server names no seat hold for the caller');
    }
  }

  /** A form drawn from the saved copy is read again, from the server, the moment it is reachable. */
  $effect(() => {
    return connectivity.onReconnect(() => {
      const id = untrack(() => form?.id);
      if (!fromCopy || !id) return;
      Log.d('FormView', 'reconnected: the saved copy of the form is read again');
      void loadForm(id);
    });
  });

  /** A reconnect re-arms a refused hold: the next input asks once more (see `holdRefused`). */
  $effect(() => {
    return connectivity.onReconnect(() => {
      if (!holdRefused) return;
      Log.d('FormView', 'reconnected: a refused seat hold may be asked again at the next input');
      holdRefused = false;
    });
  });

  /** Seconds the live hold has left, 0 once it lapsed; null with no hold. */
  const holdSecondsRemaining = $derived(
    holdEndsAtMs === null ? null : holdSecondsLeft(holdEndsAtMs, holdNowMs)
  );

  /**
   * The countdown: ticks the page's monotonic clock once a second while a hold is live, and turns a
   * lapsed hold into the "expired" state. Only DRAWS the hold: the server counted the seat free from
   * the hold's own age, whatever this page shows.
   */
  $effect(() => {
    if (holdEndsAtMs === null) return;
    const ends = holdEndsAtMs;
    const tick = setInterval(() => {
      holdNowMs = performance.now();
      if (holdSecondsLeft(ends, holdNowMs) <= 0) {
        Log.d('FormView', 'the seat hold ran out');
        holdEndsAtMs = null;
        holdLapsed = true;
        holdTaken = false;
        holdRefused = false;
      }
    }, 1000);
    return () => clearInterval(tick);
  });

  /** Whether a hold is available to this person now (`seatHoldOffered`: the server re-checks each rule). */
  const holdOffered = $derived(
    seatHoldOffered({
      maxSubmissions: form?.maxSubmissions,
      anonymous: form?.anonymous,
      signedIn: !!userId,
      formFull,
      submitted,
      editing: !!editing,
      closed: isClosed,
      notOpenYet: isNotOpenYet,
      maySubmit,
      preview,
      holding: holdEndsAtMs !== null,
    })
  );

  /**
   * The person's OWN edit of an answer (a typed or chosen value, a button of a question): takes the
   * seat hold when one is due. Only DOM events reach here - a draft restored or a prefill writes the
   * state directly and fires none, so it never holds a seat (owner, 2026-12-07).
   */
  function onAnswerEdited(event: Event): void {
    if (
      event.type === 'click' &&
      !(event.target instanceof Element && event.target.closest('button, [role="button"]'))
    ) {
      return;
    }
    const due = seatHoldDue({
      offered: holdOffered,
      busy: holdBusy,
      taken: holdTaken || holdRefused,
    });
    Log.d('FormView', `answer edited (${event.type}): seat hold ${due ? 'due' : 'not due'}`);
    if (due) void takeSeatHold();
  }

  /** Asks the server for the hold and starts its countdown; reached from the first answer input only. */
  async function takeSeatHold(): Promise<void> {
    if (!form || holdBusy) return;
    const formShown = form.id;
    holdBusy = true;
    try {
      const hold = await holdSeat(formShown);
      if (form?.id !== formShown) return;
      adoptSeatHold(hold);
    } catch (e: unknown) {
      const code = refusalCode(e);
      Log.w(
        'FormView',
        `holding a seat refused status=${refusalStatus(e) ?? 'transport'} code=${code}`
      );
      showToast(formCodeMessage(code) ?? m.form_seat_hold_failed());
      // Asked once: the next input does not ask again until a reconnect or a lapse.
      holdRefused = true;
      try {
        const check = await checkSubmission(formShown);
        if (form?.id !== formShown) return;
        formFull = check.formFull;
        fullOptions = check.fullOptions ?? [];
        adoptSeatHold(check.seatHold);
        if (check.seatHold) holdRefused = false;
      } catch (err) {
        console.warn(
          `[FormView] re-reading the form after a refused hold failed status=${refusalStatus(err) ?? 'transport'}`,
          err
        );
      }
    } finally {
      holdBusy = false;
    }
  }

  /** "LIBERER MA PLACE": gives the seat back, so somebody else may take it. */
  async function giveSeatBack(): Promise<void> {
    if (!form || holdBusy) return;
    const formShown = form.id;
    holdBusy = true;
    try {
      await releaseSeatHold(formShown);
      if (form?.id !== formShown) return;
      holdEndsAtMs = null;
      holdLapsed = false;
      showToast(m.form_seat_hold_released(), 'info');
    } catch (e: unknown) {
      Log.w(
        'FormView',
        `releasing the seat refused status=${refusalStatus(e) ?? 'transport'} code=${refusalCode(e)}`
      );
      showToast(m.form_seat_hold_release_failed());
    } finally {
      holdBusy = false;
    }
  }

  /** What the server said of the waiting list and of the caller's own answer (`checkSubmission`). */
  function adoptWaitlist(check: {
    hasSubmitted: boolean;
    paymentStatus?: string;
    submissionId?: string;
    waitlist?: WaitlistView;
  }): void {
    waitlist = check.waitlist ?? null;
    ownStatus = check.hasSubmitted ? (check.paymentStatus ?? null) : null;
    ownSubmissionId = check.hasSubmitted ? (check.submissionId ?? null) : null;
    if (ownStatus === WAITING_STATUS) {
      Log.d('FormView', `the caller waits in line at rank ${waitlist?.rank ?? 'unknown'}`);
    }
  }

  /** Whether the send joins the waiting list rather than reading "Complet" (`offersWaitlistJoin`). */
  const joinOffered = $derived(
    offersWaitlistJoin({
      waitlist,
      formFull,
      submitted,
      editing: !!editing,
      closed: isClosed,
      notOpenYet: isNotOpenYet,
      maySubmit,
      preview,
    })
  );

  /** The caller's answer is a promoted one whose payment is owed: paid through the resume. */
  const paymentDue = $derived(ownStatus === PAYMENT_DUE_STATUS);
  /** The answer paid in two times whose deposit landed: its seat is held and the balance is owed. */
  const DEPOSIT_PAID_STATUS = 'paid_deposit';

  /**
   * THE CALLER LEAVES THE WAITING LIST: their waiting answer is deleted, and the page reads the
   * server's state again. Promoted meanwhile, the refusal is typed and said, and the page shows the
   * registration instead.
   */
  async function leaveList(): Promise<void> {
    const target = ownSubmissionId;
    if (!form || !target || submitting) return;
    if (!(await showConfirm(m.form_waitlist_leave_confirm(), { danger: true }))) return;
    const formShown = form.id;
    submitting = true;
    try {
      await leaveWaitlist(target);
      Log.d('FormView', `left the waiting list (${target.slice(0, 8)})`);
      showToast(m.form_waitlist_left(), 'info');
      shownAnswer = null;
    } catch (e: unknown) {
      const code = refusalCode(e);
      Log.w(
        'FormView',
        `leaving the waiting list refused status=${refusalStatus(e) ?? 'transport'} code=${code}`
      );
      showToast(formCodeMessage(code) ?? m.form_waitlist_leave_failed());
    } finally {
      submitting = false;
    }
    try {
      const check = await checkSubmission(formShown);
      if (form?.id !== formShown) return;
      submitted = check.hasSubmitted;
      formFull = check.formFull;
      fullOptions = check.fullOptions ?? [];
      resumable = check.resumable ?? null;
      cashSwitchable = check.cashSwitchable ?? null;
      openRetryable = check.openRetryable ?? false;
      adoptWaitlist(check);
    } catch (err) {
      console.warn(
        `[FormView] re-reading the answer after leaving the list failed status=${refusalStatus(err) ?? 'transport'}`,
        err
      );
    }
  }

  /** What is offered now for a failed card payment (`failedPaymentOffer`), or null. */
  const failedOffer = $derived(
    failedPaymentOffer({
      resumable,
      cashSwitchable,
      paymentDue,
      submitted,
      paymentPending,
      editing: !!editing,
      closed: isClosed,
      notOpenYet: isNotOpenYet,
      paymentsPaused: !!form?.paymentsPaused,
      preview,
    })
  );

  /**
   * PAYS THE RELEASED ANSWER AGAIN: a new Lydia request for the SAME answer (`resumeSubmissionPayment`),
   * handed to Lydia exactly as a new answer's checkout is. A refusal is worded from its code (a payment
   * already in progress, a full or closed form) and the server's offer is read again.
   */
  async function resumePayment(payerEmail?: string, retryOf?: string): Promise<void> {
    const targetId = retryOf ?? resumable?.submissionId;
    if (!form || !targetId || submitting) return;
    Log.d(
      'FormView',
      `resume payment of ${targetId}${retryOf && retryOf !== resumable?.submissionId ? ' (open request retried)' : ''}`
    );
    if (!payerEmail && activePaymentProvider.current === 'lydia') {
      resumePromptTarget = targetId;
      payerPromptFor = 'resume';
      askingPayerEmail = true;
      return;
    }
    error = '';
    submitting = true;
    const formShown = form.id;
    try {
      const { formCheckoutCallbacks } = await import('$lib/utils/checkoutCallbacks');
      const res = await resumeSubmissionPayment(targetId, {
        ...(payerEmail ? { payerEmail } : {}),
        ...formCheckoutCallbacks(),
      });
      resumable = null;
      if (res.checkoutUrl) {
        // As after a submit: the watch starts BEFORE the hand-off (`handleSubmit`).
        Log.d('FormView', 'resumed payment handed to Lydia, the answer waits for the return');
        paymentRetry = null;
        submitted = true;
        paymentPending = true;
        ownStatus = null;
        watchCheckout(res.submissionId, res.checkoutUrl);
        await navigateToPayerPage(res.checkoutUrl);
      } else {
        // The previous request was found PAID while settling it: no new one was issued.
        Log.d('FormView', `resume answered without a checkout (alreadyPaid=${!!res.alreadyPaid})`);
        submitted = true;
        successMessage = res.alreadyPaid
          ? m.form_view_submission_already_paid()
          : m.form_view_submission_success();
      }
    } catch (e: unknown) {
      Log.d('FormView', `resume refused status=${refusalStatus(e) ?? 'transport'}`);
      win.adopt(e);
      error = formSubmitRefusalMessage(e, m.form_guest_submit_failed());
      // What the server offers NOW (a seat taken meanwhile, a payment started in another tab).
      try {
        const check = await checkSubmission(formShown);
        if (form?.id !== formShown) return;
        resumable = check.resumable ?? null;
        cashSwitchable = check.cashSwitchable ?? null;
        openRetryable = check.openRetryable ?? false;
        formFull = check.formFull;
        fullOptions = check.fullOptions ?? [];
        submitted = check.hasSubmitted;
        adoptWaitlist(check);
        paymentPending = check.hasSubmitted && check.paymentStatus === 'pending';
      } catch (err) {
        console.warn(
          `[FormView] re-reading the answer after a refused resume failed status=${refusalStatus(err) ?? 'transport'}`,
          err
        );
      }
    } finally {
      submitting = false;
    }
  }

  /**
   * PAYS THE BALANCE of the caller's answer paid in two times (G-DEPOSIT): a new Lydia request for
   * what the deposit left, handed to Lydia like a checkout. The amount is the server's, never
   * computed here; a refusal is worded from its code and the answer is read again.
   */
  async function payOwnBalance(payerEmail?: string): Promise<void> {
    const targetId = ownSubmissionId;
    if (!form || !targetId || submitting) return;
    Log.d('FormView', `pay the balance of ${targetId}`);
    if (!payerEmail && activePaymentProvider.current === 'lydia') {
      payerPromptFor = 'balance';
      askingPayerEmail = true;
      return;
    }
    error = '';
    submitting = true;
    const formShown = form.id;
    try {
      const { formCheckoutCallbacks } = await import('$lib/utils/checkoutCallbacks');
      const res = await payBalance(targetId, {
        ...(payerEmail ? { payerEmail } : {}),
        ...formCheckoutCallbacks(),
      });
      if (res.checkoutUrl) {
        Log.d('FormView', 'balance handed to Lydia, the answer waits for the return');
        paymentRetry = null;
        submitted = true;
        paymentPending = true;
        ownStatus = null;
        watchCheckout(res.submissionId, res.checkoutUrl);
        await navigateToPayerPage(res.checkoutUrl);
      } else {
        Log.d('FormView', `balance answered without a checkout (alreadyPaid=${!!res.alreadyPaid})`);
        submitted = true;
        successMessage = m.form_view_submission_already_paid();
      }
    } catch (e: unknown) {
      Log.d('FormView', `balance refused status=${refusalStatus(e) ?? 'transport'}`);
      win.adopt(e);
      error = formSubmitRefusalMessage(e, m.form_balance_pay_failed());
      try {
        const check = await checkSubmission(formShown);
        if (form?.id !== formShown) return;
        ownStatus = check.hasSubmitted ? (check.paymentStatus ?? null) : null;
      } catch (err) {
        console.warn(
          `[FormView] re-reading the answer after a refused balance failed status=${refusalStatus(err) ?? 'transport'}`,
          err
        );
      }
    } finally {
      submitting = false;
    }
  }

  /** What the success banner says once an answer waits for a payment in person. */
  function cashSwitchedDetail(reply: CashSwitchReply): string {
    if (!reply.cashExpiresAt) return m.form_payment_cash_switched_desc();
    const date = new Date(reply.cashExpiresAt).toLocaleDateString(intlLocale(), {
      day: 'numeric',
      month: 'long',
    });
    return m.form_payment_cash_switched_desc_deadline({ date });
  }

  /**
   * "PAYER EN DIRECT": the SAME answer, whose card payment failed (or is still pending on Lydia's
   * page), now waits for cash (`switchSubmissionToCash`). The server cancels the Lydia request first,
   * so the answer can never also be paid online; a request found paid meanwhile answers
   * `alreadyPaid`. A refusal is worded from its code and the server's offer is read again.
   */
  async function switchToCash(submissionId: string): Promise<void> {
    if (!form || submitting) return;
    Log.d('FormView', `switch to cash of ${submissionId}`);
    if (!mayRunServerAction('form switch to cash')) return;
    error = '';
    submitting = true;
    const formShown = form.id;
    try {
      const res = await switchSubmissionToCash(submissionId);
      if (form?.id !== formShown) return;
      resumable = null;
      cashSwitchable = null;
      openRetryable = false;
      paymentRetry = null;
      paymentPending = false;
      pendingCheckout = null;
      submitted = true;
      Log.d('FormView', `switched to cash (alreadyPaid=${!!res.alreadyPaid})`);
      if (res.alreadyPaid) {
        successMessage = m.form_view_submission_already_paid();
        successDetail = '';
      } else {
        successMessage = m.form_payment_cash_switched_heading();
        successDetail = cashSwitchedDetail(res);
      }
    } catch (e: unknown) {
      Log.d('FormView', `switch to cash refused status=${refusalStatus(e) ?? 'transport'}`);
      win.adopt(e);
      error = formSubmitRefusalMessage(e, m.form_guest_submit_failed());
      // What the server offers NOW (a seat taken meanwhile, a payment found in progress).
      try {
        const check = await checkSubmission(formShown);
        if (form?.id !== formShown) return;
        resumable = check.resumable ?? null;
        cashSwitchable = check.cashSwitchable ?? null;
        openRetryable = check.openRetryable ?? false;
        formFull = check.formFull;
        fullOptions = check.fullOptions ?? [];
        // A form full with a list open: the person joins it by the ordinary send (`joinOffered`).
        adoptWaitlist(check);
        submitted = check.hasSubmitted;
        paymentPending = check.hasSubmitted && check.paymentStatus === 'pending';
        if (!paymentPending) pendingCheckout = null;
      } catch (err) {
        console.warn(
          `[FormView] re-reading the answer after a refused switch to cash failed status=${refusalStatus(err) ?? 'transport'}`,
          err
        );
      }
    } finally {
      submitting = false;
    }
  }

  /**
   * "Payer en direct" beside a payment still in progress: the form takes cash and this page knows
   * the pending answer. The server judges the rest (open, the hold, the request at Lydia).
   */
  const retryOfferedWhilePending = $derived(
    openPaymentRetryOffered({
      paymentPending,
      watching: !!pendingCheckout,
      serverOffers: openRetryable,
      editing: !!editing,
      closed: isClosed,
      notOpenYet: isNotOpenYet,
      paymentsPaused: !!form?.paymentsPaused,
      preview,
    })
  );
  const cashOfferedWhilePending = $derived(
    !!form?.allowCashPayment && !!pendingCheckout && paymentPending && !isClosed && !preview
  );

  // ── Progress bar ─────────────────────────────────────────────────
  /**
   * The answer would pay ONLINE while the server reports the form's payments paused: the submit is
   * held and the reason shown, rather than a checkout refused after the answer is written. A cash
   * answer, where the form accepts one, is not paused - it never reaches an account.
   */
  const onlinePaymentPaused = $derived(
    !editing &&
      !!form?.paymentsPaused &&
      calculateTotal() > 0 &&
      !(form.allowCashPayment && paymentMethodChoice === 'cash')
  );
  /** The visible QUESTIONS: a text or image block is read, never answered, so it counts nowhere. */
  const visibleQuestions = $derived(questionItemsOf(visibleItems));
  /** Each visible question's number, counting questions only. */
  const numbers = $derived(questionNumbers(visibleItems));
  const totalCount = $derived(visibleQuestions.length);
  const answeredCount = $derived.by(() => {
    if (!form) return 0;
    return visibleQuestions.filter((item) => isItemAnswered(item, selections[item.id])).length;
  });
  /** What `reachedEnd` waits on: `handleSubmit`'s own validation as a yes/no - every visible
   * REQUIRED question answered - a required grid one unit of its own. */
  const allRequiredAnswered = $derived(allRequiredAnsweredOf(visibleItems, selections));

  /**
   * THE PAGES (G-SECTIONS, `formPages.ts`): the visible items cut at each section; one page, drawn
   * as ever, when the form has none. Every item stays mounted - a page not shown is `hidden` - so
   * the answers, the prices and the send read the whole form regardless of the page.
   */
  const pages = $derived(pagesOf(visibleItems));
  /** Where the reader stands, by page key; back to the first page on a send, an edit and another form. */
  const tracker = createPageTracker(() => pages, 'FormView');
  const pageNow = $derived(tracker.now);
  $effect(() => {
    // A sent answer starts the next one on the first page, never on the last with the rest hidden.
    if (submitted) untrack(() => tracker.reset());
  });
  /** A priced shop form keeps its running total and order bar on EVERY page, the send only on the last. */
  const showsOrderBar = $derived(hasProductGrid && !readOnly && !priceUnavailable && !editing);
  const onLastPage = $derived(pageNow === pages.length - 1);
  /** The organiser's message for after the send (G-CONFIRM); never in the body. */
  const confirmation = $derived(confirmationOf(form?.items));

  /** "Next page": the page's own required questions are judged first, said on their cards. */
  async function nextPage() {
    const missing = firstMissingAnswer(pages[pageNow]?.items ?? [], selections);
    missingAnswer = missing;
    if (missing) {
      Log.d('FormView', `next page held: required question ${missing.itemId} (${missing.kind})`);
      error = '';
      document
        .getElementById(`q-${missing.itemId}`)
        ?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      return;
    }
    await tracker.goTo(pageNow + 1);
  }
  const progressPct = $derived(totalCount > 0 ? Math.round((answeredCount / totalCount) * 100) : 0);

  $effect(() => {
    const root = barSentinel?.closest('.page-scroll-wrap');
    if (!root) return;
    // Deliberately event-driven, not reactive to `allRequiredAnswered`: answering a question -
    // including the one that reveals a further `showIf`-conditional question right above this
    // sentinel - is a click, never a `scroll` event, so it can never run this check by itself.
    // Only an actual scroll action re-evaluates the CURRENT, live DOM state, which is why this
    // reads live geometry (`sentinelReached()`) rather than a cached `$state` flag updated by an
    // IntersectionObserver: that flag is only as fresh as the browser's own async scheduling of
    // the observer callback, and a fresh reading can still say "still visible" if the new content
    // fit inside existing slack - reintroducing the same premature latch one tick later. The
    // one-off call right after attaching the listener is what still lets a form short enough to
    // need no scrolling at all latch once its last required answer comes in - and also seeds
    // `lastScrollTotalCount` for the reactive fallback below, before any scroll has happened yet.
    const check = () => {
      lastScrollTotalCount = totalCount;
      if (!reachedEnd && allRequiredAnswered && sentinelReached()) reachedEnd = true;
    };
    root.addEventListener('scroll', check, { passive: true });
    check();
    return () => root.removeEventListener('scroll', check);
  });

  $effect(() => {
    // Reactive fallback for a form short enough that seeing everything only ever takes ONE
    // scroll: the submitter can answer the LAST required question - a click - while already
    // parked at the bottom, and no further scroll would ever happen to run the check above.
    // Gated on `totalCount` matching its value as of the last real scroll: unchanged means this
    // answer did not also reveal a new question, so nothing here relies on a stale reading the
    // way the scroll-driven check's own comment warns against - it means there is nothing NEW
    // to have missed since that last scroll actually measured this same layout.
    if (
      !reachedEnd &&
      allRequiredAnswered &&
      totalCount === lastScrollTotalCount &&
      sentinelReached()
    ) {
      reachedEnd = true;
    }
  });
</script>

<!-- "Payer en direct" beside a card payment still pending: the server cancels the request first. -->
{#snippet cashWhilePending()}
  {#if retryOfferedWhilePending && pendingCheckout}
    {const target = $derived(pendingCheckout.submissionId)}
    <div class="mt-2 flex flex-col items-center gap-2" data-testid="form-payment-retry-pending">
      <p class="text-text-muted text-center text-xs">{m.form_view_payment_retry_open_note()}</p>
      <Button
        variant="secondary"
        requiresServer
        aria-describedby="form-needs-connection"
        disabled={submitting}
        loading={submitting}
        onclick={() => void resumePayment(undefined, target)}
      >
        {m.form_view_payment_retry_open_button()}
      </Button>
    </div>
  {/if}
  {#if cashOfferedWhilePending && pendingCheckout}
    {const target = $derived(pendingCheckout.submissionId)}
    <div
      class="mt-2 flex flex-col items-center gap-2"
      data-testid="form-payment-cash-switch-pending"
    >
      <p class="text-text-muted text-center text-xs">
        {m.form_view_payment_cash_switch_in_progress_note()}
      </p>
      <Button
        variant="secondary"
        requiresServer
        aria-describedby="form-needs-connection"
        disabled={submitting}
        loading={submitting}
        onclick={() => void switchToCash(target)}
      >
        <Banknote size={16} class="mr-1.5" />{m.form_view_payment_cash_switch_button()}
      </Button>
    </div>
  {/if}
{/snippet}

<!-- The send button, one markup for the plain bar and the order bar of a form with priced grids. -->
{#snippet payButton()}
  {#if preview}
    <Button
      variant="secondary"
      class="shrink-0"
      disabled={submitting}
      data-testid="form-test-send"
      onclick={() => void testSend()}
    >
      {m.form_test_send_button()}
    </Button>
  {/if}
  <Button
    variant="primary"
    class="shrink-0"
    requiresServer={!preview}
    aria-describedby="form-needs-connection"
    disabled={
      preview ||
      submitting ||
      isNotOpenYet ||
      isClosed ||
      (!editing &&
        (submitted ||
          (formFull && !joinOffered) ||
          !maySubmit ||
          priceUnavailable ||
          onlinePaymentPaused))
    }
    loading={submitting}
    onclick={() => void handleSubmit()}
  >
    {#if preview}
      {m.form_preview_submit_disabled()}
    {:else if editing}
      <Check size={16} class="mr-1.5" />{m.form_view_edit_save()}
    {:else if paymentPending}
      <Check size={16} class="mr-1.5" />{m.form_view_pending()}
    {:else if submitted}
      <Check size={16} class="mr-1.5" />{m.form_view_sent()}
    {:else if !maySubmit}
      {cotisationHeld ? m.form_view_cotisation_held_title() : m.form_view_not_open_to_you_title()}
    {:else if priceUnavailable}
      {m.form_view_combination_closed_title()}
    {:else if joinOffered}
      <ListOrdered size={16} class="mr-1.5" />{m.form_waitlist_join_button()}
    {:else if formFull}
      {m.form_view_full()}
    {:else if calculateTotal() > 0}
      <CreditCard size={16} class="mr-1.5" />{m.form_view_pay_button({
        amount: formatCurrency(calculateTotal(), form?.currency),
      })}
    {:else}
      <Check size={16} class="mr-1.5" />{m.form_view_submit()}
    {/if}
  </Button>
{/snippet}

<!-- Where one of their answers' payment stands, worded and coloured as the responses table does. -->
{#snippet statusChip(status: string)}
  <span
    class="rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap {statusClass(status)}"
    data-testid="form-own-answer-status"
  >
    {statusLabel(status)}
  </span>
{/snippet}

<!-- Who is answering and at which price category: a form whose grids price by category. -->
{#snippet viewerTier()}
  <FormViewerTier name={getSavedDisplayName()} {tierLabels} />
{/snippet}

{#if askingPayerEmail}
  <PayerEmailPrompt
    onSubmit={(email) => {
      askingPayerEmail = false;
      if (payerPromptFor === 'resume') void resumePayment(email, resumePromptTarget ?? undefined);
      else if (payerPromptFor === 'balance') void payOwnBalance(email);
      else void handleSubmit(email);
      payerPromptFor = 'submit';
    }}
    onClose={() => {
      askingPayerEmail = false;
      payerPromptFor = 'submit';
    }}
  />
{/if}

<!--
  THE PAGE COLUMN IS DECLARED. This was `mx-auto max-w-2xl` - 672px, eight pixels off the reading
  measure and belonging to no scale, which is the same thing `/legal/*` was carrying when the width
  sweep reached it. A form being filled in is a column of prose with inputs in it, so it takes the
  measure the feed sets rather than one this page chose for itself.
-->
<PageContainer width="reading">
  <!-- Back + Share -->
  <div class="mb-6 flex items-center justify-between">
    <BackArrow onclick={leaveForm} label={m.common_back()} />
    {#if form}
      <div class="flex items-center gap-1">
        <Button variant="ghost" size="compact" onclick={copyFormLink}>
          <Link size={13} />{m.form_view_share()}
        </Button>
        <Button variant="ghost" size="compact" onclick={() => (qrOpen = true)}>
          <QrCode size={13} />{m.qr_button()}
        </Button>
      </div>
    {/if}
  </div>

  {#if loading}
    <div class="flex justify-center py-24">
      <div
        class="border-accent-icon h-8 w-8 animate-spin rounded-full border-4 border-t-transparent"
      ></div>
    </div>
  {:else if error && !form}
    <div class="border-cn-border space-y-3 rounded-3xl border bg-(--cn-surface) p-10 text-center">
      <p class="text-red-err font-semibold">{error}</p>
    </div>
  {:else if form}
    {#if fromCopy}
      <div class="mb-4"><SavedCopyNotice /></div>
    {/if}
    {#if preview}
      <p
        class="border-amber-warn/30 bg-amber-warn/10 text-text-main mb-4 rounded-2xl border-2 px-4 py-3 text-sm font-medium"
        data-testid="form-preview-banner"
        role="status"
      >
        {m.form_preview_banner()}
      </p>
    {/if}
    <!-- ── Header ── -->
    <FormHeader {form} {submitted} children={tierLabels.length > 0 ? viewerTier : undefined} />

    <!-- ── Progress bar ── -->
    {#if !readOnly && totalCount > 0}
      <div class="mb-5 flex items-center gap-3">
        <div class="bg-cn-border/60 h-2 flex-1 overflow-hidden rounded-full">
          <div
            class="bg-accent h-full rounded-full transition-all duration-500"
            style="width:{progressPct}%"
          ></div>
        </div>
        <span class="text-text-muted shrink-0 text-xs font-bold tabular-nums">
          {answeredCount} / {totalCount}
        </span>
      </div>
    {/if}

    <!-- ── Linked agenda event ── -->
    {#if linkedAgendaEvent}
      <a
        data-form-linked-event
        href={resolve(
          agendaAssociationSlug
            ? `associations/${encodeURIComponent(agendaAssociationSlug)}`
            : 'associations'
        )}
        class="border-accent/35 bg-accent/10 hover:bg-accent/15 mb-4 flex items-center gap-3 rounded-2xl border px-4 py-3 transition-colors"
      >
        <div class="bg-accent/25 text-cn-dark shrink-0 rounded-xl p-2">
          <CalendarDays size={18} />
        </div>
        <div class="min-w-0 flex-1">
          <p class="text-text-muted text-xs font-bold">
            {m.form_view_event_linked()}
          </p>
          <p class="text-text-main truncate text-sm font-semibold">{linkedAgendaEvent.title}</p>
        </div>
        <span class="text-cn-dark shrink-0 text-xs font-semibold">{m.form_view_event_see()}</span>
      </a>
    {/if}

    <!-- ── Closed (the manager's close or a date that came) ── -->
    {#if isClosed}
      <p
        class="text-text-muted mb-4 text-center text-sm font-medium"
        data-testid="form-closed-notice"
      >
        {m.form_view_closed()}
      </p>
    {/if}

    <!-- ── Not open yet ── -->
    {#if isNotOpenYet && !form.opensAt}
      <p
        class="border-accent/40 bg-accent/20 text-accent-text mb-4 rounded-2xl border px-4 py-4 text-sm font-semibold"
        data-testid="form-not-open-notice"
      >
        {m.form_view_not_open_yet()}
      </p>
    {:else if isNotOpenYet && form.opensAt}
      <div
        class="border-accent/40 bg-accent/20 mb-4 flex items-center justify-between gap-4 rounded-2xl border px-4 py-4"
      >
        <p class="text-accent-text text-sm font-semibold" data-testid="form-not-open-notice">
          {m.form_view_opens_at({ date: formatFormOpensAt(form.opensAt) })}
        </p>
        {#if reminder.loaded}
          <Button
            variant={reminder.subscribed ? 'primary' : 'secondary'}
            size="compact"
            onclick={reminder.toggle}
            disabled={reminder.toggling}
          >
            {#if reminder.subscribed}
              <BellOff size={13} />{m.form_view_reminder_active()}
            {:else}
              <Bell size={13} />{m.form_view_remind_me()}
            {/if}
          </Button>
        {/if}
      </div>
    {/if}

    <!-- ── Not open to this person ── -->
    {#if !maySubmit}
      <div class="border-cn-border mb-4 rounded-2xl border bg-(--cn-surface) px-5 py-5 text-center">
        <div
          class="bg-cn-border/40 text-text-muted mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl"
        >
          <Lock size={20} />
        </div>
        <p class="text-text-main text-sm font-bold">
          {cotisationHeld
            ? m.form_view_cotisation_held_title()
            : m.form_view_not_open_to_you_title()}
        </p>
        <p class="text-text-muted mt-1 text-xs">
          {cotisationHeld ? m.form_view_cotisation_held_desc() : m.form_view_not_open_to_you_desc()}
        </p>
      </div>
    {/if}

    <!-- The combination they answered their way into does not exist. Separate from the block above
         on purpose: that one is about who they ARE and is fixed for the whole visit, this one moves
         as they answer and is theirs to undo. -->
    {#if maySubmit && priceUnavailable && !readOnly && !editing}
      <div
        class="border-cn-border bg-cn-border/10 mb-4 flex items-start gap-3 rounded-2xl border px-5 py-4"
      >
        <div class="text-text-muted shrink-0 pt-0.5"><Ban size={18} /></div>
        <div class="min-w-0">
          <p class="text-text-main text-sm font-bold">{m.form_view_combination_closed_title()}</p>
          <p class="text-text-muted mt-1 text-xs">{m.form_view_combination_closed_desc()}</p>
        </div>
      </div>
    {/if}

    <!-- ── Changing an answer: what is changed, and the way out ── -->
    {#if editing}
      <div
        class="border-accent/40 bg-accent/10 mb-4 flex items-start justify-between gap-3 rounded-2xl border px-4 py-3"
        role="status"
        data-testid="form-edit-banner"
      >
        <p class="text-text-main text-sm font-medium">
          {form.requiresPayment
            ? m.form_view_edit_banner({ date: formatFormOpensAt(editing.createdAt) })
            : m.form_view_edit_banner_free({ date: formatFormOpensAt(editing.createdAt) })}
        </p>
        <Button variant="ghost" size="compact" class="shrink-0" onclick={() => stopEdit(null)}>
          {m.form_view_edit_cancel()}
        </Button>
      </div>
    {:else if shownAnswer && !submitted}
      <!-- A form taking several answers: one of theirs opened to read. -->
      <div
        class="border-cn-border mb-4 flex items-start justify-between gap-3 rounded-2xl border bg-(--cn-surface) px-4 py-3"
        role="status"
        data-testid="form-own-answer-banner"
      >
        <p class="text-text-main flex flex-wrap items-center gap-2 text-sm font-medium">
          {m.form_view_answer_view_banner({ date: formatFormOpensAt(shownAnswer.createdAt) })}
          {@render statusChip(shownAnswer.paymentStatus)}
        </p>
        <Button variant="ghost" size="compact" class="shrink-0" onclick={closeOwnAnswer}>
          {m.form_view_answer_view_close()}
        </Button>
      </div>
    {:else if form.allowMultipleSubmissions && answerRows.length > 0}
      <!-- A form taking several answers: each is read, and changed where the form allows, separately. -->
      <div
        class="border-cn-border mb-4 rounded-2xl border bg-(--cn-surface) px-4 py-3"
        data-testid="form-own-answers"
      >
        <p class="text-text-main mb-2 text-sm font-bold">{m.form_view_my_answers_title()}</p>
        <ul class="space-y-1">
          {#each answerRows as row (row.id)}
            <li class="flex items-center justify-between gap-3">
              <span class="text-text-muted flex flex-wrap items-center gap-2 text-sm">
                {m.form_view_my_answer_row({ date: formatFormOpensAt(row.createdAt) })}
                {@render statusChip(row.paymentStatus)}
              </span>
              <span class="flex shrink-0 items-center gap-1">
                {#if row.own}
                  {const own = $derived(row.own)}
                  <Button variant="ghost" size="compact" onclick={() => openOwnAnswer(own)}>
                    <Eye size={14} class="mr-1" />{m.form_view_answer_view()}
                  </Button>
                {/if}
                {#if row.editable}
                  {const editable = $derived(row.editable)}
                  <Button variant="soft" size="compact" onclick={() => startEdit(editable)}>
                    <Pencil size={14} class="mr-1" />{m.form_view_edit_answer_short()}
                  </Button>
                {/if}
              </span>
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    <!-- ── Answered, anonymously: never an empty form that looks answerable ── -->
    {#if answeredAnonymously}
      <div
        class="border-cn-border mb-4 rounded-2xl border bg-(--cn-surface) px-5 py-5 text-center"
        data-testid="form-already-answered"
      >
        <div
          class="bg-green-ok/15 text-green-ok mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl"
        >
          <Check size={20} />
        </div>
        <p class="text-text-main text-sm font-bold">{m.form_view_already_answered_title()}</p>
        <p class="text-text-muted mt-1 text-xs">
          {anonymousCopy
            ? m.form_view_already_answered_anonymous_copy_note()
            : m.form_view_already_answered_anonymous_note()}
        </p>
        {#if anonymousCopy}
          <div class="border-cn-border mt-3 rounded-xl border px-4 py-3 text-left">
            <p class="text-text-main text-xs font-bold">{m.form_view_answer_copy_title()}</p>
            <p
              class="text-text-main mt-1 text-sm whitespace-pre-wrap"
              data-testid="form-anonymous-copy"
            >
              {anonymousCopy}
            </p>
          </div>
        {/if}
      </div>
    {/if}

    <!-- ── Success ── -->
    {#if successMessage}
      <div
        class="border-green-ok/30 bg-green-ok/10 mb-4 flex items-center gap-3 rounded-2xl border px-5 py-4"
      >
        <div class="text-green-ok shrink-0 rounded-xl bg-green-100 p-2 dark:bg-green-900/40">
          <Check size={20} />
        </div>
        <div>
          <p class="font-bold text-green-700 dark:text-green-300">{successMessage}</p>
          {#if successDetail}
            <p class="mt-0.5 text-xs text-green-600/70 dark:text-green-400/70">
              {successDetail}
            </p>
          {/if}
        </div>
      </div>
    {/if}

    <!-- ── The seat kept for ten minutes from the first answer input: its countdown, and its expiry ── -->
    {#if holdSecondsRemaining !== null}
      <div
        class="border-cn-border mb-4 flex flex-col gap-3 rounded-2xl border bg-(--cn-surface) px-5 py-4 sm:flex-row sm:items-center"
        role="status"
        data-testid="form-seat-hold"
      >
        <div class="min-w-0 flex-1">
          <p class="text-text-main font-semibold">
            {m.form_seat_hold_active({ time: holdCountdownText(holdSecondsRemaining) })}
          </p>
          <p class="text-text-muted mt-0.5 text-sm">{m.form_seat_hold_active_note()}</p>
        </div>
        <Button
          variant="secondary"
          class="shrink-0"
          disabled={holdBusy}
          onclick={() => void giveSeatBack()}
        >
          {m.form_seat_hold_release_button()}
        </Button>
      </div>
    {:else if holdLapsed}
      <p
        class="border-cn-border text-amber-warn-text mb-4 rounded-2xl border bg-(--cn-surface) px-5 py-4 font-semibold"
        role="status"
        data-testid="form-seat-hold-expired"
      >
        {m.form_seat_hold_expired()}
      </p>
    {/if}

    <!-- ── In line: the rank, and the way out of the list ── -->
    {#if ownStatus === WAITING_STATUS && waitlist?.rank}
      <div
        class="border-cn-border mb-4 flex flex-col gap-3 rounded-2xl border bg-(--cn-surface) px-5 py-4 sm:flex-row sm:items-center"
        role="status"
        data-testid="form-waitlist-rank"
      >
        <div class="min-w-0 flex-1">
          <p class="text-text-main font-semibold">{waitlistRankText(waitlist.rank)}</p>
          <p class="text-text-muted mt-0.5 text-sm">{m.form_waitlist_waiting_note()}</p>
        </div>
        <Button
          variant="secondary"
          class="shrink-0"
          disabled={submitting}
          onclick={() => void leaveList()}
        >
          {m.form_waitlist_leave_button()}
        </Button>
      </div>
    {/if}

    <!-- ── Paid in two times (G-DEPOSIT): the deposit holds the seat, the balance is asked here ── -->
    {#if ownStatus === DEPOSIT_PAID_STATUS && ownSubmissionId}
      <div
        class="border-cn-border mb-4 flex flex-col gap-3 rounded-2xl border bg-(--cn-surface) px-5 py-4 sm:flex-row sm:items-center"
        role="status"
        data-testid="form-balance-due"
      >
        <div class="min-w-0 flex-1">
          <p class="text-text-main font-semibold">{m.form_balance_due_title()}</p>
          <p class="text-text-muted mt-0.5 text-sm">
            {form.balanceDueAt
              ? m.form_balance_due_note({ date: new Date(form.balanceDueAt).toLocaleString() })
              : m.form_balance_due_note_nodate()}
          </p>
        </div>
        <Button
          variant="primary"
          class="shrink-0"
          disabled={submitting}
          loading={submitting}
          onclick={() => void payOwnBalance()}
        >
          <CreditCard size={16} class="mr-1.5" />{m.form_balance_pay_button()}
        </Button>
      </div>
    {/if}

    <!-- ── A failed card payment: the SAME answer, paid again online or in person, nothing to re-fill ── -->
    {#if failedOffer}
      <div
        class="border-amber-warn/30 bg-amber-warn/10 mb-4 flex flex-col gap-3 rounded-2xl border px-5 py-4 sm:flex-row sm:items-center"
        role="status"
        data-testid="form-payment-resume"
      >
        <div class="min-w-0 flex-1">
          <p class="text-amber-warn-text font-semibold">
            {paymentDue ? m.form_waitlist_payment_due_title() : m.form_view_payment_resume_title()}
          </p>
          <p class="text-text-muted mt-0.5 text-sm">
            {#if paymentDue}
              {m.form_waitlist_payment_due_note({
                amount: formatCurrency(failedOffer.answer.amountCents, form.currency),
              })}
            {:else if failedOffer.resume && failedOffer.cash}
              {m.form_view_payment_failed_choice_note({
                amount: formatCurrency(failedOffer.answer.amountCents, form.currency),
              })}
            {:else if failedOffer.cash}
              {m.form_view_payment_failed_cash_note({
                amount: formatCurrency(failedOffer.answer.amountCents, form.currency),
              })}
            {:else}
              {m.form_view_payment_resume_note({
                amount: formatCurrency(failedOffer.answer.amountCents, form.currency),
              })}
            {/if}
          </p>
        </div>
        <div class="flex shrink-0 flex-wrap gap-2">
          {#if failedOffer.resume}
            <Button
              variant="primary"
              disabled={submitting}
              loading={submitting}
              onclick={() => void resumePayment()}
            >
              <CreditCard size={16} class="mr-1.5" />{m.form_view_payment_resume_button()}
            </Button>
          {/if}
          {#if failedOffer.cash}
            {const target = $derived(failedOffer.answer.submissionId)}
            <Button
              variant={failedOffer.resume ? 'secondary' : 'primary'}
              disabled={submitting}
              onclick={() => void switchToCash(target)}
            >
              <Banknote size={16} class="mr-1.5" />{m.form_view_payment_cash_switch_button()}
            </Button>
          {/if}
        </div>
      </div>
    {/if}

    <!-- ── Questions ── (an input here is the person's own edit: it takes the seat hold) -->
    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div
      id="form-pages"
      oninput={onAnswerEdited}
      onchange={onAnswerEdited}
      onclick={onAnswerEdited}
    >
      {#each pages as formPage, pageNo (formPage.key)}
        <!-- One page: all of it when the form has no section. A page not shown is hidden, never unmounted. -->
        <div
          id={pageDomId(formPage.key)}
          tabindex="-1"
          class="space-y-3 outline-none sm:space-y-4"
          hidden={pageNo !== pageNow}
        >
          {#if formPage.section}
            <FormBlock item={formPage.section} formTitle={form.title} />
          {/if}
          {#each formPage.items as item (item.id)}
            <!-- A text or image block: what the organiser says between the questions, no answer. -->
            {#if isFormBlock(item)}
              <FormBlock {item} formTitle={form.title} />
              <!-- A priced grid draws its own card: the product photo spans it, the price sits by the title. -->
            {:else if isProductGrid(item) && item.productGrid}
              <ProductGridQuestion
                {item}
                grid={item.productGrid}
                bind:value={selections[item.id]}
                disabled={readOnly || isNotOpenYet || isClosed || lockedItems.has(item.id)}
                prices={price.productGridPrices[item.id]}
                currency={form.currency}
                error={questionError(item)}
              />
            {:else}
              <FormQuestion
                {item}
                index={(numbers.get(item.id) ?? 1) - 1}
                bind:value={selections[item.id]}
                bind:other={selections[otherKey(item.id)]}
                bind:comment={selections[commentKey(item.id)]}
                disabled={readOnly || isNotOpenYet || isClosed || lockedItems.has(item.id)}
                formId={form.id}
                currency={form.currency}
                fileRetentionDays={form.fileRetentionDays}
                {optionModifier}
                {optionClosed}
                optionFull={(opt) => optionFull(opt, item.id)}
                seatLabels={seatLabelsFor(item)}
                error={questionError(item)}
                onUploadingChange={(busy) =>
                  setUploadBusy(uploadingFiles, item.id, busy, () => (uploadWaitRefused = false))
                }
              />
            {/if}
            <!-- A question that set the price stays as answered: no top-up, no partial refund - said
             while it is changed and while it is read. -->
            {#if lockedItems.has(item.id)}
              <p class="text-text-muted -mt-1 flex items-center gap-1.5 px-1 text-xs">
                <Lock size={12} />{m.form_view_edit_locked_note()}
              </p>
            {/if}
          {/each}
        </div>
      {/each}
      <FormPager
        index={pageNow}
        count={pages.length}
        onPrevious={() => void tracker.goTo(pageNow - 1)}
        onNext={() => void nextPage()}
      />
    </div>

    <!-- The organiser's confirmation message (G-CONFIRM): once the answer is sent, never before. -->
    {#if submitted && !editing && confirmation}
      <div class="mt-4" data-testid="form-confirmation">
        <FormBlock item={confirmation} formTitle={form.title} />
      </div>
    {/if}

    <!-- ── Online payment paused: the organiser has no account to receive it right now ── -->
    {#if onlinePaymentPaused && !readOnly && !editing}
      <div
        class="border-amber-warn/30 bg-amber-warn/10 text-amber-warn-text mt-4 rounded-2xl border px-4 py-3 text-sm"
        role="status"
      >
        <p class="font-semibold">{m.form_view_payments_paused_title()}</p>
        <p>{m.form_view_payments_paused_note()}</p>
      </div>
    {/if}

    <!-- ── Who answered: declared on an anonymous form, joined from the account (and said) on a
         named one ── -->
    {#if !readOnly && !editing}
      <DeclaredIdentityFields
        asked={askedDeclared}
        bind:values={declared}
        showErrors={declaredChecked}
        anonymous
        disabled={submitting || preview}
      />
      <RespondentNotice
        respondentFields={form.respondentFields}
        anonymous={form.anonymous ?? false}
        declared={askedDeclared}
      />
    {/if}

    <!-- ── Seats of the answer (G-SEATS) and the early-bird note (G-DATEPRICE) ── -->
    {#if seatsMax > 1 && !readOnly && !editing}
      <SeatsPicker max={seatsMax} bind:party disabled={submitting || preview} />
    {/if}
    {#if form.depositCents != null && form.balanceDueAt && !readOnly && !editing}
      <p class="text-text-muted text-xs" data-testid="deposit-note">
        {m.form_deposit_note({
          amount: formatCurrency(form.depositCents, form.currency),
          date: new Date(form.balanceDueAt).toLocaleString(),
        })}
      </p>
    {/if}
    {#if earlyBirdNow != null && form.earlyBirdEndsAt && !readOnly && !editing}
      <p class="text-text-muted text-xs" data-testid="early-bird-note">
        {m.form_early_bird_note({
          percent: earlyBirdNow,
          date: new Date(form.earlyBirdEndsAt).toLocaleString(),
        })}
      </p>
    {/if}

    <!-- ── Payment method (cash vs online) ── -->
    {#if calculateTotal() > 0 && form.allowCashPayment && !readOnly && !cashOnly && !editing}
      <PaymentMethodChoice bind:method={paymentMethodChoice} />
    {/if}

    <!-- ── Error ── -->
    {#if shownError}
      <div
        class="border-red-err/30 bg-red-err/10 text-red-err mt-4 rounded-2xl border px-4 py-3 text-sm font-medium dark:bg-red-950/20"
      >
        {shownError}
      </div>
    {/if}
  {/if}
</PageContainer>

<!-- ── Submit bar: sits at the end by default, sticks for good once earned ── -->
<!-- Hidden while one of several answers is READ: nothing is sent from there, "Fermer" goes back. -->
{#if
  form &&
  !loading &&
  !(shownAnswer && !submitted) &&
  (onLastPage || (submitted && !editing) || showsOrderBar)
}
  <!-- `position: sticky`, never `fixed`: .page-scroll-wrap (the ancestor this bar renders
       inside) has `will-change: transform` (app.css, for swipe-nav-between-tabs), which makes
       it the containing block for `position: fixed` descendants - and on real mobile browsers,
       a `fixed` descendant of a `will-change: transform` ancestor can lose its own compositing
       layer mid-scroll and disappear entirely until the next reflow (measured on-device: it
       vanished after a scroll and never came back on its own). `sticky` is not redirected by a
       transformed ancestor the same way and is computed against the actual scrolling viewport,
       so it does not carry that failure mode.

       Only this OUTER wrapper's position/spacing changes between the two states - the card
       inside keeps the exact same look either way, so detaching from the flow at `reachedEnd`
       reads as the same bar continuing to float, never as a swap to a different-looking element.

       No `calc(4rem + safe-area)` clearance and no manually measured/reserved height either:
       `position: sticky` never leaves the document flow the way `fixed` does, so the browser
       already reserves this bar's own natural spot on its own - reaching the true bottom always
       settles it back there, right after the last question, for free. -->
  <!--
    THE STICKY BAR LINES UP WITH THE COLUMN ABOVE IT, and takes its width from the same declaration
    rather than repeating a number. It cannot simply live INSIDE the column: it is rendered outside
    it so that it can stick to the viewport, so the alignment has to be restated - but restating the
    VALUE is what let the two drift apart in the first place. The padding matches `PageContainer`'s
    at every breakpoint for the same reason.
  -->
  <div
    class="mx-auto {PAGE_WIDTHS.reading} px-4 pb-3 md:px-8 {reachedEnd || hasProductGrid
      ? 'sticky bottom-0 z-50 md:pb-5'
      : ''}"
  >
    {#if !preview}
      <NeedsConnectionNote id="form-needs-connection" class="mb-2 justify-center" />
    {/if}
    {#if preview && shownTestReport}
      <p
        class="border-cn-border/60 bg-cn-surface text-text-main mb-2 rounded-2xl border px-4 py-3 text-sm shadow-lg"
        data-testid="form-test-send-report"
        role="status"
      >
        {shownTestReport.total > 0
          ? m.form_test_send_ok_paid({
              amount: formatCurrency(shownTestReport.total, form.currency),
            })
          : m.form_test_send_ok_free()}
      </p>
    {/if}
    <!-- AN ORDER IS TOTALLED WHERE IT IS PAID, from the first item (owner's mockup, 2026-11-06): a
         form with a priced grid keeps the bar stuck from the start, with the order's recap. -->
    {#if showsOrderBar}
      <ProductGridOrderBar
        lines={price.gridLines}
        totalCents={calculateTotal()}
        currency={form.currency}
        items={form.items}
        action={onLastPage ? payButton : undefined}
      />
    {:else}
      <div
        class="border-cn-border/60 bg-cn-surface flex items-center gap-3 rounded-2xl border px-4 py-3 shadow-lg"
      >
        <div class="min-w-0 flex-1">
          {#if editing}
            <span class="text-text-main text-sm font-semibold">{m.form_view_edit_answer()}</span>
          {:else if submitted}
            <!-- ONE LINE when it fits, wraps when it does not (owner, 2026-11-14): status and short edit action share a row; the sent button already carries the check, so neither text carries an icon. -->
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span class="text-green-ok text-sm font-bold whitespace-nowrap">
                {m.form_view_response_sent()}
              </span>
              <!-- One answer to this form: it is reopened from here (several: the list above). -->
              {#if !form.allowMultipleSubmissions && editableAnswers.length > 0}
                <Button
                  variant="link"
                  size="compact"
                  class="whitespace-nowrap"
                  data-testid="form-edit-open"
                  onclick={() => startEdit(editableAnswers[0])}
                >
                  {m.form_view_edit_answer_short()}
                </Button>
              {/if}
            </div>
          {:else if priceUnavailable}
            <span class="text-text-muted text-sm">{m.form_view_combination_closed_title()}</span>
          {:else if calculateTotal() > 0}
            <div>
              <p class="text-text-muted text-xs font-medium">
                {m.form_view_total_to_pay()}{appliedPricingLabel}
              </p>
              <p class="text-cn-dark text-lg font-bold">
                {formatCurrency(calculateTotal(), form.currency)}
              </p>
            </div>
          {:else}
            <span class="text-text-muted text-sm">{m.form_view_submit()}</span>
          {/if}
        </div>
        {@render payButton()}
      </div>
    {/if}

    {#if paymentPending && pendingCheckout?.checkoutUrl}
      <!-- This page handed the payer to Lydia: they come back by hand, and the page reads on return. -->
      <div class="mt-2 flex flex-col items-center gap-2" role="status" data-payment-in-progress>
        <p class="text-amber-warn-text text-center text-sm font-medium">
          {updatesOnReturn
            ? m.form_view_payment_in_progress_note()
            : m.form_view_payment_in_progress_note_desktop()}
        </p>
        <div class="flex flex-wrap justify-center gap-2">
          <Button variant="secondary" onclick={() => void reopenCheckout()}>
            {m.form_view_payment_reopen()}
          </Button>
          {#if !updatesOnReturn}
            <Button variant="secondary" onclick={() => void readPending('tap')}>
              {m.form_view_payment_check()}
            </Button>
          {/if}
        </div>
        {@render cashWhilePending()}
      </div>
    {:else if paymentPending}
      <p class="text-amber-warn-text mt-2 text-center text-sm font-medium">
        {m.form_view_payment_pending_note()}
      </p>
      {@render cashWhilePending()}
    {:else if paidOverCapacity}
      <p class="text-amber-warn-text mt-2 text-center text-sm font-medium" role="status">
        {m.form_success_over_capacity_heading()} - {overCapacityDescription(paidOverCapacityInLine)}
      </p>
    {:else if paymentRetry && !submitted}
      <p class="text-amber-warn-text mt-2 text-center text-sm font-medium" role="status">
        {paymentRetry === 'declined'
          ? m.form_view_payment_declined_note()
          : m.form_view_payment_ended_note()}
      </p>
    {:else if joinOffered}
      <p class="text-text-muted mt-2 text-center text-sm font-medium">
        {m.form_waitlist_join_note()}
      </p>
    {:else if formFull && !submitted && !editing}
      <p class="text-text-muted mt-2 text-center text-sm font-medium">
        {m.form_view_form_full_note()}
      </p>
    {/if}
  </div>

  <div bind:this={barSentinel}></div>
{/if}

{#if form && qrOpen}
  <QrCodeModal
    open
    url={publicAppUrl(formPath)}
    label={form.title}
    owner={form.associationName}
    intro={m.form_qr_intro()}
    onClose={() => (qrOpen = false)}
  />
{/if}
