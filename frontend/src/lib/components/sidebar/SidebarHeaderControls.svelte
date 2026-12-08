<script lang="ts">
  import { Plus, X, Shield } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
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
    /** Callback to open the new chat / new channel modal. */
    onOpenNewChat: () => void;
    /** Callback to open the community admin modal (channels tab only). */
    onOpenCommunityAdmin?: () => void;
  }

  let {
    activeSidebarTab,
    searchQuery = '',
    onSearchQueryChange,
    drawerMode = false,
    onCloseDrawer,
    onOpenNewChat,
    onOpenCommunityAdmin,
  }: Props = $props();
</script>

<div class="bg-cn-surface px-4 py-3">
  <div class="flex items-center gap-2">
    <!-- THE FILTER FIELD IS BACK (owner, 2026-12-08: a global search is no reason to remove the
         tools that were there before). It filters the Discussions list on the spot: conversation
         names first, then message contents read on this device, by the universal search's own
         provider. The Communities tab has no list to filter (it never had), so it keeps a title. -->
    {#if activeSidebarTab === 'discussions' && onSearchQueryChange}
      <div class="relative flex-1">
        <Input
          type="text"
          value={searchQuery}
          oninput={(e) => onSearchQueryChange(e.currentTarget.value)}
          onkeydown={(e) => {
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
          placeholder={m.chat_list_search_placeholder()}
          aria-label={m.chat_list_search_placeholder()}
          data-sidebar-search-input
        />
        {#if searchQuery}
          <Button
            variant="bare"
            icon
            onclick={() => onSearchQueryChange('')}
            class="text-text-muted absolute top-1/2 right-1 -translate-y-1/2 rounded-full"
            aria-label={m.chat_clear_search_label()}
            data-sidebar-search-clear
          >
            <X size={14} />
          </Button>
        {/if}
      </div>
    {:else}
      <h2 class="text-text-main min-w-0 flex-1 truncate text-base font-bold">
        {activeSidebarTab === 'channels' ? m.search_section_communities() : m.nav_chat_label()}
      </h2>
    {/if}

    <button
      use:guideAnchor={'chat.new'}
      onclick={onOpenNewChat}
      class="ui-icon-button text-text-main bg-cn-surface rounded-full border border-white/45 transition-colors hover:bg-black/5 dark:border-white/10 dark:hover:bg-black/40"
      title={activeSidebarTab === 'channels'
        ? m.chat_new_channel_title()
        : m.chat_new_discussion_title()}
      aria-label={activeSidebarTab === 'channels'
        ? m.chat_new_channel_label()
        : m.chat_new_discussion_label()}
    >
      <Plus size={16} />
    </button>
    {#if activeSidebarTab === 'channels'}
      <button
        type="button"
        onclick={() => onOpenCommunityAdmin?.()}
        class="ui-icon-button text-text-main bg-cn-surface rounded-full border border-white/45 transition-colors hover:bg-black/5 dark:border-white/10 dark:hover:bg-black/40"
        aria-label={m.chat_manage_community_roles_label()}
        title={m.chat_manage_community_roles_label()}
      >
        <Shield size={15} />
      </button>
    {/if}

    {#if drawerMode}
      <button
        type="button"
        onclick={() => onCloseDrawer?.()}
        class="ui-icon-button text-text-muted bg-cn-surface rounded-lg border border-white/45 dark:border-white/10"
        aria-label={m.common_close_label()}
      >
        <X size={16} />
      </button>
    {/if}
  </div>
</div>
