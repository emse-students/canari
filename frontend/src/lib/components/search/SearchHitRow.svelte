<script lang="ts">
  /**
   * ONE RESULT OF THE UNIVERSAL SEARCH, whatever its section: a face or a logo or the section's icon,
   * the title, a grey line, for a message or a post the words around the match with the typed words
   * marked, and a post's first picture at the end.
   * A link when the result is a page, a button when it opens something in place (a conversation, an
   * event's sheet). `data-search-hit` is what the arrow keys walk (`UniversalSearch.svelte`).
   */
  import type { Component } from 'svelte';
  import ConversationAvatar from '$lib/components/chat/ConversationAvatar.svelte';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import type { SearchHit } from '$lib/search/types';

  interface Props {
    hit: SearchHit;
    /** The section's icon, drawn when the hit has no face and no logo. */
    icon: Component<{ size?: number }>;
    /** Called once the hit was followed, so the search can close behind it. */
    onFollowed?: () => void;
    /**
     * Draw the row with the Discussions list's own metrics (`ConversationTile`: row at least as tall, large
     * avatar, `text-sm` title and preview), so the chat list's search results sit where the tiles
     * were without a visible jump (owner, 2026-12-09). The universal search keeps its compact rows.
     */
    tile?: boolean;
  }

  let { hit, icon: Icon, onFollowed, tile = false }: Props = $props();

  const rowClass = $derived(
    tile ? 'min-h-18 gap-3 rounded-2xl px-3 py-2' : 'gap-3 rounded-xl px-2 py-2'
  );
  const slotClass = $derived(tile ? 'h-14 w-14' : 'h-10 w-10');
  const lineClass = $derived(tile ? 'text-sm' : 'text-xs');

  /** The snippet cut into plain and marked pieces, in order. */
  const pieces = $derived.by(() => {
    if (!hit.snippet) return [];
    const out: { text: string; marked: boolean }[] = [];
    let at = 0;
    for (const [a, b] of hit.snippet.ranges) {
      if (a > at) out.push({ text: hit.snippet.text.slice(at, a), marked: false });
      out.push({ text: hit.snippet.text.slice(a, b), marked: true });
      at = b;
    }
    if (at < hit.snippet.text.length) out.push({ text: hit.snippet.text.slice(at), marked: false });
    return out;
  });

  function follow() {
    hit.open?.();
    onFollowed?.();
  }
</script>

{#snippet body()}
  <span class="{slotClass} shrink-0" aria-hidden="true">
    {#if hit.conversation}
      <ConversationAvatar {...hit.conversation} fill />
    {:else if hit.avatarUserId}
      <Avatar userId={hit.avatarUserId} fill shape="circle" />
    {:else if hit.imageUrl !== undefined}
      <AssociationAvatar id={hit.imageId ?? hit.key} name={hit.title} logoUrl={hit.imageUrl} fill />
    {:else}
      <span
        class="bg-cn-surface-alt text-text-muted flex h-full w-full items-center justify-center rounded-full"
      >
        <Icon size={18} />
      </span>
    {/if}
  </span>
  <span class="min-w-0 flex-1 text-left">
    <span class="text-text-main text-fade block text-sm font-semibold">{hit.title}</span>
    {#if hit.snippet}
      <span class="text-text-main line-clamp-1 block {lineClass}" data-search-snippet>
        {#each pieces as piece, i (i)}
          {#if piece.marked}
            <mark class="bg-accent/30 text-text-main rounded-sm">
              {piece.text}
            </mark>
          {:else}
            {piece.text}
          {/if}
        {/each}
      </span>
    {/if}
    {#if hit.subtitle}
      <span class="text-text-muted text-fade mt-0.5 block {lineClass}">{hit.subtitle}</span>
    {/if}
  </span>
  {#if hit.thumbnailUrl}
    <img
      src={hit.thumbnailUrl}
      alt=""
      aria-hidden="true"
      class="h-10 w-10 shrink-0 rounded-lg object-cover"
      data-search-thumbnail
    />
  {/if}
{/snippet}

<li>
  {#if hit.href}
    <a
      href={hit.href}
      data-search-hit
      onclick={() => onFollowed?.()}
      class="hover:bg-cn-surface-alt focus-visible:outline-accent-icon flex min-w-0 items-center {rowClass} focus-visible:outline-2"
    >
      {@render body()}
    </a>
  {:else}
    <Button
      variant="bare"
      data-search-hit
      onclick={follow}
      class="hover:bg-cn-surface-alt flex w-full min-w-0 items-center {rowClass}"
    >
      {@render body()}
    </Button>
  {/if}
</li>
