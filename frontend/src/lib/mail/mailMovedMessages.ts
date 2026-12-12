import { Log } from '$lib/utils/Log';
import type { MailFolder, MessageSummary } from './mailTypes';
import { conversationExcludedRoles } from './zimbraRequests';

/** A message an action moved, with the folder it was in BEFORE: where its undo returns it. */
export interface MovedMessage {
  id: string;
  folderId: string;
}

/**
 * The messages a conversation action listed from `listedRole`'s folder really moves, each with its
 * ORIGIN folder. Left out:
 * - those in a folder the action leaves alone (Trash, Junk, Sent, Drafts - see
 *   {@link conversationExcludedRoles}), and in any SUBFOLDER of one (Zimbra's `t` and `j` constraints
 *   cover the folder's subtree; a conservative reading, since a missed undo is harmless and a wrong
 *   one moves a message the user never touched);
 * - those already in `destinationFolderId` (the server's move is a no-op for them, so an undo would
 *   drag an old archived message into the inbox).
 * An undo sends each message back to its own origin ({@link groupByOrigin}).
 */
export function movedMessages(
  messages: readonly Pick<MessageSummary, 'id' | 'folderId'>[],
  folders: readonly MailFolder[],
  listedRole: string | null,
  destinationFolderId?: string
): MovedMessage[] {
  const excluded = new Set(conversationExcludedRoles(listedRole));
  const left = new Set<string>();
  const walk = (list: readonly MailFolder[], inExcluded: boolean) => {
    for (const f of list) {
      const out = inExcluded || (f.role !== null && excluded.has(f.role));
      if (out) left.add(f.id);
      walk(f.children, out);
    }
  };
  walk(folders, false);
  const moved: MovedMessage[] = [];
  for (const m of messages) {
    if (left.has(m.folderId) || m.folderId === destinationFolderId) {
      Log.d('MAIL-MOVED', `message ${m.id} is not moved by this action (folder ${m.folderId})`);
      continue;
    }
    moved.push({ id: m.id, folderId: m.folderId });
  }
  return moved;
}

/** The moved messages grouped by origin folder: one message-level move back per origin. */
export function groupByOrigin(moved: readonly MovedMessage[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const m of moved) groups.set(m.folderId, [...(groups.get(m.folderId) ?? []), m.id]);
  return groups;
}
