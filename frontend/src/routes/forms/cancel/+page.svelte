<script lang="ts">
  import { page } from '$app/state';
  import { onMount } from 'svelte';
  import { Loader } from '@lucide/svelte';
  import EmptyState from '$lib/components/shared/EmptyState.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import { cancelPendingSubmission, getSubmissionPayment } from '$lib/forms/api';
  import {
    overCapacityDescription,
    paymentCancelView,
    type PaymentCancelView,
  } from '$lib/forms/paymentReturn';
  import { SocialApiError } from '$lib/associations/api';
  import { PREVIOUS_PAYMENT_OPEN } from '$lib/associations/paymentRefusal';

  /** Lydia's return carries the submission id (it cannot fill in a session id). */
  const submissionId = $derived(page.url.searchParams.get('submission_id'));
  let formId = $state<string | null>(null);
  /** `loading` until the row is read: "cancelled" must not flash over an answer that is paid. */
  let view = $state<PaymentCancelView | 'loading'>('loading');
  /** The over-capacity payer is on the form's waiting list: their place is kept (`waitlisted`). */
  let waitlisted = $state(false);

  onMount(async () => {
    if (!submissionId) {
      console.warn('[forms/cancel] reached without a submission_id');
      view = 'cancelled';
      return;
    }
    try {
      const before = await getSubmissionPayment(submissionId);
      formId = before.formId;
      // The confirm callback may have landed before the payer left Lydia: a paid answer is shown
      // paid, and not cancelled.
      const known = paymentCancelView(before.paymentStatus);
      if (known !== 'cancelled') {
        waitlisted = before.waitlisted === true;
        view = known;
        return;
      }
      const result = await cancelPendingSubmission(submissionId);
      if (result.alreadyPaid) {
        // The cancel found the request PAID at Lydia and recorded it; the row says which seat.
        const after = await getSubmissionPayment(submissionId);
        waitlisted = after.waitlisted === true;
        view = paymentCancelView(after.paymentStatus);
        return;
      }
      view = 'cancelled';
    } catch (err) {
      if (err instanceof SocialApiError && err.code === PREVIOUS_PAYMENT_OPEN) {
        // An answer, not a failure: the request could not be shown dead or paid, so the answer
        // stays pending until it is paid or its hold ends.
        console.info('[forms/cancel] the payment request is still open, nothing cancelled');
        view = 'stillOpen';
        return;
      }
      console.error('[forms/cancel] could not cancel the pending submission:', err);
      view = 'unconfirmed';
    }
  });
</script>

<div class="flex min-h-screen items-center justify-center px-4">
  <div class="w-full max-w-md">
    <EmptyState
      layout="inline"
      tone={view === 'paid' ? 'success' : view === 'overCapacity' ? 'default' : 'cancelled'}
      icon={view === 'loading' ? Loader : undefined}
      iconClass={view === 'loading' ? 'animate-spin' : ''}
      titleLevel={view === 'loading' ? 'p' : 'h1'}
      title={view === 'loading'
        ? m.form_success_verifying()
        : view === 'paid'
          ? m.form_success_confirmed_heading()
          : view === 'overCapacity'
            ? m.form_success_over_capacity_heading()
            : view === 'stillOpen'
              ? m.form_cancel_still_open_title()
              : view === 'unconfirmed'
                ? m.form_cancel_unconfirmed_title()
                : m.form_cancel_title()}
      description={view === 'loading'
        ? undefined
        : view === 'paid'
          ? m.form_success_confirmed_desc()
          : view === 'overCapacity'
            ? overCapacityDescription(waitlisted)
            : view === 'stillOpen'
              ? m.form_previous_payment_open()
              : view === 'unconfirmed'
                ? m.form_cancel_unconfirmed_desc()
                : m.form_cancel_desc()}
    >
      {#if view !== 'loading'}
        <Button href={formId ? `/forms/${formId}` : '/forms'}>
          {#if view === 'paid' || view === 'overCapacity'}
            {m.form_success_back_to_form()}
          {:else}
            {formId ? m.common_retry_button() : m.form_cancel_back_button()}
          {/if}
        </Button>
      {/if}
    </EmptyState>
  </div>
</div>
