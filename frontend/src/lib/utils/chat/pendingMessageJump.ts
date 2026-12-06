/**
 * THE JUMP A SEARCH HIT ASKS OF THE CONVERSATION IT OPENS (universal search, `1.9.0`): a message hit
 * opens its conversation AT that message, not at the end of it.
 *
 * The ask crosses a route change (`/posts` to `/chat`) inside one page load, so it lives in memory:
 * the search writes it right before it navigates, and the chat's message list takes it once the
 * conversation it names is entered and revealed (`ChatArea`). It is keyed by the conversation, so an
 * entry of ANOTHER conversation (the restored one, say, mounting first) leaves it where it is, and a
 * newer ask replaces an older one - the last hit the reader pressed wins. It is never persisted: a
 * reload drops it, which is right, the reader is then somewhere else.
 *
 * WHEN THE ASK DIES UNTAKEN (never by a clock): it is taken by the entry it names; a plain
 * `openHeldConversation` replaces it; a failed navigation drops it (`openHeldConversation`);
 * leaving the chat and communities pages drops it (`clearMessageJumpWhenLeavingChat`, called by
 * `MainChatPage`'s `beforeNavigate`); and sign-out drops it (`endSessionImpl`), so the next account
 * never lands on the previous one's message.
 *
 * THE JUMP ITSELF is not here: the list's own `navigateToMessageEnsureLoaded` pages older history
 * into memory until the message is held (the in-conversation search's mechanism), then scrolls to it
 * and outlines its bubble.
 */

interface MessageJumpAsk {
  conversationId: string;
  messageId: string;
}

let pending: MessageJumpAsk | null = null;

/** Asks the next entry of `conversationId` to land on `messageId`. */
export function requestMessageJump(conversationId: string, messageId: string): void {
  console.log(
    `[JUMP] asked: message ${messageId.slice(0, 8)}... of ${conversationId.slice(0, 8)}...` +
      (pending ? ' (replaces an older ask)' : '')
  );
  pending = { conversationId, messageId };
}

/**
 * The message the entry of `conversationId` is asked to land on, once: the ask is cleared when it is
 * handed over. An ask for another conversation is left alone (null here).
 */
export function takeMessageJump(conversationId: string): string | null {
  if (!pending || pending.conversationId !== conversationId) return null;
  const { messageId } = pending;
  pending = null;
  console.log(
    `[JUMP] taken: message ${messageId.slice(0, 8)}... of ${conversationId.slice(0, 8)}...`
  );
  return messageId;
}

/**
 * Drops the ask when the reader navigates to a page that is not the chat or the communities: it
 * could only be taken by an entry that no longer comes, and a later chat-list click on that
 * conversation would then jump to a stale message. A move between the two chat pages keeps it (a
 * salon hit searched from `/chat` navigates to `/communities` and must still land). `to` is the
 * destination path, null for a page unload.
 */
export function clearMessageJumpWhenLeavingChat(to: string | null | undefined): void {
  const staysInChat = !!to && /^\/(chat|communities)(\/|$)/.test(to);
  if (staysInChat) return;
  console.log(`[JUMP] leaving the chat pages (${to ?? 'unload'})`);
  clearMessageJump();
}

/** Forgets any ask (sign-out, a failed navigation, leaving the chat, and tests). */
export function clearMessageJump(): void {
  if (pending) console.log('[JUMP] cleared without being taken');
  pending = null;
}
