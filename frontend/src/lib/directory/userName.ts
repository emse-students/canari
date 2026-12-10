import type { DirectoryUserRow } from '$lib/profile/api';
import { getUserDisplayNameSync } from '$lib/utils/users/displayName';

/**
 * The name a directory entry is drawn with: the display name the server sent, else whatever the
 * name cache holds for the id, else a short id. ONE answer for the row, the card, the contact card
 * and the letter the person is filed under.
 */
export function directoryUserName(user: Pick<DirectoryUserRow, 'id' | 'displayName'>): string {
  return user.displayName?.trim() || getUserDisplayNameSync(user.id, user.id.slice(0, 8) + '…');
}
