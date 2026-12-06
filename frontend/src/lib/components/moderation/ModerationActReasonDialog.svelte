<script lang="ts">
  import Modal from '$lib/components/shared/Modal.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import { m } from '$lib/paraglide/messages';
  import {
    reportReasons,
    type ModerationActReason,
    type ReportReason,
  } from '$lib/moderation/reasons';

  interface Props {
    open: boolean;
    /** Names the act and its target ("Hide this post"). */
    title: string;
    /** What the act does, shown under the title (the warning a delete carries). */
    description?: string;
    /** The act's own verb on the confirm button. */
    confirmLabel: string;
    /** Whether the act removes for good: the confirm button is drawn as a danger. */
    danger?: boolean;
    loading?: boolean;
    /** The act's refusal, drawn inside the dialog so it is read where the moderator is looking. */
    error?: string;
    onClose: () => void;
    /**
     * Called with the reason the moderator chose, or with none at all: the reason is OPTIONAL, so an
     * urgent removal is never blocked on this form. The caller owns the request.
     */
    onConfirm: (why: ModerationActReason | undefined) => void;
  }

  let {
    open,
    title,
    description = '',
    confirmLabel,
    danger = false,
    loading = false,
    error = '',
    onClose,
    onConfirm,
  }: Props = $props();

  const reasons = $derived(reportReasons());
  let selected = $state<ReportReason | ''>('');
  let note = $state('');

  // A dialog reopened on another target must not carry the previous choice.
  $effect(() => {
    if (!open) {
      selected = '';
      note = '';
    }
  });

  /** A chosen code is taken back by choosing it again: the reason stays optional. */
  function toggle(value: ReportReason) {
    selected = selected === value ? '' : value;
  }

  function confirm() {
    if (loading) return;
    const words = note.trim();
    onConfirm(
      selected || words
        ? { ...(selected ? { reason: selected } : {}), ...(words ? { note: words } : {}) }
        : undefined
    );
  }
</script>

<Modal {open} {onClose} {title} maxWidth="max-w-md" dismissible={!loading}>
  <div class="space-y-4 px-1 pb-2" data-act-reason-dialog>
    {#if description}
      <p class="text-text-muted text-sm leading-relaxed">{description}</p>
    {/if}
    <p class="text-text-muted text-xs leading-relaxed">{m.moderation_act_reason_desc()}</p>

    <div class="flex flex-wrap gap-2">
      {#each reasons as reason (reason.value)}
        <Button
          variant={selected === reason.value ? 'primary' : 'secondary'}
          size="compact"
          aria-pressed={selected === reason.value}
          onclick={() => toggle(reason.value)}
          disabled={loading}
        >
          {reason.label}
        </Button>
      {/each}
    </div>

    <Textarea
      bind:value={note}
      label={m.moderation_act_reason_note_label()}
      rows={3}
      maxlength="500"
      placeholder={m.moderation_act_reason_note_placeholder()}
      disabled={loading}
    />

    {#if error}
      <p class="text-sm text-red-600" role="alert">{error}</p>
    {/if}

    <div class="flex justify-end gap-2 pt-1">
      <Button variant="ghost" onclick={onClose} disabled={loading}>
        {m.common_cancel_button()}
      </Button>
      <Button
        variant={danger ? 'danger' : 'primary'}
        onclick={confirm}
        disabled={loading}
        data-act-reason-confirm
      >
        {confirmLabel}
      </Button>
    </div>
  </div>
</Modal>
