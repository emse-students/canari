import type { EntryMemory } from './historyEntry';

/**
 * THE CONVERSATION A BACK SHOULD REOPEN, decided apart from the page that acts on it.
 *
 * A navigation out of a mobile thread carries the open conversation on the history entry it leaves
 * (`EntryMemory.conversation`, with the section whose page held it). Only a `popstate` is a return to
 * an entry: a link or goto is a new visit (the list, as ever) and leaves the memory alone. Returning
 * CONSUMES it - whether or not it can be used - so it is offered once. It is used only on the page of
 * the section it belongs to (`/chat` and `/communities` both mount the chat page), never for a
 * community salon (its selection goes through the workspace), and never for a conversation the map
 * no longer holds. Returns the key to select, or null.
 */
export function takeConversationToReopen(
  memory: EntryMemory | undefined,
  navType: string,
  section: string,
  has: (name: string) => boolean,
  isChannel: (name: string) => boolean
): string | null {
  if (navType !== 'popstate' || !memory?.conversation) return null;
  const { conversation, conversationSection } = memory;
  delete memory.conversation;
  delete memory.conversationSection;
  if (conversationSection !== section) return null;
  if (isChannel(conversation) || !has(conversation)) return null;
  return conversation;
}
