<script lang="ts">
  import Modal from '$lib/components/shared/Modal.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    open: boolean;
    targetLabel: string;
    loading?: boolean;
    onClose: () => void;
    /** Called with the trimmed, non-empty reason: it is recorded with the erased text. */
    onConfirm: (reason: string) => void;
  }

  let { open, targetLabel, loading = false, onClose, onConfirm }: Props = $props();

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
  title={m.moderation_erase_bio_title({ targetLabel })}
  maxWidth="max-w-md"
  dismissible={!loading}
>
  <div class="space-y-4 px-1 pb-2">
    <p class="text-text-muted text-sm leading-relaxed">{m.moderation_erase_bio_desc()}</p>

    <Textarea
      bind:value={reason}
      label={m.moderation_erase_bio_reason_label()}
      placeholder={m.moderation_erase_bio_reason_placeholder()}
      rows={3}
      maxlength="500"
      required
      disabled={loading}
    />

    <div class="flex justify-end gap-2 pt-1">
      <Button variant="ghost" onclick={onClose} disabled={loading}>
        {m.common_cancel_button()}
      </Button>
      <Button variant="danger" onclick={submit} disabled={loading || !reason.trim()}>
        {loading ? m.moderation_erase_bio_in_progress() : m.moderation_erase_bio_confirm_button()}
      </Button>
    </div>
  </div>
</Modal>
