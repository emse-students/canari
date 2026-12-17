<script lang="ts">
  /**
   * THE CONVERSATION LIST: search, quick filters, the rows, the next page, pull to refresh, and the
   * row swipes (docs/wiki/mail-client-transport.md#as-built---lot-3).
   *
   * THE SWIPE IS HEARD ONCE, ON THE LIST, AND ONLY ON A TOUCH SCREEN. A non-passive `touchmove`
   * costs its scroller the compositor for as long as it is bound (durable rules), so ONE listener
   * serves every row, and it is bound only where the gesture can happen - a coarse pointer
   * (`isCoarsePointerDevice`). A mouse has the selection and the actions bar instead. The stroke's
   * direction is decided once under the engine's slop and every move from the lock on is claimed
   * (`claimTouchMove`), because WebKit applies the vertical drift of a horizontal stroke to the
   * scroller otherwise.
   */
  import { Inbox, LoaderCircle, Plus } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import SearchRow from '$lib/components/search/SearchRow.svelte';
  import MailRow from './MailRow.svelte';
  import MailRowMenu from './MailRowMenu.svelte';
  import type { MailRowMenuKey } from '$lib/mail/mailRowMenu';
  import MailStatePanel from './MailStatePanel.svelte';
  import { nearViewport } from '$lib/actions/nearViewport';
  import { pullToRefresh } from '$lib/actions/pullToRefresh';
  import { m } from '$lib/paraglide/messages';
  import type { MailStore } from '$lib/mail/mailStore.svelte';
  import {
    mailSwipeAction,
    mailSwipeOffset,
    mailSwipePhase,
    type MailSwipeAction,
    type MailSwipePhase,
    type MailSwipeSides,
  } from '$lib/mail/mailGestures';
  import {
    MAIL_LIST_FILTERS,
    mailDayGroup,
    mailDayGroupLabel,
    newestFirst,
    type MailListFilter,
  } from '$lib/mail/mailFormat';
  import {
    DEFAULT_MAIL_PREVIEW_LINES,
    type MailPreviewLines,
  } from '$lib/mail/mailListDensity.svelte';
  import { mailErrorRetryable, mailErrorText } from '$lib/mail/mailErrorText';
  import { claimTouchMove } from '$lib/utils/touchClaim';
  import { isCoarsePointerDevice } from '$lib/utils/pointerDevice';
  import { Log } from '$lib/utils/Log';

  interface Props {
    store: MailStore;
    self: readonly string[];
    sides: MailSwipeSides;
    /** Lines of preview a row takes (the member's setting on this device; one by default). */
    previewLines?: MailPreviewLines;
    /** The conversation open beside the list (wide layout), if any. */
    activeId: string | null;
    search: string;
    filter: MailListFilter;
    /** The reader submitted a search, or picked another filter (which clears the search). */
    onQuery: (search: string, filter: MailListFilter) => void;
    /** "Tout marquer comme lu": the whole folder listed (offered while it holds an unread one). */
    onMarkAllRead?: () => void;
    /**
     * "Vider la corbeille" / "Vider le spam": offered at the top of those two folders only (the screen
     * passes both, or neither), while the folder holds a conversation and no search narrows it.
     */
    emptyFolder?: { label: string; onEmpty: () => void };
    /** The folder listed is not the archive: the row menu offers "Archiver". */
    canArchive?: boolean;
    /** An entry of a row's menu, or its star: the screen runs its shared handler. */
    onRowAction: (key: MailRowMenuKey, id: string) => void;
    onOpen: (id: string) => void;
    /** A completed swipe. */
    onSwipe: (action: MailSwipeAction, id: string) => void;
    /** Pull to refresh and "Réessayer": the folders and the list again. */
    onRefresh: () => Promise<void>;
    /**
     * Runs the MiConnect sign-in again (writes the account's mail class): offered under a relay
     * refusal (4005), the only message whose remedy is not a retry.
     */
    onActivate: () => Promise<void>;
    /**
     * The "+" beside the search field, as Discussions: opens the composer. PHONES ONLY: on desktop
     * the folder column keeps the big "Écrire un mail" button (owner, 2026-12-09), so it is omitted.
     */
    onCompose?: () => void;
  }

  let {
    store,
    self,
    sides,
    previewLines = DEFAULT_MAIL_PREVIEW_LINES,
    activeId,
    search = $bindable(),
    filter,
    onQuery,
    onMarkAllRead,
    emptyFolder,
    canArchive = true,
    onRowAction,
    onOpen,
    onSwipe,
    onRefresh,
    onActivate,
    onCompose,
  }: Props = $props();

  /** The reference instant of the row dates, taken when the list is (re)listed - never ticking. */
  const now = $derived.by(() => {
    void store.conversations;
    return Date.now();
  });

  const FILTER_LABELS: Record<MailListFilter, () => string> = {
    all: m.mail_filter_all,
    unread: m.mail_filter_unread,
    flagged: m.mail_filter_flagged,
    attachment: m.mail_filter_attachment,
  };

  /** The row menu open: the row it belongs to and the element it is placed against. */
  let rowMenu = $state<{ id: string; anchor: HTMLElement } | null>(null);
  const menuRow = $derived(
    rowMenu ? (store.conversations.find((c) => c.id === rowMenu!.id) ?? null) : null
  );

  /** The stroke under way: the row it began on, where, and what it has become. */
  let stroke: { id: string; x: number; y: number; phase: MailSwipePhase } | null = null;
  let swipe = $state<{ id: string; offset: number } | null>(null);

  function endStroke(act: boolean) {
    const current = swipe;
    stroke = null;
    swipe = null;
    if (!act || !current) return;
    const action = mailSwipeAction(current.offset, sides);
    if (action) {
      Log.d('MAIL-UI', `row swiped: ${action}`);
      onSwipe(action, current.id);
    }
  }

  /** Binds the swipe's touch listeners on a touch screen only (see the module comment). */
  function rowSwipes(node: HTMLElement) {
    if (!isCoarsePointerDevice()) return;
    const start = (e: TouchEvent) => {
      if (store.selected.length > 0 || e.touches.length !== 1) return;
      const row = (e.target as Element | null)?.closest<HTMLElement>('[data-conversation-id]');
      const id = row?.dataset.conversationId;
      if (!id) return;
      stroke = { id, x: e.touches[0].clientX, y: e.touches[0].clientY, phase: 'pending' };
    };
    const move = (e: TouchEvent) => {
      if (!stroke) return;
      const dx = e.touches[0].clientX - stroke.x;
      const dy = e.touches[0].clientY - stroke.y;
      stroke.phase = mailSwipePhase(stroke.phase, dx, dy);
      if (stroke.phase === 'vertical') {
        endStroke(false);
        return;
      }
      if (stroke.phase !== 'horizontal') return;
      if (!claimTouchMove(e)) {
        Log.d('MAIL-UI', 'a row swipe met a move the scroller owns - released');
        endStroke(false);
        return;
      }
      swipe = { id: stroke.id, offset: mailSwipeOffset(dx, sides) };
    };
    const end = () => endStroke(true);
    const cancel = () => endStroke(false);
    node.addEventListener('touchstart', start, { passive: true });
    node.addEventListener('touchmove', move, { passive: false });
    node.addEventListener('touchend', end, { passive: true });
    node.addEventListener('touchcancel', cancel, { passive: true });
    return {
      destroy() {
        node.removeEventListener('touchstart', start);
        node.removeEventListener('touchmove', move);
        node.removeEventListener('touchend', end);
        node.removeEventListener('touchcancel', cancel);
      },
    };
  }

  function submitSearch(event: SubmitEvent) {
    event.preventDefault();
    onQuery(search, filter);
  }

  /** The field emptied (the native clear button, or the text deleted): the list is not left filtered. */
  function clearedSearch() {
    if (search.trim() !== '' || store.searchText === '') return;
    Log.d('MAIL-UI', 'the search field was emptied: the list is listed without it');
    onQuery('', filter);
  }

  /** Headings only where they are true: a list that is not newest first (a local move, another source) has none. */
  const headed = $derived(newestFirst(store.conversations.map((c) => c.date)));

  const empty = $derived(!store.loading && !store.error && store.conversations.length === 0);
