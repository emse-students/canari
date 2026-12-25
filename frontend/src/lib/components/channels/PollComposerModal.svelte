<script lang="ts">
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { Log } from '$lib/utils/Log';
  import { SalonLaneHeldError, SalonTurnAbandonedError } from '$lib/utils/chat/messaging';
  import PollOptionsEditor from '$lib/components/posts/PollOptionsEditor.svelte';
  import {
    emptyPollOptions,
    filledPollOptions,
    POLL_MIN_OPTIONS,
    type PollDraftOption,
  } from '$lib/posts/pollDraft';
  import type { ChannelPollDraft } from '$lib/utils/chat/channelCrypto';
  import { m } from '$lib/paraglide/messages';
  import Modal from '$lib/components/shared/Modal.svelte';
  import DateTimeField from '$lib/components/ui/DateTimeField.svelte';
  import { toDatetimeLocalValue } from '$lib/utils/dates';

  /**
   * Modal that lets a member compose a community poll (question, 2+ options,
   * single/multiple choice, optional deadline). Emits a {@link ChannelPollDraft}
   * with freshly generated opaque option ids; the actual encryption/send is the
   * caller's responsibility.
   */
  interface Props {
    open: boolean;
    onClose: () => void;
    onCreate: (draft: ChannelPollDraft) => void | Promise<void>;
  }

  let { open, onClose, onCreate }: Props = $props();

  let question = $state('');
  let options = $state<PollDraftOption[]>(emptyPollOptions());
  let multipleChoice = $state(false);
  let deadline = $state(''); // datetime-local value, '' = no deadline
  let submitting = $state(false);
  let error = $state('');

  const filledOptions = $derived(filledPollOptions(options));
  const canSubmit = $derived(
    question.trim().length > 0 && filledOptions.length >= POLL_MIN_OPTIONS
  );

  /** Resets the form to its initial empty state (after a successful send or close). */
  function reset() {
    question = '';
    options = emptyPollOptions();
    multipleChoice = false;
    deadline = '';
    error = '';
  }

  function close() {
    reset();
    onClose();
  }

  async function submit() {
    if (!canSubmit || submitting) return;
    const ts = deadline ? new Date(deadline).getTime() : 0;
    if (deadline && (Number.isNaN(ts) || ts <= Date.now())) {
      error = m.channel_poll_deadline_error();
      return;
    }
    submitting = true;
    error = '';
    try {
      await onCreate({
        question: question.trim(),
        // The opaque ids are minted HERE, where they always were - the editor holds only labels,
        // and a row's identity in the DOM is not the identity the protocol carries.
        // The ids were minted HERE, at submit, when a row had no identity of its own. The row
        // has carried one since 2026-09-23, so the option that is sent is the option that was
        // edited rather than a copy of its text.
        options: filledOptions,
        multipleChoice,
        endsAt: deadline ? new Date(deadline).toISOString() : null,
      });
      reset();
      onClose();
    } catch (e) {
      // The session ended while the poll waited for its turn: nothing to say.
      if (e instanceof SalonTurnAbandonedError) {
        Log.d('poll.submit dropped: the session ended while it waited', e);
        return;
      }
      Log.d('poll.submit failed', e);
      // A message written before it is held: the poll is not queued unseen, the draft stays here.
      error =
        e instanceof SalonLaneHeldError
          ? m.salon_post_waits_for_held_messages()
          : m.channel_poll_create_error();
    } finally {
      submitting = false;
    }
  }
</script>

<!--
  A FORM IS A PAGE ON A PHONE (owner, 2026-12-24): the shared `Modal variant="form"` owns the
  portal, the overlay stack, the history entry, Escape and the edge-to-edge phone shape, so this
  file draws only the fields. It was a hand-built `ModalOverlay` sheet with its own header and
  footer, a floating card with visible edges on a phone.
-->
<Modal {open} onClose={close} title={m.channel_poll_title()} variant="form" maxWidth="max-w-lg">
  <div class="space-y-4">
    <div>
      <label for="poll-question" class="text-text-main mb-1.5 block text-sm font-semibold">
        {m.post_poll_question_label()}
      </label>
      <Input
        id="poll-question"
        bind:value={question}
        maxlength="300"
        placeholder={m.channel_poll_question_placeholder()}
        class="w-full"
      />
    </div>

    <PollOptionsEditor bind:options />

    <label
      class="flex cursor-pointer items-center justify-between rounded-xl bg-black/5 px-4 py-3 select-none dark:bg-white/5"
    >
      <span class="text-text-main text-sm font-semibold">{m.post_poll_allow_multiple_label()}</span>
      <input type="checkbox" bind:checked={multipleChoice} class="accent-accent h-5 w-5" />
    </label>

    <div>
      <label for="poll-deadline" class="text-text-main mb-1.5 block text-sm font-semibold">
        {m.poll_deadline_label()}
        <span class="text-text-muted font-normal">{m.poll_deadline_optional()}</span>
      </label>
      <DateTimeField
        id="poll-deadline"
        value={deadline}
        onValueChange={(v) => (deadline = v)}
        label={m.poll_deadline_label()}
        min={toDatetimeLocalValue(new Date().toISOString())}
        clearable
      />
    </div>

    {#if error}
      <p class="text-sm font-medium text-red-500">{error}</p>
    {/if}
  </div>
  {#snippet footer()}
    <Button variant="secondary" onclick={close}>
      {m.common_cancel_button()}
    </Button>
    <Button variant="primary" onclick={submit} disabled={!canSubmit || submitting}>
      {submitting ? m.common_sending_label() : m.channel_poll_submit_button()}
    </Button>
  {/snippet}
</Modal>
