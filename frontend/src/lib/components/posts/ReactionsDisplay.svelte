<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import Button from '$lib/components/ui/Button.svelte';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import ReactorsHost from '$lib/components/shared/ReactorsHost.svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import type { ReactorGroup } from '$lib/utils/reactors';
  import { reactorsTrigger } from '$lib/actions/reactorsTrigger';

  interface Props {
    /** Aggregated count of each reaction type across all users. */
    reactionCounts: Record<string, number>;
    /** Map of userId to their chosen reaction type, used to resolve voter names. */
    reactions: Record<string, string>;
    /** The reaction type the current user has applied, or null if none. */
    userReaction: string | null;
    /** Full catalogue of available reaction types with their display emoji. */
    reactionList: ReadonlyArray<{ type: string; emoji: string }>;
    /** Called when the user taps a reaction badge to toggle their own reaction of the same type. */
    onReactionClick: (reactionType: string) => void;
    /**
     * Whether a badge opens "who reacted". False when the post's people are withheld from its
     * reader (owner, 2026-11-04): the badges are a tally and nothing more.
     */
    showReactors?: boolean;
    /** The reader: their own reaction leads the list and can be taken back from it. */
    currentUserId?: string | null;
  }

  let {
    reactionCounts,
    reactions,
    userReaction,
    reactionList,
    onReactionClick,
    showReactors = true,
    currentUserId = null,
  }: Props = $props();

  let host = $state<ReactorsHost | null>(null);

  /** `reactions` maps a user to the ONE type they chose; the list wants the opposite. */
  const groups = $derived.by<ReactorGroup[]>(() => {
    const byType = new SvelteMap<string, string[]>();
    for (const [uid, type] of Object.entries(reactions)) {
      byType.set(type, [...(byType.get(type) ?? []), uid]);
    }
    return [...byType].map(([type, userIds]) => ({
      key: type,
      emoji: reactionList.find((r) => r.type === type)?.emoji ?? '😊',
      label: type,
      userIds,
    }));
  });
</script>

<!--
  A STRIP, NOT A ROW. This drew its own bordered band under the action bar - 49 px on A1 (Mi 9T,
  436 x 945 CSS px) measured 2026-09-14, to carry a single badge reading one emoji and the digit 1.
  Facebook puts the same tally at the right edge of the action bar itself and owns no row for it, so
  this now renders inside `PostActions` and keeps only what is its own: the badges, and the "who
  reacted" panel, which is `ReactorsPanel` and is shared with the chat.

  `flex-nowrap` because it shares a 44 px line: badges past the card's width are clipped rather than
  wrapped, which is what keeps the bar one line high whatever the post collected.

  A reader's own reaction is marked by a TINT, not by a bright ring around the pill. The ring was a
  second outline inside a card that already has one, and it sat beside a button now showing that same
  emoji - two loud signals for one fact, which is what made the badge read as an alert.

  NO NATIVE `title` HERE. The reactors list is `ReactorsPanel`; a `title` of the same names drew the
  browser's own tooltip on top of it (reported 2026-10-08), the same list twice.
-->
{#if Object.keys(reactionCounts).length > 0}
  <div class="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden">
    {#each Object.entries(reactionCounts) as [reactionType, count] (reactionType)}
      {const reaction = $derived(reactionList.find((r) => r.type === reactionType))}
      <Button
        variant="bare"
        onclick={() => onReactionClick(reactionType)}
        {@attach fromAction(reactorsTrigger, () => ({
          open: (anchor, source) => {
            if (showReactors) host?.show(reactionType, anchor, source);
          },
          close: () => host?.hidePreview(),
        }))}
        aria-describedby={host?.describedBy(reactionType)}
        aria-keyshortcuts={showReactors ? 'Shift+Enter' : undefined}
        class="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 transition-all {userReaction ===
        reactionType
          ? 'bg-accent/15'
          : 'hover:bg-accent/10 bg-(--cn-surface)'}"
      >
        <span class="text-lg"><EmojiText text={reaction?.emoji ?? '😊'} /></span>
        <span class="text-text-main text-sm font-bold">{count}</span>
      </Button>
    {/each}
  </div>
{/if}

{#if showReactors}
  <ReactorsHost bind:this={host} {groups} {currentUserId} onRemove={onReactionClick} />
{/if}
