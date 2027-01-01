<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import Button from '$lib/components/ui/Button.svelte';
  import { Plus, X, Shield } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import SearchRow from '$lib/components/search/SearchRow.svelte';
  import SidebarMarkAllReadButton from './SidebarMarkAllReadButton.svelte';
  import { Log } from '$lib/utils/Log';
  import { guideAnchor } from '$lib/guidance/guideAnchors.svelte';

  interface Props {
    /** Which sidebar tab is currently active. */
    activeSidebarTab: 'discussions' | 'channels';
    /** Whether the sidebar is rendered inside a slide-over drawer. */
    drawerMode?: boolean;
    /** The words in the conversation filter field (Discussions tab only). */
    searchQuery?: string;
    /** Callback fired when the filter field changes; its absence hides the field. */
    onSearchQueryChange?: (value: string) => void;
    /** Callback to close the drawer when in drawer mode. */
    onCloseDrawer?: () => void;
    /** Callback to open the new chat / new channel modal; its absence (no live session yet) hides the "+". */
    onOpenNewChat?: () => void;
    /** Callback to open the community admin modal (channels tab only). */
    onOpenCommunityAdmin?: () => void;
    /** Marks every discussion read; its absence (no session yet) hides the header button. */
    onMarkAllRead?: () => void;
    /** Whether a discussion is unread: the button is disabled, never removed, while none is. */
    hasUnread?: boolean;
  }

  let {
    activeSidebarTab,
    searchQuery = '',
    onSearchQueryChange,
    drawerMode = false,
    onCloseDrawer,
    onOpenNewChat,
    onOpenCommunityAdmin,
    onMarkAllRead,
    hasUnread = false,
  }: Props = $props();
</script>

<!-- THE "+" AND, IN A DRAWER, THE CLOSE BUTTON: the buttons beside the field (or beside the title). -->
{#snippet buttons()}
  {#if activeSidebarTab === 'discussions' && onMarkAllRead}
    <SidebarMarkAllReadButton {hasUnread} {onMarkAllRead} />
  {/if}
  {#if onOpenNewChat}
    <Button
      variant="bare"
      {@attach fromAction(guideAnchor, () => 'chat.new')}
      onclick={onOpenNewChat}
      class="ui-icon-button text-text-main bg-cn-surface rounded-full border border-white/45 transition-colors hover:bg-black/5 dark:border-white/10 dark:hover:bg-black/40"
      title={
        activeSidebarTab === 'channels' ? m.chat_new_channel_title() : m.chat_new_discussion_title()
      }
      aria-label={
        activeSidebarTab === 'channels' ? m.chat_new_channel_label() : m.chat_new_discussion_label()
      }
    >
      <Plus size={16} />
    </Button>
  {/if}
  {#if activeSidebarTab === 'channels'}
    <Button
      variant="bare"
      type="button"
      onclick={() => onOpenCommunityAdmin?.()}
      class="ui-icon-button text-text-main bg-cn-surface rounded-full border border-white/45 transition-colors hover:bg-black/5 dark:border-white/10 dark:hover:bg-black/40"
      aria-label={m.chat_manage_community_roles_label()}
      title={m.chat_manage_community_roles_label()}
    >
      <Shield size={15} />
    </Button>
  {/if}
  {#if drawerMode}
    <Button
      variant="bare"
      type="button"
      onclick={() => onCloseDrawer?.()}
      class="ui-icon-button text-text-muted bg-cn-surface rounded-lg border border-white/45 dark:border-white/10"
      aria-label={m.common_close_label()}
    >
      <X size={16} />
    </Button>
  {/if}
{/snippet}

<div class="bg-cn-surface">
  <!-- DISCUSSIONS: ONE ROW, the shared `SearchRow` (owner, 2026-12-08) - the filter field and the "+"
       beside it, no "Discussions" title row and no separate magnifier. It filters the list on the
       spot: conversation names first, then message contents read on this device, by the universal
       search's own provider. The Communities tab has no list to filter, so it keeps a title row. -->
  {#if activeSidebarTab === 'discussions' && onSearchQueryChange}
    <SearchRow
      value={searchQuery}
      placeholder={m.chat_list_search_placeholder()}
      oninput={(e: Event & { currentTarget: HTMLInputElement }) =>
        onSearchQueryChange(e.currentTarget.value)
      }
      onclear={() => {
        Log.d('SIDEBAR', 'conversation filter cleared');
        onSearchQueryChange('');
      }}
      onkeydown={(e: KeyboardEvent) => {
        if (e.key === 'Escape' && searchQuery) {
          e.preventDefault();
          e.stopPropagation();
          onSearchQueryChange('');
        } else if (e.key === 'ArrowDown') {
          const first = (e.currentTarget as HTMLElement)
            .closest('.sidebar-panel')
            ?.querySelector<HTMLElement>('[data-search-hit]');
          if (first) {
            e.preventDefault();
            first.focus();
          }
        }
      }}
      data-sidebar-search-input
    >
      {#snippet trailing()}
        {@render buttons()}
      {/snippet}
    </SearchRow>
  {:else}
    <div class="flex items-center gap-2 px-4 py-3">
      <h2 class="text-text-main text-fade min-w-0 flex-1 text-base font-bold">
        {activeSidebarTab === 'channels' ? m.search_section_communities() : m.nav_chat_label()}
      </h2>
      {@render buttons()}
    </div>
  {/if}
</div>
