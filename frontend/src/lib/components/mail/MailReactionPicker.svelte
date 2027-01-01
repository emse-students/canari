<script lang="ts">
  /**
   * THE REACTION BUTTON OF A MAIL (docs/wiki/mail-reactions.md): one tap opens the chat's six quick
   * emoji (`QUICK_REACTION_EMOJIS`, the same strip and wording as the chat's message actions), one tap
   * sends it. The parent decides whether a message may be reacted to (`reactionTarget`) and which
   * emoji are ALREADY SENT on it (the durable fact: the outbox's ledger and the thread's own chips);
   * this only draws: a sent emoji is shown as sent, pressed and disabled, so it cannot be sent twice.
   */
  import { SmilePlus } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import { m } from '$lib/paraglide/messages';
  import { MAIL_REACTION_EMOJIS } from '$lib/mail/mailReactionSend';

  interface Props {
    onPick: (emoji: string) => void;
    /** The emoji this account already reacted with on the message. */
    sent?: readonly string[];
  }
  let { onPick, sent = [] }: Props = $props();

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
        {const done = $derived(sent.includes(emoji))}
        <Button
          variant="bare"
          disabled={done}
          onclick={() => {
            open = false;
            onPick(emoji);
          }}
          class="flex h-9 w-9 items-center justify-center rounded-full text-xl leading-none transition-transform hover:scale-125 hover:bg-black/5 active:scale-95 disabled:hover:scale-100 dark:hover:bg-white/10 {done
            ? 'bg-black/10 dark:bg-white/15'
            : ''}"
          aria-label={done ? m.mail_reaction_sent({ emoji }) : m.msg_react_with_emoji({ emoji })}
          title={done ? m.mail_reaction_sent({ emoji }) : m.msg_react_with_emoji({ emoji })}
          aria-pressed={done}
          data-mail-reaction-sent={done ? 'true' : undefined}
        >
          <EmojiText text={emoji} />
        </Button>
      {/each}
    </div>
  {/if}
</div>
