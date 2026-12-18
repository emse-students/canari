<script lang="ts">
  import { page } from '$app/state';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { Banknote, CircleCheck, CircleX, Loader } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { confirmGuestReceipt, switchGuestReceiptToCash, type GuestReceipt } from '$lib/forms/api';
  import { formSubmitRefusalMessage } from '$lib/forms/answerBounds';
  import { Log } from '$lib/utils/Log';
  import { provideGuestVoice } from '$lib/forms/guestVoice';
  import { formatAmount } from '$lib/forms/fillAnswers';
  import { pollPaymentReturn, type PaymentReturnOutcome } from '$lib/forms/paymentReturnPoll';
  import { SocialApiError } from '$lib/associations/api';
  import { isConfirmThrottled } from '$lib/forms/checkoutReturn';
  import { setPageTitle } from '$lib/seo/pageTitle.svelte';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import Button from '$lib/components/ui/Button.svelte';

  /**
   * THE GUEST'S RETURN FROM LYDIA (WP-P2 of the paid public forms chantier, decision PP2): a
   * confirmation and a REFERENCE, no e-mail, no account.
   *
   * The URL's `receipt` is the guest's proof of the answer (`guest-receipt.ts` on the server), and it
   * is the ONLY thing read from the URL: every status shown comes from the server, which reads the
   * answer's own request at Lydia. A URL that says "paid" says nothing here. The receipt stays in the
   * address bar on purpose - it is the link the guest comes back to while the payment confirms.
   * So the page sends NO Referer: its own requests - its chunks, the confirmation call, the retry
   * link - would otherwise carry the whole URL, receipt included, into the access log's referer
   * field, which the request-line redaction (`Dockerfile.frontend`) does not cover. The policy is a
   * response HEADER of every `/f/` page (`$capability_referrer_policy`), because this page boots on
   * the client and its first chunks leave before any <meta> can apply; the <meta> below restates it
   * for a shell served without that header (a dev server, a preview).
   *
   * It shares the member return page's poll (`pollPaymentReturn`) and its verdicts, and words them
   * for a guest: no e-mail is promised, and the organiser is reached with the reference.
   */
  /** The Button below says "vous" here (owner, 2026-12-18). */
  provideGuestVoice();
  const formId = $derived(page.params.id ?? '');
  const receipt = $derived(page.url.searchParams.get('receipt'));

  let status = $state<'loading' | PaymentReturnOutcome>(
    untrack(() => receipt) ? 'loading' : 'error'
  );
  let reference = $state<string | null>(null);
  let amount = $state<string | null>(null);
  /** The server offers "Payer en direct" for this answer's failed card payment (`cashSwitchOffered`). */
  let cashOffered = $state(false);
  let switching = $state(false);
  /** Why the last switch to cash was refused, worded from its code; empty when none was. */
  let switchError = $state('');
  /** The poll's outcomes after which the card payment may be replaced by a payment in person. */
  const CASH_SWITCH_OUTCOMES: ReadonlySet<typeof status> = new Set([
    'declined',
    'ended',
    'pending',
  ]);

  const TITLE: Record<typeof status, () => string> = {
    loading: () => m.form_success_verifying(),
    confirmed: () => m.form_success_confirmed_heading(),
    pending: () => m.form_success_pending_heading(),
    overCapacity: () => m.form_success_over_capacity_heading(),
    declined: () => m.form_success_declined_heading(),
    ended: () => m.form_success_ended_heading(),
    cash: () => m.form_success_cash_heading(),
    error: () => m.form_success_not_found_heading(),
  };
  const DESCRIPTION: Record<Exclude<typeof status, 'loading'>, () => string> = {
    confirmed: () => m.form_guest_receipt_confirmed_desc(),
    pending: () => m.form_guest_receipt_pending_desc(),
    overCapacity: () => m.form_guest_receipt_over_capacity_desc(),
    declined: () => m.form_guest_success_declined_desc(),
    ended: () => m.form_guest_success_ended_desc(),
    cash: () => m.form_guest_receipt_cash_desc(),
    error: () => m.form_guest_receipt_not_found_desc(),
  };

  /** Keeps what the page shows of an answer the server read. */
  function show(answer: GuestReceipt): void {
    reference = answer.reference;
    amount = formatAmount(answer.totalPaid, answer.currency);
    cashOffered = answer.cashSwitchOffered === true;
  }

  /**
   * "PAYER EN DIRECT": the answer this receipt proves now waits for cash - the server cancels its
   * Lydia request first, so it can never also be paid online. A refusal is worded from its code.
   */
  async function switchToCash(): Promise<void> {
    if (!receipt || switching) return;
    Log.d('GuestReceipt', 'switch to cash');
    switching = true;
    switchError = '';
    try {
      const answer = await switchGuestReceiptToCash(receipt);
      show(answer);
      cashOffered = false;
      status = answer.paymentStatus === 'pending_cash' ? 'cash' : 'confirmed';
      Log.d('GuestReceipt', `switched: ${answer.paymentStatus}`);
    } catch (err) {
      Log.d(
        'GuestReceipt',
        `switch to cash refused status=${err instanceof SocialApiError ? err.status : 'transport'}`
      );
      switchError = formSubmitRefusalMessage(err, m.form_guest_submit_failed(), true);
      // What the server offers NOW: a refusal may be transient (a request still open at Lydia),
      // so the offer is read again rather than hidden for good.
      try {
        show(await confirmGuestReceipt(receipt));
      } catch (readErr) {
        Log.d('GuestReceipt', `re-reading the offer failed: ${String(readErr)}`);
        cashOffered = false;
      }
    } finally {
      switching = false;
    }
  }
  $effect(() => {
    setPageTitle(TITLE[status]());
  });
  onDestroy(() => setPageTitle(null));

  onMount(async () => {
    if (!receipt) {
      console.warn('[f/receipt] reached without a receipt');
      return;
    }
    const proof = receipt;
    try {
      status = await pollPaymentReturn(() => confirmGuestReceipt(proof), show);
    } catch (err) {
      if (isConfirmThrottled(err)) {
        // The per-receipt limit on asking Lydia (a reload after a full poll): an answer, not a
        // failure - the callback still decides, and the page says it is awaited.
        console.info('[f/receipt] confirmation limit reached, waiting on the callback');
        status = 'pending';
        return;
      }
      if (err instanceof SocialApiError && err.status === 404) {
        console.warn('[f/receipt] the receipt matches no answer');
      } else {
        console.error('[f/receipt] could not read the receipt:', err);
      }
      status = 'error';
    }
  });
