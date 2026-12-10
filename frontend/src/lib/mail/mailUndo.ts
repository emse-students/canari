import type { MailFolder } from './mailTypes';
import type { MailUiAction } from './mailView';
import { isArchiveFolder } from './mailStore.svelte';
import { flattenFolders } from './zimbraParse';

/** The folders an undo moves between: out of where the move put them, back to where they were listed. */
export interface UndoPlan {
  fromFolderId: string;
  toFolderId: string | null;
}

/** Where `action` puts the conversations it moves (`undefined` when it moves nothing or the folder is missing). */
export function moveDestination(
  action: MailUiAction,
  folders: readonly MailFolder[],
  moveTo?: string
): string | undefined {
  const all = flattenFolders(folders);
  switch (action) {
    case 'archive':
      return all.find(isArchiveFolder)?.id;
    case 'trash':
      return all.find((f) => f.role === 'trash')?.id;
    case 'spam':
      return all.find((f) => f.role === 'junk')?.id;
    case 'not_spam':
      return all.find((f) => f.role === 'inbox')?.id;
    case 'move':
      return moveTo;
    default:
      return undefined;
  }
}

/**
 * The inverse of a move, or `null` when none is offered. `action` is what moved the conversations
 * out of `listedFolderId`: archive (to the archive folder), trash, spam (to Junk), not spam (to the
 * inbox) or a "Deplacer vers" (to `moveTo`). Nothing is offered for a permanent delete (nothing to
 * come back to), or when the destination is not in the tree or is the folder they were listed in.
 * The "Suivis" view (`listedFolderId` null) IS offered one (owner, 2026-12-10, every swipe is
 * undoable): the undo sends each message back to its OWN origin folder (`groupByOrigin`), never to one
 * destination, so rows that came from different folders each return home.
 */
export function undoPlan(
  action: MailUiAction,
  listedFolderId: string | null,
  folders: readonly MailFolder[],
  moveTo?: string
): UndoPlan | null {
  if (
    action !== 'archive' &&
    action !== 'trash' &&
    action !== 'spam' &&
    action !== 'not_spam' &&
    action !== 'move'
  ) {
    return null;
  }
  const destination = moveDestination(action, folders, moveTo);
  if (!destination || destination === listedFolderId) return null;
  // `toFolderId` is the folder LISTED, `null` in the "Suivis" view (each message has its own).
  return { fromFolderId: destination, toFolderId: listedFolderId };
}
