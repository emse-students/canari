import type { MailFolder } from './mailTypes';
import type { MailUiAction } from './mailView';
import { isArchiveFolder } from './mailStore.svelte';
import { flattenFolders } from './zimbraParse';

/** The folders an undo moves between: out of where the move put them, back to where they were listed. */
export interface UndoPlan {
  fromFolderId: string;
  toFolderId: string;
}

/**
 * The inverse of a move, or `null` when none is offered. `action` is what moved the conversations
 * out of `listedFolderId`: archive (to the archive folder), trash, spam (to Junk), not spam (to the
 * inbox) or a "Deplacer vers" (to `moveTo`). Nothing is offered for a permanent delete (nothing to
 * come back to), for the "Suivis" view (`listedFolderId` null: each row came from its own folder, a
 * single destination would put some in the wrong one), or when the destination is not in the tree
 * or is the folder they were listed in.
 */
export function undoPlan(
  action: MailUiAction,
  listedFolderId: string | null,
  folders: readonly MailFolder[],
  moveTo?: string
): UndoPlan | null {
  if (listedFolderId === null) return null;
  const all = flattenFolders(folders);
  let destination: string | undefined;
  switch (action) {
    case 'archive':
      destination = all.find(isArchiveFolder)?.id;
      break;
    case 'trash':
      destination = all.find((f) => f.role === 'trash')?.id;
      break;
    case 'spam':
      destination = all.find((f) => f.role === 'junk')?.id;
      break;
    case 'not_spam':
      destination = all.find((f) => f.role === 'inbox')?.id;
      break;
    case 'move':
      destination = moveTo;
      break;
    default:
      return null;
  }
  if (!destination || destination === listedFolderId) return null;
  return { fromFolderId: destination, toFolderId: listedFolderId };
}
