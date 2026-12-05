import { andSearchTerm } from './mailFormat';
import type { OutgoingMessage } from './mailTypes';

/**
 * What a mail list shows: one folder by id, or the "Suivis" view - every flagged conversation of the
 * mailbox, whatever its folder (docs/wiki/mail-client-transport.md#as-built---lot-3).
 */
export type MailView = { kind: 'folder'; folderId: string } | { kind: 'flagged' };

/**
 * The folder a view lists (`null`: the whole mailbox) and the query it is searched with: the
 * reader's query (`mailListQuery`) ANDed with the view's own term, the reader's in its own
 * parentheses - a search with an `or` in "Suivis" stays among the flagged conversations.
 */
export function viewSearch(
  view: MailView,
  readerQuery: string
): { folderId: string | null; query: string } {
  return view.kind === 'folder'
    ? { folderId: view.folderId, query: readerQuery.trim() }
    : { folderId: null, query: andSearchTerm(readerQuery, 'is:flagged') };
}

/**
 * What a press on the actions of a selection or of an open conversation asks: an action of the
 * store (`MailActionOp`), "archive" (a move to the archive folder), or "more" / "move" (a sheet).
 */
export type MailUiAction =
  | 'archive'
  | 'trash'
  | 'read'
  | 'unread'
  | 'flag'
  | 'unflag'
  | 'spam'
  | 'not_spam'
  | 'delete'
  | 'move';

/** A composer open: the message it starts from and its title. */
export interface MailComposeState {
  initial: OutgoingMessage;
  title: string;
  /** How it opened (`new`, `reply`, `reply_all`, `forward`): part of its kept draft's slot. */
  kind?: string;
  /**
   * The outbox slot of a refused send taken back ("Reprendre"): discarded once the server holds the
   * message again (sent, owed anew, or saved as a draft) - never before, so a kill meanwhile keeps it.
   */
  retakenSlot?: string;
}
