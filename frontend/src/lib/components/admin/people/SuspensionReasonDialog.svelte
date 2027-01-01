<script lang="ts">
  /** Asks the REQUIRED reason of a suspension (shown to the person); nothing is sent from here. */
  import Button from '$lib/components/ui/Button.svelte';
  import Modal from '$lib/components/shared/Modal.svelte';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    open: boolean;
    name: string;
    loading?: boolean;
    onClose: () => void;
    onConfirm: (reason: string) => void;
  }

  let { open, name, loading = false, onClose, onConfirm }: Props = $props();
  let reason = $state('');

  $effect(() => {
    if (!open) reason = '';
  });

  function submit() {
    const trimmed = reason.trim();
    if (!trimmed) return;
    onConfirm(trimmed);
  }
</script>

<Modal
  {open}
  {onClose}
  title={m.admin_suspension_dialog_title({ name })}
  maxWidth="max-w-md"
  dismissible={!loading}
>
  <div class="space-y-4 px-1 pb-2">
    <p class="text-text-muted text-sm leading-relaxed">{m.admin_suspension_dialog_desc()}</p>
    <label class="block">
      <span class="text-text-muted mb-1.5 block text-xs font-semibold">
        {m.admin_suspension_reason_label()}
      </span>
      <textarea
        bind:value={reason}
        rows="4"
        maxlength="500"
        placeholder={m.admin_suspension_reason_placeholder()}
        data-testid="suspension-reason"
        class="border-cn-border text-text-main placeholder:text-text-placeholder bg-cn-surface min-h-[6rem] w-full resize-y rounded-xl border px-3 py-2.5 text-sm outline-none"
        disabled={loading}
      ></textarea>
    </label>
    <div class="flex justify-end gap-2 pt-1">
      <Button variant="ghost" onclick={onClose} disabled={loading}>
        {m.common_cancel_button()}
      </Button>
      <Button
        variant="danger"
        onclick={submit}
        disabled={loading || !reason.trim()}
        data-testid="suspension-reason-confirm"
      >
        {m.admin_suspension_action_suspend()}
      </Button>
    </div>
  </div>
</Modal>
