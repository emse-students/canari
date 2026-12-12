import { isCanonicalDirectKey } from '$lib/utils/chat/conversations';

/**
 * THE ONE TITLE OF A DIRECT CONVERSATION, shared by the chat list's tile and the search hits so
 * their name (and the initials drawn from it) never differ: the peer's nickname in this
 * conversation, else the stored name when it is a resolved real name, else the resolved fallback
 * (`getUserDisplayNameSync`, or what the directory answered since).
 */
export function directConversationTitle(o: {
  nickname: string | null;
  displayName: string;
  displayNameResolved: boolean;
  contactName: string;
  fallback: string;
}): string {
  if (o.nickname) return o.nickname;
  const stored =
    o.displayNameResolved &&
    o.displayName &&
    o.displayName !== o.contactName &&
    !isCanonicalDirectKey(o.displayName);
  return stored ? o.displayName : o.fallback;
}
