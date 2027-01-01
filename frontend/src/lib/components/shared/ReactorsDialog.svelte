<script lang="ts">
  /**
   * THE FULL "WHO REACTED" LIST - one dialog for a post and a chat message (owner, 2026-12-06: the
   * hover tooltip "is not good", suggested a modal "inspired by Instagram or others").
   *
   * A list a person must read and act on (open a profile, follow, take their own reaction back) is
   * not tooltip content: WCAG 1.4.13 and the ARIA tooltip pattern both exclude interactive content,
   * so it lives in `Modal`, which is already a bottom sheet on a phone and a centred dialog on a
   * larger screen, with the focus trap, Escape, the back gesture and the portal. Tabs are "All" plus
   * one per reaction, each with its count (Facebook's and WhatsApp's shape); the reader's own row
   * leads, with "Retirer"; a row opens the profile and carries the quiet follow link the feed uses.
   * The decision and its sources: docs/wiki/frontend/modules/posts.md ("Who reacted").
   */
  import Modal from '$lib/components/shared/Modal.svelte';
  import Avatar from '$lib/components/shared/Avatar.svelte';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import FollowChip from '$lib/components/follows/FollowChip.svelte';
  import { userDisplayNames } from '$lib/utils/users/displayNames.svelte';
  import {
    ALL_TAB_KEY,
    REACTORS_PAGE_SIZE,
    buildReactorTabs,
    type ReactorGroup,
  } from '$lib/utils/reactors';
  import {
    blocksKnown,
    blocksReadFailed,
    ensureBlocksLoaded,
    isBlockedAccount,
    retryBlocksRead,
  } from '$lib/follows/followState.svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    open: boolean;
    /** Every reaction of the post or message, with the people who chose it. */
    groups: ReactorGroup[];
    /** The tab to open on: a group key, or the "All" tab when absent. */
    initialKey?: string | null;
    currentUserId?: string | null;
    /** Take the reader's own reaction of this group back. */
    onRemove?: (key: string) => void;
    onClose: () => void;
  }

  let {
    open,
    groups,
    initialKey = null,
    currentUserId = null,
    onRemove,
    onClose,
  }: Props = $props();

  $effect(() => {
    if (open) ensureBlocksLoaded();
  });

  // Until the blocks are read nobody is listed: "is blocked" cannot be answered, and a blocked
  // person must never flash in a list.
  const known = $derived(blocksKnown());
  // A failed read is its own state: nobody is listed either, and a tap asks again (never a timer).
  const failed = $derived(blocksReadFailed());
  const tabs = $derived(
    known ? buildReactorTabs(groups, { currentUserId, isBlocked: isBlockedAccount }) : []
  );

  let chosen = $state<string | null>(null);
  let shownCount = $state(REACTORS_PAGE_SIZE);
  $effect(() => {
    if (open) {
      chosen = initialKey;
      shownCount = REACTORS_PAGE_SIZE;
    }
  });
  // A tab emptied while open (a reaction withdrawn) falls back to "All".
  const activeKey = $derived(tabs.some((t) => t.key === chosen) ? chosen! : ALL_TAB_KEY);
  const active = $derived(tabs.find((t) => t.key === activeKey));
  const rows = $derived(active ? active.rows.slice(0, shownCount) : []);

  const names = userDisplayNames(() => (open ? (active?.rows ?? []).map((r) => r.userId) : []));

  function select(key: string) {
    Log.d('ReactorsDialog.select', { key });
    chosen = key;
    shownCount = REACTORS_PAGE_SIZE;
  }

  /** WAI-ARIA tabs: arrows move between tabs (and select), Home/End jump. */
  function onTabKeydown(e: KeyboardEvent, index: number) {
    const last = tabs.length - 1;
    const next =
      e.key === 'ArrowRight'
        ? (index + 1) % tabs.length
        : e.key === 'ArrowLeft'
          ? (index - 1 + tabs.length) % tabs.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : -1;
    if (next < 0) return;
    e.preventDefault();
    select(tabs[next].key);
    (e.currentTarget as HTMLElement).parentElement
      ?.querySelectorAll<HTMLElement>('[role="tab"]')
      [next]?.focus();
  }

  function remove(key: string) {
    Log.d('ReactorsDialog.remove', { key });
    onRemove?.(key);
  }