</script>

<svelte:head>
  <meta name="referrer" content="no-referrer" />
</svelte:head>

<PageContainer width="reading">
  <div class="flex min-h-[70vh] items-center justify-center">
    <div class="w-full max-w-md space-y-6 text-center">
      {#if status === 'loading'}
        <div class="flex justify-center">
          <div class="bg-cn-border/30 animate-pulse rounded-full p-4">
            <Loader size={48} class="text-text-muted animate-spin" />
          </div>
        </div>
      {:else if status === 'confirmed'}
        <div class="flex justify-center">
          <div class="bg-green-ok/15 rounded-full p-4">
            <CircleCheck size={48} class="text-green-ok" />
          </div>
        </div>
      {:else if status === 'error' || status === 'declined' || status === 'ended'}
        <div class="flex justify-center">
          <div class="bg-red-err/20 rounded-full p-4">
            <CircleX size={48} class="text-red-err" />
          </div>
        </div>
      {/if}

      <!-- Announced by the page itself, as on the member return page: the route announcer reads the
           title once, while it still says "verifying". -->
      <div role="status" data-payment-answer>
        {#if status === 'loading'}
          <p class="text-text-muted">{m.form_success_verifying()}</p>
        {:else}
          <h1 class="text-text-main text-2xl font-bold">{TITLE[status]()}</h1>
          <p class="text-text-muted mt-2">{DESCRIPTION[status]()}</p>
        {/if}
      </div>

      {#if reference && status !== 'loading' && status !== 'error'}
        <div class="border-cn-border rounded-2xl border bg-(--cn-surface) px-5 py-4">
          <p class="text-text-main font-mono text-lg font-bold" data-guest-reference>
            {m.form_guest_reference({ reference })}
          </p>
          {#if amount}<p class="text-text-muted mt-1 text-sm">{amount}</p>{/if}
        </div>
      {/if}

      {#if cashOffered && CASH_SWITCH_OUTCOMES.has(status)}
        <!-- The same answer, settled in person instead: the organiser validates it with the reference. -->
        <Button
          variant="secondary"
          disabled={switching}
          loading={switching}
          data-guest-cash-switch
          onclick={() => void switchToCash()}
        >
          <Banknote size={16} class="mr-1.5" />{m.form_view_payment_cash_switch_button()}
        </Button>
      {/if}
      {#if switchError}
        <p class="text-red-err text-sm" role="alert">{switchError}</p>
      {/if}

      {#if status === 'declined' || status === 'ended'}
        <!-- The answer is released: the form itself is the retry. -->
        <a
          href={`/f/${encodeURIComponent(formId)}`}
          class="bg-accent text-on-accent hover:bg-accent-hover inline-flex items-center gap-2 rounded-xl px-6 py-3 text-sm font-bold shadow-sm transition-all"
        >
          {m.form_success_retry()}
        </a>
      {/if}
    </div>
  </div>

  <p class="text-text-muted mt-10 pb-6 text-center text-xs">{m.form_guest_footer()}</p>
</PageContainer>
