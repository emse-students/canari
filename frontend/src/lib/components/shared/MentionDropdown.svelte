<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    MENTION_EVERYONE_ROW_ID,
    type MentionUser,
  } from '$lib/composables/useMentionAutocomplete.svelte';
  import { m } from '$lib/paraglide/messages';
  import { distinguishHomonyms } from '$lib/utils/users/distinguishHomonyms';
  import { portal } from '$lib/actions/portal';
  import { bindFixedPopover } from '$lib/actions/fixedPopover';
  import { useOverlayLayer } from '$lib/utils/overlayLayer.svelte';
  import { Log } from '$lib/utils/Log';

  interface Props {
    open: boolean;
    suggestions: MentionUser[];
    selectedIdx: number;
    onSelect: (user: MentionUser) => void;
    /** The composer the list points at; it is placed against this box, never inside it. */
    anchor: HTMLElement | null;
  }

  let { open, suggestions, selectedIdx, onSelect, anchor }: Props = $props();

  let listEl = $state<HTMLUListElement | null>(null);
  const shown = $derived(open && suggestions.length > 0);
  const layer = useOverlayLayer(() => shown, 'MentionDropdown');

  /**
   * The list is portalled into `<body>` as `position: fixed` and placed with the shared collision
   * logic (below the field when there is no room above, always inside the viewport): the composer
   * sits in modal bodies and cards that clip their overflow, and an absolutely positioned list
   * above it lost its first rows under the modal header.
   */
  $effect(() => {
    if (!listEl || !anchor) return;
    Log.d('MentionDropdown', 'binding the fixed placement');
    return bindFixedPopover(listEl, {
      anchor: () => anchor,
      matchAnchorWidth: true,
      offset: 4,
      estimatedHeight: 192,
    });
  });

  // The keyboard moves the highlight; the row it lands on must be visible in the scrolling list.
  $effect(() => {
    if (!listEl || selectedIdx < 0) return;
    const row = listEl.querySelectorAll('li')[selectedIdx];
    row?.scrollIntoView?.({ block: 'nearest' });
  });

  /** The promo or formation beside a row whose name another shown row shares (D56). */
  const homonymDetails = $derived(
    distinguishHomonyms(suggestions.filter((u) => u.id !== MENTION_EVERYONE_ROW_ID))
  );
</script>

{#if shown}
  <ul
    bind:this={listEl}
    {@attach fromAction(portal)}
    style:z-index={layer.z}
    data-mention-list
    class="bg-cn-surface fixed overflow-auto rounded-xl border border-black/10 shadow-xl dark:border-white/10"
  >
    {#each suggestions as user, i (user.id)}
      <li>
        <!--
          WHO this row is, published rather than left to the rendered name. The list is filtered by a
          typed query, so several accounts routinely match one - two campaign accounts share a first
          word - and the only thing distinguishing them in the DOM was a display name that is chosen
          by the user, may repeat, and is what a reader is trying to resolve in the first place.
          `MENTION-2` picked the first row for "Canari", mentioned the SENDER, and the server
          correctly pushed to nobody: the check read that as the notification level being broken.
          Same fact and same one-attribute cost as `data-conversation-tile`.
        -->
        <Button
          variant="bare"
          type="button"
          data-mention-suggestion={user.id}
          class="w-full px-4 py-2 text-left text-sm transition-colors first:rounded-t-xl last:rounded-b-xl {i ===
          selectedIdx
            ? 'bg-accent/20'
            : 'hover:bg-accent/20'}"
          onmousedown={(e) => {
            e.preventDefault();
            onSelect(user);
          }}
        >
          <span class="text-accent-text mr-0.5 font-bold">@</span><span
            class="text-text-main font-medium"
          >
            {user.displayName || user.id}
          </span>{#if user.id === MENTION_EVERYONE_ROW_ID}
            <span class="text-text-muted ml-2 text-xs">
              {m.mention_everyone_hint()}
            </span>
          {:else if homonymDetails.get(user.id)}
            <span class="text-text-muted ml-2 text-xs" data-homonym-detail>
              {homonymDetails.get(user.id)}
            </span>
          {/if}
        </Button>
      </li>
    {/each}
  </ul>
{/if}
