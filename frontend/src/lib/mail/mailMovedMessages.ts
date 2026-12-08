import type { MailFolder, MessageSummary } from './mailTypes';
import { flattenFolders } from './zimbraParse';
import { conversationExcludedRoles } from './zimbraRequests';

/**
 * The ids of the messages a conversation action listed from `listedRole`'s folder takes along: every
 * message of the conversations EXCEPT those in a folder the action leaves alone (Trash, Junk, Sent,
 * Drafts - see {@link conversationExcludedRoles}). An undo moves exactly these back by message id,
 * so a message trashed on an earlier day (still in the Trash) is never pulled out with them.
 */
export function movedMessageIds(
  messages: readonly Pick<MessageSummary, 'id' | 'folderId'>[],
  folders: readonly MailFolder[],
  listedRole: string | null
): string[] {
  const excluded = new Set(conversationExcludedRoles(listedRole));
  const roleOf = new Map(flattenFolders(folders).map((f) => [f.id, f.role]));
  return messages
    .filter((m) => {
      const role = roleOf.get(m.folderId);
      return !(role && excluded.has(role));
    })
    .map((m) => m.id);
}
