<script lang="ts">
  /**
   * The form that renames a community, for its administrators (the caller mounts it only when the
   * server said `viewerCanManage`, and the server refuses anyone else). One field and one action:
   * `Modal variant="form"` makes it a full-screen page on a phone and a centred dialog elsewhere.
   * The slug and the invite links do not change; only the name members see.
   */
  import { untrack } from 'svelte';
  import Modal from '$lib/components/shared/Modal.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import { COMMUNITY_NAME_MAX_LENGTH } from '$lib/services/ChannelService';
  import { describeCommunityRefusal } from '$lib/utils/chat/communityErrors';
  import { refusalCode } from '$lib/utils/apiRefusal';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    open: boolean;
    /** The name shown today: the field starts on it. */
    currentName: string;
    /** Sends the new name; rejects with the API refusal on failure. */
    onSave: (name: string) => Promise<void>;
    onClose: () => void;
  }

  let { open, currentName, onSave, onClose }: Props = $props();

  let draft = $state('');
  let saving = $state(false);
  let error = $state('');

  // Each OPENING starts from the name shown now, with no stale error. `currentName` is read untracked:
  // a rename heard from another administrator while the form is open must not wipe what is typed.
  $effect(() => {
    if (open) {
      draft = untrack(() => currentName);
      error = '';
      saving = false;
    }
  });

  const trimmed = $derived(draft.trim());
  const unchanged = $derived(trimmed === currentName.trim());
  const canSave = $derived(trimmed.length > 0 && !unchanged && !saving);

  async function save() {
    if (!canSave) return;
    Log.d('CommunityRenameModal.save', { length: trimmed.length });
    saving = true;
    error = '';
    try {
      await onSave(trimmed);
      onClose();
    } catch (e) {
      Log.d('CommunityRenameModal.save failed', e);
      error = describeCommunityRefusal(refusalCode(e)) ?? m.common_save_error();
    } finally {
      saving = false;
    }
  }
</script>

<Modal variant="form" {open} title={m.chat_community_rename_title()} {onClose} footerEdge>
  <form
    class="space-y-3"
    data-testid="community-rename-form"
    onsubmit={(e) => {
      e.preventDefault();
      void save();
    }}
  >
    <p class="text-text-muted text-sm">{m.chat_community_rename_hint()}</p>
    <Input
      id="community-rename-name"
      label={m.chat_community_name_label()}
      value={draft}
      maxlength={COMMUNITY_NAME_MAX_LENGTH}
      disabled={saving}
      invalid={error !== ''}
      {error}
      oninput={(e) => (draft = e.currentTarget.value)}
    />
  </form>

  {#snippet footer()}
    <div class="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
      <Button variant="ghost" disabled={saving} onclick={onClose}>
        {m.common_cancel_button()}
      </Button>
      <Button variant="primary" disabled={!canSave} loading={saving} onclick={() => void save()}>
        {m.common_save_button()}
      </Button>
    </div>
  {/snippet}
</Modal>
