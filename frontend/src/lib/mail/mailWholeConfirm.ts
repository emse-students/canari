import { m } from '$lib/paraglide/messages';

/**
 * The words of the confirmation a whole-folder action needs, naming how many conversations it
 * touches, or `null` when the action needs none (archive, read, unread, move are reversible by the
 * reader). Only a delete and a trash ask: the screen shows the dialog when this returns text.
 */
export function wholeConfirmText(action: string, count: number): string | null {
  if (action === 'delete') return m.mail_select_whole_delete_confirm({ count });
  if (action === 'trash') return m.mail_select_whole_trash_confirm({ count });
  return null;
}
