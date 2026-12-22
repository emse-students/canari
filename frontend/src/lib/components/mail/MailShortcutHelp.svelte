<script lang="ts">
  /**
   * THE KEYBOARD SHORTCUTS OF THE MAIL TAB, listed (the "?" key, or the keyboard button of the list's
   * header). The keys come from `MAIL_SHORTCUT_HELP`, the same table family the screen dispatches
   * from; only their names are translated.
   */
  import { m } from '$lib/paraglide/messages';
  import {
    deleteShortcutKey,
    MAIL_SHORTCUT_HELP,
    type MailKeyAction,
  } from '$lib/mail/mailShortcuts';

  const LABELS: Record<MailKeyAction, () => string> = {
    select_all: m.mail_shortcut_select_all,
    escape: m.mail_shortcut_escape,
    trash: m.mail_action_trash,
    archive: m.mail_action_archive,
    unread: m.mail_action_unread,
    read: m.mail_action_read,
    reply: m.mail_reply,
    reply_all: m.mail_reply_all,
    forward: m.mail_forward,
    compose: m.mail_compose_new,
    search: m.mail_search_placeholder,
    next: m.mail_shortcut_next,
    previous: m.mail_shortcut_previous,
    help: m.mail_shortcut_help,
  };

  const trashKey =
    deleteShortcutKey() === 'Backspace' ? m.mail_key_backspace() : m.mail_key_delete();
  const rows = $derived([{ action: 'trash' as const, keys: trashKey }, ...MAIL_SHORTCUT_HELP]);
</script>

<div class="space-y-3" data-mail-shortcut-help>
  <h2 class="text-text-main text-base font-bold">{m.mail_shortcuts_title()}</h2>
  <dl class="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
    {#each rows as row (row.action)}
      <dt>
        <kbd
          class="border-cn-border bg-cn-surface-alt text-text-main rounded-md border px-2 py-0.5 font-mono text-xs"
        >
          {row.keys}
        </kbd>
      </dt>
      <dd class="text-text-main">{LABELS[row.action]()}</dd>
    {/each}
  </dl>
</div>
