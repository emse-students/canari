<script lang="ts">
  /**
   * THE ACTIONS ON A SELECTION OR ON THE OPEN CONVERSATION (mockups "Sélection multiple", "Lecture
   * d'un fil"): archive, trash, read or unread, and "Plus d'actions" (move, flag, spam) in a sheet.
   * The bar only names what was pressed; the screen applies it in ONE call for every id.
   */
  import {
    Archive,
    ArrowLeft,
    Ellipsis,
    ListChecks,
    Mail,
    MailOpen,
    Trash2,
    X,
  } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import { m } from '$lib/paraglide/messages';
  import type { MailUiAction } from '$lib/mail/mailView';
  import { deleteShortcutKey } from '$lib/mail/mailShortcuts';

  interface Props {
    /** `selection` draws the count and a close; `thread` a back arrow. */
    mode: 'selection' | 'thread';
    /** How many conversations are selected (selection mode). */
    count?: number;
    /** Selection mode: every conversation listed is selected, so the control unselects them all. */
    allSelected?: boolean;
    /** Selection mode: "Tout selectionner" / "Tout deselectionner" (the screen toggles). */
    onToggleAll?: () => void;
    /** Whether any of them is unread: the read toggle marks read, otherwise unread. */
    anyUnread: boolean;
    /** The folder listed is the archive folder: no archive action. */
    canArchive: boolean;
    /** The back arrow / the close is drawn. */
    showBack?: boolean;
    /**
     * Only the buttons, no row of its own: the desktop reader puts them in the subject's row
     * (Gmail), so there is no empty toolbar band above the title.
     */
    inline?: boolean;
    /** A batched run is going: no action, and no change of the selection, until it ends. */
    busy?: boolean;
    onBack: () => void;
    onAction: (action: MailUiAction) => void;
    onMore: () => void;
  }

  let {
    mode,
    count = 0,
    allSelected = false,
    onToggleAll,
    anyUnread,
    canArchive,
    showBack = true,
    inline = false,
    busy = false,
    onBack,
    onAction,
    onMore,
  }: Props = $props();

  /** The shortcut announced in the trash button's title (Delete, or Backspace on a Mac). */
  const trashKey =
    deleteShortcutKey() === 'Backspace' ? m.mail_key_backspace() : m.mail_key_delete();
</script>

<div
  class="flex items-center gap-1 {inline ? 'shrink-0' : 'min-h-14 px-2'} {mode === 'selection'
    ? 'bg-accent/20'
    : ''}"
  data-mail-action-bar={mode}
>
  {#if showBack && !inline}
    <Button
      variant="ghost"
      icon
      aria-label={mode === 'selection' ? m.mail_selection_close() : m.mail_back()}
      onclick={onBack}
    >
      {#if mode === 'selection'}<X size={22} />{:else}<ArrowLeft size={22} />{/if}
    </Button>
  {/if}
  {#if mode === 'selection'}
    <span class="text-text-main flex-1 px-2 text-base font-extrabold" aria-live="polite">
      {m.mail_selection_count({ count })}
    </span>
  {:else if !inline}
    <span class="flex-1"></span>
  {/if}
  {#if mode === 'selection' && onToggleAll}
    <Button
      variant="ghost"
      icon
      aria-label={allSelected ? m.mail_unselect_all() : m.mail_select_all()}
      title={allSelected ? m.mail_unselect_all() : m.mail_select_all()}
      aria-pressed={allSelected}
      disabled={busy}
      onclick={onToggleAll}
      data-mail-select-all
    >
      <ListChecks size={22} />
    </Button>
  {/if}
  {#if canArchive}
    <Button
      variant="ghost"
      icon
      aria-label={m.mail_action_archive()}
      disabled={busy}
      onclick={() => onAction('archive')}
    >
      <Archive size={22} />
    </Button>
  {/if}
  <Button
    variant="ghost"
    icon
    aria-label={m.mail_action_trash()}
    title={m.mail_action_trash_titled({ key: trashKey })}
    disabled={busy}
    onclick={() => onAction('trash')}
  >
    <Trash2 size={22} />
  </Button>
  {#if anyUnread}
    <Button
      variant="ghost"
      icon
      aria-label={m.mail_action_read()}
      disabled={busy}
      onclick={() => onAction('read')}
    >
      <MailOpen size={22} />
    </Button>
  {:else}
    <Button
      variant="ghost"
      icon
      aria-label={m.mail_action_unread()}
      disabled={busy}
      onclick={() => onAction('unread')}
    >
      <Mail size={22} />
    </Button>
  {/if}
  <Button variant="ghost" icon aria-label={m.mail_action_more()} disabled={busy} onclick={onMore}>
    <Ellipsis size={22} />
  </Button>
</div>