</script>

<Modal {open} title={m.reactors_dialog_title()} {onClose} maxWidth="max-w-md">
  {#if failed}
    <div class="flex flex-col items-start gap-2">
      <p class="text-text-muted text-sm">{m.reactors_load_failed()}</p>
      <Button variant="secondary" size="compact" onclick={retryBlocksRead}>
        {m.reactors_retry()}
      </Button>
    </div>
  {:else if tabs[0]?.count}
    <div
      role="tablist"
      aria-label={m.reactors_tabs_label()}
      class="border-cn-border -mx-6 mb-2 flex gap-1 overflow-x-auto border-b px-6 pb-2"
    >
      {#each tabs as tab, i (tab.key)}
        <Button
          variant="bare"
          role="tab"
          id="reactors-tab-{tab.key}"
          aria-selected={tab.key === activeKey}
          aria-controls="reactors-panel"
          tabindex={tab.key === activeKey ? 0 : -1}
          onclick={() => select(tab.key)}
          onkeydown={(e: KeyboardEvent) => onTabKeydown(e, i)}
          class="focus-visible:ring-accent-icon inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-sm font-bold outline-none focus-visible:ring-2 {tab.key ===
          activeKey
            ? 'bg-accent/15 text-text-main'
            : 'text-text-muted hover:bg-accent/10'}"
        >
          {#if tab.emoji}<EmojiText text={tab.emoji} />{:else}{m.reactors_tab_all()}{/if}
          <span class="tabular-nums">{tab.count}</span>
        </Button>
      {/each}
    </div>

    <div id="reactors-panel" role="tabpanel" aria-labelledby="reactors-tab-{activeKey}">
      <ul>
        {#each rows as row (row.userId + row.key)}
          {const name = $derived(names.get(row.userId) ?? row.userId)}
          <li class="flex min-h-14 items-center gap-3 py-1.5">
            <a
              href="/profile/{encodeURIComponent(row.userId)}"
              onclick={onClose}
              class="focus-visible:ring-accent-icon flex min-w-0 flex-1 items-center gap-3 rounded-lg outline-none focus-visible:ring-2"
            >
              <Avatar userId={row.userId} size="md" fallbackLabel={name} />
              <span class="min-w-0 flex-1">
                <span class="text-text-main text-fade block text-sm font-semibold">
                  <EmojiText text={name} />
                </span>
                {#if row.own}
                  <span class="text-text-muted text-2xs block">{m.reactors_you_label()}</span>
                {/if}
              </span>
            </a>
            {#if activeKey === ALL_TAB_KEY}
              <span class="text-lg" aria-hidden="true"><EmojiText text={row.emoji} /></span>
            {/if}
            {#if row.own}
              {#if onRemove}
                <Button
                  variant="secondary"
                  size="compact"
                  aria-label={m.reactors_remove_aria({ emoji: row.emoji })}
                  onclick={() => remove(row.key)}
                >
                  {m.common_remove_label()}
                </Button>
              {/if}
            {:else}
              <FollowChip kind="user" targetId={row.userId} {name} variant="soft" />
            {/if}
          </li>
        {/each}
      </ul>
    </div>
    {#if active && active.rows.length > shownCount}
      <div class="flex justify-center pt-2">
        <Button variant="ghost" onclick={() => (shownCount += REACTORS_PAGE_SIZE)}>
          {m.reactors_show_more()}
        </Button>
      </div>
    {/if}
  {:else if !known}
    <p class="text-text-muted text-sm italic">{m.common_loading_label()}</p>
  {:else}
    <p class="text-text-muted text-sm italic">{m.reactors_empty()}</p>
  {/if}
</Modal>
