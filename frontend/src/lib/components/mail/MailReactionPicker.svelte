<script lang="ts">
  /**
   * THE REACTION BUTTON OF A MAIL (docs/wiki/mail-reactions.md): one tap opens the chat's six quick
   * emoji (`QUICK_REACTION_EMOJIS`, the same strip and wording as the chat's message actions), one tap
   * sends it. The parent decides whether a message may be reacted to (`reactionTarget`); this only draws.
   */
  import { SmilePlus } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { m } from '$lib/paraglide/messages';
  import { MAIL_REACTION_EMOJIS } from '$lib/mail/mailReactionSend';

  interface Props {
    onPick: (emoji: string) => void;
  }
  let { onPick }: Props = $props();

  let open = $state(false);
  let root = $state<HTMLElement | null>(null);
</script>

<svelte:window
  onpointerdown={(event) => {
    if (open && root && !root.contains(event.target as Node)) open = false;
  }}
  onkeydown={(event) => {
    if (open && event.key === 'Escape') open = false;
  }}
/>

<div class="relative" bind:this={root} data-mail-reaction-picker>
  <Button
    variant="ghost"
    icon
    aria-label={m.msg_react_label()}
    title={m.msg_react_label()}
    aria-expanded={open}
    onclick={() => (open = !open)}
  >
    <SmilePlus size={20} />
  </Button>
  {#if open}
    <div
      class="bg-cn-popover absolute right-0 z-20 mt-1 flex flex-row items-center gap-0.5 rounded-2xl px-3 py-2 shadow-lg"
      role="group"
      aria-label={m.msg_react_label()}
    >
      {#each MAIL_REACTION_EMOJIS as emoji (emoji)}
        <Button
          variant="bare"
          onclick={() => {
            open = false;
            onPick(emoji);
          }}
          class="flex h-9 w-9 items-center justify-center rounded-full text-xl leading-none transition-transform hover:scale-125 hover:bg-black/5 active:scale-95 dark:hover:bg-white/10"
          aria-label={m.msg_react_with_emoji({ emoji })}
          title={m.msg_react_with_emoji({ emoji })}
        >
          <EmojiText text={emoji} />
        </Button>
      {/each}
    </div>
  {/if}
</div>
