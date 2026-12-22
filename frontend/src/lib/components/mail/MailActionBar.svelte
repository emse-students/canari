<script lang="ts">
  /**
   * THE ACTIONS ON A SELECTION OR ON THE OPEN CONVERSATION (mockups "Sélection multiple", "Lecture
   * d'un fil"): archive, trash and "Plus d'actions" (move, flag, spam) in a sheet; a thread also has the
   * read toggle, a selection keeps it, and select all, in the sheet (`mailSelectionMenu`).
   * The bar only names what was pressed; the screen applies it in ONE call for every id.
   */
  import { Archive, Ellipsis, Mail, MailOpen, Trash2, X } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import BackArrow from '$lib/components/layout/BackArrow.svelte';
  import { m } from '$lib/paraglide/messages';
  import type { MailUiAction } from '$lib/mail/mailView';
  import { deleteShortcutKey } from '$lib/mail/mailShortcuts';

  interface Props {
    /** `selection` draws the count and a close; `thread` a back arrow. */
    mode: 'selection' | 'thread';
    /** How many conversations are selected (selection mode). */
    count?: number;
    /** Thread mode: whether it is unread, so the read toggle marks read, otherwise unread. */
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
    {#if mode === 'selection'}
      <Button variant="ghost" icon aria-label={m.mail_selection_close()} onclick={onBack}>
        <X size={22} />
      </Button>
    {:else}
      <BackArrow class="" onclick={onBack} label={m.mail_back()} />
    {/if}
  {/if}
  {#if mode === 'selection'}
    <span
      class="text-text-main min-w-0 flex-1 truncate px-2 text-base font-extrabold whitespace-nowrap"
      aria-live="polite"
      data-mail-selection-count
    >
      {m.mail_selection_count({ count })}
    </span>
  {:else if !inline}
    <span class="flex-1"></span>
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
  {#if mode === 'thread'}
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
  {/if}
  <Button variant="ghost" icon aria-label={m.mail_action_more()} disabled={busy} onclick={onMore}>
    <Ellipsis size={22} />
  </Button>
</div>
