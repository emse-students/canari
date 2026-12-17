<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { Heart } from '@lucide/svelte';
  import { fromAction } from 'svelte/attachments';
  import ReactorsHost from '$lib/components/shared/ReactorsHost.svelte';
  import { reactorsTrigger } from '$lib/actions/reactorsTrigger';
  import { m } from '$lib/paraglide/messages';

  /**
   * THE ONE LIKE CONTROL OF A COMMENT: a heart with the count beside it when there is one. Drawn by
   * the thread (`CommentItem`) and by the card's collapsed preview (`CommentsPreview`), so the two
   * cannot disagree about how a like looks or reads to a screen reader. `tap-target` gives it a 44px
   * hit box on a touch screen without changing how it is drawn.
   */
  interface Props {
    /** Whether the reader has liked this comment. */
    liked: boolean;
    /** How many people liked it. */
    count: number;
    onLike: () => void;
    /**
     * False when the server says this reader may not like (a muted account) AND they do not hold a
     * like to take back: the heart stays drawn but disabled and says why, so no tap ends in a
     * refusal. Taking a like back adds nothing, so the callers keep it usable while `liked`.
     */
    enabled?: boolean;
    class?: string;
    /**
     * Who liked the comment (the ids the thread already carries). With at least one, a hold, a
     * hover rest or Shift+Enter on the heart shows the "who reacted" list shared with posts and chat;
     * a tap still only likes. Absent or empty: the heart is a plain control.
     */
    likerIds?: string[];
    /** The reader: their own like leads the list and can be taken back from it. */
    currentUserId?: string | null;
  }

  let {
    liked,
    count,
    onLike,
    enabled = true,
    class: className = '',
    likerIds = [],
    currentUserId = null,
  }: Props = $props();

  let host = $state<ReactorsHost | null>(null);
  /** A comment like is one reaction: the heart. */
  const LIKE_KEY = 'like';
  const groups = $derived(
    likerIds.length > 0 ? [{ key: LIKE_KEY, emoji: '\u2764\uFE0F', userIds: likerIds }] : []
  );
</script>

<Button
  variant="bare"
  onclick={onLike}
  disabled={!enabled}
  title={enabled ? undefined : m.post_like_muted_label()}
  aria-pressed={liked}
  {@attach fromAction(reactorsTrigger, () => ({
    open: (anchor, source) => {
      // Nobody liked it: nothing taken, so a hold or Shift+Enter still likes.
      if (groups.length === 0) return false;
      host?.show(LIKE_KEY, anchor, source);
      return true;
    },
    close: () => host?.hidePreview(),
  }))}
  aria-describedby={host?.describedBy(LIKE_KEY)}
  aria-keyshortcuts={groups.length > 0 ? 'Shift+Enter' : undefined}
  aria-label={count > 0 ? m.post_likes_count_label({ count }) : m.post_like_label()}
  class="tap-target text-2xs focus-visible:ring-accent-icon flex items-center gap-1 font-bold transition-colors outline-none focus-visible:ring-2 {enabled
    ? ''
    : 'cursor-not-allowed opacity-50'} {liked
    ? 'text-red-500'
    : 'text-text-muted hover:text-text-main'} {className}"
>
  <Heart size={15} strokeWidth={2.25} class={liked ? 'fill-current' : ''} />
  {#if count > 0}<span class="tabular-nums">{count}</span>{/if}
</Button>

{#if groups.length > 0}
  <ReactorsHost bind:this={host} {groups} {currentUserId} onRemove={() => onLike()} />
{/if}
