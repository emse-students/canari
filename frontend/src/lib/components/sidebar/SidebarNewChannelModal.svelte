<script lang="ts">
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Modal from '../shared/Modal.svelte';
  import { tick } from 'svelte';
  import { Globe, Lock } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** Whether the modal is visible. */
    open: boolean;
    /** Current value of the channel name input. */
    channelName: string;
    /** Channel visibility: 'public' or 'private'. */
    visibility: 'public' | 'private';
    /** Callback to close the modal. */
    onClose: () => void;
    /** Callback fired when the channel name input changes. */
    onChannelNameChange: (value: string) => void;
    /** Callback fired when the visibility toggle changes. */
    onVisibilityChange: (value: 'public' | 'private') => void;
    /** Callback to submit the new channel creation form. */
    onSubmitChannel: () => void;
  }

  let {
    open,
    channelName,
    visibility,
    onClose,
    onChannelNameChange,
    onVisibilityChange,
    onSubmitChannel,
  }: Props = $props();
  let channelInput = $state<HTMLInputElement | null>(null);

  $effect(() => {
    if (!open) return;
    void tick().then(() => channelInput?.focus());
  });
</script>

<Modal variant="form" {open} {onClose} title={m.chat_modal_channel_name_label()}>
  <div class="space-y-4 pt-2">
    <div>
      <label for="new-channel-name" class="text-text-main mb-1 block text-sm font-medium">
        {m.chat_modal_channel_name_label()}
      </label>
      <Input
        bind:el={channelInput}
        id="new-channel-name"
        type="text"
        value={channelName}
        oninput={(e) => onChannelNameChange((e.target as HTMLInputElement).value)}
        placeholder={m.chat_modal_channel_name_placeholder()}
        class="w-full"
        onkeydown={(e) => e.key === 'Enter' && onSubmitChannel()}
      />
    </div>

    <!-- Visibility toggle -->
    <div>
      <span class="text-text-main mb-2 block text-sm font-medium">
        {m.chat_channel_visibility_label()}
      </span>
      <div class="flex gap-2">
        <Button
          variant="bare"
          type="button"
          onclick={() => onVisibilityChange('public')}
          class="flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all {visibility ===
          'public'
            ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
            : 'text-text-muted hover:text-text-main bg-cn-surface border border-white/60 dark:border-white/10 '}"
        >
          <Globe size={16} />
          {m.chat_channel_visibility_public()}
        </Button>
        <Button
          variant="bare"
          type="button"
          onclick={() => onVisibilityChange('private')}
          class="flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition-all {visibility ===
          'private'
            ? 'border-accent/30 bg-accent/10 text-accent-text border'
            : 'text-text-muted hover:text-text-main bg-cn-surface border border-white/60 dark:border-white/10 '}"
        >
          <Lock size={16} />
          {m.chat_channel_visibility_private()}
        </Button>
      </div>
      <p class="text-text-muted mt-1.5 text-xs">
        {visibility === 'public'
          ? m.chat_channel_visibility_public_note()
          : m.chat_channel_visibility_private_note()}
      </p>
    </div>
  </div>
  {#snippet footer()}
    <Button
      variant="bare"
      onclick={onSubmitChannel}
      disabled={!channelName.trim()}
      class="text-on-accent bg-accent hover:bg-accent-hover w-full rounded-xl py-2.5 font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50"
    >
      {m.chat_modal_create_channel_button()}
    </Button>
  {/snippet}
</Modal>
