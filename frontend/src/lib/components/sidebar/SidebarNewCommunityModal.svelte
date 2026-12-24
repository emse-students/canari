<script lang="ts">
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Modal from '../shared/Modal.svelte';
  import { tick } from 'svelte';
  import { m } from '$lib/paraglide/messages';
  import { COMMUNITY_NAME_MAX_LENGTH } from '$lib/services/ChannelService';

  interface Props {
    /** Whether the modal is visible. */
    open: boolean;
    /** Current value of the community name input. */
    communityName: string;
    /** Callback to close the modal. */
    onClose: () => void;
    /** Callback fired when the community name input changes. */
    onNameChange: (value: string) => void;
    /** Callback to submit the new community creation form. */
    onSubmit: () => void;
  }

  let { open, communityName, onClose, onNameChange, onSubmit }: Props = $props();
  let nameInput = $state<HTMLInputElement | null>(null);

  $effect(() => {
    if (!open) return;
    void tick().then(() => nameInput?.focus());
  });
</script>

<Modal variant="form" {open} {onClose} title={m.sidebar_add_community_title()}>
  <div class="space-y-4 pt-2">
    <div>
      <label for="new-community-name" class="text-text-main mb-1 block text-sm font-medium">
        {m.chat_modal_community_name_label()}
      </label>
      <Input
        bind:el={nameInput}
        id="new-community-name"
        type="text"
        value={communityName}
        maxlength={COMMUNITY_NAME_MAX_LENGTH}
        oninput={(e) => onNameChange((e.target as HTMLInputElement).value)}
        placeholder={m.chat_modal_community_name_placeholder()}
        class="w-full"
        onkeydown={(e) => e.key === 'Enter' && onSubmit()}
      />
    </div>
    <p class="text-text-muted px-4 text-center text-xs">
      {m.chat_modal_community_description()}
    </p>
  </div>
  {#snippet footer()}
    <Button
      variant="bare"
      onclick={onSubmit}
      disabled={!communityName.trim()}
      class="text-on-accent bg-accent hover:bg-accent-hover w-full rounded-xl py-2.5 font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50"
    >
      {m.chat_modal_create_community_button()}
    </Button>
  {/snippet}
</Modal>
