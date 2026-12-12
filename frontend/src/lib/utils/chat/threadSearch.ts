import type { ChatMessage } from '$lib/types';
import { foldForSearch } from '$lib/utils/textFold';
import { isSystemRow } from './messageOrder';

/** The fields a search hit is decided on: a decoded row and a stored row both carry them. */
export type SearchableRow = Pick<ChatMessage, 'id' | 'content' | 'senderId'> & {
  isSystem?: boolean;
  isDeleted?: boolean;
};

/**
 * Is this row a hit for a folded query? THE ONE PREDICATE of every in-thread search (a group's
 * stored history, a channel's server history, the loaded window), so none can drift from the others.
 *
 * A NOTICE IS NEVER A MATCH (owner, 2026-12-10): a system row ("X added a device", "X added Y", an
 * invitation card) is drawn by the app and written by nobody, so a search for a member's name or for
 * "added" must not return it. A deleted row has no text left. The notice is recognised by TYPE
 * (`isSystemRow`: the system sender or the in-memory flag), never by its wording. It is the same
 * rule as `LocalMessageIndex.indexableText`, which feeds the Discussions list search.
 *
 * @param previewText turns a stored content into the text the user reads (the envelope's preview)
 */
export function isSearchHit(
  message: SearchableRow,
  foldedQuery: string,
  previewText: (content: string) => string
): boolean {
  if (message.isDeleted || isSystemRow(message)) return false;
  let text = message.content;
  try {
    text = previewText(message.content);
  } catch {
    // Not an envelope: the raw content is what a user typed, so it is the text to search.
  }
  return foldForSearch(text).includes(foldedQuery);
}

/**
 * The messages of a decoded history that match a folded query, as `{ id, ts }` (a channel's pages).
 *
 * @param messages decoded rows, edits already applied
 * @param foldedQuery the query already folded by `foldForSearch`
 * @param previewText see {@link isSearchHit}
 */
export function channelSearchMatches(
  messages: readonly ChatMessage[],
  foldedQuery: string,
  previewText: (content: string) => string
): { id: string; ts: number }[] {
  return messages
    .filter((message) => isSearchHit(message, foldedQuery, previewText))
    .map((message) => ({ id: message.id, ts: message.timestamp.getTime() }));
}
