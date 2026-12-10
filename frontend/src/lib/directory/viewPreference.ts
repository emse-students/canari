import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';

/**
 * THE DIRECTORY VIEW THIS READER CHOSE (owner, 2026-12-08): an A-Z `list` with letter sections or a
 * `grid` of photo cards. Remembered per account on this device; a read that fails is the same as no
 * choice and answers the list, the default.
 */
export type DirectoryView = 'list' | 'grid';

export const DEFAULT_DIRECTORY_VIEW: DirectoryView = 'list';

const isView = (v: unknown): v is DirectoryView => v === 'list' || v === 'grid';

/** The remembered view, or the list when nothing (or something unknown) is stored. */
export function readDirectoryView(userId: string | null): DirectoryView {
  if (!userId || typeof localStorage === 'undefined') return DEFAULT_DIRECTORY_VIEW;
  try {
    const stored = localStorage.getItem(ACCOUNT_KEY.directoryView(userId));
    return isView(stored) ? stored : DEFAULT_DIRECTORY_VIEW;
  } catch (err) {
    Log.d('directory', 'remembered view unreadable', err);
    return DEFAULT_DIRECTORY_VIEW;
  }
}

/** Remembers the view for this reader. A view setting: a failure is logged, never thrown. */
export function rememberDirectoryView(userId: string | null, view: DirectoryView): void {
  if (!userId || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(ACCOUNT_KEY.directoryView(userId), view);
  } catch (err) {
    Log.d('directory', 'view could not be remembered', err);
  }
}
