import { m } from '$lib/paraglide/messages';
import type { MailFolder } from './mailTypes';
import { subfolderCount } from './mailStore.svelte';

/**
 * The words of the "empty the trash / spam" confirmation. The request is `recursive` (the
 * subfolders are emptied and their mails deleted too), so a folder that HAS subfolders gets the
 * text naming how many: what the dialog says and what the request does must agree.
 */
export function emptyConfirmText(folder: Pick<MailFolder, 'role' | 'children'>): string {
  const count = subfolderCount(folder);
  const trash = folder.role === 'trash';
  if (count === 0) return trash ? m.mail_empty_trash_confirm() : m.mail_empty_junk_confirm();
  return trash
    ? m.mail_empty_trash_confirm_subfolders({ count })
    : m.mail_empty_junk_confirm_subfolders({ count });
}
