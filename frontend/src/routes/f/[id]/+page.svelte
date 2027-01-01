<script lang="ts">
  import Input from '$lib/components/ui/Input.svelte';
  import { navigateToPayerPage } from '$lib/utils/paymentPage';
  import { resolve } from '$app/paths';
  import { Log } from '$lib/utils/Log';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { onMount, tick } from 'svelte';
  import { Ban, Banknote, Check, CreditCard, RotateCcw } from '@lucide/svelte';
  import { currentUserId } from '$lib/stores/user';
  import {
    getPublicForm,
    submitPublicForm,
    uploadPublicFormFile,
    PublicFormUnavailableError,
    type FormItem,
    type PublicForm,
    type UploadedAnswerFile,
  } from '$lib/forms/api';
  import { SvelteSet } from 'svelte/reactivity';
  import { errorShownWhileUploading, setUploadBusy } from '$lib/forms/uploadWait';
  import { GUEST_FILE_MAX_BYTES, FILE_QUESTION_TYPE } from '$lib/forms/fileQuestion';
  import type { XhrUploadOptions } from '$lib/utils/uploadXhr';
  import {
    firstMissingAnswer,
    formatAmount,
    initialSelections,
    isItemAnswered,
    missingAnswerMessage,
    visibleAnswers,
    visibleItems as visibleItemsOf,
    type MissingAnswer,
    type Selections,
  } from '$lib/forms/fillAnswers';
  import { commentKey, otherKey } from '$lib/forms/answerText';
  import { useFormWindow } from '$lib/forms/useFormWindow.svelte';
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
  import { formSubmitRefusalMessage } from '$lib/forms/answerBounds';
  import { isOptionFull, OPTION_FULL } from '$lib/forms/optionQuota';
  import { refusalCode } from '$lib/utils/apiRefusal';
  import { SocialApiError } from '$lib/associations/api';
  import { formatFormOpensAt } from '$lib/posts/postComposerDraft';
  import FormHeader from '$lib/components/forms/FormHeader.svelte';
  import FormQuestion from '$lib/components/forms/FormQuestion.svelte';
  import { isGuestMenu, seatLabelsOf } from '$lib/forms/guestMenu';
  import FormBlock from '$lib/components/forms/FormBlock.svelte';
  import { isFormBlock, questionNumbers } from '$lib/forms/formBlocks';
  import FormPager from '$lib/components/forms/FormPager.svelte';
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
  import ProductGridOrderBar from '$lib/components/forms/ProductGridOrderBar.svelte';
  import PaymentMethodChoice from '$lib/components/forms/PaymentMethodChoice.svelte';
  import PayerEmailPrompt from '$lib/components/payments/PayerEmailPrompt.svelte';
  import GuestIdentityFields from '$lib/components/forms/GuestIdentityFields.svelte';
  import DeclaredIdentityFields from '$lib/components/forms/DeclaredIdentityFields.svelte';
  import {
    askedDeclaredFields,
    declaredPayload,
    emptyDeclaredValues,
    firstDeclaredProblem,
  } from '$lib/forms/respondentFields';
  import {
    askedGuestFields,
    emptyGuestIdentity,
    firstGuestFieldProblem,
    guestIdentityPayload,
    payerPromptNeeded,
  } from '$lib/forms/guestIdentity';
  import Button from '$lib/components/ui/Button.svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import { m } from '$lib/paraglide/messages';
  import { provideGuestVoice } from '$lib/forms/guestVoice';
  import { offersOnlyCash } from '$lib/forms/publish';

  /**
   * A PUBLIC FORM, ANSWERED WITHOUT AN ACCOUNT (user, 2026-09-30) - the page a shared link opens.
   *
   * It is not the member's fill page with the member parts switched off: that page holds a pending
   * answer's lifecycle, a reminder and a session, none of which a guest has. What the two share is
   * what a question IS - its card, the rules for an answer, the header - and, since a guest may pay
   * (WP-P1 of the paid public forms chantier), what an answer COSTS (`fillPriceState`) and how it is
   * paid (`PaymentMethodChoice`, `PayerEmailPrompt`): those are the components and functions both
   * use, so a question type or a price rule added once works on both.
   *
   * A signed-in member is sent to the member page, where the form knows who they are.
   */
  /** Every shared fill component below says "vous" here (owner, 2026-12-18). */
  provideGuestVoice();
  const formId = $derived(page.params.id ?? '');

  let form = $state<PublicForm | null>(null);
  let loading = $state(true);
  let loadError = $state('');
  let selections = $state<Selections>({});
  let honeypot = $state('');
  let error = $state('');
  // A send was refused for a file still travelling. The sentence is DERIVED from this and the live
  // upload set (`shownError`), so it clears the moment the last upload settles - no timer.
  let uploadWaitRefused = $state(false);
  let submitting = $state(false);
  let submitted = $state(false);
  /** The amount a guest owes in cash once the answer is recorded; null when nothing is owed. */
  let cashOwedCents = $state<number | null>(null);
  /** The reference the server gave a cash answer, for the guest to give the organiser. */
  let cashReference = $state<string | null>(null);
  let paymentMethodChoice = $state<'online' | 'cash'>('online');
  /** Online is paused and cash is accepted: the answer is paid in cash, no online choice shown. */
  const cashOnly = $derived(offersOnlyCash(form));
  $effect(() => {
    if (cashOnly) paymentMethodChoice = 'cash';
  });
  let askingPayerEmail = $state(false);
  /** The required question the last send stopped on: its card says why, until it is answered. */
  let missingAnswer = $state<MissingAnswer | null>(null);
  /** The name and e-mail the form asks a guest, as typed ("Vos coordonnees"). */
  let guestIdentity = $state(emptyGuestIdentity());
  /** Whether a send was held on them: their fields then say what is missing. */
  let guestIdentityChecked = $state(false);
  /** The promo and formation, status, campus the form asks a guest to declare ("A propos de vous"). */
  let declared = $state(emptyDeclaredValues());
  let declaredChecked = $state(false);
  /** The FILE questions still uploading: a send is refused until each has its id (or is cancelled). */
  const uploadingFiles = new SvelteSet<string>();
  /**
   * The claim of every file this visit uploaded, `fileId -> claim`. Kept in memory only, like the
   * guest's receipt: the claim is shown once by the server and the answer must quote it, so a file
   * id without its claim (another guest's, say) attaches nothing.
   */
  const fileClaims: Record<string, string> = {};

  /** A FILE question's upload: the guest route, remembering the claim it answers. */
  async function uploadGuestFile(
    itemId: string,
    file: File,
    transport: XhrUploadOptions
  ): Promise<UploadedAnswerFile> {
    const uploaded = await uploadPublicFormFile(formId, itemId, file, transport);
    fileClaims[uploaded.fileId] = uploaded.claim;
    Log.d('PublicForm', `file uploaded for ${itemId}: ${uploaded.sizeBytes} B`);
    return uploaded;
  }

  /** The claims of the files the answer cites - the visible FILE questions' ids, nothing else. */
  function claimsOfAnswer(answers: Record<string, unknown>): { fileId: string; claim: string }[] {
    const claims: { fileId: string; claim: string }[] = [];
    for (const item of visibleItems) {
      if (item.type !== FILE_QUESTION_TYPE) continue;
      const fileId = answers[item.id];
      if (typeof fileId === 'string' && fileClaims[fileId]) {
        claims.push({ fileId, claim: fileClaims[fileId] });
      }
    }
    return claims;
  }

  /** What the form asks a guest about who they are; nothing by default (owner, 2026-11-06). */
  const askedFields = $derived(askedGuestFields(form?.guestFields));
  /** What the form asks a guest to declare (owner, 2026-11-16): a guest has no account to read. */
  const askedDeclared = $derived(askedDeclaredFields(form?.guestFields));
  /** The window: the server's verdict of the load, or of the last typed refusal (`useFormWindow`). */
  const win = useFormWindow(() => form, 'PublicForm');
  const isNotOpenYet = $derived(win.notYet);
  const isClosed = $derived(win.closed);
  // No profile half: the server refuses a public form whose questions depend on who answers.
  const visibleItems = $derived(form ? visibleItemsOf(form.items, selections) : []);
  /** Each visible question's number, counting questions only: a block is not numbered. */
  const numbers = $derived(questionNumbers(visibleItems));
  /** The pages (G-SECTIONS, `formPages.ts`): one, drawn as ever, when the form has no section. */
  const pages = $derived(pagesOf(visibleItems));
  /** Where the reader stands, by page key (reset to the first page whenever a new answer starts). */
  const tracker = createPageTracker(() => pages, 'PublicForm');
  const pageNow = $derived(tracker.now);
  const onLastPage = $derived(pageNow === pages.length - 1);
  /** The organiser's message for after the send (G-CONFIRM); never in the body. */
  const confirmation = $derived(confirmationOf(form?.items));

  /** "Next page": the page's own required questions are judged first, said on their cards. */
  async function nextPage() {
    const missing = firstMissingAnswer(pages[pageNow]?.items ?? [], selections);
    missingAnswer = missing;
    if (missing) {
      Log.d('PublicForm', `next page held: required question ${missing.itemId} (${missing.kind})`);
      error = '';
      document
        .getElementById(`q-${missing.itemId}`)
        ?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      return;
    }
    await tracker.goTo(pageNow + 1);
  }
  /** The slices the server sent: a guest has no cursus, so one (its "everyone else" row). */
  const slices = $derived(form ? cursusSlicesOf(form) : NO_PRICING_SLICE);
  /** What the answers cost so far, from the slice the server sent (a guest's is the whole grid). */
  const price = $derived(
    fillPriceState({
      basePrice: form?.basePrice ?? 0,
      slices,
      items: form?.items ?? [],
      visibleItems,
      selections,
    })
  );
  /** Whether a priced grid is shown: the footer then totals the order and sticks. */
  const hasProductGrid = $derived(visibleItems.some(isProductGrid));
  /** A guest's category on the priced grids - "everyone else" wherever the grid has categories. */
  const tierLabels = $derived(appliedTierLabels(visibleItems, price.productGridPrices));
  /** Signing in may lower the price: the sign-in page, then this form's member page. */
  const loginHref = $derived(
    `${resolve('/login')}?returnTo=${encodeURIComponent(`/forms/${formId}`)}`
  );
  /** The seats this answer takes and the guests' names (G-SEATS). */
  let party = $state<Party>(SOLO);
  /** The seat labels of a menu-per-guest question (`guestMenu.ts`): the party being typed. */
  function seatLabelsFor(item: FormItem): string[] | undefined {
    if (!isGuestMenu(item)) return undefined;
    return seatLabelsOf(party.seats, party.names, {
      you: m.form_guest_menu_you(),
      guest: (n) => m.form_seats_guest_label({ n }),
    });
  }
  const seatsMax = $derived(form ? seatsAllowed(form) : 1);
  /** The early-bird percent shown now (a display; the server judges the send on its own clock). */
  const earlyBirdNow = $derived(form ? earlyBirdPercentNow(form, Date.now()) : null);
  const total = $derived(form ? partyTotal(price.total, party.seats, earlyBirdNow) : 0);
  const paysOnline = $derived(
    total > 0 && !(form?.allowCashPayment && paymentMethodChoice === 'cash')
  );
  /** What the payment note says about the address: kept when the form asked it, else not kept. */
  const paymentNote = $derived(
    askedFields.includes('email')
      ? m.form_guest_payment_note_email_kept()
      : m.form_guest_payment_note()
  );
  const shownError = $derived(
    errorShownWhileUploading(
      uploadWaitRefused,
      uploadingFiles.size,
      m.form_guest_file_wait_upload(),
      error
    )
  );
  const blocked = $derived(
    !form || isNotOpenYet || isClosed || form.formFull || price.priceUnavailable
  );

  onMount(async () => {
    if (currentUserId()) {
      Log.d('PublicForm', `member on a guest link, sent to the member page form=${formId}`);
      await goto(resolve(`forms/${formId}`), { replace: true });
      return;
    }
    try {
      form = await getPublicForm(formId);
      win.clear();
      selections = initialSelections(form.items);
      Log.d('PublicForm', `loaded form=${formId} items=${form.items.length}`);
    } catch (e) {
      Log.d('PublicForm', `load failed form=${formId}: ${e}`);
      loadError =
        e instanceof PublicFormUnavailableError && e.notFound
          ? m.form_view_not_found()
          : m.form_view_load_error();
    } finally {
      loading = false;
    }
  });

  async function handleSubmit(payerEmail?: string) {
    if (!form || submitting || blocked) return;
    uploadWaitRefused = false;
    if (uploadingFiles.size > 0) {
      // Refused, not queued: an optional file would otherwise go out empty while the guest thinks it is attached.
      Log.d('PublicForm', `submit refused: ${uploadingFiles.size} file(s) still uploading`);
      uploadWaitRefused = true;
      return;
    }
    const missing = firstMissingAnswer(visibleItems, selections);
    missingAnswer = missing;
    if (missing) {
      // Said on the question's own card, brought into view.
      error = '';
      Log.d('PublicForm', `submit held: required question ${missing.itemId} (${missing.kind})`);
      // The card's page is shown first - a hidden card cannot be scrolled to.
      const holder = pageIndexOf(pages, missing.itemId);
      if (holder >= 0 && holder !== pageNow) {
        await tracker.goTo(holder, false);
        await tick();
      }
      document
        .getElementById(`q-${missing.itemId}`)
        ?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      return;
    }
    // The name and e-mail the creator asked, said on their own fields, brought into view.
    const identityProblem = firstGuestFieldProblem(askedFields, guestIdentity);
    if (identityProblem) {
      guestIdentityChecked = true;
      error = '';
      Log.d('PublicForm', `submit held: guest ${identityProblem} missing or invalid`);
      document
        .getElementById('guest-identity')
        ?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      return;
    }
    if (!partyReady(party)) {
      Log.d('PublicForm', 'submit held: a guest has no name');
      error = m.form_seats_names_missing();
      return;
    }
    // The promo and formation, status and campus the creator asked, said on their own fields.
    const declaredMissing = firstDeclaredProblem(askedDeclared, declared);
    if (declaredMissing) {
      declaredChecked = true;
      error = '';
      Log.d('PublicForm', `submit held: declared ${declaredMissing} missing or invalid`);
      document
        .getElementById('declared-identity')
        ?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      return;
    }
    // Lydia's request goes to an address. When the form asked the guest's e-mail, that one is it
    // (typed once, kept with the answer); otherwise the guest types one here, forwarded once and
    // never stored (PP2).
    if (payerPromptNeeded(paysOnline, askedFields) && !payerEmail) {
      Log.d('PublicForm', `asking the payer address form=${form.id}`);
      askingPayerEmail = true;
      return;
    }
    error = '';
    submitting = true;
    try {
      const answers = visibleAnswers(visibleItems, selections);
      const reply = await submitPublicForm(form.id, {
        answers,
        fileClaims: claimsOfAnswer(answers),
        website: honeypot,
        ...guestIdentityPayload(askedFields, guestIdentity),
        ...partyPayload(party),
        ...declaredPayload(askedDeclared, declared),
        ...(payerEmail ? { payerEmail } : {}),
        ...(total > 0 && form.allowCashPayment ? { paymentMethod: paymentMethodChoice } : {}),
      });
      if (reply.checkoutUrl) {
        Log.d('PublicForm', `answer sent, to Lydia's payer page form=${form.id}`);
        await navigateToPayerPage(reply.checkoutUrl, true);
        return;
      }
      Log.d('PublicForm', `answer sent form=${form.id} cash=${reply.cashPayment === true}`);
      cashOwedCents = reply.cashPayment ? total : null;
      cashReference = reply.cashPayment ? (reply.reference ?? null) : null;
      submitted = true;
    } catch (e) {
      Log.d('PublicForm', `submit refused form=${form.id}: ${e}`);
      win.adopt(e);
      // Worded in the reader's language from the refusal's code (a form's, then a payment's); the
      // server's sentence is English and for the log - the guest reads ours.
      error = formSubmitRefusalMessage(e, m.form_guest_submit_failed(), true);
      // A refusal naming one question (a format, a block) shows the page that holds it.
      const refused = pageIndexOfRefusal(
        pages,
        refusalCode(e),
        e instanceof SocialApiError ? e.itemId : null
      );
      if (refused >= 0 && refused !== pageNow) await tracker.goTo(refused);
      // An option filled while the guest typed: the page is told which, and greys it.
      if (refusalCode(e) === OPTION_FULL) await refreshFullOptions();
    } finally {
      submitting = false;
    }
  }

  /** Re-reads which options have no place left, after a refusal that named one. */
  async function refreshFullOptions(): Promise<void> {
    if (!form) return;
    try {
      const fresh = await getPublicForm(form.id);
      form = { ...form, fullOptions: fresh.fullOptions ?? [] };
    } catch (err) {
      console.warn(`[PublicForm] re-reading the full options failed form=${form.id}`, err);
    }
  }

  /** What a question's card says after a refused send: why, while it is still unanswered. */
  function questionError(item: { id: string }): string | null {
    if (!missingAnswer || missingAnswer.itemId !== item.id) return null;
    // A FORMAT fault is raised on an answer that IS typed: it stays said while that answer stands
    // (as the member page does), where a missing-answer sentence goes once the question is answered.
    const shown = visibleItems.find((i) => i.id === item.id);
    if (missingAnswer.kind === 'format') {
      // Said while the typed answer still does not fit, gone as soon as it does.
      return shown && firstMissingAnswer([shown], selections)?.kind === 'format'
        ? missingAnswerMessage(missingAnswer, true)
        : null;
    }
    return shown && isItemAnswered(shown, selections[item.id])
      ? null
      : missingAnswerMessage(missingAnswer, true);
  }

  /** A public form takes several answers: start a fresh one from the same link. */
  function answerAgain() {
    if (!form) return;
    selections = initialSelections(form.items);
    missingAnswer = null;
    tracker.reset();
    submitted = false;
    cashOwedCents = null;
    cashReference = null;
    // A shared device at an event: the next answer may be somebody else's.
    guestIdentity = emptyGuestIdentity();
    guestIdentityChecked = false;
    declared = emptyDeclaredValues();
    declaredChecked = false;
    error = '';
    window.scrollTo({ top: 0 });
  }
