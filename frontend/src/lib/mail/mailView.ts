import { andSearchTerm } from './mailFormat';
import type { AttachmentRef, OutgoingMessage } from './mailTypes';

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
  | 'unarchive'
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
  /**
   * The composer owns its device copy though it opens prefilled ("Annuler" on a send: the take-back
   * already wrote that copy, and the composer keeps it current and clears it once the server holds it).
   */
  keep?: boolean;
  /** A draft of the server being resumed: its date, so a device copy based on an older one is not restored over it. */
  basedDate?: number;
  /** The files of that draft: downloaded once when the composer opens, then ordinary attachments. */
  keptFiles?: AttachmentRef[];
}

/**
 * The view to list again when the reader changes the search or a filter chip. The screen's own
 * `view` is only set by the screen that opened a list: when the store was ALREADY opened (the
 * badge's warm-up, a resume) it is `null`, and a chip then did nothing. The store's folder is the
 * truth of what is listed, so the view is derived from it (`null` folder with no view: nothing).
 */
export function activeView(
  view: MailView | null,
  folderId: string | null,
  query = ''
): MailView | null {
  if (view) return view;
  if (folderId !== null) return { kind: 'folder', folderId };
  // No folder but a query: the mailbox-wide "Suivis" listing opened by a warm-up.
  return query.trim() !== '' ? { kind: 'flagged' } : null;
}
