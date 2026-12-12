import { ListChecks, Mail, MailOpen } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { MenuListSection } from '$lib/components/ui/menuList';
import type { MailUiAction } from '$lib/mail/mailView';

/** The key of the "select all / unselect all" entry; every other key is a `MailUiAction`. */
export const SELECT_ALL_KEY = 'select_all';

/**
 * What the selection bar keeps out of its row (owner, 2026-12-09): only close, the count, archive,
 * delete and "..." stay on it, so "1 sélectionné" never wraps. Select all and the read toggle live
 * at the head of the "..." menu.
 */
export function selectionMenuSection(opts: {
  allSelected: boolean;
  anyUnread: boolean;
}): MenuListSection {
  return {
    items: [
      {
        key: SELECT_ALL_KEY,
        label: opts.allSelected ? m.mail_unselect_all() : m.mail_select_all(),
        Icon: ListChecks,
      },
      opts.anyUnread
        ? { key: 'read' satisfies MailUiAction, label: m.mail_action_read(), Icon: MailOpen }
        : { key: 'unread' satisfies MailUiAction, label: m.mail_action_unread(), Icon: Mail },
    ],
  };
}
