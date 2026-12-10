import type { ChatMessage } from '$lib/types';
import { foldForSearch } from '$lib/utils/textFold';
import { isSystemRow } from './messageOrder';

/**
 * The messages of a channel's decoded history that match a folded query, as `{ id, ts }`.
 *
 * A NOTICE IS NEVER A MATCH (owner, 2026-12-10): a system row ("X added a device", an invitation card)
 * is drawn by the app and written by nobody, so a search for a member's name must not return it. It
 * is the same rule as `LocalMessageIndex.indexableText`, applied here to the in-thread search that
 * reads the server's pages instead of the local index.
 *
 * @param messages decoded rows, edits already applied
 * @param foldedQuery the query already folded by `foldForSearch`
 * @param previewText turns a stored content into the text the user reads (the envelope's preview)
 */
export function channelSearchMatches(
  messages: readonly ChatMessage[],
  foldedQuery: string,
  previewText: (content: string) => string
): { id: string; ts: number }[] {
  const matches: { id: string; ts: number }[] = [];
  for (const message of messages) {
    if (isSystemRow(message)) continue;
    let text = message.content;
    try {
      text = previewText(message.content);
    } catch {
      // Not an envelope: the raw content is what a user typed, so it is the text to search.
    }
    if (foldForSearch(text).includes(foldedQuery)) {
      matches.push({ id: message.id, ts: message.timestamp.getTime() });
    }
  }
  return matches;
}
