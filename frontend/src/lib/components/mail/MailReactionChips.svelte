<script lang="ts">
  /**
   * THE REACTIONS UNDER ONE MESSAGE (decided 2026-12-14, docs/wiki/mail-reactions.md): one small chip
   * per emoji with who sent it. A reaction is a nod, not a message, so it takes one line of the
   * thread and no more (principle 3). Names are the same ones the thread draws for a sender.
   */
  import { Smile } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import { displayNameOf, isSelf } from '$lib/mail/mailFormat';
  import type { ReactionChip } from '$lib/mail/mailReaction';

  interface Props {
    chips: readonly ReactionChip[];
    /** The account's addresses (canonical first), so its own reaction reads "Me". */
    self: readonly string[];
    /** A folded message's row: emoji only, as phrasing content (it sits inside the row's button). */
    compact?: boolean;
  }
  let { chips, self, compact = false }: Props = $props();

  /** Who reacted, the account named "me" like the sender line, each name once. */
  function names(chip: ReactionChip): string {
    return [
      ...new Set(
        chip.from.map((who) => (isSelf(who, self) ? m.mail_sender_me() : displayNameOf(who)))
      ),
    ].join(', ');
  }
  /** Whether every reactor of the chip is the account: it reads "You reacted", not "me reacted". */
  function ownOnly(chip: ReactionChip): boolean {
    return chip.from.length > 0 && chip.from.every((who) => isSelf(who, self));
  }
  function label(chip: ReactionChip): string {
    if (ownOnly(chip)) {
      return chip.emoji
        ? m.mail_reaction_label_self({ emoji: chip.emoji })
        : m.mail_reaction_label_self_generic();
    }
    return chip.emoji
      ? m.mail_reaction_label({ names: names(chip), emoji: chip.emoji })
      : m.mail_reaction_label_generic({ names: names(chip) });
  }
</script>

{#if chips.length > 0 && compact}
  <span class="flex shrink-0 gap-1 text-sm" data-mail-reactions-compact>
    {#each chips as chip (chip.emoji ?? 'generic')}
      <span title={label(chip)} data-mail-reaction>
        <!-- aria-label on a role-less span is not announced: the label is read from real text. -->
        <span aria-hidden="true">
          {#if chip.emoji}{chip.emoji}{:else}<Smile size={14} />{/if}
        </span>
        <span class="sr-only" data-mail-reaction-label>{label(chip)}</span>
      </span>
    {/each}
  </span>
{:else if chips.length > 0}
  <ul class="flex flex-wrap gap-2" data-mail-reactions>
    {#each chips as chip (chip.emoji ?? 'generic')}
      <li
        class="bg-cn-surface-alt text-text-muted flex max-w-full items-center gap-1 rounded-full px-2 py-1 text-xs"
        title={label(chip)}
        aria-label={label(chip)}
        data-mail-reaction
      >
        {#if chip.emoji}
          <span class="text-sm" aria-hidden="true">{chip.emoji}</span>
        {:else}
          <Smile size={14} aria-hidden="true" />
        {/if}
        <span class="text-fade">{names(chip)}</span>
      </li>
    {/each}
  </ul>
{/if}
