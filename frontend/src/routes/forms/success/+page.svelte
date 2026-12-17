<script lang="ts">
  import { page } from '$app/state';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { Loader } from '@lucide/svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { confirmSubmissionPayment } from '$lib/forms/api';
  import { pollPaymentReturn } from '$lib/forms/paymentReturnPoll';
  import { isConfirmThrottled, isConfirmUnreadableHere } from '$lib/forms/checkoutReturn';
  import { formPaymentReturnDeepLink } from '$lib/utils/checkoutCallbacks';
  import { overCapacityDescription } from '$lib/forms/paymentReturn';
  import { setPageTitle } from '$lib/seo/pageTitle.svelte';

  /**
   * Lydia's return carries the submission id (it cannot fill in a session id). Each read asks the
   * server to check the row's own request at Lydia, so a payment whose callback was lost is still
   * confirmed here; a payment the callback already confirmed reads paid at once.
   */
  const submissionId = $derived(page.url.searchParams.get('submission_id'));

  /**
   * A return with no submission starts on its answer: its first title, the one the route announcer
   * reads at the navigation, is already "Paiement introuvable".
   */
  /** The over-capacity payer is on the form's waiting list: their place is kept (`waitlisted`). */
  let waitlisted = $state(false);
  let status = $state<
    | 'loading'
    | 'confirmed'
    | 'pending'
    | 'overCapacity'
    | 'declined'
    | 'ended'
    | 'cash'
    | 'error'
    | 'handed'
  >(untrack(() => submissionId) ? 'loading' : 'error');
  let formId = $state<string | null>(null);

  /**
   * THE TITLE SAYS WHAT THE PAGE SAYS. The path's own title is neutral ("Retour de paiement"): this
   * page is reached before anything is known, and it read "Paiement reussi" over "Paiement
   * introuvable" for an unknown submission (iPhone 12, v1.2.9-alpha.3).
   */
  const STATUS_TITLE: Record<typeof status, () => string> = {
    loading: () => m.form_success_verifying(),
    confirmed: () => m.form_success_confirmed_heading(),
    pending: () => m.form_success_pending_heading(),
    overCapacity: () => m.form_success_over_capacity_heading(),
    declined: () => m.form_success_declined_heading(),
    ended: () => m.form_success_ended_heading(),
    // The answer waits for a payment in person (its card payment was switched to cash).
    cash: () => m.form_success_cash_heading(),
    error: () => m.form_success_not_found_heading(),
    handed: () => m.form_payment_handed_heading(),
  };
  $effect(() => {
    setPageTitle(STATUS_TITLE[status]());
  });
  onDestroy(() => setPageTitle(null));

  onMount(async () => {
    if (!submissionId) {
      console.warn('[forms/success] reached without a submission_id');
      return;
    }
    const id = submissionId;
    try {
      status = await pollPaymentReturn(
        () => confirmSubmissionPayment(id),
        (submission) => {
          formId = submission.formId;
          waitlisted = submission.waitlisted === true;
        }
      );
    } catch (err) {
      if (isConfirmThrottled(err)) {
        // The server's per-answer limit on asking Lydia (a reload after a full poll): an answer,
        // not a failure - the callback still decides, and the page says it is awaited.
        console.info('[forms/success] confirmation limit reached, waiting on the callback');
        status = 'pending';
        return;
      }
      if (isConfirmUnreadableHere(err)) {
        // This browser may not read the answer (the Android return left the payer in the phone's
        // browser, signed in as someone else): nothing is known here, so nothing is accused.
        console.info(
          '[forms/success] the answer is not readable from this session, sent to the app'
        );
        status = 'handed';
        return;
      }
      console.error('[forms/success] could not read the submission:', err);
      status = 'error';
    }
  });
</script>

<!--
  THE ANSWER IS ANNOUNCED BY THE PAGE ITSELF. SvelteKit's route announcer reads the title once, at
  the navigation, when it is still "Verification du paiement..." (iPhone 12, v1.2.9-alpha.4: it went
  on reading that over "Paiement introuvable"). The heading and its sentence are a polite status
  region, present from the first frame, so the answer that replaces the verifying line is what a
  screen reader hears. The icon and the link stay OUTSIDE it: a status reads its text, not a way out.
-->
<div class="flex min-h-screen items-center justify-center px-4">
  <div class="w-full max-w-md">
    <!-- ONE instance for every state, so the status region survives the answer replacing the spinner. -->
    <EmptyState
      layout="inline"
      announce
      data-payment-answer
      tone={status === 'confirmed'
        ? 'success'
        : status === 'error' || status === 'declined' || status === 'ended'
          ? 'error'
          : 'default'}
      icon={status === 'loading' ? Loader : undefined}
      iconClass={status === 'loading' ? 'animate-spin' : ''}
      titleLevel={status === 'loading' ? 'p' : 'h1'}
      title={status === 'loading' ? m.form_success_verifying() : STATUS_TITLE[status]()}
      description={status === 'loading'
        ? undefined
        : status === 'confirmed'
          ? m.form_success_confirmed_desc()
          : status === 'pending'
            ? m.form_success_pending_desc()
            : status === 'overCapacity'
              ? overCapacityDescription(waitlisted)
              : status === 'declined'
                ? m.form_success_declined_desc()
                : status === 'ended'
                  ? m.form_success_ended_desc()
                  : status === 'cash'
                    ? m.form_success_cash_desc()
                    : status === 'handed'
                      ? m.form_payment_handed_desc()
                      : m.form_success_not_found_desc()}
    >
      {#if status === 'pending' || status === 'confirmed' || status === 'cash'}
        <Button href={formId ? `/forms/${formId}` : '/forms'}>
          {m.form_success_back_to_form()}
        </Button>
      {:else if status === 'declined' || status === 'ended'}
        <!-- The answer is released: the form's own pay button is the retry, one tap away. -->
        <Button href={formId ? `/forms/${formId}` : '/forms'}>{m.form_success_retry()}</Button>
      {:else if status === 'overCapacity'}
        <Button variant="secondary" href={formId ? `/forms/${formId}` : '/forms'}>
          {m.form_success_back_to_form()}
        </Button>
      {:else if status === 'handed' && submissionId}
        <Button href={formPaymentReturnDeepLink(submissionId)}
          >{m.form_payment_open_canari()}</Button
        >
      {:else if status === 'error'}
        <Button variant="secondary" href="/forms">{m.form_success_back_to_forms()}</Button>
      {/if}
    </EmptyState>
  </div>
</div>