</script>

{#snippet activateLink()}
  <Button variant="link" onclick={() => void onActivate()} data-mail-activate>
    {m.mail_activate_miconnect()}
  </Button>
{/snippet}

<div class="flex min-h-0 flex-1 flex-col" data-mail-list>
  <!-- THE SHARED SEARCH ROW (owner, 2026-12-08): the same field as Fil and Discussions. -->
  <form role="search" onsubmit={submitSearch}>
    <SearchRow
      bind:value={search}
      placeholder={m.mail_search_placeholder()}
      id="mail-search"
      oninput={clearedSearch}
      onclear={clearedSearch}
    >
      {#snippet trailing()}
        {#if onCompose}
          <Button
            variant="secondary"
            icon
            class="rounded-full"
            onclick={onCompose}
            title={m.mail_compose_open()}
            aria-label={m.mail_compose_open()}
            data-mail-compose
          >
            <Plus size={16} />
          </Button>
        {/if}
      {/snippet}
    </SearchRow>
  </form>

  <div class="flex gap-2 overflow-x-auto px-4 pb-2" data-mail-filters>
    {#each MAIL_LIST_FILTERS as option (option)}
      <Button
        size="compact"
        variant={option === filter ? 'primary' : 'secondary'}
        class="shrink-0 rounded-full"
        aria-pressed={option === filter}
        onclick={() => onQuery(option === filter ? search : '', option)}
      >
        {FILTER_LABELS[option]()}
      </Button>
    {/each}
    {#if onMarkAllRead && store.canMarkFolderRead}
      <Button
        size="compact"
        variant="ghost"
        class="shrink-0 rounded-full"
        onclick={onMarkAllRead}
        data-mail-mark-all-read
      >
        {m.mail_mark_all_read()}
      </Button>
    {/if}
    {#if emptyFolder && store.conversations.length > 0 && !store.query}
      <Button
        size="compact"
        variant="danger-outline"
        class="shrink-0 rounded-full"
        onclick={emptyFolder.onEmpty}
        data-mail-empty-folder
      >
        {emptyFolder.label}
      </Button>
    {/if}
  </div>

  <div
    class="relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
    use:pullToRefresh={{ onRefresh, enabled: () => store.selected.length === 0 }}
  >
    {#if store.error && store.conversations.length === 0}
      <MailStatePanel
        Icon={Inbox}
        tone="error"
        title={mailErrorText(store.error.kind)}
        onRetry={mailErrorRetryable(store.error.kind) ? () => void onRefresh() : undefined}
        busy={store.loading}
      >
        {#if store.error.kind === 'relay_not_eligible'}
          {@render activateLink()}
        {/if}
      </MailStatePanel>
    {:else if empty}
      <MailStatePanel
        Icon={Inbox}
        title={store.query ? m.mail_list_empty_search() : m.mail_list_empty()}
      />
    {:else}
      <ul class="flex flex-col" data-owns-horizontal-swipe use:rowSwipes aria-busy={store.loading}>
        {#each store.conversations as conversation, index (conversation.id)}
          <!-- A STICKY DAY HEADING where the day group changes (Material 3, Outlook "Today /
               Yesterday"): the list is newest first, so a group is one run. The row keeps its own date. -->
          {@const group = mailDayGroup(conversation.date, now)}
          {#if headed && (index === 0 || group !== mailDayGroup(store.conversations[index - 1].date, now))}
            <li class="bg-cn-surface sticky top-0 z-10" data-mail-day-group={group}>
              <h3 class="text-text-muted px-4 py-1.5 text-xs font-bold">
                {mailDayGroupLabel(group)}
              </h3>
            </li>
          {/if}
          {@const offset = swipe?.id === conversation.id ? swipe.offset : 0}
          <MailRow
            {conversation}
            {self}
            {now}
            {previewLines}
            selected={store.selected.includes(conversation.id)}
            selecting={store.selected.length > 0}
            active={conversation.id === activeId}
            draft={store.currentFolder?.role === 'drafts'}
            {offset}
            armed={offset !== 0 ? mailSwipeAction(offset, sides) : null}
            side={offset > 0 ? sides.right : sides.left}
            {onOpen}
            onToggle={(id) => store.toggle(id)}
            onRange={(id) => store.selectRange(id)}
            onFlag={(id) => onRowAction(conversation.flags.flagged ? 'unflag' : 'flag', id)}
            onMenu={(id, anchor) => (rowMenu = { id, anchor })}
          />
        {/each}
      </ul>
      {#if store.hasMore}
        {#key store.conversations.length}
          <div
            class="flex justify-center py-4"
            use:nearViewport={{ onnear: () => void store.loadMore(), rootMargin: '600px' }}
          >
            <LoaderCircle size={22} class="text-text-muted animate-spin" aria-hidden="true" />
            <span class="sr-only">{m.mail_loading()}</span>
          </div>
        {/key}
      {:else if store.loading}
        <div class="flex justify-center py-4" role="status">
          <LoaderCircle size={22} class="text-text-muted animate-spin" aria-hidden="true" />
          <span class="sr-only">{m.mail_loading()}</span>
        </div>
      {/if}
      {#if store.error}
        <p class="text-red-err px-4 py-2 text-sm" role="alert">{mailErrorText(store.error.kind)}</p>
        {#if store.error.kind === 'relay_not_eligible'}
          <div class="px-4 pb-2">{@render activateLink()}</div>
        {/if}
      {/if}
    {/if}
  </div>
</div>

{#if rowMenu && menuRow}
  <MailRowMenu
    anchor={rowMenu.anchor}
    unread={menuRow.unreadCount > 0 || menuRow.flags.unread}
    flagged={menuRow.flags.flagged}
    {canArchive}
    onSelect={(key) => {
      const row = menuRow;
      if (!row) {
        Log.w('MAIL-UI', `a row menu pick (${key}) found no row - lost`);
        return;
      }
      onRowAction(key, row.id);
    }}
    onClose={() => (rowMenu = null)}
  />
{/if}