</script>

<!-- The send button, one markup for the plain footer and the order bar of a priced grid. -->
{#snippet guestPayButton()}
  <Button
    variant="primary"
    disabled={blocked || submitting}
    loading={submitting}
    onclick={() => void handleSubmit()}
  >
    {#if total > 0}
      <CreditCard size={16} class="mr-1.5" />{m.form_view_pay_button({
        amount: formatAmount(total, form?.currency),
      })}
    {:else}
      <Check size={16} class="mr-1.5" />{m.form_view_submit()}
    {/if}
  </Button>
{/snippet}

<!-- The price category a guest pays, and the sign-in that may lower it. -->
{#snippet viewerTier()}
  <FormViewerTier name={null} {tierLabels} {loginHref} />
{/snippet}

{#if askingPayerEmail}
  <PayerEmailPrompt
    onSubmit={(email) => {
      askingPayerEmail = false;
      void handleSubmit(email);
    }}
    onClose={() => (askingPayerEmail = false)}
  />
{/if}

<PageContainer width="reading">
  {#if loading}
    <div class="flex justify-center py-24">
      <div
        class="border-accent-icon h-8 w-8 animate-spin rounded-full border-4 border-t-transparent"
      ></div>
    </div>
  {:else if loadError || !form}
    <div class="border-cn-border rounded-3xl border bg-(--cn-surface) p-10 text-center">
      <p class="text-red-err font-semibold">{loadError}</p>
    </div>
  {:else}
    <FormHeader {form} {submitted} children={tierLabels.length > 0 ? viewerTier : undefined} />

    {#if submitted}
      <div class="border-cn-border space-y-4 rounded-3xl border bg-(--cn-surface) p-8 text-center">
        <div class="bg-green-ok/15 text-green-ok mx-auto w-fit rounded-full p-3">
          {#if cashOwedCents != null}<Banknote size={24} />{:else}<Check size={24} />{/if}
        </div>
        {#if cashOwedCents != null}
          <p class="text-text-main font-bold">{m.form_guest_cash_owed_title()}</p>
          <p class="text-text-muted text-sm">
            {m.form_guest_cash_owed_desc({ amount: formatAmount(cashOwedCents, form.currency) })}
          </p>
          {#if cashReference}
            <p class="text-text-main font-mono text-lg font-bold" data-guest-reference>
              {m.form_guest_reference({ reference: cashReference })}
            </p>
          {/if}
        {:else}
          <p class="text-text-main font-bold">{m.form_guest_sent_title()}</p>
        {/if}
        <!-- The organiser's confirmation message (G-CONFIRM). -->
        {#if confirmation}
          <div class="text-left" data-testid="form-confirmation">
            <FormBlock item={confirmation} formTitle={form.title} />
          </div>
        {/if}
        <Button variant="secondary" onclick={answerAgain}>
          <RotateCcw size={16} class="mr-1.5" />{m.form_guest_answer_again()}
        </Button>
      </div>
    {:else}
      {#if isNotOpenYet}
        <p
          class="border-accent/40 bg-accent/20 text-accent-text mb-4 rounded-2xl border px-4 py-4 text-sm font-semibold"
          data-testid="form-not-open-notice"
        >
          {form.opensAt
            ? m.form_view_opens_at({ date: formatFormOpensAt(form.opensAt) })
            : m.form_view_not_open_yet()}
        </p>
      {:else if isClosed}
        <p class="text-text-muted mb-4 text-center text-sm font-medium">{m.form_view_closed()}</p>
      {:else if form.formFull}
        <p class="text-text-muted mb-4 text-center text-sm font-medium">
          {m.form_view_form_full_note()}
        </p>
      {/if}

      <div id="form-pages">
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
                  disabled={isNotOpenYet || isClosed || form.formFull || submitting}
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
                  disabled={isNotOpenYet || isClosed || form.formFull || submitting}
                  formId={form.id}
                  currency={form.currency}
                  optionModifier={(question, option) => optionModifierOf(price, question, option)}
                  optionClosed={(option) =>
                    !!option.id && price.unavailableOptionIds.has(option.id)
                  }
                  optionFull={(option) => isOptionFull(form?.fullOptions, item.id, option.id)}
                  seatLabels={seatLabelsFor(item)}
                  error={questionError(item)}
                  fileRetentionDays={form.fileRetentionDays}
                  fileMaxBytes={GUEST_FILE_MAX_BYTES}
                  uploadFile={uploadGuestFile}
                  fileHint={m.form_file_hint_guest({ days: form.fileRetentionDays ?? 7 })}
                  fileTooManyError={m.form_file_error_guest_limit()}
                  onUploadingChange={(busy) =>
                    setUploadBusy(uploadingFiles, item.id, busy, () => (uploadWaitRefused = false))
                  }
                />
              {/if}
            {/each}
          </div>
        {/each}
      </div>
      <FormPager
        index={pageNow}
        count={pages.length}
        onPrevious={() => void tracker.goTo(pageNow - 1)}
        onNext={() => void nextPage()}
      />

      {#if onLastPage}
        <!-- The combination answered into does not exist: theirs to undo, said where they look. -->
        {#if price.priceUnavailable}
          <div
            class="border-cn-border bg-cn-border/10 mt-4 flex items-start gap-3 rounded-2xl border px-5 py-4"
          >
            <div class="text-text-muted shrink-0 pt-0.5"><Ban size={18} /></div>
            <div class="min-w-0">
              <p class="text-text-main text-sm font-bold">
                {m.form_view_combination_closed_title()}
              </p>
              <p class="text-text-muted mt-1 text-xs">
                {m.form_guest_view_combination_closed_desc()}
              </p>
            </div>
          </div>
        {/if}

        <!-- Only what the creator asked, after the questions and before how to pay: the e-mail here is
           the one Lydia uses, never asked twice. -->
        <GuestIdentityFields
          asked={askedFields}
          bind:values={guestIdentity}
          showErrors={guestIdentityChecked}
          emailPaysLydia={paysOnline}
          disabled={isNotOpenYet || isClosed || form.formFull || submitting}
        />
        <DeclaredIdentityFields
          asked={askedDeclared}
          bind:values={declared}
          showErrors={declaredChecked}
          anonymous={form.anonymous ?? false}
          disabled={isNotOpenYet || isClosed || form.formFull || submitting}
        />

        {#if seatsMax > 1}
          <SeatsPicker max={seatsMax} bind:party disabled={submitting} />
        {/if}
        {#if earlyBirdNow != null && form.earlyBirdEndsAt}
          <p class="text-text-muted text-xs" data-testid="early-bird-note">
            {m.form_early_bird_note({
              percent: earlyBirdNow,
              date: new Date(form.earlyBirdEndsAt).toLocaleString(),
            })}
          </p>
        {/if}

        {#if total > 0 && form.allowCashPayment && !cashOnly}
          <PaymentMethodChoice bind:method={paymentMethodChoice} />
        {/if}

        <!-- THE HONEYPOT. Off-screen and out of the tab order, so a person never meets it; a bot that
           fills every field it finds fills this one too, and the server drops that answer. -->
        <div class="absolute -left-[9999px] h-px w-px overflow-hidden" aria-hidden="true">
          <label>
            {m.form_guest_honeypot_label()}
            <Input name="website" tabindex="-1" autocomplete="off" bind:value={honeypot} />
          </label>
        </div>

        {#if shownError}
          <p class="text-red-err mt-4 text-center text-sm font-medium">{shownError}</p>
        {/if}
      {/if}

      {#if hasProductGrid && !price.priceUnavailable}
        <!-- An order is totalled where it is paid, stuck to the bottom from the first item - and on
           every page of a paged form, the send button only on the last. -->
        <div
          data-order-bar-wrap
          class="sticky bottom-0 z-50 mt-6 pb-[max(0.75rem,var(--safe-area-inset-bottom,0px))]"
        >
          <ProductGridOrderBar
            lines={price.gridLines}
            totalCents={total}
            currency={form.currency}
            items={form.items}
            action={onLastPage ? guestPayButton : undefined}
          />
          {#if paysOnline && onLastPage}
            <p class="text-text-muted mt-2 text-center text-xs">{paymentNote}</p>
          {/if}
        </div>
      {:else if onLastPage || total > 0}
        <div class="mt-6 flex flex-col items-center gap-2">
          {#if total > 0}
            <p class="text-text-muted text-xs font-medium" data-testid="form-running-total">
              {m.form_view_total_to_pay()}{price.appliedLabel}
              <span class="text-cn-dark text-base font-bold">
                {formatAmount(total, form.currency)}
              </span>
            </p>
          {/if}
          {#if onLastPage}
            {@render guestPayButton()}
            {#if paysOnline}
              <p class="text-text-muted max-w-sm text-center text-xs">
                {paymentNote}
              </p>
            {/if}
          {/if}
        </div>
      {/if}
    {/if}

    <p class="text-text-muted mt-10 pb-6 text-center text-xs">{m.form_guest_footer()}</p>
  {/if}
</PageContainer>
